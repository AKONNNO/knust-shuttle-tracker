// Night-only fireflies: a single THREE.Points cloud hovering around the tree
// canopies. Wandering and blinking happen entirely in the vertex shader (per
// point phase/speed attributes), so hundreds of fireflies cost one draw call
// and zero CPU work per frame.

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { mulberry32 } from "@/lib/osm/height";
import type { OsmDataSet } from "@/lib/osm/types";
import { scatterSpots } from "./Trees";

const FIREFLY_VERT = /* glsl */ `
attribute float aPhase;
attribute float aSpeed;
uniform float uTime;
varying float vBright;

void main() {
  vec3 p = position;
  p.x += sin(uTime * aSpeed + aPhase) * 2.2;
  p.y += sin(uTime * aSpeed * 0.7 + aPhase * 1.7) * 1.1;
  p.z += cos(uTime * aSpeed * 0.85 + aPhase * 2.3) * 2.2;

  // Long dark pauses with short warm flashes.
  float blink = sin(uTime * (1.2 + aSpeed) + aPhase * 5.0);
  vBright = 0.06 + 0.94 * smoothstep(0.25, 0.9, blink);

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = (10.0 + 8.0 * vBright) * (120.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
}
`;

const FIREFLY_FRAG = /* glsl */ `
varying float vBright;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float d = length(uv);
  float glow = smoothstep(0.5, 0.0, d);
  glow *= glow;
  float a = glow * vBright;
  if (a < 0.01) discard;
  vec3 col = mix(vec3(0.72, 1.0, 0.45), vec3(1.0, 0.95, 0.6), glow);
  gl_FragColor = vec4(col, a);
}
`;

const PER_TREE = 3;

export function Fireflies({ data }: { data: OsmDataSet }) {
  const geometry = useMemo(() => {
    const spots = scatterSpots(data);
    if (spots.length === 0) return null;
    const rng = mulberry32(0xf1e5);
    const count = spots.length * PER_TREE;
    const pos = new Float32Array(count * 3);
    const phase = new Float32Array(count);
    const speed = new Float32Array(count);
    let i = 0;
    for (const t of spots) {
      for (let k = 0; k < PER_TREE; k++) {
        const ang = rng() * Math.PI * 2;
        const rad = 1.5 + rng() * 4.5;
        pos[i * 3] = t.x + Math.cos(ang) * rad;
        pos[i * 3 + 1] = 1.2 + rng() * 5.5 * t.scale;
        pos[i * 3 + 2] = t.z + Math.sin(ang) * rad;
        phase[i] = rng() * Math.PI * 2;
        speed[i] = 0.35 + rng() * 0.75;
        i++;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aPhase", new THREE.BufferAttribute(phase, 1));
    g.setAttribute("aSpeed", new THREE.BufferAttribute(speed, 1));
    return g;
  }, [data]);

  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: FIREFLY_VERT,
        fragmentShader: FIREFLY_FRAG,
        uniforms: { uTime: { value: 0 } },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    []
  );

  useFrame((state) => {
    material.uniforms.uTime.value = state.clock.elapsedTime;
  });

  useEffect(
    () => () => {
      geometry?.dispose();
      material.dispose();
    },
    [geometry, material]
  );

  if (!geometry) return null;
  return <points geometry={geometry} material={material} />;
}
