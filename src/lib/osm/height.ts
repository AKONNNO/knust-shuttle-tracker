// Height resolution for buildings: explicit `height` → `building:levels × 3.2`
// → typed default + deterministic jitter so the skyline reads naturally.

import type { OsmTags } from "./types";
import { buildingStyle, buildingTypeBucket, DEFAULT_BUILDING_HEIGHT } from "./buildingPalette";

/** Deterministic PRNG (mulberry32) seeded per building so heights are stable. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable numeric seed derived from an OSM id. */
function seedFromId(osmId: number): number {
  return (Math.imul(osmId, 2654435761) >>> 0) ^ 0x9e3779b9;
}

export function parsePositiveMeters(value: string | undefined): number | null {
  if (!value) return null;
  const m = value.trim().match(/^([0-9]+(?:\.[0-9]+)?)\s*m?$/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseLevels(value: string | undefined): number | null {
  if (!value) return null;
  const n = parseInt(value, 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  // Guard absurd values (data errors) — cap at sane skyscraper heights.
  return Math.min(n, 40);
}

/**
 * Resolve the extrusion height (m) for a building. `jitter` (0..1) comes from
 * the per-building seeded rng so identical footprints still vary slightly.
 */
export function resolveBuildingHeight(tags: OsmTags, osmId: number, jitter: number): number {
  const explicit = parsePositiveMeters(tags.height);
  if (explicit != null) {
    return Math.max(2, Math.min(explicit, 80));
  }
  const levels = parseLevels(tags["building:levels"]);
  if (levels != null) {
    return Math.max(2, Math.min(levels * 3.2, 60));
  }
  const bucket = buildingTypeBucket(tags);
  const fallback = buildingStyle(bucket, "light").defaultHeight;
  // ±20% deterministic jitter around the typed default, never below 3 m.
  return Math.max(3, fallback * (0.8 + jitter * 0.4));
}

/** Convenience: full height with the seeded rng baked in. */
export function resolveHeightForTags(tags: OsmTags, osmId: number): number {
  const rng = mulberry32(seedFromId(osmId));
  return resolveBuildingHeight(tags, osmId, rng());
}

export { DEFAULT_BUILDING_HEIGHT };
