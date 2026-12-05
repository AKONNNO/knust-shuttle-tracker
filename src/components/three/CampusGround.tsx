// Natural ground for the 3D campus: a grass base plane, grass landuse
// patches, animated flowing water and road ribbons — all built from the same
// projected OSM dataset. No extruded buildings: land reads as grass and water
// visibly flows.

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { CAMPUS_CENTER, CORE_CAMPUS_BBOX } from "@/lib/constants";
import { bboxWidthMeters, createProjector, projectLngLat } from "@/lib/osm/projection";
import { buildGroundPlane, buildPolygonLayer, buildRoadRibbon } from "@/lib/osm/groundGeometry";
import { mulberry32 } from "@/lib/osm/height";
import type { OsmDataSet } from "@/lib/osm/types";
import type { ScenePalette } from "./tracker-3d";

interface CampusGroundProps {
  data: OsmDataSet;
  palette: ScenePalette;
  mode: "light" | "dark";
}

/** Seamless wavy canvas texture, scrolled over time to read as flowing water. */
function makeWaterTexture(palette: ScenePalette): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = palette.water;
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = 3;
  const rows = 26;
  for (let i = 0; i < rows; i++) {
    ctx.beginPath();
    const y0 = (i / rows) * 256;
    // Phase steps in whole cycles across the tile so the pattern repeats
    // seamlessly when the texture wraps vertically.
    const phase = (i * Math.PI * 2 * 3) / rows;
    for (let x = 0; x <= 256; x += 8) {
      const y = y0 + Math.sin((x / 256) * Math.PI * 4 + phase) * 4;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Sparse bright glints on a transparent tile; scrolled and pulsed in dark
 * mode so the water surface sparkles instead of only flowing. */
function makeGlintTexture(seed: number): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, 256, 256);
  const rng = mulberry32(seed);
  for (let i = 0; i < 70; i++) {
    const x = rng() * 256;
    const y = rng() * 256;
    const r = (0.8 + rng() * 1.8) * 3;
    const a = 0.25 + rng() * 0.75;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(255,255,255,${a.toFixed(2)})`);
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function CampusGround({ data, palette, mode }: CampusGroundProps) {
  const layers = useMemo(() => {
    const proj = createProjector(CAMPUS_CENTER.lat, CAMPUS_CENTER.lng);
    // bbox is [minLon, minLat, maxLon, maxLat]
    const centerLng = (CORE_CAMPUS_BBOX[0] + CORE_CAMPUS_BBOX[2]) / 2;
    const centerLat = (CORE_CAMPUS_BBOX[1] + CORE_CAMPUS_BBOX[3]) / 2;
    const center = projectLngLat(centerLng, centerLat, proj);
    const width = bboxWidthMeters(CORE_CAMPUS_BBOX, proj);

    // The whole land plane reads as grass; landuse polygons share the tone.
    const plane = buildGroundPlane(center, width * 1.8, palette.green);
    const green = data.green.length
      ? buildPolygonLayer(data.green, palette.green, 0.01)
      : null;
    const water = data.water.length
      ? buildPolygonLayer(data.water, palette.water, 0.012)
      : null;
    const roads = data.roads.length
      ? buildRoadRibbon(data.roads, palette.road, 0.02, 7)
      : null;
    return { plane, green, water, roads };
  }, [data, palette]);

  useEffect(() => {
    return () => {
      layers.plane?.dispose();
      layers.green?.dispose();
      layers.water?.dispose();
      layers.roads?.dispose();
    };
  }, [layers]);

  const material = useMemo(
    () => new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    []
  );

  // Grass gets its own material patched with a wind-shimmer shader: bright
  // gust bands sweep across the lawn, driven by a shared time uniform.
  const windTime = useMemo(() => ({ value: 0 }), []);
  const grassMaterial = useMemo(() => {
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = windTime;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vWindPos;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWindPos = position;");
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          "#include <common>\nvarying vec3 vWindPos;\nuniform float uWindTime;"
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          {
            float gust = sin(vWindPos.x * 0.035 + uWindTime * 1.7)
                       * sin(vWindPos.z * 0.027 + uWindTime * 1.15);
            float band = smoothstep(0.45, 0.95, gust * 0.5 + 0.5);
            float ripple = sin(vWindPos.x * 0.22 + vWindPos.z * 0.18 + uWindTime * 3.2);
            float shimmer = band * (0.65 + 0.35 * ripple);
            diffuseColor.rgb *= 1.0 + shimmer * 0.16;
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.06, 1.14, 1.02), shimmer * 0.7);
          }`
        );
    };
    return mat;
  }, [windTime]);
  useEffect(() => {
    return () => {
      material.dispose();
      grassMaterial.dispose();
    };
  }, [material, grassMaterial]);

  const waterTex = useMemo(() => makeWaterTexture(palette), [palette]);
  useEffect(() => () => waterTex.dispose(), [waterTex]);

  // Dark mode only: two additive glint layers drifting in different directions
  // and pulsing out of phase, so night water sparkles instead of just flowing.
  const glints = useMemo(() => {
    if (mode !== "dark") return null;
    const texA = makeGlintTexture(0x51ab);
    const texB = makeGlintTexture(0x9c31);
    const make = (tex: THREE.Texture) =>
      new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
    return { texA, texB, matA: make(texA), matB: make(texB) };
  }, [mode]);
  useEffect(
    () => () => {
      if (!glints) return;
      glints.texA.dispose();
      glints.texB.dispose();
      glints.matA.dispose();
      glints.matB.dispose();
    },
    [glints]
  );

  // Scroll the wave texture so the water visibly flows across the surface.
  useFrame((state, dt) => {
    windTime.value = state.clock.elapsedTime;
    waterTex.offset.x += dt * 0.015;
    waterTex.offset.y += dt * 0.03;
    if (!glints) return;
    const t = state.clock.elapsedTime;
    glints.texA.offset.x += dt * 0.05;
    glints.texA.offset.y -= dt * 0.02;
    glints.texB.offset.x -= dt * 0.035;
    glints.texB.offset.y += dt * 0.045;
    glints.matA.opacity = 0.35 + 0.3 * (0.5 + 0.5 * Math.sin(t * 2.3));
    glints.matB.opacity = 0.3 + 0.3 * (0.5 + 0.5 * Math.sin(t * 1.7 + 1.9));
  });

  return (
    <>
      <mesh geometry={layers.plane} material={grassMaterial} />
      {layers.green && <mesh geometry={layers.green} material={grassMaterial} />}
      {layers.water && (
        <mesh geometry={layers.water} position={[0, 0.04, 0]}>
          <meshBasicMaterial map={waterTex} transparent opacity={0.95} />
        </mesh>
      )}
      {layers.water && glints && (
        <>
          <mesh geometry={layers.water} position={[0, 0.06, 0]} material={glints.matA} />
          <mesh geometry={layers.water} position={[0, 0.07, 0]} material={glints.matB} />
        </>
      )}
      {layers.roads && (
        <mesh geometry={layers.roads} position={[0, 0.1, 0]} material={material} />
      )}
    </>
  );
}