// notify-saved-stops: find saved stops whose bus is about to arrive (within the
// user's minutes_before window) and deliver a web-push notification.
// Intended to run on a ~1 min scheduled trigger (pg_cron), guarded by CRON_SECRET.
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
// Pinned intentionally to the app's client version (see package.json) so
// edge runtime and browser share the same Supabase client API.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/+esm";
import {
  corsHeaders,
  etaSeconds,
  haversineMeters,
  lineToPoints,
  routeTravelDistance,
  sendOne,
} from "../_shared/push.ts";

const LOG_RETENTION_MS = 48 * 60 * 60 * 1000;

interface SavedStopRow {
  id: string;
  user_id: string;
  stop_id: string;
  minutes_before: number;
  stops: { name: string; lat: number; lng: number } | null;
}
interface SubscriptionRow {
  endpoint: string;
  p256dh: string;
  auth: string;
}
interface BusRow {
  id: string;
  name: string;
  route_id: string | null;
  routes: { id: string; is_loop: boolean; geometry: { type: string; coordinates: number[][] } | null } | null;
  route_stops: Array<{ stops: { id: string } | null }> | null;
  bus_locations: { lat: number; lng: number; speed: number | null } | null;
}

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } }
);

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const secret = Deno.env.get("CRON_SECRET");
    const authHeader = req.headers.get("Authorization") ?? "";
    if (!secret || authHeader !== `Bearer ${secret}`) {
      console.warn("[notify-saved-stops] unauthorized caller");
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: corsHeaders });
    }

    const t0 = Date.now();

    // 1. Everything we need in parallel: watched stops, live buses + routes, subscriptions.
    const [{ data: saved }, { data: buses }, { data: subs }] = await Promise.all([
      supabase
        .from("saved_stops")
        .select("id, user_id, stop_id, minutes_before, stops(name, lat, lng)"),
      supabase
        .from("buses")
        .select(
          "id, name, route_id, routes(id, is_loop, geometry), route_stops(stops(id)), bus_locations(lat, lng, speed)"
        )
        .eq("is_active", true),
      supabase.from("push_subscriptions").select("user_id, endpoint, p256dh, auth"),
    ]);

    const savedStops = (saved ?? []) as SavedStopRow[];
    const liveBuses = (buses ?? []) as BusRow[];
    const subscriptions = (subs ?? []) as Array<SubscriptionRow & { user_id: string }>;

    if (!savedStops.length || !liveBuses.length) {
      console.log("[notify-saved-stops] no work", { saved: savedStops.length, buses: liveBuses.length });
      return new Response(JSON.stringify({ ok: true, sent: 0 }), { status: 200, headers: corsHeaders });
    }

    // 2. Build stop->bus candidates.
    const perUserSubs = new Map<string, SubscriptionRow[]>();
    for (const s of subscriptions) {
      const list = perUserSubs.get(s.user_id) ?? [];
      list.push({ endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth });
      perUserSubs.set(s.user_id, list);
    }

    let sent = 0;
    let skipped = 0;
    const nowIso = new Date().toISOString();

    for (const watched of savedStops) {
      if (!watched.stops) continue;
      const subsForUser = perUserSubs.get(watched.user_id) ?? [];
      if (!subsForUser.length) continue;

      let due = false;
      let busName = "";
      let etaMin = 0;

      for (const bus of liveBuses) {
        const route = bus.routes;
        const loc = bus.bus_locations;
        if (!route?.geometry || !loc || !bus.route_id) continue;
        const servesStop =
          bus.route_stops?.some((rs) => rs.stops?.id === watched.stop_id) ?? false;
        if (!servesStop) continue;
        const line = lineToPoints(route.geometry);
        if (line.length < 2) continue;
        const travel = routeTravelDistance(
          { lat: loc.lat, lng: loc.lng },
          { lat: watched.stops.lat, lng: watched.stops.lng },
          line,
          route.is_loop
        );
        if (!travel) continue;
        if (travel.passed) continue;
        const etaS = etaSeconds(travel.remainingM, loc.speed);
        if (etaS <= watched.minutes_before * 60) {
          due = true;
          busName = bus.name;
          etaMin = Math.max(1, Math.ceil(etaS / 60));
          break;
        }
      }

      if (!due) continue;

      // 3. Dedupe: one alert per (user, stop, bus) lead-window.
      const { data: recent } = await supabase
        .from("push_logs")
        .select("id")
        .eq("user_id", watched.user_id)
        .eq("stop_id", watched.stop_id)
        .gte("sent_at", new Date(Date.now() - watched.minutes_before * 60 * 1000).toISOString())
        .maybeSingle();
      if (recent) {
        skipped++;
        continue;
      }

      // 4. Send to every device of this user.
      for (const sub of subsForUser) {
        const res = await sendOne(
          sub,
          `${busName} approaching`,
          `${watched.stops.name} in ~${etaMin} min. Head to your stop!`,
          "/tracker"
        );
        if (res.expired) {
          await supabase.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
        }
        if (res.ok) sent++;
      }

      await supabase.from("push_logs").insert({
        user_id: watched.user_id,
        stop_id: watched.stop_id,
        bus_id: liveBuses.find((b) => b.name === busName)?.id ?? null,
        minutes_before: watched.minutes_before,
        sent_at: nowIso,
      });
    }

    // 5. Prune old push_logs (data hygiene).
    await supabase
      .from("push_logs")
      .delete()
      .lt("sent_at", new Date(Date.now() - LOG_RETENTION_MS).toISOString());

    console.log("[notify-saved-stops] complete", { sent, skipped, ms: Date.now() - t0 });
    return new Response(JSON.stringify({ ok: true, sent, skipped }), { status: 200, headers: corsHeaders });
  } catch (err) {
    console.error("[notify-saved-stops] unexpected", { error: String(err) });
    return new Response(JSON.stringify({ error: "Internal error" }), { status: 500, headers: corsHeaders });
  }
});
