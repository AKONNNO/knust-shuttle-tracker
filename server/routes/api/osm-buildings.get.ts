// Overpass proxy for the 3D campus block map.
//
// Validates a bounded bbox, caches the (large) result in-memory and forwards
// to an Overpass mirror with a proper User-Agent and mirror fallback. The raw
// Overpass JSON is returned; the client parses + projects it. Fetching once
// per AOI a day and reusing the cached copy keeps upstream load tiny.
import { defineHandler } from "nitro";
import { getQuery, createError, setResponseHeader } from "nitro/h3";

type Bbox = [number, number, number, number]; // [minLon, minLat, maxLon, maxLat]

const OVERPASS_MIRRORS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];

const USER_AGENT = "KNUSTShuttle/1.0 (web)";
const TIMEOUT_MS = 60_000;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // ~7 days
const NEGATIVE_CACHE_MS = 120_000; // don't hammer a failing endpooint (2min)
const MAX_AREA_DEG2 = 0.01; // ~ (0.1°)² ≈ 110×110 km cap; campus core is far smaller

interface CacheEntry {
  data: unknown;
  expires: number;
  errorUntil: number;
}

// In-memory (per-instance) cache keyed by rounded bbox. Good enough for the
// single-AOI use case; production would swap in a shared store.
const cache = new Map<string, CacheEntry>();

function buildQuery(bbox: Bbox): string {
  const [w, s, e, n] = bbox;
  return [
    "[out:json][timeout:60]",
    "(",
    // Buildings
    `  way["building"](${s},${w},${n},${e});`,
    `  relation["building"](${s},${w},${n},${e});`,
    // Roads (campus-relevant highway types)
    `  way["highway"~"trunk|primary|secondary|tertiary|residential|service|unclassified|footway|path|living_street|track"](${s},${w},${n},${e});`,
    // Green areas
    `  way["landuse"~"grass|forest|meadow|recreation_ground|village_green|garden|allotments|park|wood"](${s},${w},${n},${e});`,
    `  way["leisure"~"park|garden|golf_course|pitch|sports_centre"](${s},${w},${n},${e});`,
    `  way["natural"~"wood|grassland|scrub"](${s},${w},${n},${e});`,
    // Water
    `  way["natural"="water"](${s},${w},${n},${e});`,
    `  way["waterway"](${s},${w},${n},${e});`,
    `  way["water"](${s},${w},${n},${e});`,
    ");",
    "out geom;",
  ].join("\n");
}

function parseBbox(raw: string | undefined): Bbox {
  if (!raw) {
    throw createError({
      statusCode: 400,
      statusMessage: "bbox query param is required: minLon,minLat,maxLon,maxLat",
    });
  }
  const parts = raw.split(",").map((v) => Number(v.trim()));
  if (parts.length !== 4 || parts.some((v) => !Number.isFinite(v))) {
    throw createError({ statusCode: 400, statusMessage: "bbox must be 4 numbers" });
  }
  const [minLon, minLat, maxLon, maxLat] = parts as Bbox;
  if (minLon >= maxLon || minLat >= maxLat) {
    throw createError({ statusCode: 400, statusMessage: "bbox is inverted" });
  }
  if (maxLat < -90 || minLat < -90 || maxLat > 90 || minLat > 90 || maxLon > 180 || minLon < -180) {
    throw createError({ statusCode: 400, statusMessage: "bbox out of range" });
  }
  const area = (maxLon - minLon) * (maxLat - minLat);
  if (area > MAX_AREA_DEG2) {
    throw createError({ statusCode: 400, statusMessage: "bbox area too large" });
  }
  return [minLon, minLat, maxLon, maxLat];
}

function roundedKey(bbox: Bbox): string {
  // Round to ~0.0001° so tiny client jitter reuses the same cached fetch.
  return bbox.map((v) => Math.round(v * 1e4) / 1e4).join(",");
}

async function fetchOverpass(query: string): Promise<unknown> {
  let lastError: Error | null = null;
  for (const mirror of OVERPASS_MIRRORS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(mirror, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": USER_AGENT,
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) throw new Error(`Overpass ${res.status}`);
      return (await res.json()) as unknown;
    } catch (err) {
      clearTimeout(timer);
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastError ?? new Error("All Overpass mirrors failed");
}

export default defineHandler(async (event) => {
  const query = getQuery(event);
  const bbox = parseBbox(query.bbox as string | undefined);
  const key = roundedKey(bbox);

  const hit = cache.get(key);
  const now = Date.now();

  if (hit) {
    if (hit.data !== null && now < hit.expires) {
      setResponseHeader(event, "Cache-Control", "public, max-age=86400, stale-while-revalidate");
      setResponseHeader(event, "X-Osm-Cache", "HIT");
      return hit.data;
    }
    if (hit.data === null && now < hit.errorUntil) {
      setResponseHeader(event, "X-Osm-Cache", "ERROR");
      throw createError({ statusCode: 502, statusMessage: "Overpass temporarily unavailable" });
    }
  }

  try {
    const data = await fetchOverpass(buildQuery(bbox));
    cache.set(key, { data, expires: now + CACHE_TTL_MS, errorUntil: 0 });
    setResponseHeader(event, "Cache-Control", "public, max-age=86400, stale-while-revalidate");
    setResponseHeader(event, "X-Osm-Cache", "MISS");
    return data;
  } catch (err) {
    cache.set(key, { data: null, expires: 0, errorUntil: now + NEGATIVE_CACHE_MS });
    const msg = err instanceof Error ? err.message : "Overpass fetch failed";
    throw createError({ statusCode: 502, statusMessage: msg });
  }
});
