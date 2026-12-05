// Renders the extruded building meshes in the R3F campus scene.

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { buildBuildingsGeometry, disposeBuildingGeometry } from "@/lib/osm/buildingsGeometry";
import type { OsmDataSet } from "@/lib/osm/types";

interface Buildings3DProps {
  data: OsmDataSet;
  mode: "light" | "dark";
}

export function Buildings3D({ data, mode }: Buildings3DProps) {
  const output = useMemo(() => buildBuildingsGeometry(data, mode), [data, mode]);

  useEffect(() => {
    return () => disposeBuildingGeometry(output);
  }, [output]);

  if (!output.geometry.getAttribute("position")) return null;

  return (
    <mesh geometry={output.geometry}>
      <meshStandardMaterial vertexColors side={THREE.DoubleSide} />
    </mesh>
  );
}