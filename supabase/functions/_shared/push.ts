// Shared helpers for the push edge functions.
// Import RELATIVELY from a function: `../_shared/push.ts`
import webPush from "https://esm.sh/web-push@3.6.7";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json",
};

export interface PushSubscriptionData {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** Configure web-push with VAPID details from secrets (once). */
let vapidReady = false;
export function ensureVapid(): boolean {
  if (vapidReady) return true;
  const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const privateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!publicKey || !privateKey) return false;
  const subject = Deno.env.get("VAPID_SUBJECT") || "mailto:ops@knustshuttle.app";
  try {
    webPush.setVapidDetails(subject, publicKey, privateKey);
    vapidReady = true;
    return true;
  } catch (err) {
    console.error("[push-shared] vapid", { error: String(err) });
    return false;
  }
}

interface SendResult {
  ok: boolean;
  expired?: boolean;
  skipped?: boolean;
  reason?: string;
}

/** Send one web-push notification. Returns { expired } when the device unsubscribed. */
export async function sendOne(
  sub: PushSubscriptionData,
  title: string,
  body: string,
  url = "/tracker"
): Promise<SendResult> {
  if (!ensureVapid()) return { ok: false, skipped: true, reason: "missing VAPID secrets" };
  try {
    await webPush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify({ title, body, url })
    );
    return { ok: true };
  } catch (err: any) {
    const code = err?.statusCode;
    if (code === 404 || code === 410) return { ok: false, expired: true };
    console.warn("[push-shared] send failed", { status: code, error: String(err?.message ?? err) });
    return { ok: false, error: String(err?.message ?? err) };
  }
}

/* ---------- Compact ETA math (ported from src/lib/geo.ts) ---------- */

const EARTH_RADIUS_M = 6371000;
interface Pt { lat: number; lng: number }

function toRad(d: number) { return (d * Math.PI) / 180; }

export function haversineMeters(a: Pt, b: Pt): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(s));
}

function projectOnSegment(p: Pt, a: Pt, b: Pt): { point: Pt; t: number } {
  const x = (lng: number) => EARTH_RADIUS_M * Math.cos(toRad(a.lat)) * toRad(lng);
  const y = (lat: number) => EARTH_RADIUS_M * toRad(lat);
  const ax = x(a.lng); const ay = y(a.lat);
  const bx = x(b.lng); const by = y(b.lat);
  const px = x(p.lng); const py = y(p.lat);
  const dx = bx - ax; const dy = by - ay;
  const len2 = dx * dx + dy * dy || 1;
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return {
    point: { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t },
    t,
  };
}

function projectOnPolyline(p: Pt, line: Pt[]): { point: Pt; alongDistance: number } | null {
  if (!line || line.length < 2) return null;
  let best: { point: Pt; alongDistance: number; d: number } | null = null;
  let cumulative = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i];
    const b = line[i + 1];
    const segLen = haversineMeters(a, b);
    const { point, t } = projectOnSegment(p, a, b);
    const along = cumulative + segLen * t;
    const d = haversineMeters(p, point);
    if (!best || d < best.d) best = { point, alongDistance: along, d };
    cumulative += segLen;
  }
  return best ? { point: best.point, alongDistance: best.alongDistance } : null;
}

function totalLineLength(line: Pt[]): number {
  let sum = 0;
  for (let i = 0; i < line.length - 1; i++) sum += haversineMeters(line[i], line[i + 1]);
  return sum;
}

function circularDistance(from: number, to: number, total: number): number {
  const d = (to - from + total) % total;
  return d >= 0 ? d : d + total;
}

export function routeTravelDistance(
  from: Pt,
  to: Pt,
  line: Pt[],
  isLoop: boolean
): { remainingM: number; passed: boolean } | null {
  const fp = projectOnPolyline(from, line);
  const tp = projectOnPolyline(to, line);
  if (!fp || !tp) return null;
  const total = totalLineLength(line);
  if (isLoop) {
    return { remainingM: circularDistance(fp.alongDistance, tp.alongDistance, total), passed: false };
  }
  const passed = fp.alongDistance > tp.alongDistance + 8;
  return { remainingM: Math.max(0, tp.alongDistance - fp.alongDistance), passed };
}

export function etaSeconds(metres: number, speedMps: number | null | undefined): number {
  const s = speedMps && speedMps > 1 ? speedMps : 8;
  return metres > 0 ? metres / s : 0;
}

export function lineToPoints(geom: { type: string; coordinates: number[][] } | null): Pt[] {
  if (!geom?.coordinates?.length) return [];
  return geom.coordinates.map(([lng, lat]) => ({ lat, lng }));
}
