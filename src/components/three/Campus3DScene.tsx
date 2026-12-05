// The full 3D campus view: R3F <Canvas> with lights, fog, orbit controls, the
// building block city, flat ground and live transit, plus the HUD overlays
// (loading / error / attribution / building info panel).

import { useMemo, useRef, useState, type CSSProperties } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { Box, RefreshCcw } from "lucide-react";
import { useOsmBuildings } from "@/hooks/useOsmBuildings";
import type { BuildingMeta } from "@/lib/osm/buildingsGeometry";
import type { BusLocation, LiveBusWithStops, Route, Stop } from "@/lib/types";
import { haversineMeters, lineToPoints, projectOnPolyline } from "@/lib/geo";
import { Buildings } from "./Buildings";
import { CampusGround } from "./CampusGround";
import { TransitLayer3D } from "./TransitLayer3D";
import { SceneAttribution } from "./SceneAttribution";
import { BuildingInfoPanel } from "./BuildingInfoPanel";
import { projectToWorld, SCENE_PALETTE } from "./tracker-3d";
import { CAMPUS_BOUNDS } from "@/lib/constants";

// The R3F fallback scene is an equirectangular projection of the campus, so we
// convert the same CAMPUS_BOUNDS box into world [x, z] to keep the orbit target
// (and therefore the user's view) locked to the campus footprint.
const CAMPUS_WORLD_BOUNDS = (() => {
  const [minLon, minLat] = [CAMPUS_BOUNDS[0][0], CAMPUS_BOUNDS[0][1]];
  const [maxLon, maxLat] = [CAMPUS_BOUNDS[1][0], CAMPUS_BOUNDS[1][1]];
  const [swX, swZ] = projectToWorld(minLat, minLon);
  const [neX, neZ] = projectToWorld(maxLat, maxLon);
  return {
    minX: Math.min(swX, neX),
    maxX: Math.max(swX, neX),
    minZ: Math.min(swZ, neZ),
    maxZ: Math.max(swZ, neZ),
  };
})();

function clampTargetWithin(b: typeof CAMPUS_WORLD_BOUNDS, target: { x: number; y: number; z: number }) {
  target.x = Math.min(b.maxX, Math.max(b.minX, target.x));
  target.z = Math.min(b.maxZ, Math.max(b.minZ, target.z));
}

// Driver-phone GPS drifts tens of metres — enough to drop the bus model inside
// a roadside building in the 3D scene. Snap each live fix onto its route's
// road-snapped polyline so buses always render on the road corridor. Fixes
// further than SNAP_MAX_M from their route (bad GPS, no geometry) stay raw.
const SNAP_MAX_M = 120;

function snapLocations(
  buses: LiveBusWithStops[],
  locations: Record<string, BusLocation>
): Record<string, BusLocation> {
  const out: Record<string, BusLocation> = {};
  for (const b of buses) {
    const loc = locations[b.id];
    if (!loc) continue;
    const line = lineToPoints(b.routes?.geometry ?? null);
    const prog = line.length >= 2 ? projectOnPolyline(loc, line) : null;
    out[b.id] =
      prog && haversineMeters(loc, prog.point) <= SNAP_MAX_M
        ? { ...loc, lat: prog.point.lat, lng: prog.point.lng }
        : loc;
  }
  return out;
}

interface Campus3DSceneProps {
  mode: "light" | "dark";
  routes: Route[];
  stops: Stop[];
  buses: LiveBusWithStops[];
  locations: Record<string, BusLocation>;
  offline: Record<string, boolean>;
  selectedRoute: string | null;
  selectedBus: string | null;
  selectedStop: string | null;
  colorFor: Record<string, string>;
  onSelectRoute: (id: string | null) => void;
  onSelectBus: (id: string | null) => void;
  onSelectStop: (id: string | null) => void;
}

/** Gently re-target the orbit controls toward the selected bus/stop. */
function CameraRig({ desired }: { desired: [number, number, number] }) {
  const controls = useThree((s) => s.controls) as unknown as
    | { target: { x: number; y: number; z: number } }
    | null;
  const desiredRef = useRef(desired);
  desiredRef.current = desired;

  useFrame(() => {
    const c = controls;
    if (!c?.target) return;
    const t = Math.min(0.045, 1);
    c.target.x += (desiredRef.current[0] - c.target.x) * t;
    c.target.y += (desiredRef.current[1] - c.target.y) * t;
    c.target.z += (desiredRef.current[2] - c.target.z) * t;
    // Keep the orbit point inside the campus footprint so users can't pan
    // away from the shuttle network and out onto endless empty ground.
    clampTargetWithin(CAMPUS_WORLD_BOUNDS, c.target);
  });
  return null;
}

