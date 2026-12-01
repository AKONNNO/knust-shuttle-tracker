// 3D bus models rendered inside MapLibre GL JS via a custom Three.js layer.
//
// MapLibre has no native 3D model layer (unlike Mapbox), so we hook into its
// WebGL context with a `CustomLayerInterface` (`renderingMode: '3d'`) and draw
// real Three.js geometry. Each bus is a small shuttle built from primitives —
// body, roof, window band, bumpers, wheels — with a route-coloured accent
// stripe so it matches the 2D map's route colours. The shared depth buffer is
// cleared before each draw so shuttles always render on top of buildings and
// terrain (they still occlude themselves correctly).
//
// PRECISION: Mercator coordinates are ~0.5 and a metre is ~2.5e-8 Mercator
// units. If we put that translation + scale into each model matrix, the shader
// computes `0.5 + tiny` in float32 and the models jitter/distort. Instead we
// bake the large translation into the *projection* matrix (computed in float64
// on the CPU) and keep every model matrix in small "metres relative to an
// anchor" units. This is the standard Mapbox/MapLibre Three.js pattern.
//
// The layer lerps each bus toward its latest target position so movement looks
// smooth between data updates, and only requests a repaint while something is
// actually moving (keeps the map idle when buses are parked).

import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import * as maplibregl from "maplibre-gl";

const BODY_COLOR = "#F6EFDD";
const GLASS_COLOR = "#223140";
const WHEEL_COLOR = "#1B1E22";
const HUB_COLOR = "#D7DBDF";
const BUMPER_COLOR = "#2A2E33";
const OFFLINE_BODY = "#B9BDC2";

// Model dimensions (metres). Origin sits at ground level (wheels touch y=0),
// length runs along X (front = +X), width along Z, up along Y.
const BODY = { l: 7.4, h: 2.5, w: 2.3, y: 1.6 };
const WHEEL_R = 0.5;

// Scale up just enough to stay legible at the campus's default zoom while
// keeping the shuttle narrow enough to fit inside a road lane.
const SIZE_BOOST = 1.2;
const SIZE_BOOST_SELECTED = 1.5;

interface BusEntry {
  group: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
  accentMat: THREE.MeshStandardMaterial;
  /** Current (lerped) position in Mercator world units. */
  current: THREE.Vector3;
  /** Target position in Mercator world units. */
  target: THREE.Vector3;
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
  /** Elevation in metres above ground — shuttles inside buildings sit on the roof. */
  altitude?: number;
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

