// The full 3D campus view: R3F <Canvas> with lights, fog, orbit controls, the
// building block city, flat ground and live transit, plus the HUD overlays
// (loading / error / attribution / building info panel).

import { useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { Box, LoaderCircle, RefreshCcw } from "lucide-react";
import { useOsmBuildings } from "@/hooks/useOsmBuildings";
import type { BuildingMeta } from "@/lib/osm/buildingsGeometry";
import type { BusLocation, LiveBusWithStops, Route, Stop } from "@/lib/types";
import { Buildings } from "./Buildings";
import { CampusGround } from "./CampusGround";
import { TransitLayer3D } from "./TransitLayer3D";
import { SceneAttribution } from "./SceneAttribution";
import { BuildingInfoPanel } from "./BuildingInfoPanel";
import { projectToWorld, SCENE_PALETTE } from "./tracker-3d";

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
  });
  return null;
}

export function Campus3DScene(props: Campus3DSceneProps) {
  const { data, isLoading, isError, refetch } = useOsmBuildings();
  const [hoveredBuilding, setHoveredBuilding] = useState<BuildingMeta | null>(null);
  const [selectedBuilding, setSelectedBuilding] = useState<BuildingMeta | null>(null);
  const palette = SCENE_PALETTE[props.mode];

  const desired: [number, number, number] = useMemo(() => {
    if (props.selectedBus) {
      const l = props.locations[props.selectedBus];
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
  }, [props.selectedBus, props.selectedStop, props.locations, props.stops]);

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
          locations={props.locations}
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

      {isLoading && (
        <div className="absolute inset-0 z-10 grid place-items-center bg-background/40 backdrop-blur-sm">
          <div className="glass flex items-center gap-2.5 rounded-2xl px-5 py-3 text-sm font-semibold">
            <LoaderCircle className="h-5 w-5 animate-spin text-primary" />
            Building campus model…
          </div>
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
