// Night sky for the R3F campus scene: a twinkling star dome plus a glowing
// cratered moon, mounted only in dark mode. Stars live in one THREE.Points
// cloud whose twinkle runs entirely in the vertex shader, so the whole sky
// costs two draw calls and no per-frame CPU work.

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { mulberry32 } from "@/lib/osm/height";

const STAR_COUNT = 700;
const DOME_RADIUS = 2400;

const STAR_VERT = /* glsl */ `
attribute float aPhase;
attribute float aSize;
uniform float uTime;
varying float vTwinkle;

void main() {
  vTwinkle = 0.55 + 0.45 * sin(uTime * (0.6 + fract(aPhase) * 1.8) + aPhase * 7.0);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  // Constant pixel size: stars sit on a far dome, attenuation would shrink
  // them to nothing.
  gl_PointSize = aSize * (0.7 + 0.6 * vTwinkle);
  gl_Position = projectionMatrix * mv;
}
`;

const STAR_FRAG = /* glsl */ `
varying float vTwinkle;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float d = length(uv);
  float a = smoothstep(0.5, 0.0, d);
  a *= a * vTwinkle;
  if (a < 0.01) discard;
  vec3 col = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.98, 0.9), vTwinkle);
  gl_FragColor = vec4(col, a);
}
`;

/** Soft radial halo used for the moon glow sprite. */
function makeGlowTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, "rgba(255, 248, 214, 0.85)");
  g.addColorStop(0.35, "rgba(255, 248, 214, 0.28)");
  g.addColorStop(1, "rgba(255, 248, 214, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Pale moon disc with a few soft craters so it isn't a flat ball. */
function makeMoonTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#f5f0da";
  ctx.fillRect(0, 0, 256, 256);
  const rng = mulberry32(0xeda7);
  for (let i = 0; i < 14; i++) {
    const x = rng() * 256;
    const y = rng() * 256;
    const r = 6 + rng() * 22;
    ctx.fillStyle = `rgba(190, 186, 160, ${(0.18 + rng() * 0.22).toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function NightSky() {
  const starGeom = useMemo(() => {
    const rng = mulberry32(0x57a7);
    const pos = new Float32Array(STAR_COUNT * 3);
    const phase = new Float32Array(STAR_COUNT);
    const size = new Float32Array(STAR_COUNT);
    for (let i = 0; i < STAR_COUNT; i++) {
      // Uniform-ish directions on the upper hemisphere, kept above the
      // horizon so stars never sit under the ground plane.
      const theta = rng() * Math.PI * 2;
      const y = 0.12 + rng() * 0.88;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      pos[i * 3] = Math.cos(theta) * r * DOME_RADIUS;
      pos[i * 3 + 1] = y * DOME_RADIUS;
      pos[i * 3 + 2] = Math.sin(theta) * r * DOME_RADIUS;
      phase[i] = rng() * Math.PI * 2;
      size[i] = 1.5 + rng() * 2.5;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aPhase", new THREE.BufferAttribute(phase, 1));
    g.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
    return g;
  }, []);

  const starMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: STAR_VERT,
        fragmentShader: STAR_FRAG,
        uniforms: { uTime: { value: 0 } },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    []
  );

  const moonTex = useMemo(() => makeMoonTexture(), []);
  const glowTex = useMemo(() => makeGlowTexture(), []);

  useFrame((state) => {
    starMat.uniforms.uTime.value = state.clock.elapsedTime;
  });

  useEffect(
    () => () => {
      starGeom.dispose();
      starMat.dispose();
      moonTex.dispose();
      glowTex.dispose();
    },
    [starGeom, starMat, moonTex, glowTex]
  );

  return (
    <group>
      <points geometry={starGeom} material={starMat} frustumCulled={false} />
      <group position={[-1100, 1250, -1600]}>
        <mesh>
          <sphereGeometry args={[90, 32, 32]} />
          <meshBasicMaterial map={moonTex} fog={false} />
        </mesh>
        <sprite scale={[620, 620, 1]}>
          <spriteMaterial
            map={glowTex}
            transparent
            opacity={0.85}
            depthWrite={false}
            blending={THREE.AdditiveBlending}
            fog={false}
          />
        </sprite>
      </group>
    </group>
  );
}
