// A true 3D shuttle/bus model built from Three.js primitives. Replaces the
// flat billboard sprite so the vehicle reads as an actual bus in the 3D scene.

import { useRef, useMemo } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { Billboard, Text } from "@react-three/drei";
import type { BusLocation } from "@/lib/types";
import { headingToYaw } from "@/lib/osm/projection";
import { projectToWorld } from "./tracker-3d";

interface Bus3DProps {
  location: BusLocation;
  name: string;
  color: string;
  selected: boolean;
  offline: boolean;
  onSelect: () => void;
}

const BODY_COLOR = "#F6EFDD";
const WINDOW_COLOR = "#9fdbff";
const BUMPER_COLOR = "#33363B";
const WHEEL_COLOR = "#1F2937";
const WHEEL_ACCENT = "#F5A623";

export function Bus3D({ location, name, color, selected, offline, onSelect }: Bus3DProps) {
  const group = useRef<THREE.Group>(null);
  const target = useRef({ x: 0, y: 0, z: 0 });

  const [px, pz] = useMemo(() => projectToWorld(location.lat, location.lng), [location.lat, location.lng]);
  target.current = { x: px, y: 0, z: pz };

  useFrame((_, dt) => {
    const g = group.current;
    if (!g) return;
    const t = Math.min(dt / 1.2, 1);
    g.position.x += (target.current.x - g.position.x) * t;
    g.position.y += (target.current.y - g.position.y) * t;
    g.position.z += (target.current.z - g.position.z) * t;
  });

  return (
    <group
      ref={group}
      onClick={(e) => { e.stopPropagation(); onSelect(); }}
      rotation={[0, headingToYaw(location.heading ?? 0), 0]}
    >
      {/* shadow (above the road ribbons so it stays visible) */}
      <mesh position={[0, 0.16, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[7, 32]} />
        <meshBasicMaterial color="#000000" transparent opacity={0.18} depthWrite={false} />
      </mesh>

      {/* main body */}
      <mesh position={[0, 2.1, 0]}>
        <boxGeometry args={[7, 2.6, 2.3]} />
        <meshStandardMaterial color={BODY_COLOR} roughness={0.85} metalness={0.05} />
      </mesh>

      {/* roof */}
      <mesh position={[0, 3.45, 0]}>
        <boxGeometry args={[6.6, 0.18, 2.0]} />
        <meshStandardMaterial color={BODY_COLOR} roughness={0.85} metalness={0.05} />
      </mesh>

      {/* front + rear bumpers */}
      <mesh position={[-3.55, 1.35, 0]}>
        <boxGeometry args={[0.35, 0.7, 2.34]} />
        <meshStandardMaterial color={BUMPER_COLOR} roughness={0.6} metalness={0.2} />
      </mesh>
      <mesh position={[3.55, 1.35, 0]}>
        <boxGeometry args={[0.35, 0.7, 2.34]} />
        <meshStandardMaterial color={BUMPER_COLOR} roughness={0.6} metalness={0.2} />
      </mesh>

      {/* windows: windshield + side strips */}
      <mesh position={[-2.6, 2.55, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[2.2, 1.1]} />
        <meshStandardMaterial color={WINDOW_COLOR} roughness={0.15} metalness={0.3} />
      </mesh>
      <mesh position={[2.6, 2.55, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[2.2, 1.1]} />
        <meshStandardMaterial color={WINDOW_COLOR} roughness={0.15} metalness={0.3} />
      </mesh>
      <mesh position={[0, 2.55, -1.16]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[4.6, 1.0]} />
        <meshStandardMaterial color={WINDOW_COLOR} roughness={0.15} metalness={0.3} />
      </mesh>
      <mesh position={[0, 2.55, 1.16]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[4.6, 1.0]} />
        <meshStandardMaterial color={WINDOW_COLOR} roughness={0.15} metalness={0.3} />
      </mesh>

      {/* route accent stripe */}
      <mesh position={[0, 1.72, 0]}>
        <boxGeometry args={[6.8, 0.12, 2.32]} />
        <meshStandardMaterial color={color} roughness={0.5} metalness={0.1} />
      </mesh>

      {/* wheels (centred so they touch the ground plane at y=0) */}
      {[[-2.5, 0.55, -1.05], [-2.5, 0.55, 1.05], [2.5, 0.55, -1.05], [2.5, 0.55, 1.05]].map(
        ([x, y, z], i) => (
          <group key={i} position={[x, y, z]} rotation={[0, Math.PI / 2, 0]}>
            <mesh rotation={[0, Math.PI / 2, 0]}>
              <cylinderGeometry args={[0.55, 0.55, 0.4, 20]} />
              <meshStandardMaterial color={WHEEL_COLOR} roughness={0.9} metalness={0.05} />
            </mesh>
            <mesh rotation={[0, Math.PI / 2, 0]}>
              <cylinderGeometry args={[0.22, 0.22, 0.42, 12]} />
              <meshStandardMaterial color={WHEEL_ACCENT} roughness={0.6} metalness={0.1} />
            </mesh>
          </group>
        )
      )}

      {/* selection ring */}
      {selected && (
        <mesh position={[0, 0.18, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[4.2, 4.8, 32]} />
          <meshBasicMaterial color="#ffffff" transparent opacity={0.9} side={THREE.DoubleSide} />
        </mesh>
      )}

      {/* offline tint */}
      {offline && (
        <mesh position={[0, 2.1, 0]}>
          <boxGeometry args={[7, 2.6, 2.3]} />
          <meshStandardMaterial color="#9AA0A6" roughness={0.85} metalness={0.05} />
        </mesh>
      )}

      {/* Bus name label */}
      <Billboard position={[0, 14, 0]}>
        <Text
          fontSize={9}
          color="#ffffff"
          outlineWidth={0.7}
          outlineColor="#000000"
          anchorX="center"
          anchorY="bottom"
          maxWidth={80}
        >
          {name}
        </Text>
      </Billboard>
    </group>
  );
}
