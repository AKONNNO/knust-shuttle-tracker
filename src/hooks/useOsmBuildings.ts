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

// Fetch from API (used when cache miss or refresh needed)
async function fetchFromApi(): Promise<OsmDataSet> {
  const res = await fetch(`/api/osm-buildings?bbox=${CORE_BBOX_KEY}`);
  if (!res.ok) {
    throw new Error(`Could not load campus buildings (${res.status})`);
  }
  const json = (await res.json()) as object;
  const raw = parseOsmResponse(json);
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

/** Minimal static fallback: a few representative KNUST campus buildings. */
function getStaticFallback(): OsmDataSet {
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

  // Empty ground layers - will render as plain base plane
  const emptyGround: ProjectedGround[] = [];

  return { buildings, roads: emptyGround, green: emptyGround, water: emptyGround };
}

export function useOsmBuildings() {
  return useQuery({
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
        const raw = parseOsmResponse(cached as Parameters<typeof parseOsmResponse>[0]);
        const proj = createProjector(CAMPUS_CENTER.lat, CAMPUS_CENTER.lng);
        const result = {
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
        
        return result;
      }
      
      // No cache, fetch from API
      const result = await fetchFromApi();
      
      // Cache the raw response for next time (fire and forget)
      fetch(`/api/osm-buildings?bbox=${CORE_BBOX_KEY}`)
        .then((res) => res.ok ? res.json() : null)
        .then((json) => json && cacheBuildings(json))
        .catch(() => {});
      
      return result;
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
}
