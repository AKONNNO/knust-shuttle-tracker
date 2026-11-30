// Live transit in the 3D scene: route polylines, clickable stop pins and live
// bus icons (billboard sprites, route-coloured halo, offline → gray). All
// positions use the same equirectangular projection as the buildings so transit
// aligns exactly with the blocks.

import { useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { Line } from "@react-three/drei";
import type { BusLocation, LiveBusWithStops, Route, Stop } from "@/lib/types";
import { lineToPoints } from "@/lib/geo";
import { projectToWorld, SCENE_PALETTE } from "./tracker-3d";

interface TransitLayer3DProps {
  routes: Route[];
  stops: Stop[];
  buses: LiveBusWithStops[];
  locations: Record<string, BusLocation>;
  offline: Record<string, boolean>;
  selectedRoute: string | null;
  selectedBus: string | null;
  selectedStop: string | null;
  colorFor: Record<string, string>;
  mode: "light" | "dark";
  onSelectBus: (id: string | null) => void;
  onSelectStop: (id: string | null) => void;
  onSelectRoute: (id: string | null) => void;
}

function BusMarker({
  location,
  offline: isOffline,
  color,
  selected,
  onSelect,
}: {
  location: BusLocation;
  offline: boolean;
  color: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const group = useRef<THREE.Group>(null);
  const target = useRef({ x: 0, y: 0, z: 0 });
  const [px, pz] = projectToWorld(location.lat, location.lng);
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
    <group ref={group} onClick={(e) => { e.stopPropagation(); onSelect(); }}>
      {/* school-bus icon: billboard sprite that always faces the camera */}
      <sprite position={[0, 8.6, 0]} scale={[17, 17, 1]}>
        <spriteMaterial
          map={getBusTexture()}
          color={isOffline ? "#9aa0a6" : "#ffffff"}
          transparent
          depthWrite={false}
        />
      </sprite>
      {/* white contrast ring so the bus pops against the ground */}
      <mesh position={[0, 0.03, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[3.6, 4.5, 32]} />
        <meshBasicMaterial color="#ffffff" transparent opacity={selected ? 0.95 : 0.7} side={THREE.DoubleSide} />
      </mesh>
      {!isOffline && (
        <mesh position={[0, 0.05, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[2.4, 3.2, 32]} />
          <meshBasicMaterial color={color} transparent opacity={selected ? 0.75 : 0.4} side={THREE.DoubleSide} />
        </mesh>
      )}
      {selected && (
        <mesh position={[0, 0.07, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[4.8, 5.4, 32]} />
          <meshBasicMaterial color="#ffffff" transparent opacity={0.9} side={THREE.DoubleSide} />
        </mesh>
      )}
    </group>
  );
}

export function TransitLayer3D({
  routes,
  stops,
  buses,
  locations,
  offline,
  selectedRoute,
  selectedBus,
  selectedStop,
  colorFor,
  mode,
  onSelectBus,
  onSelectStop,
  onSelectRoute,
}: TransitLayer3DProps) {
  const filteredRoutes = useMemo(
    () =>
      selectedRoute === null ? routes : routes.filter((r) => r.id === selectedRoute),
    [routes, selectedRoute]
  );

  const routeLines = useMemo(
    () =>
      filteredRoutes
        .filter((r) => r.geometry)
        .map((r) => ({
          id: r.id,
          points: lineToPoints(r.geometry).map((p) => {
            const [x, z] = projectToWorld(p.lat, p.lng);
            return [x, 0.6, z] as [number, number, number];
          }),
          color: colorFor[r.id] ?? "#E8A33D",
          isLoop: r.is_loop,
        })),
    [filteredRoutes, colorFor]
  );

  const stopPins = useMemo(
    () =>
      stops.map((s) => ({
        ...s,
        pos: projectToWorld(s.lat, s.lng),
        selected: s.id === selectedStop,
      })),
    [stops, selectedStop]
  );

  const accent = SCENE_PALETTE[mode].accent;

  return (
    <group>
      {routeLines.map((line) => (
        <Line
          key={line.id}
          points={line.points}
          color={line.color}
          lineWidth={4}
          transparent
          opacity={0.9}
          onClick={() => onSelectRoute(selectedRoute === line.id ? null : line.id)}
        />
      ))}

      {stopPins.map((s) => (
        <group
          key={s.id}
          position={[s.pos[0], 0.02, s.pos[1]]}
          onClick={(e) => { e.stopPropagation(); onSelectStop(selectedStop === s.id ? null : s.id); }}
        >
          <mesh position={[0, 0.4, 0]}>
            <cylinderGeometry args={[0.15, 0.15, 0.8, 6]} />
            <meshStandardMaterial color="#444" />
          </mesh>
          <mesh position={[0, 0.95, 0]}>
            <sphereGeometry args={[0.55, 16, 16]} />
            <meshStandardMaterial
              color={s.selected ? "#E8A33D" : accent}
              emissive={s.selected ? "#E8A33D" : accent}
              emissiveIntensity={s.selected ? 0.6 : 0.3}
            />
          </mesh>
          {s.selected && (
            <sprite position={[0, 2.2, 0]} scale={[3.4, 3.4, 1]}>
              <spriteMaterial map={getPinTexture(accent)} transparent depthWrite={false} />
            </sprite>
          )}
        </group>
      ))}

      {buses.map((b) => {
        const loc = locations[b.id];
        if (!loc) return null;
        return (
          <BusMarker
            key={b.id}
            location={loc}
            offline={offline[b.id] ?? false}
            color={colorFor[b.routes?.id ?? ""] ?? colorFor[Object.keys(colorFor)[0]] ?? "#E8A33D"}
            selected={selectedBus === b.id}
            onSelect={() => onSelectBus(selectedBus === b.id ? null : b.id)}
          />
        );
      })}
    </group>
  );
}

// Cache a tiny pin sprite texture to highlight the selected stop.
let pinTexture: THREE.Texture | null = null;
function getPinTexture(color: string): THREE.Texture {
  if (!pinTexture) {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, 64, 64);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(32, 60);
    ctx.lineTo(16, 26);
    ctx.quadraticCurveTo(16, 8, 32, 8);
    ctx.quadraticCurveTo(48, 8, 48, 26);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.92)";
    ctx.beginPath();
    ctx.arc(32, 24, 6, 0, Math.PI * 2);
    ctx.fill();
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    pinTexture = tex;
  }
  return pinTexture;
}

// Cached school-bus icon texture. Served same-origin via /api/bus-icon so the
// flaticon CDN's CORS policy can't block the WebGL texture upload.
let busTexture: THREE.Texture | null = null;
function getBusTexture(): THREE.Texture {
  if (!busTexture) {
    const tex = new THREE.TextureLoader().load("/api/bus-icon");
    tex.colorSpace = THREE.SRGBColorSpace;
    busTexture = tex;
  }
  return busTexture;
}
