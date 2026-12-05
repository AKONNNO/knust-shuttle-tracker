// Flat ground layers for the 3D campus scene: a single large ground plane,
// merged flat polygon layers (green / water) and road ribbons built by
// offsetting each polyline. All are vertex-coloured so each layer is one mesh
// with one draw call.

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { ProjectedGround } from "./types";

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, ((n & 255) & 255) / 255];
}

/** Attach a flat colour to every vertex of a (non-indexed) geometry. */
function colorize(geom: THREE.BufferGeometry, color: [number, number, number]): THREE.BufferGeometry {
  const pos = geom.getAttribute("position");
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    colors[i * 3] = color[0];
    colors[i * 3 + 1] = color[1];
    colors[i * 3 + 2] = color[2];
  }
  geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geom;
}

/** A big flat quad stretched just beyond the AOI so edges blend. */
export function buildGroundPlane(
  center: [number, number],
  size: number,
  colorHex: string
): THREE.BufferGeometry {
  const half = size / 2;
  const color = hexToRgb(colorHex);
  const geom = new THREE.PlaneGeometry(size, size);
  // PlaneGeometry is created in the XY plane (a vertical wall); lay it flat
  // onto the XZ ground plane before moving it into place.
  geom.rotateX(-Math.PI / 2);
  geom.translate(center[0], 0, -center[1]);
  return colorize(geom, color);
}

/** Merge many closed polygon rings into one flat, vertex-coloured mesh. */
export function buildPolygonLayer(
  polygons: ProjectedGround[],
  colorHex: string,
  y: number
): THREE.BufferGeometry | null {
  const color = hexToRgb(colorHex);
  const geoms: THREE.BufferGeometry[] = [];
  for (const p of polygons) {
    if (p.points.length < 3) continue;
    const shape = new THREE.Shape();
    shape.moveTo(p.points[0][0], p.points[0][1]);
    for (let i = 1; i < p.points.length; i++) shape.lineTo(p.points[i][0], p.points[i][1]);
    const g = new THREE.ShapeGeometry(shape);
    g.rotateX(-Math.PI / 2);
    g.translate(0, y, 0);
    geoms.push(colorize(g, color));
  }
  if (!geoms.length) return null;
  return mergeGeometries(geoms, false) as THREE.BufferGeometry;
}

/**
 * Build a flat ribbon from world-space [x, z] points (already in scene coords).
 * Used for route-coloured overlays on roads.
 */
export function buildFlatRibbon(
  points: Array<[number, number]>,
  colorHex: string,
  y: number,
  width: number
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  const color = hexToRgb(colorHex);
  const half = width / 2;
  const left: Array<[number, number]> = [];
  const right: Array<[number, number]> = [];

  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    let dx = next[0] - prev[0];
    let dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) {
      left.push(left[left.length - 1] ?? points[i]);
      right.push(right[right.length - 1] ?? points[i]);
      continue;
    }
    dx /= len;
    dz /= len;
    const nx = -dz;
    const nz = dx;
    left.push([points[i][0] + nx * half, points[i][1] + nz * half]);
    right.push([points[i][0] - nx * half, points[i][1] - nz * half]);
  }

  const arr: number[] = [];
  for (let i = 0; i < left.length - 1; i++) {
    const [lx, lz] = left[i];
    const [rx, rz] = right[i];
    const [nx2, nz2] = left[i + 1];
    const [rx2, rz2] = right[i + 1];
    arr.push(lx, y, lz, nx2, y, nz2, rx, y, rz);
    arr.push(nx2, y, nz2, rx2, y, rz2, rx, y, rz);
  }
  if (!arr.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(arr), 3));
  return colorize(g, color);
}

/**
 * Build road ribbons by offsetting each polyline by half of the width and
 * stitching a triangle strip for every segment.
 */
export function buildRoadRibbon(
  roads: ProjectedGround[],
  colorHex: string,
  y: number,
  width: number
): THREE.BufferGeometry | null {
  const color = hexToRgb(colorHex);
  const half = width / 2;
  const geoms: THREE.BufferGeometry[] = [];

  for (const road of roads) {
    const pts = road.points;
    if (pts.length < 2) continue;
    const left: Array<[number, number]> = [];
    const right: Array<[number, number]> = [];

    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      let dx = next[0] - prev[0];
      let dz = next[1] - prev[1];
      const len = Math.hypot(dx, dz);
      if (len < 1e-6) {
        // Degenerate segment — reuse the previous offset.
        left.push(left[left.length - 1] ?? pts[i]);
        right.push(right[right.length - 1] ?? pts[i]);
        continue;
      }
      dx /= len;
      dz /= len;
      const nx = -dz;
      const nz = dx;
      left.push([pts[i][0] + nx * half, pts[i][1] + nz * half]);
      right.push([pts[i][0] - nx * half, pts[i][1] - nz * half]);
    }

    const arr: number[] = [];
    for (let i = 0; i < left.length - 1; i++) {
      const [lx, lz] = left[i];
      const [rx, rz] = right[i];
      const [nx2, nz2] = left[i + 1];
      const [rx2, rz2] = right[i + 1];
      // Negate Z to match the rotateX(-π/2) convention used by buildings
      // and the projectToWorld() transit projection. Swap winding so the
      // triangles face +Y (up) after the negation.
      arr.push(lx, y, -lz, nx2, y, -nz2, rx, y, -rz);
      arr.push(nx2, y, -nz2, rx2, y, -rz2, rx, y, -rz);
    }
    if (!arr.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(arr), 3));
    geoms.push(colorize(g, color));
  }

  if (!geoms.length) return null;
  return mergeGeometries(geoms, false) as THREE.BufferGeometry;
}
