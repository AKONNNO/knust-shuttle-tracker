// Client-side parser for the Overpass response served by the Nitro proxy.
//
// Handles standalone building ways, multipolygon building relations (with
// courtyards/holes), plus roads / green / water ground layers. Member linestrings
// of multipolygon relations are stitched by matching endpoints, with a fallback
// to the longest closed member when stitching fails.

import type {
  LngLatRing,
  OsmTags,
  RawBuilding,
  RawGround,
  RawOsmData,
} from "./types";

export interface OverpassElement {
  type: "node" | "way" | "relation";
  id: number;
  tags?: Record<string, string>;
  geometry?: Array<{ lat: number; lon: number }>;
  members?: Array<{
    type: string;
    ref: number;
    role?: string;
    geometry?: Array<{ lat: number; lon: number }>;
  }>;
}

export interface OverpassResponse {
  elements?: OverpassElement[];
}

const GREEN_LANDUSE = new Set([
  "grass",
  "forest",
  "meadow",
  "recreation_ground",
  "village_green",
  "garden",
  "allotments",
  "park",
  "wood",
]);
const GREEN_LEISURE = new Set(["park", "garden", "golf_course"]);
const GREEN_NATURAL = new Set(["wood", "grassland", "scrub"]);

function normalizeTags(tags: Record<string, string> | undefined): OsmTags {
  return { ...(tags ?? {}) } as OsmTags;
}

function isBuildingTags(tags: OsmTags): boolean {
  return Boolean(tags.building);
}

type GroundKind = "road" | "green" | "water" | null;

function classifyGround(tags: OsmTags): GroundKind {
  if (tags.highway) return "road";
  if (tags.waterway || tags.water || tags.natural === "water") return "water";
  if (
    (tags.landuse && GREEN_LANDUSE.has(tags.landuse)) ||
    (tags.leisure && GREEN_LEISURE.has(tags.leisure)) ||
    (tags.natural && GREEN_NATURAL.has(tags.natural))
  ) {
    return "green";
  }
  return null;
}

const EPS = 1e-9;
function samePt(a: [number, number], b: [number, number]): boolean {
  return Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS;
}

/** Convert a geometry array to [lng, lat], dropping duplicate consecutive pts. */
function toRing(geometry: Array<{ lat: number; lon: number }> | undefined): Array<[number, number]> {
  if (!geometry) return [];
  const out: Array<[number, number]> = [];
  for (const g of geometry) {
    const p: [number, number] = [g.lon, g.lat];
    if (out.length && samePt(out[out.length - 1], p)) continue;
    out.push(p);
  }
  return out;
}

function closePts(pts: Array<[number, number]>): Array<[number, number]> {
  if (pts.length > 1 && samePt(pts[0], pts[pts.length - 1])) return pts.slice(0, -1);
  return pts;
}

/**
 * Stitch ordered member point-lists into a single open chain by matching
 * endpoints. Returns null if the members don't form a connected chain.
 */
function stitchMembers(members: Array<Array<[number, number]>>): Array<[number, number]> | null {
  const open = members.map(closePts).filter((p) => p.length >= 2);
  if (open.length === 0) return null;

  const chains: Array<Array<[number, number]>> = [open[0]];
  for (let i = 1; i < open.length; i++) {
    const pts = open[i];
    let placed = false;
    for (const chain of chains) {
      const cs = chain[0];
      const ce = chain[chain.length - 1];
      const s = pts[0];
      const e = pts[pts.length - 1];
      if (samePt(e, ce)) {
        chain.push(...pts.slice(1));
        placed = true;
        break;
      }
      if (samePt(s, ce)) {
        chain.push(...pts.slice(1));
        placed = true;
        break;
      }
      if (samePt(s, cs)) {
        chain.unshift(...pts.slice(0, -1).reverse());
        placed = true;
        break;
      }
      if (samePt(e, cs)) {
        chain.unshift(...pts.slice(0, -1).reverse());
        placed = true;
        break;
      }
    }
    if (!placed) chains.push(pts);
  }

  if (chains.length === 1) {
    return chains[0].length >= 3 ? chains[0] : null;
  }
  // Try to join leftover chains into one loop.
  const result = chains[0].slice();
  for (let i = 1; i < chains.length; i++) {
    const c = chains[i];
    const tail = result[result.length - 1];
    if (samePt(tail, c[0])) {
      result.push(...c.slice(1));
    } else if (samePt(tail, c[c.length - 1])) {
      result.push(...c.slice(0, -1).reverse());
    } else {
      return null;
    }
  }
  return result.length >= 3 ? result : null;
}

