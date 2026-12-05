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
import type { OsmDataSet } from "@/lib/osm/types";
import type { ScenePalette } from "./tracker-3d";

interface CampusGroundProps {
  data: OsmDataSet;
  palette: ScenePalette;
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

export function CampusGround({ data, palette }: CampusGroundProps) {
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
    () => new THREE.MeshBasicMaterial({ vertexColors: true }),
    []
  );

  const waterTex = useMemo(() => makeWaterTexture(palette), [palette]);
  useEffect(() => () => waterTex.dispose(), [waterTex]);

  // Scroll the wave texture so the water visibly flows across the surface.
  useFrame((_, dt) => {
    waterTex.offset.x += dt * 0.015;
    waterTex.offset.y += dt * 0.03;
  });

  return (
    <>
      <mesh geometry={layers.plane} material={material} />
      {layers.green && <mesh geometry={layers.green} material={material} />}
      {layers.water && (
        <mesh geometry={layers.water} position={[0, 0.04, 0]}>
          <meshBasicMaterial map={waterTex} transparent opacity={0.95} />
        </mesh>
      )}
      {layers.roads && (
        <mesh geometry={layers.roads} position={[0, 0.1, 0]} material={material} />
      )}
    </>
  );
}