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

  // Approximate building footprints around campus center (in lng/lat).
  // Rough rectangles with explicit level counts so the offline model still
  // shows a properly elevated campus skyline.
  const rect = (
    id: string,
    w: number,
    s: number,
    e: number,
    n: number,
    tags: Record<string, string>
  ): { id: string; outer: Array<[number, number]>; tags: Record<string, string> } => ({
    id,
    outer: [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
    ],
    tags,
  });

  const staticBuildings = [
    rect("static/main-admin", -1.5725, 6.6742, -1.5712, 6.6752, { building: "university", name: "Main Administration", "building:levels": "5" }),
    rect("static/library", -1.5702, 6.6755, -1.5692, 6.6763, { building: "library", amenity: "library", name: "University Library", "building:levels": "4" }),
    rect("static/engineering", -1.5738, 6.6722, -1.5722, 6.6732, { building: "university", name: "Engineering Block", "building:levels": "4" }),
    rect("static/science", -1.5678, 6.6732, -1.5664, 6.6742, { building: "university", name: "Science Block", "building:levels": "3" }),
    rect("static/student-centre", -1.5742, 6.6762, -1.5728, 6.6772, { building: "university", name: "Student Centre", "building:levels": "3" }),
    rect("static/hall-1", -1.5762, 6.6748, -1.5752, 6.6756, { building: "dormitory", name: "Residence Hall 1", "building:levels": "6" }),
    rect("static/hall-2", -1.5762, 6.6736, -1.5752, 6.6744, { building: "dormitory", name: "Residence Hall 2", "building:levels": "6" }),
    rect("static/hall-3", -1.5652, 6.6752, -1.5642, 6.676, { building: "dormitory", name: "Residence Hall 3", "building:levels": "5" }),
    rect("static/auditorium", -1.5718, 6.6762, -1.5706, 6.677, { building: "university", name: "Great Hall", "building:levels": "2" }),
    rect("static/sports", -1.5688, 6.6712, -1.5672, 6.672, { building: "university", name: "Sports Complex", "building:levels": "2" }),
    rect("static/business", -1.5698, 6.6722, -1.5686, 6.673, { building: "university", name: "Business School", "building:levels": "4" }),
    rect("static/health", -1.5662, 6.6762, -1.5652, 6.6768, { building: "hospital", name: "Health Sciences", "building:levels": "3" }),
  ];

  const buildings: ProjectedBuilding[] = staticBuildings.map((b, i) => ({
    id: b.id,
    osmType: "way" as const,
    osmId: i + 1,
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

  const water: ProjectedGround[] = [
    {
      id: "static/pond",
      tags: { natural: "water" },
      closed: true,
      points: projectLngLatArray(
        [[-1.5695, 6.6705], [-1.5675, 6.6705], [-1.5675, 6.6718], [-1.5695, 6.6718]],
        proj
      ),
    },
  ];

  staticFallback = { buildings, roads, green, water };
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
    // While Overpass is down, quietly retry every minute so the real campus
    // model replaces the offline one as soon as the network recovers.
    refetchInterval: (q) => (q.state.status === "error" ? 60_000 : false),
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
