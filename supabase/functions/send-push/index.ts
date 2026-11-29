// send-push: deliver a web-push notification to one or more stored subscriptions.
// verify_jwt is false, so it requires the shared CRON_SECRET (server-to-server only).
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { corsHeaders, sendOne, type PushSubscriptionData } from "../_shared/push.ts";

interface SendBody {
  subscriptions?: PushSubscriptionData[];
  title?: string;
  body?: string;
  url?: string;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const secret = Deno.env.get("CRON_SECRET");
    const authHeader = req.headers.get("Authorization") ?? "";
    if (!secret || authHeader !== `Bearer ${secret}`) {
      console.warn("[send-push] unauthorized caller");
      return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401, headers: corsHeaders });
    }

    const body = (await req.json()) as SendBody | null;
    const subs = body?.subscriptions ?? [];
    const title = body?.title ?? "KNUST Shuttle";
    const text = body?.body ?? "";
    const url = body?.url ?? "/tracker";

    if (!subs.length) {
      return new Response(JSON.stringify({ ok: true, sent: 0, skipped: 0 }), {
        status: 200,
        headers: corsHeaders,
      });
    }

    let sent = 0;
    let skipped = 0;
    let expired = 0;
    for (const sub of subs) {
      if (!sub?.endpoint || !sub?.p256dh || !sub?.auth) {
        skipped++;
        continue;
      }
      const res = await sendOne(sub, title, text, url);
      if (res.ok) sent++;
      else if (res.expired) expired++;
      else skipped++;
    }

    console.log("[send-push] delivered", { sent, skipped, expired });
    return new Response(JSON.stringify({ ok: true, sent, skipped, expired }), {
      status: 200,
      headers: corsHeaders,
    });
  } catch (err) {
    console.error("[send-push] unexpected", { error: String(err) });
    return new Response(JSON.stringify({ error: "Internal error" }), { status: 500, headers: corsHeaders });
  }
});
