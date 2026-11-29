// Building type buckets → colours for the 3D block map.
//
// Buckets are derived from OSM tags, then mapped to a light or dark palette
// depending on the shared map-mode toggle. Side faces are darkened by the
// geometry builder, so each bucket only needs a base face colour.

import type { OsmTags } from "./types";

export type BuildingType =
  | "university"
  | "education"
  | "residential"
  | "commercial"
  | "religious"
  | "industrial"
  | "institutional"
  | "default";

export interface BuildingStyle {
  color: string;
  /** Default extrusion height (m) when OSM provides none. */
  defaultHeight: number;
}

type Palette = Record<BuildingType, BuildingStyle>;

const ELEVATION_HEIGHT = 12;

export const BUILDING_PALETTE: Record<"light" | "dark", Palette> = {
  light: {
    university: { color: "#b2451f", defaultHeight: 13 },
    education: { color: "#c96a2d", defaultHeight: 11 },
    residential: { color: "#d7b36a", defaultHeight: 9 },
    commercial: { color: "#9a7fbe", defaultHeight: 11 },
    religious: { color: "#d97f7f", defaultHeight: 12 },
    industrial: { color: "#8fa3ad", defaultHeight: 10 },
    institutional: { color: "#d9b45c", defaultHeight: 12 },
    default: { color: "#cfa25c", defaultHeight: 10 },
  },
  dark: {
    university: { color: "#c75b30", defaultHeight: 13 },
    education: { color: "#d97a3d", defaultHeight: 11 },
    residential: { color: "#8a7a56", defaultHeight: 9 },
    commercial: { color: "#7f6ea6", defaultHeight: 11 },
    religious: { color: "#b56565", defaultHeight: 12 },
    industrial: { color: "#5f7a84", defaultHeight: 10 },
    institutional: { color: "#b19347", defaultHeight: 12 },
    default: { color: "#a6814a", defaultHeight: 10 },
  },
};

/** Map OSM tags onto a style bucket (used for colour + height fallback). */
export function buildingTypeBucket(tags: OsmTags): BuildingType {
  const b = tags.building;
  const a = tags.amenity;
  const landuse = tags.landuse;

  if (b === "university" || a === "university" || b === "college" || a === "college") {
    return "university";
  }
  if (
    b === "school" ||
    a === "school" ||
    a === "kindergarten" ||
    a === "library" ||
    b === "academic" ||
    landuse === "education"
  ) {
    return "education";
  }
  if (
    a === "place_of_worship" ||
    b === "church" ||
    b === "chapel" ||
    b === "mosque" ||
    b === "cathedral" ||
    b === "religious"
  ) {
    return "religious";
  }
  if (
    b === "residential" ||
    b === "apartments" ||
    b === "house" ||
    b === "dormitory" ||
    b === "hotel" ||
    b === "hostel" ||
    b === "hut"
  ) {
    return "residential";
  }
  if (
    b === "commercial" ||
    b === "retail" ||
    b === "shop" ||
    a === "restaurant" ||
    a === "cafe" ||
    a === "bank" ||
    a === "fast_food" ||
    a === "marketplace" ||
    b === "kiosk"
  ) {
    return "commercial";
  }
  if (a === "hospital" || a === "clinic" || a === "healthcare" || b === "hospital" || b === "civic" || b === "government") {
    return "institutional";
  }
  if (b === "industrial" || b === "warehouse" || b === "manufacture") {
    return "industrial";
  }
  return "default";
}

export function buildingStyle(bucket: BuildingType, mode: "light" | "dark"): BuildingStyle {
  return BUILDING_PALETTE[mode][bucket];
}

/** Default base height used when both `height` and `building:levels` are absent. */
export const DEFAULT_BUILDING_HEIGHT = ELEVATION_HEIGHT;
