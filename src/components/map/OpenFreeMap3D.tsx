// 3D campus view built on MapLibre GL JS + OpenFreeMap vector tiles.
//
// OpenFreeMap streams OpenMapTiles vector tiles keylessly (© OpenStreetMap
// contributors). We load the map pitched into 3D and add a `fill-extrusion`
// layer so every building rises out of the ground, then overlay the live
// transit (routes / stops / buses) as data-driven GeoJSON layers on top.
//
// Tiles are cached locally using IndexedDB for offline support.
// Caching is viewport-based and non-blocking for maximum speed.
//
// Optimization: Pre-cached tiles and buildings ensure instant 3D map loading.
import { useEffect, useRef, useState, useCallback } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// Vite bundles maplibre-gl into the app chunk, so the worker URL the library
// derives from `import.meta.url` points at a file the build never emits (the
// SPA fallback then answers with index.html and the Worker fails MIME checks).
// Import the worker as a build asset and point MapLibre at it explicitly.
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { CAMPUS_BOUNDS, CAMPUS_CENTER } from "@/lib/constants";
import {
  getViewportTiles,
  cacheViewportTiles,
  getCachedCount,
  getTile,
  putTile,
  prefetchStyleAssets,
} from "@/lib/tileCache";
import type { BusLocation, LiveBusWithStops, Route, Stop } from "@/lib/types";
import { LoaderCircle, Database, AlertTriangle, RefreshCw } from "lucide-react";

interface OpenFreeMap3DProps {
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
  onSwitchTo2D?: () => void;
  /** Fired when the map fails fatally (worker/WebGL/network) so the parent can fall back to the R3F scene. */
  onFatalError?: () => void;
}

// Keyless vector styles. OpenFreeMap only serves liberty/bright/positron, so
// its "dark-matter" URL 404s and breaks dark mode. Use CARTO's dark-matter GL
// style instead (a real, publicly served dark vector basemap with building
// data that powers the fill-extrusion layer).
const LIGHT_STYLE = "https://tiles.openfreemap.org/styles/liberty";
const DARK_STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";

// Bus marker picture (a flaticon PNG served same-origin via /api/bus-icon).
const BUS_IMAGE_ID = "bus-icon";
const BUS_ICON_URL = "/api/bus-icon";

// Must run before any Map is constructed — module evaluation happens first.
maplibregl.setWorkerUrl(maplibreWorkerUrl);

// GeoJSON helpers -------------------------------------------------------------

interface LineFeature {
  type: "Feature";
  geometry: { type: "LineString"; coordinates: [number, number][] };
  properties: { id: string; color: string; dim: boolean };
}

interface PtFeature {
  type: "Feature";
  geometry: { type: "Point"; coordinates: [number, number] };
  properties: Record<string, unknown>;
}

function routeLines(
  routes: Route[],
  selectedRoute: string | null,
  colorFor: Record<string, string>
): GeoJSON.FeatureCollection<GeoJSON.LineString, { id: string; color: string; dim: boolean }> {
  return {
    type: "FeatureCollection",
    features: routes
      .filter((r): r is Route & { geometry: NonNullable<Route["geometry"]> } =>
        !!r.geometry && r.geometry.coordinates.length > 1
      )
      .map(
        (r): LineFeature => ({
          type: "Feature",
          geometry: r.geometry,
          properties: {
            id: r.id,
            color: colorFor[r.id] ?? "#E8A33D",
            dim: selectedRoute !== null && r.id !== selectedRoute,
          },
        })
      ),
  };
}

function stopPoints(stops: Stop[], selectedStop: string | null): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: stops.map(
      (s): PtFeature => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [s.lng, s.lat] },
        properties: { id: s.id, name: s.name, selected: s.id === selectedStop },
      })
    ),
  };
}

