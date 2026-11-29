// Client wrapper for the cached Overpass proxy. Fetches the core-campus AOI
// once, parses the raw Overpass payload and projects it into local metres.
import { useQuery } from "@tanstack/react-query";
import { CAMPUS_CENTER, CORE_CAMPUS_BBOX } from "@/lib/constants";
import { parseOsmResponse } from "@/lib/osm/overpass";
import {
  createProjector,
  projectLngLatArray,
} from "@/lib/osm/projection";
import type { OsmDataSet } from "@/lib/osm/types";

export const CORE_BBOX_KEY = CORE_CAMPUS_BBOX.join(",");

export function useOsmBuildings() {
  return useQuery({
    queryKey: ["osm-buildings", CORE_BBOX_KEY],
    queryFn: async (): Promise<OsmDataSet> => {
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
    },
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 2,
  });
}
