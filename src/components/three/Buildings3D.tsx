// Renders the extruded building meshes in the R3F campus scene.
// Hovering a building shows its name as a floating billboard label.

import { useCallback, useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import { Billboard, Text } from "@react-three/drei";
import type { ThreeEvent } from "@react-three/fiber";
import { buildBuildingsGeometry, disposeBuildingGeometry } from "@/lib/osm/buildingsGeometry";
import type { OsmDataSet } from "@/lib/osm/types";

interface Buildings3DProps {
  data: OsmDataSet;
  mode: "light" | "dark";
}

// The campus reads as a miniature at the default camera distance, so every
// extrusion is stretched vertically to make the skyline clearly visible.
const HEIGHT_SCALE = 3;

export function Buildings3D({ data, mode }: Buildings3DProps) {
  const output = useMemo(() => buildBuildingsGeometry(data, mode), [data, mode]);
  const [hovered, setHovered] = useState<number | null>(null);

  useEffect(() => {
    return () => disposeBuildingGeometry(output);
  }, [output]);

  const handlePointerMove = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation();
      if (e.faceIndex == null) {
        setHovered(null);
        return;
      }
      const triIdx = Math.floor(e.faceIndex);
      if (triIdx < output.faceToBuilding.length) {
        const buildingIdx = output.faceToBuilding[triIdx];
        setHovered(buildingIdx);
        document.body.style.cursor = "pointer";
      } else {
        setHovered(null);
        document.body.style.cursor = "";
      }
    },
    [output]
  );

  const handlePointerOut = useCallback(() => {
    setHovered(null);
    document.body.style.cursor = "";
  }, []);

  if (!output.geometry.getAttribute("position")) return null;

  // Resolve the hovered building's label position
  let label: { position: [number, number, number]; name: string } | null = null;
  if (hovered !== null && hovered < output.buildings.length) {
    const b = output.buildings[hovered];
    const name = b.tags.name;
    if (name) {
      const ring = b.rings.outer;
      let cx = 0;
      let cz = 0;
      for (const [x, z] of ring) {
        cx += x;
        cz += z;
      }
      cx /= ring.length;
      cz /= ring.length;
      const meta = output.meta[b.id];
      const height = (meta?.height ?? 10) * HEIGHT_SCALE;
      label = { position: [cx, height + 6, -cz], name };
    }
  }

  return (
    <>
      <mesh
        geometry={output.geometry}
        scale={[1, HEIGHT_SCALE, 1]}
        onPointerMove={handlePointerMove}
        onPointerOut={handlePointerOut}
      >
        <meshStandardMaterial vertexColors side={THREE.DoubleSide} />
      </mesh>
      {label && (
        <Billboard position={label.position}>
          <Text
            fontSize={9}
            color={mode === "dark" ? "#e8e8e8" : "#1a2e1a"}
            outlineWidth={0.4}
            outlineColor={mode === "dark" ? "#000000" : "#ffffff"}
            anchorX="center"
            anchorY="bottom"
            maxWidth={60}
          >
            {label.name}
          </Text>
        </Billboard>
      )}
    </>
  );
}