/** Fallback: the longest member that is already a closed ring. */
function longestClosedMember(members: Array<Array<[number, number]>>): Array<[number, number]> | null {
  let best: Array<[number, number]> | null = null;
  for (const pts of members) {
    if (pts.length >= 4 && samePt(pts[0], pts[pts.length - 1])) {
      if (!best || pts.length > best.length) best = pts.slice(0, -1);
    }
  }
  return best && best.length >= 3 ? best : null;
}

function relationRing(members: OverpassElement["members"]): LngLatRing | null {
  if (!members) return null;
  const outerPts = members
    .filter((m) => m.role === "outer")
    .map((m) => toRing(m.geometry));
  let outer = stitchMembers(outerPts);
  if (!outer) outer = longestClosedMember(outerPts);
  if (!outer) return null;

  const holes: Array<Array<[number, number]>> = [];
  const innerMemberPts = members
    .filter((m) => m.role === "inner")
    .map((m) => toRing(m.geometry));
  for (const pts of innerMemberPts) {
    const hole = stitchMembers([pts]);
    if (hole) holes.push(hole);
  }
  return { outer, holes };
}

function wayRing(el: OverpassElement): LngLatRing | null {
  const ring = closePts(toRing(el.geometry));
  if (ring.length < 3) return null;
  return { outer: ring, holes: [] };
}

function toGround(el: OverpassElement, tags: OsmTags, kind: "road" | "green" | "water"): RawGround | null {
  const pts = toRing(el.geometry);
  if (kind === "road") {
    if (pts.length < 2) return null;
    return { id: `${el.type}/${el.id}`, tags, points: pts, closed: false };
  }
  const ring = closePts(pts);
  if (ring.length < 3) return null;
  return { id: `${el.type}/${el.id}`, tags, points: ring, closed: true };
}

export function parseOsmResponse(json: OverpassResponse): RawOsmData {
  const elements = Array.isArray(json?.elements) ? json.elements : [];
  const relationMemberWays = new Set<number>();
  const buildings: RawBuilding[] = [];
  const roads: RawGround[] = [];
  const green: RawGround[] = [];
  const water: RawGround[] = [];

  // Pass 1 — index member ways of buildings + ground relations so standalone
  // building ways that belong to a relation aren't duplicated.
  for (const el of elements) {
    if (el.type !== "relation") continue;
    const tags = normalizeTags(el.tags);
    if (isBuildingTags(tags) || classifyGround(tags)) {
      for (const m of el.members ?? []) {
        if (m.type === "way") relationMemberWays.add(m.ref);
      }
    }
  }

  // Pass 2 — extract buildings and ground layers.
  for (const el of elements) {
    if (el.type === "way") {
      const tags = normalizeTags(el.tags);
      if (isBuildingTags(tags)) {
        if (relationMemberWays.has(el.id)) continue;
        const rings = wayRing(el);
        if (rings) {
          buildings.push({
            id: `way/${el.id}`,
            osmType: "way",
            osmId: el.id,
            tags,
            rings,
          });
        }
        continue;
      }
      const kind = classifyGround(tags);
      if (kind) {
        const g = toGround(el, tags, kind);
        if (g) (kind === "road" ? roads : kind === "green" ? green : water).push(g);
      }
    } else if (el.type === "relation") {
      const tags = normalizeTags(el.tags);
      if (isBuildingTags(tags)) {
        const rings = relationRing(el.members);
        if (rings) {
          buildings.push({
            id: `relation/${el.id}`,
            osmType: "relation",
            osmId: el.id,
            tags,
            rings,
          });
        }
        continue;
      }
      const kind = classifyGround(tags);
      if (kind && kind !== "road") {
        // Ground relation → stitch outer members into a single polygon.
        const outer = relationRing(el.members)?.outer ?? null;
        if (outer) (kind === "green" ? green : water).push({
          id: `relation/${el.id}`,
          tags,
          points: outer,
          closed: true,
        });
      }
    }
  }

  return { buildings, roads, green, water };
}
