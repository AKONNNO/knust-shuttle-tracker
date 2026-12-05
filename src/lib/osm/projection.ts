// Local metre projection for the 3D scene.
//
// We use a Web-Mercator projection around a fixed origin (the same frame the
// raster/vector tile basemaps use) so that lon/lat from Overpass, route
// polylines, stop points and tile imagery all land in one exact [x, z] metre
// space: x = east, z = -north. Scale stays within ~0.7% of true metres across
// the campus AOI, which is perfect for styling.

// Web-Mercator sphere radius.
const EARTH_RADIUS_M = 6378137;

/** Web-Mercator log-tan latitude used for tile-aligned projection. */
function mercY(latDeg: number): number {
  const rad = (latDeg * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

export interface Projector {
  originLat: number;
  originLng: number;
}

export function createProjector(originLat: number, originLng: number): Projector {
  return { originLat, originLng };
}

/** Project [lng, lat] → local [x, z] metres (x east, z = -north). */
export function projectLngLat(
  lng: number,
  lat: number,
  proj: Projector
): [number, number] {
  const dLon = ((lng - proj.originLng) * Math.PI) / 180;
  const x = EARTH_RADIUS_M * dLon;
  const z = -EARTH_RADIUS_M * (mercY(lat) - mercY(proj.originLat));
  return [x, z];
}

export function projectLngLatArray(
  pts: Array<[number, number]>,
  proj: Projector
): Array<[number, number]> {
  return pts.map(([lng, lat]) => projectLngLat(lng, lat, proj));
}

/**
 * Convert a compass heading (degrees clockwise from north) into a Three.js
 * yaw (rotation around +Y). The bus model faces -z (north); this mapping makes
 * heading 0 → -z, 90 → +x, etc.
 */
export function headingToYaw(headingDeg: number): number {
  return -(headingDeg * Math.PI) / 180;
}

/** Signed distance in metres of the AOI bbox (used for bounds/fog tuning). */
export function bboxWidthMeters(
  bbox: [number, number, number, number],
  proj: Projector
): number {
  const sw = projectLngLat(bbox[0], bbox[1], proj);
  const ne = projectLngLat(bbox[2], bbox[3], proj);
  return Math.max(ne[0] - sw[0], sw[1] - ne[1]);
}
