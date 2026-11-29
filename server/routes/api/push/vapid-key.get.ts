// Returns the application server's VAPID public key so the client can create a
// push subscription. The keypair is generated once and persisted in app_settings.
import { defineHandler } from "nitro";
import { ensureVapidKeys, getSupabaseAdmin } from "../../../utils/push";

export default defineHandler(async () => {
  const admin = getSupabaseAdmin();
  if (!admin) {
    return { error: "push server not configured (missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)", publicKey: null };
  }
  const keys = await ensureVapidKeys(admin);
  return { publicKey: keys?.publicKey ?? null };
});