export function Campus3DScene(props: Campus3DSceneProps) {
  const { data, isLoading, isError, refetch } = useOsmBuildings();
  const [hoveredBuilding, setHoveredBuilding] = useState<BuildingMeta | null>(null);
  const [selectedBuilding, setSelectedBuilding] = useState<BuildingMeta | null>(null);
  const palette = SCENE_PALETTE[props.mode];

  // Map-matched bus positions: raw GPS snapped onto route polylines.
  const snappedLocations = useMemo(
    () => snapLocations(props.buses, props.locations),
    [props.buses, props.locations]
  );

  const desired: [number, number, number] = useMemo(() => {
    if (props.selectedBus) {
      const l = snappedLocations[props.selectedBus];
      if (l) {
        const [x, z] = projectToWorld(l.lat, l.lng);
        return [x, 60, z];
      }
    }
    if (props.selectedStop) {
      const s = props.stops.find((x) => x.id === props.selectedStop);
      if (s) {
        const [x, z] = projectToWorld(s.lat, s.lng);
        return [x, 30, z];
      }
    }
    return [0, 40, 0];
  }, [props.selectedBus, props.selectedStop, snappedLocations, props.stops]);

  return (
    <div className="relative h-full w-full">
      <Canvas
        dpr={[1, 2]}
        gl={{ antialias: true }}
        camera={{ position: [470, 400, 360], fov: 46, near: 1, far: 6000 }}
        className="h-full w-full"
      >
        <color attach="background" args={[palette.background]} />
        <fog attach="fog" args={[palette.fog, 900, 2600]} />

        <ambientLight intensity={0.65} />
        <directionalLight
          position={[300, 460, 220]}
          intensity={1.1}
          color={props.mode === "dark" ? "#cfe8d8" : "#fff4e0"}
        />
        <directionalLight position={[-260, 120, -260]} intensity={0.35} />

        {data && (
          <>
            <CampusGround data={data} palette={palette} />
            <Buildings
              data={data}
              mode={props.mode}
              hoveredId={hoveredBuilding?.id ?? null}
              selectedId={selectedBuilding?.id ?? null}
              onHover={setHoveredBuilding}
              onSelect={setSelectedBuilding}
            />
          </>
        )}

        <TransitLayer3D
          routes={props.routes}
          stops={props.stops}
          buses={props.buses}
          locations={snappedLocations}
          offline={props.offline}
          selectedRoute={props.selectedRoute}
          selectedBus={props.selectedBus}
          selectedStop={props.selectedStop}
          colorFor={props.colorFor}
          mode={props.mode}
          onSelectBus={(id) => { setSelectedBuilding(null); props.onSelectBus(id); }}
          onSelectStop={(id) => { setSelectedBuilding(null); props.onSelectStop(id); }}
          onSelectRoute={props.onSelectRoute}
        />

        <OrbitControls
          makeDefault
          enableDamping
          dampingFactor={0.08}
          maxPolarAngle={Math.PI / 2 - 0.06}
          minDistance={120}
          maxDistance={2200}
          target={[0, 0, 0]}
        />
        <CameraRig desired={desired} />
      </Canvas>

      <SceneAttribution />
      <BuildingInfoPanel meta={selectedBuilding} onClose={() => setSelectedBuilding(null)} />

      {/* Loading skeleton: shimmering skyline + ground bar echoing the scene */}
      {isLoading && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-5 bg-background/70 backdrop-blur-sm">
          <div className="flex items-end gap-1.5 sm:gap-2" aria-hidden>
            {[44, 72, 52, 92, 60, 84, 48, 76, 40].map((h, i) => (
              <div
                key={i}
                className="shimmer w-4 rounded-t-lg bg-muted sm:w-5"
                style={
                  {
                    height: h,
                    "--shimmer-delay": `${(i % 4) * 0.4}s`,
                  } as CSSProperties
                }
              />
            ))}
          </div>
          <div className="shimmer h-1.5 w-52 rounded-full bg-muted" />
          <p className="text-xs font-semibold text-muted-foreground">
            Building campus model…
          </p>
        </div>
      )}

      {isError && !isLoading && (
        <div className="absolute bottom-4 left-4 z-10">
          <div className="glass flex items-center gap-2 rounded-xl px-3 py-2 text-xs">
            <Box className="h-4 w-4 text-muted-foreground" />
            <span className="text-muted-foreground">Using cached buildings</span>
            <button
              onClick={() => refetch()}
              className="ml-1 inline-flex items-center gap-1 rounded bg-primary/20 px-2 py-0.5 text-primary hover:bg-primary/30"
            >
              <RefreshCcw className="h-3 w-3" /> Retry
            </button>
          </div>
        </div>
      )}

      {data && data.buildings.length === 0 && !isLoading && !isError && (
        <div className="absolute inset-0 z-10 grid place-items-center bg-background/40">
          <div className="glass rounded-2xl px-5 py-3 text-sm font-semibold text-muted-foreground">
            No buildings in this area.
          </div>
        </div>
      )}
    </div>
  );
}
