// Same-origin proxy for the 3D scene's bus marker texture (a flaticon PNG).
// WebGL texture uploads require CORS permission from the serving origin, so we
// fetch the image server-side once and serve it from our own API, cached
// in-memory (the browser also caches it via Cache-Control).
import { defineHandler } from "nitro";
import { createError } from "nitro/h3";

const BUS_ICON_URL = "https://cdn-icons-png.flaticon.com/512/1048/1048333.png";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 1 day
const NEGATIVE_CACHE_MS = 120_000; // don't hammer upstream while it's failing

interface CacheEntry {
  body: Buffer;
  contentType: string;
  expires: number;
  errorUntil: number;
}

// In-memory (per-instance) cache — plenty for a single small static image.
let cache: CacheEntry | null = null;

function pngResponse(body: Buffer, contentType: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(body.byteLength),
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
    },
  });
}

export default defineHandler(async () => {
  const now = Date.now();

  if (cache) {
    if (cache.errorUntil > now) {
      throw createError({ statusCode: 502, statusMessage: "Bus icon temporarily unavailable" });
    }
    if (now < cache.expires) {
      return pngResponse(cache.body, cache.contentType);
    }
  }

  try {
    const res = await fetch(BUS_ICON_URL);
    if (!res.ok) throw new Error(`upstream ${res.status}`);
    const contentType = res.headers.get("content-type") ?? "image/png";
    const body = Buffer.from(await res.arrayBuffer());
    cache = { body, contentType, expires: now + CACHE_TTL_MS, errorUntil: 0 };
    return pngResponse(body, contentType);
  } catch (err) {
    cache = { body: Buffer.alloc(0), contentType: "image/png", expires: 0, errorUntil: now + NEGATIVE_CACHE_MS };
    const msg = err instanceof Error ? err.message : "bus icon fetch failed";
    throw createError({ statusCode: 502, statusMessage: msg });
  }
});