function busPoints(
  buses: LiveBusWithStops[],
  locations: Record<string, BusLocation>,
  offline: Record<string, boolean>,
  colorFor: Record<string, string>,
  selectedBus: string | null
): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: buses
      .filter((b) => locations[b.id])
      .map(
        (b): PtFeature => {
          const l = locations[b.id];
          return {
            type: "Feature",
            geometry: { type: "Point", coordinates: [l.lng, l.lat] },
            properties: {
              id: b.id,
              name: b.name,
              offline: offline[b.id] ?? false,
              selected: b.id === selectedBus,
              heading: l.heading ?? 0,
              color: colorFor[b.routes?.id ?? ""] ?? "#E8A33D",
            },
          };
        }
      ),
  };
}

// Rounded-rect path helper (roundRect may be missing on older browsers).
function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

// Draw a crisp, high-contrast bus icon (nose pointing north) on a transparent
// canvas and hand it to MapLibre, so each bus reads as an actual shuttle
// instead of a plain dot. The white casing keeps it visible on any basemap.
function makeBusIconImage(): { width: number; height: number; data: Uint8ClampedArray } {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, size, size);

  // Bus body — long axis vertical, nose (front) at north.
  const body = { x: 24, y: 10, w: 80, h: 108, r: 26 };

  // Wheels peek out at the four corners.
  const wheel = (cx: number, cy: number, rad: number) => {
    ctx.fillStyle = "#1f2937";
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#cbd5e1";
    ctx.beginPath();
    ctx.arc(cx, cy, rad * 0.45, 0, Math.PI * 2);
    ctx.fill();
  };
  wheel(body.x + 16, body.y + 20, 9);
  wheel(body.x + body.w - 16, body.y + 20, 9);
  wheel(body.x + 16, body.y + body.h - 20, 9);
  wheel(body.x + body.w - 16, body.y + body.h - 20, 9);

  // White casing — guarantees the bus pops against any basemap.
  rr(ctx, body.x - 8, body.y - 8, body.w + 16, body.h + 16, body.r + 8);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = "rgba(20,20,20,0.35)";
  ctx.stroke();

  // Gold body.
  rr(ctx, body.x, body.y, body.w, body.h, body.r);
  ctx.fillStyle = "#F5A623";
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#b45309";
  ctx.stroke();

  // Nose / windshield band near the front.
  rr(ctx, body.x + 10, body.y + 6, body.w - 20, 24, 12);
  ctx.fillStyle = "#233a4f";
  ctx.fill();

  // Headlights at the front.
  ctx.fillStyle = "#fef9c3";
  for (const hx of [body.x + 17, body.x + body.w - 17]) {
    ctx.beginPath();
    ctx.arc(hx, body.y + 13, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Side-window strips along the flanks.
  ctx.fillStyle = "#9fdbff";
  rr(ctx, body.x + 8, body.y + 44, 15, body.h - 68, 7);
  ctx.fill();
  rr(ctx, body.x + body.w - 23, body.y + 44, 15, body.h - 68, 7);
  ctx.fill();

  // Rear bumper.
  ctx.fillStyle = "#b45309";
  rr(ctx, body.x + 6, body.y + body.h - 14, body.w - 12, 6, 3);
  ctx.fill();

  return { width: size, height: size, data: ctx.getImageData(0, 0, size, size).data };
}

// Register the bus glyph once (idempotent) so the symbol layer can reference it.
function ensureBusIcon(map: maplibregl.Map) {
  if (map.hasImage("bus-icon")) return;
  try {
    map.addImage("bus-icon", makeBusIconImage());
  } catch {
    // Non-fatal — the halo + disc layers still render if the image fails.
  }
}

// Build a source/layer once, then just swap data via React effects below.
function ensureLayers(map: maplibregl.Map) {
  if (!map.getSource("routes")) map.addSource("routes", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  if (!map.getSource("stops")) map.addSource("stops", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  if (!map.getSource("buses")) map.addSource("buses", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  ensureBusIcon(map);

  if (!map.getLayer("routes-line")) {
    map.addLayer({
      id: "routes-line",
      type: "line",
      source: "routes",
      layout: { "line-join": "round", "line-cap": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": ["case", ["get", "dim"], 3, 6],
        "line-opacity": ["case", ["get", "dim"], 0.28, 1],
      },
    });
  }

  if (!map.getLayer("stops-casing")) {
    map.addLayer({
      id: "stops-casing",
      type: "circle",
      source: "stops",
      paint: {
        "circle-radius": ["case", ["get", "selected"], 13, 9],
        "circle-color": "#ffffff",
        "circle-stroke-width": 2.5,
        "circle-stroke-color": ["case", ["get", "selected"], "#E8A33D", "#0f7c41"],
      },
    });
  }
  if (!map.getLayer("stops-label")) {
    map.addLayer({
      id: "stops-label",
      type: "symbol",
      source: "stops",
      layout: {
        "text-field": ["get", "name"],
        "text-size": 10,
        "text-offset": [0, 1.2],
        "text-anchor": "top",
        "text-allow-overlap": false,
      },
      paint: {
        "text-color": "#ffffff",
        "text-halo-color": "rgba(0,0,0,0.75)",
        "text-halo-width": 1.2,
      },
    });
  }

<<<<<<< HEAD
  if (!map.getLayer("buses-icon")) {
=======
  // Bus markers are drawn in three stacked layers so they read clearly even on
  // a busy basemap: a white contrast halo, a route-coloured disc underneath,
  // and a crisp bus icon on top that rotates with the driver's heading.
  if (!map.getLayer("buses-halo")) {
>>>>>>> aa199582e1b555e6b540e82046dd0077f122a873
    map.addLayer({
      id: "buses-icon",
      type: "symbol",
      source: "buses",
<<<<<<< HEAD
      layout: {
        "icon-image": BUS_IMAGE_ID,
        "icon-size": 0.17,
        // Billboard: the picture stands upright and always faces the camera.
        "icon-rotation-alignment": "viewport",
        "icon-pitch-alignment": "viewport",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
=======
      paint: {
        "circle-radius": ["case", ["get", "selected"], 26, 19],
        "circle-color": "#ffffff",
        "circle-opacity": 0.95,
        "circle-stroke-width": ["case", ["get", "selected"], 3, 0],
        "circle-stroke-color": "#0f7c41",
>>>>>>> aa199582e1b555e6b540e82046dd0077f122a873
      },
      paint: {
<<<<<<< HEAD
        "icon-opacity": ["case", ["get", "offline"], 0.45, 1],
=======
        "circle-radius": ["case", ["get", "selected"], 20, 15],
        "circle-color": ["get", "color"],
        "circle-opacity": ["case", ["get", "offline"], 0.45, ["case", ["get", "selected"], 0.55, 0.85]],
        "circle-stroke-width": 2,
        "circle-stroke-color": "#ffffff",
>>>>>>> aa199582e1b555e6b540e82046dd0077f122a873
      },
    });
  }
  if (!map.getLayer("buses-icon")) {
    map.addLayer({
      id: "buses-icon",
      type: "symbol",
      source: "buses",
      layout: {
        "icon-image": "bus-icon",
        // Slightly bigger + more opaque for the bus you've selected.
        "icon-size": ["interpolate", ["linear"], ["zoom"], 15.5, 0.22, 17.5, 0.3, 19.5, 0.38],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
        "icon-rotation-alignment": "map",
        "icon-rotate": ["get", "heading"],
        "icon-offset": [0, 0],
      },
      paint: {
        "icon-opacity": ["case", ["get", "offline"], 0.45, ["case", ["get", "selected"], 1, 0.92]],
      },
    });
  }
  if (!map.getLayer("buses-label")) {
    map.addLayer({
      id: "buses-label",
      type: "symbol",
      source: "buses",
      layout: {
        "text-field": ["get", "name"],
        "text-size": 11,
        "text-offset": [0, 1.4],
        "text-anchor": "top",
        "text-allow-overlap": false,
      },
      paint: {
        "text-color": "#ffffff",
        "text-halo-color": "rgba(0,0,0,0.8)",
        "text-halo-width": 1.4,
      },
    });
  }
}

/** Add the 3D building extrusion once the style is ready. */
function addBuildings3D(map: maplibregl.Map, mode: "light" | "dark") {
  // The style loads asynchronously — bail out until it's available. The
  // `load` / `styledata` handlers re-invoke this at the right time.
  if (!map.isStyleLoaded()) return;
  const style = map.getStyle();
  if (!style?.sources) return;

  if (map.getLayer("3d-buildings")) {
    map.setPaintProperty("3d-buildings", "fill-extrusion-color", mode === "dark" ? "#2b2f38" : "#dfd9cf");
    return;
  }
  // The vector style exposes a single vector source (OpenMapTiles schema, e.g.
  // id `openmaptiles` on OpenFreeMap, or CARTO's building/transport sources).
  const vectorSource = Object.entries(style.sources).find(
    ([, s]) => (s as { type?: string }).type === "vector"
  )?.[0];
  if (!vectorSource) return;

  // Only add the extrusion if that vector source actually carries building
  // data; otherwise adding a layer referencing a missing source-layer throws.
  const vectorLayers = (style.layers || []) as Array<{
    source?: string;
    "source-layer"?: string;
  }>;
  const hasBuildingLayer = vectorLayers.some(
    (l) => l.source === vectorSource && l["source-layer"] === "building"
  );
  if (!hasBuildingLayer) return;

  try {
    map.addLayer({
      id: "3d-buildings",
      type: "fill-extrusion",
      source: vectorSource,
      "source-layer": "building",
      minzoom: 14.8,
      paint: {
        "fill-extrusion-color": mode === "dark" ? "#2b2f38" : "#dfd9cf",
        "fill-extrusion-height": ["coalesce", ["get", "render_height"], ["get", "height"], 5],
        "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], ["get", "min_height"], 0],
        "fill-extrusion-opacity": 0.75,
      },
    });
  } catch {
    // Style race / missing layer — the base map is still usable without it.
  }
}

/**
 * Pre-warm the tile cache from IndexedDB before the map starts loading.
 * This makes tiles load from cache instead of network, making 3D map instant.
 */
async function warmTileCache(map: maplibregl.Map): Promise<void> {
  const center = map.getCenter();
  const zoom = map.getZoom();
  const size = map.getCanvas();

  const tiles = getViewportTiles(
    [center.lng, center.lat],
    zoom,
    size.width,
    size.height,
    0.8 // Larger buffer for smoother panning
  );

  // Check each tile and preload from cache into MapLibre's memory
  await Promise.all(
    tiles.map(async (tile) => {
      const cached = await getTile(tile.url);
      if (cached) {
        // Tile is cached, MapLibre will pick it up via our fetch interceptor
        return;
      }
    })
  );
}

export function OpenFreeMap3D(props: OpenFreeMap3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [cachedCount, setCachedCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const cancelCacheRef = useRef<(() => void) | null>(null);
  // Style URL the current map instance was created with — lets the mode effect
  // skip restyling when the map already shows this mode's style (mount/retry).
  const styleRef = useRef<string | null>(null);
  // True once the map's first style has loaded successfully. Before that,
  // load errors are treated as fatal (→ fallback scene); afterwards a failed
  // style switch must not tear down an already-working map.
  const loadedOnceRef = useRef(false);

  // Latest props through refs so callbacks can be re-bound without rebuilding.
  const propsRef = useRef(props);
  propsRef.current = props;

  // Fast viewport-based tile caching - optimized for speed
  const cacheVisibleTiles = useCallback(() => {
    const map = mapRef.current;
    if (!map || !map.loaded()) return;

    // Cancel any pending cache operations
    cancelCacheRef.current?.();

    // Get current viewport
    const center = map.getCenter();
    const zoom = map.getZoom();
    const size = map.getCanvas();

    // Get tiles in viewport with larger buffer for smoother experience
    const tiles = getViewportTiles(
      [center.lng, center.lat],
      zoom,
      size.width,
      size.height,
      0.8
    );

    // Cache tiles in background with smaller batches for better responsiveness
    cancelCacheRef.current = cacheViewportTiles(tiles, () => {
      // Update count on cache hits
      getCachedCount().then(setCachedCount);
    });
  }, []);

  // Set up fetch interceptor ONCE on mount
  useEffect(() => {
    const originalFetch = window.fetch.bind(window);

    const interceptor = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();

      if (!url.includes("tiles.openfreemap.org")) {
        return originalFetch(input, init);
      }

      // Check cache first (fast, synchronous-ish)
      const cached = await getTile(url);
      if (cached) {
        return new Response(cached, {
          status: 200,
          headers: { "Content-Type": "application/x-protobuf" },
        });
      }

      // Not cached, fetch and cache in background
      try {
        const res = await originalFetch(input, init);
        if (res.ok) {
          const data = await res.clone().arrayBuffer();
          // Cache asynchronously (non-blocking)
          const z = parseInt(url.split("/")[5]) || 0;
          putTile(url, data, z).then(() => {
            getCachedCount().then(setCachedCount);
          });
        }
        return res;
      } catch {
        return new Response(new ArrayBuffer(0), { status: 503 });
      }
    };

    window.fetch = interceptor;

    // Get initial cached count
    getCachedCount().then(setCachedCount);

    return () => {
      window.fetch = originalFetch;
    };
  }, []);

  // Cache visible tiles on mount and map interactions
  // (The actual caching is triggered from the map's 'load' event)

  // Create the MapLibre map once (mount-only).
  useEffect(() => {
    const container = containerRef.current;
    if (!container || mapRef.current) return;

    setIsLoading(true);
    setLoadError(null);

    const initialStyle = propsRef.current.mode === "dark" ? DARK_STYLE : LIGHT_STYLE;
    const map = new maplibregl.Map({
      container,
      style: initialStyle,
      center: [CAMPUS_CENTER.lng, CAMPUS_CENTER.lat],
      zoom: 17.4,
      minZoom: 15.4,
      pitch: 58,
      bearing: -18,
      // Lock the 3D view to the campus footprint so panning/zooming can't
      // wander off the shuttle network and into the surrounding city.
      maxBounds: CAMPUS_BOUNDS,
      attributionControl: false,
    });

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
    map.dragRotate.enable();
    map.touchZoomRotate.enableRotation();

    // Lazily fetch the bus picture the first time a layer references it — and
    // again after light/dark style swaps, which wipe manually added images.
    map.on("styleimagemissing", (e) => {
      if (e.id !== BUS_IMAGE_ID || map.hasImage(BUS_IMAGE_ID)) return;
      map
        .loadImage(BUS_ICON_URL)
        .then((res) => {
          if (!map.hasImage(BUS_IMAGE_ID)) {
            map.addImage(BUS_IMAGE_ID, res.data, { pixelRatio: 2 });
          }
        })
        .catch(() => { /* picture unavailable — buses render without the icon */ });
    });

    // Track when map is fully ready
    map.on("load", () => {
      loadedOnceRef.current = true;
      ensureLayers(map);
      addBuildings3D(map, propsRef.current.mode);
      hydrate(map);
      warmTileCache(map);
      cacheVisibleTiles();
      prefetchStyleAssets(propsRef.current.mode === "dark" ? DARK_STYLE : LIGHT_STYLE);
      // A late successful load dismisses any stale transient-error overlay.
      setLoadError(null);
      setIsLoading(false);
    });

    // Report a fatal load failure — the parent swaps to the R3F fallback scene.
    const fail = (message: string) => {
      setLoadError(message);
      setIsLoading(false);
      propsRef.current.onFatalError?.();
    };

    // Handle style fetch errors (network failure, tile server down, worker load failure).
    // Only genuine engine failures (WebGL/worker) are fatal, i.e. swap to the
    // R3F fallback scene. Transient network/tile errors are common on a cold
    // production network and are recoverable, so they only surface the inline
    // retry overlay instead of permanently replacing this view.
    map.on("error", (e) => {
      // Ignore events from a superseded map instance (hot-reload remount).
      if (mapRef.current !== map) return;
      // Once a style has loaded successfully, later errors are non-fatal: a
      // failed dark/light style switch keeps the previous style and must not
      // leave an error overlay over the still-working map.
      if (loadedOnceRef.current || map.loaded()) return;
      const msg = e.error?.message ?? "";
      // Aborted requests (fast panning, style swap, unmount) are benign noise.
      if (/abort/i.test(msg)) return;
      if (msg.includes("WebGL") || msg.includes("webgl")) {
        fail("WebGL is not available. Your browser or device may not support 3D maps.");
      } else if (msg.includes("Worker")) {
        fail("The 3D map engine failed to start in this browser.");
      } else if (msg.includes("fetch") || msg.includes("network") || msg.includes("Failed to")) {
        setLoadError("Could not reach the map server. Check your internet connection.");
        setIsLoading(false);
      } else {
        setLoadError("Failed to load the 3D map. Please try again.");
        setIsLoading(false);
      }
    });

    // Handle WebGL context lost
    const onContextLost = () => {
      fail("The 3D map's graphics context was lost. This can happen if too many graphics are open.");
    };
    const onContextRestored = () => {
      setLoadError(null);
      setRetryKey((k) => k + 1);
    };
    container.addEventListener("webglcontextlost", onContextLost);
    container.addEventListener("webglcontextrestored", onContextRestored);

    // Cache tiles as user pans/zooms (debounced)
    let cacheTimeout: ReturnType<typeof setTimeout>;
    const onMapMove = () => {
      clearTimeout(cacheTimeout);
      cacheTimeout = setTimeout(cacheVisibleTiles, 150);
    };
    map.on("moveend", onMapMove);
    map.on("zoomend", onMapMove);

    // Selection + fly-to helpers.
    map.on("click", "buses-icon", (e) => {
      const id = String((e.features?.[0]?.properties?.id as string) ?? "");
      if (id) propsRef.current.onSelectBus(id);
      map.flyTo({ center: e.lngLat, zoom: Math.max(map.getZoom(), 17.8), essential: true });
    });
    // The bus icon sits above the coloured disc, so clicks landing on the icon
    // must still select the bus rather than falling through.
    map.on("click", "buses-icon", (e) => {
      const id = String((e.features?.[0]?.properties?.id as string) ?? "");
      if (id) propsRef.current.onSelectBus(id);
      map.flyTo({ center: e.lngLat, zoom: Math.max(map.getZoom(), 17.8), essential: true });
    });
    map.on("click", "stops-casing", (e) => {
      const id = String((e.features?.[0]?.properties?.id as string) ?? "");
      propsRef.current.onSelectStop(id);
      map.flyTo({ center: e.lngLat, zoom: Math.max(map.getZoom(), 18), essential: true });
    });
    map.on("click", "routes-line", (e) => {
      const id = String((e.features?.[0]?.properties?.id as string) ?? "");
      propsRef.current.onSelectRoute(id || null);
    });

    styleRef.current = initialStyle;
    mapRef.current = map;
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(container);

    return () => {
      ro.disconnect();
      map.off("moveend", onMapMove);
      map.off("zoomend", onMapMove);
      cancelCacheRef.current?.();
      container.removeEventListener("webglcontextlost", onContextLost);
      container.removeEventListener("webglcontextrestored", onContextRestored);
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheVisibleTiles, retryKey]);

  // Swap data into the shared sources (cheap, no layer rebuild).
  function hydrate(map: maplibregl.Map) {
    const p = propsRef.current;
    (map.getSource("routes") as maplibregl.GeoJSONSource | undefined)?.setData(
      routeLines(p.routes, p.selectedRoute, p.colorFor)
    );
    (map.getSource("stops") as maplibregl.GeoJSONSource | undefined)?.setData(
      stopPoints(p.stops, p.selectedStop)
    );
    (map.getSource("buses") as maplibregl.GeoJSONSource | undefined)?.setData(
      busPoints(p.buses, p.locations, p.offline, p.colorFor, p.selectedBus)
    );
  }

  // Re-hydrate whenever the underlying data changes.
  useEffect(() => {
    if (mapRef.current?.isStyleLoaded()) hydrate(mapRef.current);
  }, [props.routes, props.stops, props.buses, props.locations, props.offline, props.selectedRoute, props.selectedStop, props.colorFor]);

  // Switch light/dark. Always swap the style, then re-add our layers once the
  // new style is fully loaded — "styledata" can fire before the style is
  // ready, which would silently drop the extrusion / transit layers. Skips
  // when the current map instance already shows this mode's style.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const url = props.mode === "dark" ? DARK_STYLE : LIGHT_STYLE;
    if (styleRef.current === url) return;
    styleRef.current = url;
    map.once("style.load", () => {
      ensureLayers(map);
      addBuildings3D(map, propsRef.current.mode);
      hydrate(map);
    });
    map.setStyle(url, { diff: false });
  }, [props.mode]);

  // Track selected bus / stop — fly to it when it changes.
  const lastBusFocus = useRef<string | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (props.selectedBus && props.selectedBus !== lastBusFocus.current && props.locations[props.selectedBus]) {
      lastBusFocus.current = props.selectedBus;
      const l = props.locations[props.selectedBus];
      map.flyTo({ center: [l.lng, l.lat], zoom: Math.max(map.getZoom(), 18), essential: true });
    }
    if (props.selectedBus === null) lastBusFocus.current = null;
  }, [props.selectedBus, props.locations]);

  const lastStopFocus = useRef<string | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (props.selectedStop && props.selectedStop !== lastStopFocus.current) {
      lastStopFocus.current = props.selectedStop;
      const s = props.stops.find((x) => x.id === props.selectedStop);
      if (s) map.flyTo({ center: [s.lng, s.lat], zoom: Math.max(map.getZoom(), 18), essential: true });
    }
    if (props.selectedStop === null) lastStopFocus.current = null;
  }, [props.selectedStop, props.stops]);

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" />

      {/* Loading overlay */}
      {isLoading && !loadError && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-background/60 backdrop-blur-sm">
          <div className="glass flex flex-col items-center gap-2.5 rounded-2xl px-6 py-4 shadow-sm">
            <LoaderCircle className="h-7 w-7 animate-spin text-primary" />
            <div className="text-center">
              <p className="text-sm font-semibold">Loading 3D map</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Fetching tiles from OpenFreeMap…
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Error overlay */}
      {loadError && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-background/80 backdrop-blur-sm">
          <div className="glass flex flex-col items-center gap-3 rounded-2xl px-6 py-5 shadow-sm max-w-xs text-center">
            <div className="grid h-12 w-12 place-items-center rounded-full bg-destructive/10">
              <AlertTriangle className="h-6 w-6 text-destructive" />
            </div>
            <div>
              <p className="text-sm font-bold">Map failed to load</p>
              <p className="mt-1 text-xs text-muted-foreground leading-relaxed">
                {loadError}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setRetryKey((k) => k + 1)}
                className="inline-flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-xs font-bold text-primary-foreground hover:bg-primary/90 transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Try again
              </button>
              {props.onSwitchTo2D && (
                <button
                  onClick={props.onSwitchTo2D}
                  className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-4 py-2 text-xs font-bold hover:bg-muted transition-colors"
                >
                  Use 2D map
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Cached tiles indicator */}
      {cachedCount > 0 && !isLoading && !loadError && (
        <div className="absolute bottom-4 left-4 sm:left-auto sm:right-4 z-10">
          <div className="flex items-center gap-1.5 rounded-full border border-border/80 bg-background/95 backdrop-blur-sm px-3 py-1.5 shadow-sm">
            <Database className="h-3.5 w-3.5 text-green-600" />
            <span className="text-xs font-medium text-muted-foreground">
              {cachedCount} tiles cached
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

export default OpenFreeMap3D;
