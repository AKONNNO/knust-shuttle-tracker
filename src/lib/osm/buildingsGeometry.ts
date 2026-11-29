// Builds the extruded, per-vertex-coloured building meshes from projected
// OSM footprints, then merges them into a single draw call.
//
// Picking on the merged mesh works via a `faceIndex → building` mapping: each
// building's geometry is built independently (non-indexed), so its triangle
// count is `position.count / 3`. We record a starting triangle per building
// before merging; after `mergeGeometries` the triangle order is preserved.

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { BuildingType } from "./buildingPalette";
import { buildingStyle, buildingTypeBucket } from "./buildingPalette";
import { mulberry32 } from "./height";
import { resolveBuildingHeight } from "./height";
import type { OsmDataSet, OsmTags, ProjectedBuilding } from "./types";

export interface BuildingMeta {
  index: number;
  id: string;
  osmType: "way" | "relation";
  osmId: number;
  tags: OsmTags;
  height: number;
  bucket: BuildingType;
  color: [number, number, number];
}

export interface BuildingGeometryOutput {
  /** Merged, non-indexed, vertex-coloured geometry for all buildings. */
  geometry: THREE.BufferGeometry;
  /** Triangle index → building index (index into `buildings` array). */
  faceToBuilding: Uint32Array;
  /** Per-building metadata keyed by footprint id. */
  meta: Record<string, BuildingMeta>;
  /** Buildings array in the same order used by `faceToBuilding`. */
  buildings: ProjectedBuilding[];
  /** Standalone (un-merged) geometry per building id for hover highlight. */
  standalone: Map<string, THREE.BufferGeometry>;
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Build one building's extruded + coloured standalone geometry. */
function buildBuildingGeometry(
  b: ProjectedBuilding,
  mode: "light" | "dark",
  riseDelay: number
): THREE.BufferGeometry | null {
  const outer = b.rings.outer;
  if (outer.length < 3) return null;

  const shape = new THREE.Shape();
  shape.moveTo(outer[0][0], outer[0][1]);
  for (let i = 1; i < outer.length; i++) shape.lineTo(outer[i][0], outer[i][1]);

  for (const hole of b.rings.holes) {
    if (hole.length < 3) continue;
    const path = new THREE.Path();
    path.moveTo(hole[0][0], hole[0][1]);
    for (let i = 1; i < hole.length; i++) path.lineTo(hole[i][0], hole[i][1]);
    shape.holes.push(path);
  }

  const seed = (Math.imul(b.osmId, 2654435761) >>> 0) ^ 0x9e3779b9;
  const height = resolveBuildingHeight(b.tags, b.osmId, mulberry32(seed)());
  const bucket = buildingTypeBucket(b.tags);
  const baseHex = buildingStyle(bucket, mode).color;
  const base = hexToRgb(baseHex);
  const side = base.map((c) => c * 0.78) as [number, number, number];

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: false,
    steps: 1,
  });
  // Shape lives in the XY plane extruded toward +Z; rotate so the extrusion
  // points +Y (up) and the footprint lands on the ground (XZ) plane.
  geom.rotateX(-Math.PI / 2);

  const pos = geom.getAttribute("position");
  const norm = geom.getAttribute("normal");
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const ny = norm.getY(i);
    const c = Math.abs(ny) < 0.5 ? side : base;
    colors[i * 3] = c[0];
    colors[i * 3 + 1] = c[1];
    colors[i * 3 + 2] = c[2];
  }
  geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  // Per-vertex stagger for the rise-up animation (uniform per building).
  const delay = new Float32Array(pos.count).fill(riseDelay);
  geom.setAttribute("aDelay", new THREE.BufferAttribute(delay, 1));

  return geom;
}

export function buildBuildingsGeometry(
  data: OsmDataSet,
  mode: "light" | "dark"
): BuildingGeometryOutput {
  const geoms: THREE.BufferGeometry[] = [];
  const standalone = new Map<string, THREE.BufferGeometry>();
  const meta: Record<string, BuildingMeta> = {};
  const buildings: ProjectedBuilding[] = [];

  let totalTris = 0;
  const faceToBuilding = new Uint32Array(0);

  const delayMax = Math.max(1, data.buildings.length - 1);
  for (let i = 0; i < data.buildings.length; i++) {
    const b = data.buildings[i];
    const g = buildBuildingGeometry(b, mode, i / delayMax);
    if (!g) continue;
    standalone.set(b.id, g);
    geoms.push(g);
    buildings.push(b);
    meta[b.id] = {
      index: i,
      id: b.id,
      osmType: b.osmType,
      osmId: b.osmId,
      tags: b.tags,
      height: resolveBuildingHeight(b.tags, b.osmId, 0), // nominal, for the panel
      bucket: buildingTypeBucket(b.tags),
      color: hexToRgb(buildingStyle(buildingTypeBucket(b.tags), mode).color),
    };
    totalTris += Math.floor(g.getAttribute("position").count / 3);
  }

  const merged = geoms.length ? (mergeGeometries(geoms, false) as THREE.BufferGeometry) : new THREE.BufferGeometry();
  // Section allocated once we know the final triangle budget.
  const faces = new Uint32Array(totalTris);
  let cursor = 0;
  buildings.forEach((b, idx) => {
    const g = standalone.get(b.id)!;
    const tris = Math.floor(g.getAttribute("position").count / 3);
    faces.fill(idx, cursor, cursor + tris);
    cursor += tris;
  });

  return { geometry: merged, faceToBuilding: faces, meta, buildings, standalone };
}

/** Release GPU memory for a built collection (used on unmount / rebuild). */
export function disposeBuildingGeometry(out: BuildingGeometryOutput) {
  out.geometry.dispose();
  for (const g of out.standalone.values()) g.dispose();
}
