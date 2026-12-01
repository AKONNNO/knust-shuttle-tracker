// 3D bus models rendered inside MapLibre GL JS via a custom Three.js layer.
//
// MapLibre has no native 3D model layer (unlike Mapbox), so we hook into its
// WebGL context with a `CustomLayerInterface` (`renderingMode: '3d'`) and draw
// real Three.js geometry. Each bus is a small shuttle built from primitives —
// body, roof, window band, bumpers, wheels — with a route-coloured accent
// stripe so it matches the 2D map's route colours.
//
// Positioning: each bus is placed at its Mercator coordinate (0..1 world
// square) and scaled by `meterInMercatorCoordinateUnits()` so it is true to
// scale (1 unit ≈ 1 metre). The model is built Y-up with its length along +X;
// a fixed Rx(90°) rotation stands it upright in Mercator space (Y→altitude),
// and a per-bus Ry() applies the driver's heading (clockwise from north).
//
// The layer lerps each bus toward its latest target position so movement looks
// smooth between data updates, and only requests a repaint while something is
// actually moving (keeps the map idle when buses are parked).

import * as THREE from "three";
import * as maplibregl from "maplibre-gl";
import type { BusLocation, LiveBusWithStops } from "@/lib/types";

const BODY_COLOR = "#F6EFDD";
const WINDOW_COLOR = "#9fdbff";
const WHEEL_COLOR = "#232527";
const HUB_COLOR = "#F2A33A";
const BUMPER_COLOR = "#3a3f45";
const OFFLINE_BODY = "#B9BDC2";

// Model dimensions (metres). Origin sits at ground level (wheels touch y=0),
// length runs along X (front = +X), width along Z, up along Y.
const BODY = { l: 7, h: 2.6, w: 2.3, y: 2.0 };
const WHEEL_R = 0.55;

interface BusEntry {
  group: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
  accentMat: THREE.MeshStandardMaterial;
  /** Current (lerped) position in Mercator world units. */
  current: THREE.Vector3;
  /** Target position in Mercator world units. */
  target: THREE.Vector3;
  /** Mercator scale (world units per metre) at the bus's latitude. */
  scale: number;
  /** Heading in degrees clockwise from north. */
  heading: number;
  offline: boolean;
  selected: boolean;
}

interface BusSnapshot {
  id: string;
  lng: number;
  lat: number;
  heading: number;
  color: string;
  offline: boolean;
  selected: boolean;
}

export interface Bus3DLayerHandle {
  layer: maplibregl.CustomLayerInterface;
  /** Push the latest bus data; the layer reconciles models on the next frame. */
  update: (snapshot: BusSnapshot[]) => void;
  /** Remove every model and free GPU resources. */
  dispose: () => void;
}

/** Build one shuttle model (Y-up, front +X) as a THREE.Group. */
function createBusModel(color: string): {
  group: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
  accentMat: THREE.MeshStandardMaterial;
} {
  const group = new THREE.Group();

  const bodyMat = new THREE.MeshStandardMaterial({ color: BODY_COLOR, roughness: 0.85, metalness: 0.05 });
  const accentMat = new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.1 });
  const windowMat = new THREE.MeshStandardMaterial({ color: WINDOW_COLOR, roughness: 0.35, metalness: 0.2 });
  const wheelMat = new THREE.MeshStandardMaterial({ color: WHEEL_COLOR, roughness: 0.9 });
  const hubMat = new THREE.MeshStandardMaterial({ color: HUB_COLOR, roughness: 0.6, metalness: 0.2 });
  const bumperMat = new THREE.MeshStandardMaterial({ color: BUMPER_COLOR, roughness: 0.8 });

  // Main body.
  const body = new THREE.Mesh(new THREE.BoxGeometry(BODY.l, BODY.h, BODY.w), bodyMat);
  body.position.y = BODY.y;
  group.add(body);

  // Roof.
  const roof = new THREE.Mesh(new THREE.BoxGeometry(BODY.l - 0.4, 0.18, BODY.w - 0.3), bodyMat);
  roof.position.y = BODY.y + BODY.h / 2 + 0.09;
  group.add(roof);

  // Continuous window band along both flanks + front/rear windscreens.
  const band = new THREE.Mesh(new THREE.BoxGeometry(BODY.l - 1.0, 0.95, BODY.w + 0.02), windowMat);
  band.position.y = BODY.y + 0.55;
  group.add(band);

  // Route-coloured accent stripe low on the flanks (the main colour cue).
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(BODY.l - 0.1, 0.4, BODY.w + 0.04), accentMat);
  stripe.position.y = BODY.y - 0.75;
  group.add(stripe);

  // Bumpers front + rear.
  for (const sx of [-1, 1]) {
    const bumper = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.6, BODY.w + 0.04), bumperMat);
    bumper.position.set(sx * (BODY.l / 2 + 0.05), BODY.y - 0.9, 0);
    group.add(bumper);
  }

  // Wheels (axle along Z).
  const wheelGeo = new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 0.4, 14);
  const hubGeo = new THREE.CylinderGeometry(WHEEL_R * 0.45, WHEEL_R * 0.45, 0.42, 12);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const wheel = new THREE.Mesh(wheelGeo, wheelMat);
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(sx * (BODY.l / 2 - 1.0), WHEEL_R, sz * (BODY.w / 2 - 0.15));
      group.add(wheel);
      const hub = new THREE.Mesh(hubGeo, hubMat);
      hub.rotation.x = Math.PI / 2;
      hub.position.copy(wheel.position);
      group.add(hub);
    }
  }

  return { group, bodyMat, accentMat };
}

