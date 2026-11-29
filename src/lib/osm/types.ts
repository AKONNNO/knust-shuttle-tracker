// Shared OSM data types for the 3D campus block map.
//
// Raw structures carry [lng, lat] coordinates as returned by the Overpass
// proxy. Projected structures carry local metres ([x, z]) so the scene,
// transit and buildings all agree on a single coordinate space.

export interface OsmTags {
  [tag: string]: string | undefined;
  name?: string;
  height?: string;
  "building:levels"?: string;
  "building:levels:underground"?: string;
  building?: string;
  amenity?: string;
  landuse?: string;
  leisure?: string;
  natural?: string;
  highway?: string;
  waterway?: string;
  religion?: string;
  aeroway?: string;
}

/** Outer ring plus holes, in [lng, lat]. */
export interface LngLatRing {
  outer: Array<[number, number]>;
  holes: Array<Array<[number, number]>>;
}

export interface RawBuilding {
  id: string;
  osmType: "way" | "relation";
  osmId: number;
  tags: OsmTags;
  rings: LngLatRing;
}

export interface RawGround {
  id: string;
  tags: OsmTags;
  /** [lng, lat] points. */
  points: Array<[number, number]>;
  closed: boolean;
}

/** Raw (un-projected) dataset parsed straight from the Overpass response. */
export interface RawOsmData {
  buildings: RawBuilding[];
  roads: RawGround[];
  green: RawGround[];
  water: RawGround[];
}

/** Outer ring plus holes, in local [x, z] metres. */
export interface ProjectedRing {
  outer: Array<[number, number]>;
  holes: Array<Array<[number, number]>>;
}

export interface ProjectedBuilding {
  id: string;
  osmType: "way" | "relation";
  osmId: number;
  tags: OsmTags;
  rings: ProjectedRing;
}

export interface ProjectedGround {
  id: string;
  tags: OsmTags;
  /** [x, z] local points. */
  points: Array<[number, number]>;
  closed: boolean;
}

/** Fully projected dataset ready for geometry construction. */
export interface OsmDataSet {
  buildings: ProjectedBuilding[];
  roads: ProjectedGround[];
  green: ProjectedGround[];
  water: ProjectedGround[];
}
