// Renders the extruded building meshes in the R3F campus scene.
// Hovering a building shows its name as a floating billboard label.
// Buildings feature procedural windows, mullions, floor separator lines,
// roof detail and dark-mode lit windows for a realistic appearance.

import { useCallback, useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import { Billboard, Text } from "@react-three/drei";
import type { ThreeEvent } from "@react-three/fiber";
import {
  buildBuildingsGeometry,
  disposeBuildingGeometry,
} from "@/lib/osm/buildingsGeometry";
import type { OsmDataSet } from "@/lib/osm/types";

interface Buildings3DProps {
  data: OsmDataSet;
  mode: "light" | "dark";
}

// The campus reads as a miniature at the default camera distance, so every
// extrusion is stretched vertically to make the skyline clearly visible.
const HEIGHT_SCALE = 3;

/* ------------------------------------------------------------------ */
/*  Procedural building material with windows                          */
/* ------------------------------------------------------------------ */

const VERT_HEADER = /* glsl */ `
varying vec3 vWPos;
varying vec3 vWNormal;
`;

const VERT_BODY = /* glsl */ `
vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vWNormal = normalize(mat3(modelMatrix) * objectNormal);
`;

const FRAG_HEADER = /* glsl */ `
varying vec3 vWPos;
varying vec3 vWNormal;
uniform float uDark;
uniform float uHeightScale;

float bhash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
`;

const FRAG_WINDOW = /* glsl */ `
#include <color_fragment>
{
  vec3 bN  = normalize(vWNormal);
  float sideFac = 1.0 - abs(bN.y);

  /* ---------- side faces: windows, frames, mullions, floor lines ---------- */
  if (sideFac > 0.5) {
    float horiz = abs(bN.x) > abs(bN.z) ? vWPos.z : vWPos.x;
    float vert  = vWPos.y;

    float floorH   = 3.2 * uHeightScale;
    float floorIdx = floor(vert / floorH);
    float localY   = mod(vert, floorH);

    /* window grid parameters (world-space units) */
    float winW    = 1.5;
    float winH    = 1.7 * uHeightScale;
    float sillH   = 0.85 * uHeightScale;
    float spacing = 2.8;
    float frameW  = 0.12;
    float edge    = 0.045;

    float colCenter = mod(horiz, spacing) - spacing * 0.5;

    /* outer window bounds */
    float inX = smoothstep(winW * 0.5 + edge, winW * 0.5 - edge, abs(colCenter));
    float inY = smoothstep(sillH - edge, sillH + edge, localY)
              * smoothstep(sillH + winH + edge, sillH + winH - edge, localY);
    float isWin = inX * inY;

    /* inner glass bounds (excludes frame) */
    float glX = smoothstep(winW * 0.5 - frameW + edge, winW * 0.5 - frameW - edge, abs(colCenter));
    float glY = smoothstep(sillH + frameW - edge, sillH + frameW + edge, localY)
              * smoothstep(sillH + winH - frameW + edge, sillH + winH - frameW - edge, localY);
    float isGlass = glX * glY;

    if (isWin > 0.01) {
      vec2 winId = vec2(floor(horiz / spacing), floorIdx);

      if (isGlass > 0.01) {
        /* mullion cross (divides glass into 4 panes) */
        float midH    = sillH + winH * 0.5;
        float vMull   = smoothstep(0.07, 0.025, abs(colCenter));
        float hMull   = smoothstep(0.07 * uHeightScale, 0.025 * uHeightScale, abs(localY - midH));
        float mullion = max(vMull, hMull);

        if (mullion > 0.01) {
          diffuseColor.rgb = uDark > 0.5 ? vec3(0.10, 0.10, 0.12)
                                         : vec3(0.30, 0.30, 0.33);
        } else if (uDark > 0.5) {
          /* night: some windows glow warm, others stay dark */
          float litR = bhash(winId * 1.7 + 3.1);
          if (litR > 0.42) {
            float warm = bhash(winId * 2.3 + 7.7);
            diffuseColor.rgb = mix(vec3(1.0, 0.82, 0.42),
                                   vec3(0.88, 0.92, 1.0),
                                   warm * 0.35);
          } else {
            diffuseColor.rgb = vec3(0.04, 0.06, 0.10);
          }
        } else {
          /* day: sky-reflection tint */
          float refl = 0.35 + 0.35 * bhash(winId * 1.3 + 5.2);
          diffuseColor.rgb = mix(vec3(0.40, 0.52, 0.68),
                                 vec3(0.62, 0.76, 0.92),
                                 refl);
        }
      } else {
        /* window frame */
        diffuseColor.rgb = uDark > 0.5 ? vec3(0.10, 0.10, 0.12)
                                       : vec3(0.30, 0.30, 0.33);
      }
    } else {
      /* plain wall between windows */
      float lineFade = smoothstep(0.0, 0.15 * uHeightScale, localY);
      diffuseColor.rgb *= 0.90 + 0.10 * lineFade;

      /* subtle facade noise so walls don't look perfectly flat */
      float nse = bhash(floor(vWPos.xz * 2.0) + floor(vert)) * 0.05 - 0.025;
      diffuseColor.rgb += nse;

      /* slight darkening near the ground (ambient-occlusion feel) */
      float baseFade = smoothstep(0.0, 1.5 * uHeightScale, vert);
      diffuseColor.rgb *= 0.85 + 0.15 * baseFade;
    }

  /* ---------- roof ---------- */
  } else if (bN.y > 0.5) {
    diffuseColor.rgb *= 0.78;
    float rn = bhash(floor(vWPos.xz * 1.5)) * 0.06 - 0.03;
    diffuseColor.rgb += rn;
  }
}
`;

function createBuildingMaterial(mode: "light" | "dark"): THREE.MeshStandardMaterial {
  const isDark = mode === "dark";
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: isDark ? 0.85 : 0.72,
    metalness: 0.05,
  });

  mat.customProgramCacheKey = () => `bldg-win-${mode}`;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDark = { value: isDark ? 1.0 : 0.0 };
    shader.uniforms.uHeightScale = { value: HEIGHT_SCALE };

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${VERT_HEADER}`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>\n${VERT_BODY}`);

    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${FRAG_HEADER}`)
      .replace("#include <color_fragment>", FRAG_WINDOW);
  };

  return mat;
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export function Buildings3D({ data, mode }: Buildings3DProps) {
  const output = useMemo(
    () => buildBuildingsGeometry(data, mode),
    [data, mode],
  );
  const material = useMemo(() => createBuildingMaterial(mode), [mode]);
  const [hovered, setHovered] = useState<number | null>(null);

  useEffect(() => {
    return () => {
      material.dispose();
      disposeBuildingGeometry(output);
    };
  }, [output, material]);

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
    [output],
  );

  const handlePointerOut = useCallback(() => {
    setHovered(null);
    document.body.style.cursor = "";
  }, []);

  if (!output.geometry.getAttribute("position")) return null;

  // Resolve the hovered building's label position
  let label: { position: [number, number, number]; name: string } | null =
    null;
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
        material={material}
        onPointerMove={handlePointerMove}
        onPointerOut={handlePointerOut}
      />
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