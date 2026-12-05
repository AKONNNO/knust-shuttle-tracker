// Client wrapper for the cached Overpass proxy. Fetches the core-campus AOI
// once, parses the raw Overpass payload and projects it into local metres.
// Falls back to a minimal static dataset if Overpass is unavailable.
//
// Buildings data is cached in IndexedDB for instant loading on revisit.
import { useQuery } from "@tanstack/react-query";
import { CAMPUS_CENTER, CORE_CAMPUS_BBOX } from "@/lib/constants";
import { parseOsmResponse } from "@/lib/osm/overpass";
import {
  createProjector,
  projectLngLatArray,
} from "@/lib/osm/projection";
import type { OsmDataSet, ProjectedBuilding, ProjectedGround } from "@/lib/osm/types";

export const CORE_BBOX_KEY = CORE_CAMPUS_BBOX.join(",");

// Fetch the raw Overpass JSON from the proxy (single network round trip).
async function fetchRaw(): Promise<object> {
  const res = await fetch(`/api/osm-buildings?bbox=${CORE_BBOX_KEY}`);
  if (!res.ok) {
    throw new Error(`Could not load campus buildings (${res.status})`);
  }
  return (await res.json()) as object;
}

// Parse + project a raw Overpass payload into the local metre frame.
function projectParsed(json: object): OsmDataSet {
  const raw = parseOsmResponse(json as Parameters<typeof parseOsmResponse>[0]);
  const proj = createProjector(CAMPUS_CENTER.lat, CAMPUS_CENTER.lng);

  return {
    buildings: raw.buildings.map((b) => ({
      ...b,
      rings: {
        outer: projectLngLatArray(b.rings.outer, proj),
        holes: b.rings.holes.map((h) => projectLngLatArray(h, proj)),
      },
    })),
    roads: raw.roads.map((g) => ({ ...g, points: projectLngLatArray(g.points, proj) })),
    green: raw.green.map((g) => ({ ...g, points: projectLngLatArray(g.points, proj) })),
    water: raw.water.map((g) => ({ ...g, points: projectLngLatArray(g.points, proj) })),
  };
}

async function fetchFromApi(): Promise<OsmDataSet> {
  return projectParsed(await fetchRaw());
}

/** Minimal static fallback: a few representative KNUST campus buildings. */
let staticFallback: OsmDataSet | null = null;
function getStaticFallback(): OsmDataSet {
  if (staticFallback) return staticFallback;
  const proj = createProjector(CAMPUS_CENTER.lat, CAMPUS_CENTER.lng);

  // Approximate building footprints around campus center (in lng/lat)
  // These are rough rectangles representing major campus areas
  const staticBuildings: Array<{ id: string; outer: Array<[number, number]>; tags: Record<string, string> }> = [
    { id: "static/main-admin", outer: [[-1.572, 6.675], [-1.571, 6.675], [-1.571, 6.674], [-1.572, 6.674]], tags: { building: "university", name: "Main Administration" } },
    { id: "static/library", outer: [[-1.570, 6.676], [-1.569, 6.676], [-1.569, 6.675], [-1.570, 6.675]], tags: { building: "library", name: "University Library" } },
    { id: "static/engineering", outer: [[-1.573, 6.673], [-1.571, 6.673], [-1.571, 6.672], [-1.573, 6.672]], tags: { building: "university", name: "Engineering Block" } },
    { id: "static/science", outer: [[-1.568, 6.674], [-1.566, 6.674], [-1.566, 6.673], [-1.568, 6.673]], tags: { building: "university", name: "Science Block" } },
    { id: "static/student-centre", outer: [[-1.574, 6.677], [-1.572, 6.677], [-1.572, 6.676], [-1.574, 6.676]], tags: { building: "university", name: "Student Centre" } },
  ];

  const buildings: ProjectedBuilding[] = staticBuildings.map((b) => ({
    id: b.id,
    osmType: "way" as const,
    osmId: 0,
    tags: b.tags,
    rings: {
      outer: projectLngLatArray(b.outer, proj),
      holes: [],
    },
  }));

  // Simple ground context so the offline model still reads as a campus.
  const roads: ProjectedGround[] = [
    {
      id: "static/road-main",
      tags: { highway: "tertiary" },
      closed: false,
      points: projectLngLatArray([[-1.576, 6.6745], [-1.572, 6.6745], [-1.568, 6.6745], [-1.564, 6.6745]], proj),
    },
    {
      id: "static/road-north",
      tags: { highway: "tertiary" },
      closed: false,
      points: projectLngLatArray([[-1.574, 6.6775], [-1.570, 6.6775], [-1.566, 6.6775]], proj),
    },
    {
      id: "static/road-link",
      tags: { highway: "service" },
      closed: false,
      points: projectLngLatArray([[-1.571, 6.672], [-1.571, 6.675], [-1.571, 6.678]], proj),
    },
  ];
  const green: ProjectedGround[] = [
    {
      id: "static/green-1",
      tags: { landuse: "grass" },
      closed: true,
      points: projectLngLatArray([[-1.575, 6.676], [-1.573, 6.676], [-1.573, 6.678], [-1.575, 6.678]], proj),
    },
    {
      id: "static/green-2",
      tags: { landuse: "grass" },
      closed: true,
      points: projectLngLatArray([[-1.567, 6.671], [-1.564, 6.671], [-1.564, 6.673], [-1.567, 6.673]], proj),
    },
  ];

  staticFallback = { buildings, roads, green, water: [] };
  return staticFallback;
}

export function useOsmBuildings() {
  const query = useQuery({
    queryKey: ["osm-buildings", CORE_BBOX_KEY],
    queryFn: async (): Promise<OsmDataSet> => {
      // First, try to load from IndexedDB cache (instant)
      let getCachedBuildings: () => Promise<unknown | null>;
      let cacheBuildings: (data: unknown) => Promise<void>;
      try {
        const mod = await import("@/lib/buildingsCache");
        getCachedBuildings = mod.getCachedBuildings;
        cacheBuildings = mod.cacheBuildings;
      } catch {
        // Module unavailable (e.g. HMR stale module) — skip caching and go straight to network
        return fetchFromApi();
      }
      const cached = await getCachedBuildings();

      if (cached && typeof cached === "object") {
        // Parse cached data and return immediately
        return projectParsed(cached as Parameters<typeof parseOsmResponse>[0]);
      }

      // No cache: fetch the raw JSON once, cache it for next time, then
      // parse + project that same response (no duplicate download).
      const json = await fetchRaw();
      cacheBuildings(json).catch(() => {});
      return projectParsed(json);
    },
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 3,
    retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 5000),
    // Fallback to static data if all retries fail (keeps app functional)
    placeholderData: getStaticFallback,
    // Don't throw on error so placeholderData is still used
    throwOnError: false,
  });
  // Keep the scene fully rendered even when Overpass is unreachable: serve
  // the static campus model as data so ground + buildings still draw.
  const data = query.data ?? (query.isError ? getStaticFallback() : undefined);
  return { ...query, data };
}
