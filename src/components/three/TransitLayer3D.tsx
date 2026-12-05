// Live transit in the 3D scene: route polylines, clickable stop pins and live
// bus models (true 3D geometry with route-coloured accents, offline → gray).
// All positions use the same equirectangular projection as the buildings so
// transit aligns exactly with the blocks.

import { useMemo } from "react";
import * as THREE from "three";
import { Billboard, Line, Text } from "@react-three/drei";
import type { BusLocation, LiveBusWithStops, Route, Stop } from "@/lib/types";
import { lineToPoints } from "@/lib/geo";
import { projectToWorld, SCENE_PALETTE } from "./tracker-3d";
import { Bus3D } from "./Bus3D";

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
          {/* Stop name label */}
          <Billboard position={[0, 2.6, 0]}>
            <Text
              fontSize={1.6}
              color={mode === "dark" ? "#e8e8e8" : "#1a2e1a"}
              outlineWidth={0.12}
              outlineColor={mode === "dark" ? "#000000" : "#ffffff"}
              anchorX="center"
              anchorY="bottom"
              maxWidth={20}
            >
              {s.name}
            </Text>
          </Billboard>
        </group>
      ))}

      {buses.map((b) => {
        const loc = locations[b.id];
        if (!loc) return null;
        return (
          <Bus3D
            key={b.id}
            location={loc}
            name={b.name}
            color={colorFor[b.routes?.id ?? ""] ?? colorFor[Object.keys(colorFor)[0]] ?? "#E8A33D"}
            selected={selectedBus === b.id}
            offline={offline[b.id] ?? false}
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