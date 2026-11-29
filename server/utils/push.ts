// Server-side push helpers for the Nitro dev/preview layer.
// Production uses the Supabase edge functions (supabase/functions/);
// these utilities mirror them so the preview works end-to-end without secrets.
// Requires SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY in .env.local (else no-op).
import webPush from "web-push";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export function getSupabaseAdmin(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

/** True when a CRON_SECRET is configured (otherwise the notify route no-ops). */
export function hasCronSecret(): boolean {
  return Boolean(process.env.NITRO_CRON_SECRET);
}

let vapidDetailsSet = false;
function setVapidDetails(publicKey: string, privateKey: string) {
  if (vapidDetailsSet) return;
  const subject = process.env.VAPID_SUBJECT || "mailto:ops@knustshuttle.app";
  webPush.setVapidDetails(subject, publicKey, privateKey);
  vapidDetailsSet = true;
}

/**
 * Return the VAPID keypair. Prefers env vars; otherwise generates + persists a
 * pair into app_settings (service-role only) so it survives restarts.
 */
export async function ensureVapidKeys(admin: SupabaseClient): Promise<{
  publicKey: string;
  privateKey: string;
  source: "env" | "generated";
} | null> {
  const envPub = process.env.VAPID_PUBLIC_KEY;
  const envPriv = process.env.VAPID_PRIVATE_KEY;
  if (envPub && envPriv) {
    setVapidDetails(envPub, envPriv);
    return { publicKey: envPub, privateKey: envPriv, source: "env" };
  }

  const { data } = await admin
    .from("app_settings")
    .select("key, value")
    .in("key", ["vapid_public_key", "vapid_private_key"]);
  const map = new Map((data ?? []).map((r) => [r.key, r.value]));
  if (map.has("vapid_public_key") && map.has("vapid_private_key")) {
    setVapidDetails(map.get("vapid_public_key")!, map.get("vapid_private_key")!);
    return { publicKey: map.get("vapid_public_key")!, privateKey: map.get("vapid_private_key")!, source: "generated" };
  }

  const pair = webPush.generateVAPIDKeys();
  await admin.from("app_settings").upsert(
    [
      { key: "vapid_public_key", value: pair.publicKey },
      { key: "vapid_private_key", value: pair.privateKey },
    ],
    { onConflict: "key" }
  );
  setVapidDetails(pair.publicKey, pair.privateKey);
  return { publicKey: pair.publicKey, privateKey: pair.privateKey, source: "generated" };
}

export interface SubInput {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface SendOutcome {
  sent: boolean;
  expired?: boolean;
}

export async function sendPush(
  sub: SubInput,
  title: string,
  body: string,
  url: string,
  keys: { publicKey: string; privateKey: string } | null
): Promise<SendOutcome> {
  if (!keys) return { sent: false };
  setVapidDetails(keys.publicKey, keys.privateKey);
  try {
    await webPush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify({ title, body, url })
    );
    return { sent: true };
  } catch (err: any) {
    const code = err?.statusCode;
    if (code === 404 || code === 410) return { sent: false, expired: true };
    console.error("[push] send failed", { status: code, error: String(err?.message ?? err) });
    return { sent: false };
  }
}