  const bodyMat = new THREE.MeshStandardMaterial({ color: BODY_COLOR, roughness: 0.55, metalness: 0.0 });
  const accentMat = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.0 });
  const glassMat = new THREE.MeshStandardMaterial({ color: GLASS_COLOR, roughness: 0.2, metalness: 0.25 });
  const wheelMat = new THREE.MeshStandardMaterial({ color: WHEEL_COLOR, roughness: 0.95 });
  const hubMat = new THREE.MeshStandardMaterial({ color: HUB_COLOR, roughness: 0.35, metalness: 0.25 });
  const bumperMat = new THREE.MeshStandardMaterial({ color: BUMPER_COLOR, roughness: 0.7 });
  const headMat = new THREE.MeshStandardMaterial({ color: "#FFFBE8", emissive: "#FFDF80", emissiveIntensity: 0.9 });
  const tailMat = new THREE.MeshStandardMaterial({ color: "#5A1512", emissive: "#FF2D20", emissiveIntensity: 0.9 });

  // Main body — rounded corners so it reads as a shuttle, not a blocky box.
  const body = new THREE.Mesh(new RoundedBoxGeometry(BODY.l, BODY.h, BODY.w, 4, 0.3), bodyMat);
  body.position.y = BODY.y;
  group.add(body);

  // Dark tinted glass band: wraps the flanks plus the front/rear windscreens,
  // with slim body-coloured pillars left at each end. Dark glass (not light
  // blue) so the shell reads as solid, not transparent.
  const band = new THREE.Mesh(new RoundedBoxGeometry(BODY.l - 0.2, 1.0, BODY.w + 0.06, 4, 0.1), glassMat);
  band.position.y = BODY.y + 0.45;
  group.add(band);

  // Route-coloured accent stripe low on the flanks (the main colour cue).
  const stripe = new THREE.Mesh(new RoundedBoxGeometry(BODY.l - 0.6, 0.45, BODY.w + 0.06, 4, 0.08), accentMat);
  stripe.position.y = BODY.y - 0.7;
  group.add(stripe);

  // Roof AC/vent unit.
  const vent = new THREE.Mesh(new RoundedBoxGeometry(1.7, 0.24, 1.2, 3, 0.08), bumperMat);
  vent.position.set(-0.6, BODY.y + BODY.h / 2 + 0.12, 0);
  group.add(vent);

  // Bumpers front + rear.
  for (const sx of [-1, 1]) {
    const bumper = new THREE.Mesh(new RoundedBoxGeometry(0.35, 0.55, BODY.w, 3, 0.1), bumperMat);
    bumper.position.set(sx * (BODY.l / 2 + 0.02), BODY.y - 0.75, 0);
    group.add(bumper);
  }

  // Headlights (front) + tail lights (rear) — small emissive inserts.
  for (const sz of [-1, 1]) {
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.16, 0.3), headMat);
    head.position.set(BODY.l / 2 + 0.05, BODY.y - 0.15, sz * 0.72);
    group.add(head);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.16, 0.3), tailMat);
    tail.position.set(-BODY.l / 2 - 0.05, BODY.y - 0.15, sz * 0.72);
    group.add(tail);
  }

  // Wheels (axle along Z).
  const wheelGeo = new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 0.35, 16);
  const hubGeo = new THREE.CylinderGeometry(WHEEL_R * 0.45, WHEEL_R * 0.45, 0.37, 12);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const wheel = new THREE.Mesh(wheelGeo, wheelMat);
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(sx * 2.35, WHEEL_R, sz * (BODY.w / 2 - 0.07));
      group.add(wheel);
      const hub = new THREE.Mesh(hubGeo, hubMat);
      hub.rotation.x = Math.PI / 2;
      hub.position.copy(wheel.position);
      group.add(hub);
    }
  }

  // Never frustum-cull: the projection matrix is custom, so Three.js's default
  // culling would use the wrong frustum and make models flicker in/out.
  group.traverse((o) => {
    o.frustumCulled = false;
  });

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
      });
      renderer.autoClear = false;

      scene.add(new THREE.HemisphereLight(0xdfeaff, 0x8c8474, 0.9));
      const sun = new THREE.DirectionalLight(0xfff2df, 1.6);
      sun.position.set(0.35, 1, 0.45);
      scene.add(sun);
      const fill = new THREE.DirectionalLight(0xffffff, 0.35);
      fill.position.set(-0.5, 0.6, -0.6);
      scene.add(fill);
    },
    render(gl, options) {
      if (!renderer || !scene || !camera || !map) return;

      // Reconcile models with the latest snapshot.
      const seen = new Set<string>();
      for (const s of snapshot) {
        seen.add(s.id);
        // `altitude` (metres) lifts shuttles whose position falls inside a
        // building onto its roof so they never render buried inside it.
        const mc = maplibregl.MercatorCoordinate.fromLngLat([s.lng, s.lat], s.altitude ?? 0);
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
            heading: s.heading,
            offline: s.offline,
            selected: s.selected,
          };
          entries.set(s.id, e);
        } else {
          e.target.set(mc.x, mc.y, mc.z);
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

      // Anchor the projection at the map centre so the baked translation stays
      // near zero (best float32 precision) and scale metres → Mercator units.
      const center = map.getCenter();
      const anchor = maplibregl.MercatorCoordinate.fromLngLat([center.lng, center.lat], 0);
      const scale = anchor.meterInMercatorCoordinateUnits();

      const mainMatrix = options.defaultProjectionData?.mainMatrix ?? options.modelViewProjectionMatrix;
      const m = new THREE.Matrix4().fromArray(mainMatrix as unknown as number[]);
      const anchorMat = new THREE.Matrix4()
        .makeTranslation(anchor.x, anchor.y, anchor.z)
        .scale(new THREE.Vector3(scale, scale, scale));
      camera.projectionMatrix.copy(m).multiply(anchorMat);
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

      // Per-bus model matrix in metres relative to the anchor:
      //   T(offset) · Rx(90°) · Ry(heading - 90°) · S(sizeBoost)
      let moving = false;
      for (const e of entries.values()) {
        if (e.current.distanceToSquared(e.target) > 1e-16) {
          e.current.lerp(e.target, 0.15);
          moving = true;
        } else {
          e.current.copy(e.target);
        }
        const dx = (e.current.x - anchor.x) / scale;
        const dy = (e.current.y - anchor.y) / scale;
        const dz = (e.current.z - anchor.z) / scale;
        const boost = e.selected ? SIZE_BOOST_SELECTED : SIZE_BOOST;
        tmpMatrix
          .makeTranslation(dx, dy, dz)
          .multiply(RX90)
          .multiply(tmpRotY.makeRotationY(((e.heading - 90) * Math.PI) / 180))
          .scale(tmpScale.set(boost, boost, boost));
        e.group.matrix.copy(tmpMatrix);
        e.group.matrixWorldNeedsUpdate = true;
      }

      renderer.resetState();
      // Buses must stay visible even when they sit "inside" a 3D building:
      // the map's fill-extrusion layer writes to the shared depth buffer and
      // would otherwise occlude them. Discard that depth before drawing — the
      // models still depth-test against each other, so each shuttle's own
      // geometry remains correctly self-occluded.
      gl.disable(gl.SCISSOR_TEST);
      gl.depthMask(true);
      gl.clear(gl.DEPTH_BUFFER_BIT);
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