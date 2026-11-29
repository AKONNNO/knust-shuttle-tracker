// Flat ground for the 3D campus: a muted base plane, green/water polygons and
// road ribbons, all built from the same projected OSM dataset.

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { CAMPUS_CENTER, CORE_CAMPUS_BBOX } from "@/lib/constants";
import { bboxWidthMeters, createProjector, projectLngLat } from "@/lib/osm/projection";
import { buildGroundPlane, buildPolygonLayer, buildRoadRibbon } from "@/lib/osm/groundGeometry";
import type { OsmDataSet } from "@/lib/osm/types";
import type { ScenePalette } from "./tracker-3d";

interface CampusGroundProps {
  data: OsmDataSet;
  palette: ScenePalette;
}

export function CampusGround({ data, palette }: CampusGroundProps) {
  const layers = useMemo(() => {
    const proj = createProjector(CAMPUS_CENTER.lat, CAMPUS_CENTER.lng);
    // bbox is [minLon, minLat, maxLon, maxLat]
    const centerLng = (CORE_CAMPUS_BBOX[0] + CORE_CAMPUS_BBOX[2]) / 2;
    const centerLat = (CORE_CAMPUS_BBOX[1] + CORE_CAMPUS_BBOX[3]) / 2;
    const center = projectLngLat(centerLng, centerLat, proj);
    const width = bboxWidthMeters(CORE_CAMPUS_BBOX, proj);

    const plane = buildGroundPlane(center, width * 1.8, palette.ground);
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

  return (
    <>
      <mesh geometry={layers.plane} material={material} />
      {layers.green && <mesh geometry={layers.green} material={material} />}
      {layers.water && <mesh geometry={layers.water} material={material} />}
      {layers.roads && <mesh geometry={layers.roads} material={material} />}
    </>
  );
}
