// Local metre projection for the 3D scene.
//
// We use a simple equirectangular projection around a fixed origin so that
// lon/lat from Overpass, route polylines and stop points all land in the same
// [x, z] metre space: x = east, z = -north. Distances stay accurate to well
// under a metre across a 1.5 km AOI, which is perfect for styling.

const EARTH_RADIUS_M = 6371000;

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
  const cosLat = Math.cos((proj.originLat * Math.PI) / 180);
  const dLon = ((lng - proj.originLng) * Math.PI) / 180;
  const dLat = ((lat - proj.originLat) * Math.PI) / 180;
  const x = EARTH_RADIUS_M * cosLat * dLon;
  const z = -EARTH_RADIUS_M * dLat;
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