export function createBus3DLayer(): Bus3DLayerHandle {
  const entries = new Map<string, BusEntry>();
  let snapshot: BusSnapshot[] = [];
  let map: maplibregl.Map | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  let scene: THREE.Scene | null = null;
  let camera: THREE.Camera | null = null;
  // Reused per-frame to avoid allocations in the render loop.
  const tmpMatrix = new THREE.Matrix4();
  const tmpRotY = new THREE.Matrix4();
  const tmpScale = new THREE.Vector3();
  const RX90 = new THREE.Matrix4().makeRotationX(Math.PI / 2);

  const layer: maplibregl.CustomLayerInterface = {
    id: "buses-3d",
    type: "custom",
    renderingMode: "3d",
    onAdd(m, gl) {
      map = m;
      scene = new THREE.Scene();
      camera = new THREE.Camera();
      renderer = new THREE.WebGLRenderer({
        canvas: m.getCanvas(),
        context: gl,
        antialias: true,
      });
      renderer.autoClear = false;

      scene.add(new THREE.AmbientLight(0xffffff, 0.75));
      const sun = new THREE.DirectionalLight(0xfff4e0, 1.1);
      sun.position.set(300, 460, 220);
      scene.add(sun);
    },
    render(_gl, options) {
      if (!renderer || !scene || !camera || !map) return;

      // Reconcile models with the latest snapshot.
      const seen = new Set<string>();
      for (const s of snapshot) {
        seen.add(s.id);
        const mc = maplibregl.MercatorCoordinate.fromLngLat([s.lng, s.lat], 0);
        const scale = mc.meterInMercatorCoordinateUnits();
        let e = entries.get(s.id);
        if (!e) {
          const built = createBusModel(s.color);
          built.group.matrixAutoUpdate = false;
          scene.add(built.group);
          e = {
            group: built.group,
            bodyMat: built.bodyMat,
            accentMat: built.accentMat,
            current: new THREE.Vector3(mc.x, mc.y, mc.z),
            target: new THREE.Vector3(mc.x, mc.y, mc.z),
            scale,
            heading: s.heading,
            offline: s.offline,
            selected: s.selected,
          };
          entries.set(s.id, e);
        } else {
          e.target.set(mc.x, mc.y, mc.z);
          e.scale = scale;
          e.heading = s.heading;
          e.offline = s.offline;
          e.selected = s.selected;
          e.accentMat.color.set(s.color);
          e.bodyMat.color.set(s.offline ? OFFLINE_BODY : BODY_COLOR);
        }
      }
      // Drop models for buses that vanished.
      for (const [id, e] of entries) {
        if (!seen.has(id)) {
          scene.remove(e.group);
          e.group.traverse((o) => {
            if (o instanceof THREE.Mesh) {
              o.geometry.dispose();
              const mats = Array.isArray(o.material) ? o.material : [o.material];
              mats.forEach((mm) => mm.dispose());
            }
          });
          entries.delete(id);
        }
      }

      // Lerp toward targets and build each model matrix.
            // l = T · S · Rx(90°) · Ry(heading - 90°)  (heading in degrees clockwise from north)
            let moving = false;
            for (const e of entries.values()) {
              if (e.current.distanceToSquared(e.target) > 1e-12) {
                e.current.lerp(e.target, 0.12);
                moving = true;
              } else {
                e.current.copy(e.target);
              }
              const s = e.scale * (e.selected ? 1.15 : 1);
              tmpScale.set(s, s, s);
              tmpMatrix
                .makeTranslation(e.current.x, e.current.y, e.current.z)
                .scale(tmpScale)
                .multiply(RX90)
                .multiply(tmpRotY.makeRotationY(((e.heading - 90) * Math.PI) / 180));
              e.group.matrix.copy(tmpMatrix);
              e.group.matrixWorldNeedsUpdate = true;
            }

      camera.projectionMatrix.fromArray(options.defaultProjectionData.mainMatrix as unknown as number[]);
      renderer.resetState();
      renderer.render(scene, camera);
      if (moving) map.triggerRepaint();
    },
    onRemove() {
      for (const e of entries.values()) {
        e.group.traverse((o) => {
          if (o instanceof THREE.Mesh) {
            o.geometry.dispose();
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            mats.forEach((mm) => mm.dispose());
          }
        });
      }
      entries.clear();
      renderer?.dispose();
      renderer = null;
      scene = null;
      camera = null;
      map = null;
    },
  };

  return {
    layer,
    update(next) {
      snapshot = next;
      map?.triggerRepaint();
    },
    dispose() {
      // onRemove handles GPU cleanup when the map removes the layer; this is a
      // safety net for callers that drop the handle without removing the layer.
      for (const e of entries.values()) {
        scene?.remove(e.group);
      }
      entries.clear();
      snapshot = [];
    },
  };
}