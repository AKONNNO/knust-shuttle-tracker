// Low-poly trees scattered across every grass / landuse polygon. Positions are
// deterministic (seeded per polygon) so the forest looks identical on every
// visit, and everything is drawn as two instanced meshes (trunks + canopies)
// so hundreds of trees cost only two draw calls.

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { mulberry32 } from "@/lib/osm/height";
import type { OsmDataSet } from "@/lib/osm/types";

interface TreesProps {
  data: OsmDataSet;
  mode: "light" | "dark";
}

export interface TreeSpot {
  x: number;
  z: number;
  scale: number;
  yaw: number;
  tint: number;
}

/** Standard ray-cast point-in-polygon test on a projected [x, z] ring. */
function pointInRing(px: number, pz: number, ring: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Shoelace area (m²) of a projected ring. */
function ringArea(ring: Array<[number, number]>): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(a / 2);
}

export function scatterSpots(data: OsmDataSet): TreeSpot[] {
  const spots: TreeSpot[] = [];
  data.green.forEach((g, gi) => {
    const ring = g.points;
    if (ring.length < 3) return;
    // ~1 tree per 350 m² of grass, clamped so tiny patches still get a few
    // trees and huge parks don't explode the instance count.
    const count = Math.min(48, Math.max(4, Math.round(ringArea(ring) / 350)));
    const rng = mulberry32(0x9e37 + gi * 7919);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, z] of ring) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    let placed = 0;
    for (let tries = 0; tries < count * 12 && placed < count; tries++) {
      const x = minX + rng() * (maxX - minX);
      const z = minZ + rng() * (maxZ - minZ);
      if (!pointInRing(x, z, ring)) continue;
      placed++;
      spots.push({
        x,
        z,
        scale: 0.75 + rng() * 0.7,
        yaw: rng() * Math.PI * 2,
        tint: rng(),
      });
    }
  });
  return spots;
}

export function Trees({ data, mode }: TreesProps) {
  const meshes = useMemo(() => {
    const spots = scatterSpots(data);
    if (spots.length === 0) return null;

    // Origins at the base so per-instance scaling grows trees upward.
    // Trees are built ~3× life-size so they read clearly at the default
    // camera distance instead of looking like shrubs.
    const trunkGeom = new THREE.CylinderGeometry(0.9, 1.3, 9, 6);
    trunkGeom.translate(0, 4.5, 0);
    const canopyGeom = new THREE.IcosahedronGeometry(7, 0);
    canopyGeom.translate(0, 15, 0);

    const trunkMat = new THREE.MeshStandardMaterial({
      color: mode === "dark" ? "#4a3524" : "#6b4a2f",
      roughness: 0.9,
      metalness: 0,
    });
    const canopyMat = new THREE.MeshStandardMaterial({
      roughness: 0.85,
      metalness: 0,
      flatShading: true,
    });

    const trunks = new THREE.InstancedMesh(trunkGeom, trunkMat, spots.length);
    const canopies = new THREE.InstancedMesh(canopyGeom, canopyMat, spots.length);

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const euler = new THREE.Euler();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const color = new THREE.Color();

    spots.forEach((t, i) => {
      euler.set(0, t.yaw, 0);
      q.setFromEuler(euler);
      pos.set(t.x, 0.02, t.z);
      scl.set(t.scale, t.scale * (0.9 + t.tint * 0.35), t.scale);
      m.compose(pos, q, scl);
      trunks.setMatrixAt(i, m);
      canopies.setMatrixAt(i, m);
      // Per-tree green variation so the canopy layer doesn't look flat.
      color.setHSL(
        0.33 + (t.tint - 0.5) * 0.07,
        mode === "dark" ? 0.42 : 0.55,
        mode === "dark" ? 0.2 + t.tint * 0.09 : 0.3 + t.tint * 0.13
      );
      canopies.setColorAt(i, color);
    });

    trunks.instanceMatrix.needsUpdate = true;
    canopies.instanceMatrix.needsUpdate = true;
    if (canopies.instanceColor) canopies.instanceColor.needsUpdate = true;
    return { trunks, canopies };
  }, [data, mode]);

  useEffect(() => {
    return () => {
      if (!meshes) return;
      meshes.trunks.geometry.dispose();
      meshes.canopies.geometry.dispose();
      (meshes.trunks.material as THREE.Material).dispose();
      (meshes.canopies.material as THREE.Material).dispose();
      meshes.trunks.dispose();
      meshes.canopies.dispose();
    };
  }, [meshes]);

  if (!meshes) return null;
  return (
    <>
      <primitive object={meshes.trunks} />
      <primitive object={meshes.canopies} />
    </>
  );
}
