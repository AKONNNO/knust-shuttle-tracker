// The merged campus building mesh. Handles three-mesh-bvh raycasting for fast
// picking, hover highlight (overlay copy of the hovered building), and the
// staggered rise-up animation driven by a per-vertex `aDelay` attribute.

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import {
  acceleratedRaycast,
  computeBoundsTree,
  disposeBoundsTree,
} from "three-mesh-bvh";
import {
  buildBuildingsGeometry,
  disposeBuildingGeometry,
  type BuildingMeta,
} from "@/lib/osm/buildingsGeometry";
import type { OsmDataSet } from "@/lib/osm/types";
import { SCENE_PALETTE } from "./tracker-3d";

// three-mesh-bvh: install prototype-method-style extensions once (per its docs)
// so geometry.computeBoundsTree()/disposeBoundsTree() exist and meshes raycast
// against the BVH. These functions are designed to be called as methods, relying
// on `this`, so they must be installed on the prototype (not called directly).
THREE.BufferGeometry.prototype.computeBoundsTree =
  computeBoundsTree as unknown as typeof THREE.BufferGeometry.prototype.computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

interface BuildingsProps {
  data: OsmDataSet;
  mode: "light" | "dark";
  hoveredId: string | null;
  selectedId: string | null;
  onHover: (meta: BuildingMeta | null) => void;
  onSelect: (meta: BuildingMeta | null) => void;
}

/** Vertex rise: scale `transformed.y` by a per-building delayed ramp. */
const RISE_VERTEX = /* glsl */ `
#include <begin_vertex>
{
  float delay = aDelay * 1.4;
  float p = (uRise * 2.0 - delay) / 0.6;
  p = clamp(p, 0.0, 1.0);
  p = p * p * (3.0 - 2.0 * p);
  transformed.y *= max(p, 0.0001);
}
`;

export function Buildings({
  data,
  mode,
  hoveredId,
  selectedId,
  onHover,
  onSelect,
}: BuildingsProps) {
  const out = useMemo(() => buildBuildingsGeometry(data, mode), [data, mode]);
  const meshRef = useRef<THREE.Mesh>(null);
  const lastHoverRef = useRef<string | null>(null);
  const riseUniform = useRef({ value: 0 });
  const startedAt = useRef<number | null>(null);
  const gl = useThree((s) => s.gl.domElement);

  // Enable BVH-accelerated raycasting on the merged mesh.
  useEffect(() => {
    if (!out) return;
    out.geometry.computeBoundsTree();
  }, [out]);

  // Lifecycle: restart rise animation when geometry changes, dispose the
  // previous geometry (and its BVH) to free GPU memory.
  useEffect(() => {
    if (!out) return;
    startedAt.current = null;
    riseUniform.current.value = 0;
    return () => {
      out.geometry.disposeBoundsTree();
      disposeBuildingGeometry(out);
    };
  }, [out]);

  // Gentle staggered rise on (re)build.
  useFrame((state) => {
    const now = state.clock.elapsedTime;
    if (startedAt.current == null) startedAt.current = now;
    const t = Math.min((now - startedAt.current) / 1.8, 1);
    riseUniform.current.value = t;
  });

  const material = useMemo(() => {
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.02,
    });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uRise = riseUniform.current;
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          "#include <common>\nattribute float aDelay;\nuniform float uRise;"
        )
        .replace("#include <begin_vertex>", RISE_VERTEX);
    };
    return mat;
  }, []);

  const toMeta = (faceIndex: number | undefined): BuildingMeta | null => {
    if (!out || faceIndex == null) return null;
    const idx = out.faceToBuilding[faceIndex];
    if (idx == null) return null;
    const b = out.buildings[idx];
    return b ? out.meta[b.id] ?? null : null;
  };

  const handleMove = (faceIndex: number | undefined) => {
    if (!out) return;
    const meta = toMeta(faceIndex);
    const id = meta?.id ?? null;
    if (id !== lastHoverRef.current) {
      lastHoverRef.current = id;
      onHover(meta);
      gl.style.cursor = meta ? "pointer" : "";
    }
  };

  const handleOut = () => {
    if (lastHoverRef.current !== null) {
      lastHoverRef.current = null;
      onHover(null);
      gl.style.cursor = "";
    }
  };

  const handleClick = (faceIndex: number | undefined) => {
    const meta = toMeta(faceIndex);
    onSelect(meta);
  };

  const highlightId = hoveredId ?? selectedId;
  const highlightGeom = highlightId ? out?.standalone.get(highlightId) : undefined;

  if (!out) return null;

  return (
    <group>
      <mesh
        ref={meshRef}
        geometry={out.geometry}
        material={material}
        onClick={(e) => handleClick(e.faceIndex)}
        onPointerMove={(e) => handleMove(e.faceIndex)}
        onPointerOut={handleOut}
      />
      {highlightGeom && (
        <mesh geometry={highlightGeom}>
          <meshStandardMaterial
            vertexColors
            polygonOffset
            polygonOffsetFactor={-2}
            polygonOffsetUnits={-1}
            emissive={new THREE.Color(SCENE_PALETTE[mode].accent)}
            emissiveIntensity={0.55}
          />
        </mesh>
      )}
    </group>
  );
}
