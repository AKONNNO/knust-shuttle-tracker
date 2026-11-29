import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) output[i] = rawData.charCodeAt(i);
  return output;
}

/** True when the browser can subscribe to web push. */
export function isPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export interface PushState {
  supported: boolean;
  /** "granted" | "denied" | "default" | "unsupported" */
  permission: string;
  /** True when we have a live browser subscription stored in push_subscriptions. */
  enabled: boolean;
  /** True while VAPID key / registration is being fetched. */
  busy: boolean;
  error: string | null;
  enable: () => Promise<boolean>;
  disable: () => Promise<void>;
}

export function usePushNotifications(): PushState {
  const { session } = useAuth();
  const [permission, setPermission] = useState<string>(
    isPushSupported() && "Notification" in window ? Notification.permission : "unsupported"
  );
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const vapidRef = useRef<string | null>(null);
  const subscribedEndpointRef = useRef<string | null>(null);

  // Register the service worker and fetch the VAPID public key once.
  useEffect(() => {
    if (!isPushSupported()) return;
    let cancelled = false;
    (async () => {
      try {
        const reg = await navigator.serviceWorker.register("/sw.js");
        if (cancelled) return;
        registrationRef.current = reg;
        await navigator.serviceWorker.ready;
        // VAPID key comes from the Nitro push backend (generates + persists it).
        const res = await fetch("/api/push/vapid-key");
        const data = await res.json();
        if (!cancelled && data?.publicKey) vapidRef.current = data.publicKey;
        if (!cancelled && data?.error) {
          setError("Push server is not configured on the backend yet.");
        }
      } catch (e) {
        if (!cancelled) setError("Could not set up notifications on this device.");
        console.warn("push setup failed", e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Reflect the stored subscription into the `enabled` flag per user.
  const syncEnabled = useCallback(async () => {
    if (!session?.user.id) {
      setEnabled(false);
      return;
    }
    const reg = registrationRef.current;
    if (!reg) return;
    try {
      const sub = await reg.pushManager.getSubscription();
      if (!sub) {
        setEnabled(false);
        return;
      }
      subscribedEndpointRef.current = sub.endpoint;
      const { data } = await supabase
        .from("push_subscriptions")
        .select("id")
        .eq("user_id", session.user.id)
        .eq("endpoint", sub.endpoint)
        .maybeSingle();
      setEnabled(Boolean(data));
    } catch {
      /* ignore */
    }
  }, [session?.user?.id]);

  useEffect(() => {
    syncEnabled();
  }, [syncEnabled, session?.user?.id]);

  // Keep the permission state fresh if the user changes it in the browser UI.
  useEffect(() => {
    if (!("Notification" in window)) return;
    const onChange = () => setPermission(Notification.permission);
    // Re-check periodically + on focus.
    window.addEventListener("focus", onChange);
    const t = window.setInterval(onChange, 5000);
    return () => {
      window.removeEventListener("focus", onChange);
      window.clearInterval(t);
    };
  }, []);

  const enable = useCallback(async (): Promise<boolean> => {
    setError(null);
    if (!isPushSupported()) return false;
    if (!session?.user.id) return false;
    if (!registrationRef.current || !vapidRef.current) {
      setError("Notifications aren't ready yet. Refresh and try again.");
      return false;
    }
    setBusy(true);
    try {
      let perm = Notification.permission;
      if (perm !== "granted") {
        perm = await Notification.requestPermission();
        setPermission(perm);
      }
      if (perm !== "granted") return false;

      const reg = registrationRef.current;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidRef.current),
        });
      }
      const json = sub.toJSON();
      const endpoint = json.endpoint ?? "";
      const p256dh = json.keys?.p256dh ?? "";
      const auth = json.keys?.auth ?? "";
      if (!endpoint || !p256dh || !auth) throw new Error("malformed subscription");

      const { error: upsertErr } = await supabase.from("push_subscriptions").upsert(
        {
          user_id: session.user.id,
          endpoint,
          p256dh,
          auth,
          user_agent: navigator.userAgent,
        },
        { onConflict: "endpoint" }
      );
      if (upsertErr) throw upsertErr;
      subscribedEndpointRef.current = endpoint;
      setEnabled(true);
      return true;
    } catch (e: any) {
      setError(e?.message ?? "Failed to enable notifications.");
      return false;
    } finally {
      setBusy(false);
    }
  }, [session?.user?.id]);

  const disable = useCallback(async () => {
    if (!isPushSupported()) return;
    const endpoint = subscribedEndpointRef.current;
    const reg = registrationRef.current;
    try {
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) await sub.unsubscribe();
    } catch {
      /* ignore */
    }
    if (endpoint) {
      await supabase.from("push_subscriptions").delete().eq("endpoint", endpoint);
    }
    setEnabled(false);
  }, []);

  return { supported: isPushSupported(), permission, enabled, busy, error, enable, disable };
}
