// Dev/preview mirror of the Supabase edge function `notify-saved-stops`.
// Scans watched stops vs live buses and delivers web-push alerts.
// Guarded by NITRO_CRON_SECRET; needs SUPABASE_SERVICE_ROLE_KEY in .env.local.
import { defineHandler } from "nitro";
import { getRequestHeaders } from "nitro/h3";
import { ensureVapidKeys, getSupabaseAdmin, hasCronSecret, sendPush } from "../../../utils/push";
import { etaSeconds, routeTravelDistance } from "../../../utils/geo";

const LOG_RETENTION_MS = 48 * 60 * 60 * 1000;

export default defineHandler(async (event) => {
  if (!hasCronSecret()) {
    return { ok: false, error: "NITRO_CRON_SECRET not set — configure .env.local" };
  }
  const headers = getRequestHeaders(event);
  if (headers.authorization !== `Bearer ${process.env.NITRO_CRON_SECRET}`) {
    return { ok: false, error: "Unauthorized" };
  }
  const admin = getSupabaseAdmin();
  if (!admin) return { ok: false, error: "SUPABASE_SERVICE_ROLE_KEY not set" };

  const t0 = Date.now();
  const [savedRes, busesRes, subsRes] = await Promise.all([
    admin.from("saved_stops").select("id, user_id, stop_id, minutes_before, stops(name, lat, lng)"),
    admin
      .from("buses")
      .select("id, name, route_id, routes(id, is_loop, geometry), route_stops(stops(id)), bus_locations(lat, lng, speed)")
      .eq("is_active", true),
    admin.from("push_subscriptions").select("user_id, endpoint, p256dh, auth"),
  ]);

  const saved: Array<{ user_id: string; stop_id: string; minutes_before: number; stops: { name: string; lat: number; lng: number } | null }> = savedRes.data ?? [];
  const buses: Array<{ name: string; route_id: string | null; route_stops: Array<{ stops: { id: string } | null }> | null; routes: { is_loop: boolean; geometry: any } | null; bus_locations: { lat: number; lng: number; speed: number | null } | null }> = busesRes.data ?? [];
  const subs = subsRes.data as Array<{ user_id: string; endpoint: string; p256dh: string; auth: string }>;

  if (!saved.length || !buses.length) return { ok: true, sent: 0, skipped: 0, ms: Date.now() - t0 };
  const keys = await ensureVapidKeys(admin);

  const perUser = new Map<string, typeof subs>();
  for (const s of subs) {
    const list = perUser.get(s.user_id) ?? [];
    list.push(s);
    perUser.set(s.user_id, list);
  }

  let sent = 0;
  let skipped = 0;
  const nowIso = new Date().toISOString();

  for (const watched of saved) {
    if (!watched.stops) continue;
    const userSubs = perUser.get(watched.user_id) ?? [];
    if (!userSubs.length) continue;

    let due = false;
    let busName = "";
    let etaMin = 0;

    for (const bus of buses) {
      const route = bus.routes;
      const loc = bus.bus_locations;
      if (!route?.geometry || !loc || !bus.route_id || route.geometry.type !== "LineString") continue;
      const servesStop = bus.route_stops?.some((rs) => rs.stops?.id === watched.stop_id) ?? false;
      if (!servesStop) continue;
      const line = (route.geometry.coordinates as number[][]).map(([lng, lat]) => ({ lat, lng }));
      if (line.length < 2) continue;
      const travel = routeTravelDistance(
        { lat: loc.lat, lng: loc.lng },
        { lat: watched.stops.lat, lng: watched.stops.lng },
        line,
        route.is_loop
      );
      if (!travel || travel.passed) continue;
      const etaS = etaSeconds(travel.remainingM, loc.speed);
      if (etaS <= watched.minutes_before * 60) {
        due = true;
        busName = bus.name;
        etaMin = Math.max(1, Math.ceil(etaS / 60));
        break;
      }
    }

    if (!due) continue;

    const { data: recent } = await admin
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

    for (const sub of userSubs) {
      const res = await sendPush(sub, `${busName} approaching`, `${watched.stops.name} in ~${etaMin} min. Head to your stop!`, "/tracker", keys);
      if (res.expired) await admin.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
      if (res.sent) sent++;
    }

    await admin.from("push_logs").insert({
      user_id: watched.user_id,
      stop_id: watched.stop_id,
      bus_id: buses.find((b) => b.name === busName)?.id ?? null,
      minutes_before: watched.minutes_before,
      sent_at: nowIso,
    });
  }

  await admin.from("push_logs").delete().lt("sent_at", new Date(Date.now() - LOG_RETENTION_MS).toISOString());

  console.log("[notify-saved-stops] complete", { sent, skipped, ms: Date.now() - t0 });
  return { ok: true, sent, skipped, ms: Date.now() - t0 };
});
