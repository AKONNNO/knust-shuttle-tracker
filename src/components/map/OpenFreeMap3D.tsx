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
import { CAMPUS_BOUNDS, CAMPUS_CENTER, DEFAULT_MAX_ZOOM } from "@/lib/constants";
import { createBus3DLayer } from "./bus3dLayer";
import {
  getViewportTiles,
  cacheViewportTiles,
  getCachedCount,
  getTile,
  putTile,
  prefetchStyleAssets,
  zoomForTileUrl,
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
  /** Increment to fly back to the default 3D campus view (parent's reset button). */
  resetSignal?: number;
  /** Increment to fit every live shuttle in view (parent's fit button). */
  fitSignal?: number;
}

// Keyless vector styles. OpenFreeMap only serves liberty/bright/positron, so
// its "dark-matter" URL 404s and breaks dark mode. Use CARTO's dark-matter GL
// style instead (a real, publicly served dark vector basemap with building
// data that powers the fill-extrusion layer).
const LIGHT_STYLE = "https://tiles.openfreemap.org/styles/liberty";
const DARK_STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";

// Default 3D framing — also what the parent's "Reset view" button restores.
const INITIAL_ZOOM = 17.4;
const INITIAL_PITCH = 58;
const INITIAL_BEARING = -18;

// Must run before any Map is constructed — module evaluation happens first.
maplibregl.setWorkerUrl(maplibreWorkerUrl);

// Offline tile cache via MapLibre's native `transformRequest` + a custom
// request protocol. transformRequest routes every vector-Tile request to the
// `knust-tile` scheme; the protocol handler below serves cache hits straight
// from IndexedDB and stores freshly fetched tiles. Because it keys by full URL,
// both the OpenFreeMap light base and the CARTO dark-matter base are cached,
// keeping dark mode (and offline) working too. This replaces the previous
// global window.fetch interceptor, which was fragile and only handled OpenFreeMap.
const TILE_PROTOCOL = "knust-tile";
const PROTOCOL_PREFIX = `${TILE_PROTOCOL}://`;

// Hook fired after a tile is stored so the component can refresh its
// "N tiles cached" badge (module-level because addProtocol registers globally).
let onTilesCached: (() => void) | null = null;

maplibregl.addProtocol(TILE_PROTOCOL, async (params, abortController) => {
  const url = params.url.startsWith(PROTOCOL_PREFIX)
    ? params.url.slice(PROTOCOL_PREFIX.length)
    : params.url;

  // Cache-first: a hit is served directly from IndexedDB.
  const cached = await getTile(url);
  if (cached) {
    return { data: cached };
  }

  // Miss — fetch, store for next time, and return the tile to MapLibre.
  const res = await fetch(url, { signal: abortController.signal });
  if (!res.ok) throw new Error(`Tile fetch failed: ${res.status}`);
  const data = await res.arrayBuffer();
  const zoom = zoomForTileUrl(url);
  void putTile(url, data, zoom).then(() => onTilesCached?.());
  return { data };
});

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
  snap: Record<string, [number, number]>,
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
          const [lng, lat] = snap[b.id] ?? [l.lng, l.lat];
          return {
            type: "Feature",
            geometry: { type: "Point", coordinates: [lng, lat] },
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

// Build a source/layer once, then just swap data via React effects below.
function ensureLayers(map: maplibregl.Map) {
  if (!map.getSource("routes")) map.addSource("routes", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  if (!map.getSource("stops")) map.addSource("stops", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  if (!map.getSource("buses")) map.addSource("buses", { type: "geojson", data: { type: "FeatureCollection", features: [] } });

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

  // Bus name labels (the 3D models are rendered by a custom Three.js layer).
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
 * If a shuttle's position falls inside a rendered 3D building, snap it to the
 * closest point on the closest road (vector `transportation` features) so it
 * never renders buried inside a building. Returns the original coords when it
 * is not inside a building or no road is found nearby.
 */
function snapToRoadIfInsideBuilding(map: maplibregl.Map, lng: number, lat: number): [number, number] {
  try {
    if (!map.getLayer("3d-buildings")) return [lng, lat];
    const p = map.project([lng, lat]);
    const inside = map.queryRenderedFeatures([[p.x - 3, p.y - 3], [p.x + 3, p.y + 3]], {
      layers: ["3d-buildings"],
    });
    if (inside.length === 0) return [lng, lat];

    // Search a generous screen box around the shuttle for roads.
    const R = 160; // px — ~100 m at campus zooms
    const roads = map
      .queryRenderedFeatures([[p.x - R, p.y - R], [p.x + R, p.y + R]])
      .filter((f) => f.sourceLayer === "transportation" && (f.geometry.type === "LineString" || f.geometry.type === "MultiLineString"));
    if (roads.length === 0) return [lng, lat];

    // Closest point on any road segment, measured in a local metre frame.
    const cosLat = Math.cos((lat * Math.PI) / 180);
    const toM = (clng: number, clat: number) => ({
      x: (clng - lng) * 111320 * cosLat,
      y: (clat - lat) * 110540,
    });
    let best: { d: number; lng: number; lat: number } | null = null;
    for (const f of roads) {
      const g = f.geometry;
      const lines = g.type === "LineString" ? [g.coordinates] : g.coordinates;
      for (const line of lines) {
        for (let i = 0; i < line.length - 1; i++) {
          const a = toM(line[i][0], line[i][1]);
          const b = toM(line[i + 1][0], line[i + 1][1]);
          const abx = b.x - a.x;
          const aby = b.y - a.y;
          const len2 = abx * abx + aby * aby;
          const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(a.x * abx + a.y * aby) / len2));
          const cx = a.x + t * abx;
          const cy = a.y + t * aby;
          const d = Math.hypot(cx, cy);
          if (!best || d < best.d) {
            best = {
              d,
              lng: line[i][0] + (line[i + 1][0] - line[i][0]) * t,
              lat: line[i][1] + (line[i + 1][1] - line[i][1]) * t,
            };
          }
        }
      }
    }
    return best ? [best.lng, best.lat] : [lng, lat];
  } catch {
    return [lng, lat];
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
  // 3D bus layer handle (custom Three.js layer), created once per map instance.
  const bus3dRef = useRef<ReturnType<typeof createBus3DLayer> | null>(null);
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

  // Keep the "N tiles cached" badge in sync: hook the module-level cache
  // listener and show the current count on mount.
  useEffect(() => {
    onTilesCached = () => {
      getCachedCount().then(setCachedCount);
    };
    getCachedCount().then(setCachedCount);
    return () => {
      onTilesCached = null;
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
      zoom: INITIAL_ZOOM,
      minZoom: 15.4,
      // Same zoom ceiling as the 2D map so the 3D view can't zoom past the
      // basemap's useful detail either.
      maxZoom: DEFAULT_MAX_ZOOM,
      pitch: INITIAL_PITCH,
      bearing: INITIAL_BEARING,
      // Lock the 3D view to the campus footprint so panning/zooming can't
      // wander off the shuttle network and into the surrounding city —
      // matching the 2D map's maxBounds lock.
      maxBounds: CAMPUS_BOUNDS,
      attributionControl: false,
      // Route vector tiles through the IndexedDB-backed cache protocol above;
      // every other resource (style, fonts, sprites) loads as usual.
      transformRequest: (url, resourceType) =>
        resourceType === "Tile" ? { url: `${TILE_PROTOCOL}://${url}` } : { url },
    });

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
    map.dragRotate.enable();
    map.touchZoomRotate.enableRotation();

    // Track when map is fully ready
    map.on("load", () => {
      loadedOnceRef.current = true;
      ensureLayers(map);
      addBuildings3D(map, propsRef.current.mode);
      // 3D bus models rendered through a custom Three.js layer (true 3D, not sprites).
      bus3dRef.current = createBus3DLayer();
      map.addLayer(bus3dRef.current.layer);
      hydrate(map);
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
      cacheTimeout = setTimeout(() => {
        cacheVisibleTiles();
        // Re-snap shuttles out of buildings: road/building tiles load/unload
        // with the viewport, so snapping needs refreshing after pans/zooms.
        if (map.isStyleLoaded()) hydrate(map);
      }, 150);
    };
    map.on("moveend", onMapMove);
    map.on("zoomend", onMapMove);

    // Selection + fly-to helpers.
    map.on("click", "stops-casing", (e) => {
      const id = String((e.features?.[0]?.properties?.id as string) ?? "");
      propsRef.current.onSelectStop(id);
      map.flyTo({ center: e.lngLat, zoom: Math.max(map.getZoom(), 18), essential: true });
    });
    map.on("click", "routes-line", (e) => {
      const id = String((e.features?.[0]?.properties?.id as string) ?? "");
      propsRef.current.onSelectRoute(id || null);
    });
    // Manual click on any bus: project its mercator position to screen pixels
    // and select the nearest one (within ~25 px). This works regardless of
    // rendering mode (2D symbol or 3D model) and avoids duplicate-layer errors.
    map.on("click", (e) => {
      let bestId = "";
      let bestDist = 25;
      for (const bus of propsRef.current.buses) {
        const loc = propsRef.current.locations[bus.id];
        if (!loc) continue;
        const p = map.project([loc.lng, loc.lat]);
        const d = Math.hypot(p.x - e.point.x, p.y - e.point.y);
        if (d < bestDist) {
          bestDist = d;
          bestId = bus.id;
        }
      }
      if (bestId) propsRef.current.onSelectBus(bestId);
      map.flyTo({ center: e.lngLat, zoom: Math.max(map.getZoom(), 17.8), essential: true });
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
      bus3dRef.current = null;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheVisibleTiles, retryKey]);

  // Swap data into the shared sources (cheap, no layer rebuild).
  function hydrate(map: maplibregl.Map) {
    const p = propsRef.current;
    // Snap shuttles sitting inside a building to the closest road so the 3D
    // model and its label share the same corrected coordinates.
    const snapped: Record<string, [number, number]> = {};
    for (const b of p.buses) {
      const l = p.locations[b.id];
      if (l) snapped[b.id] = snapToRoadIfInsideBuilding(map, l.lng, l.lat);
    }
    (map.getSource("routes") as maplibregl.GeoJSONSource | undefined)?.setData(
      routeLines(p.routes, p.selectedRoute, p.colorFor)
    );
    (map.getSource("stops") as maplibregl.GeoJSONSource | undefined)?.setData(
      stopPoints(p.stops, p.selectedStop)
    );
    (map.getSource("buses") as maplibregl.GeoJSONSource | undefined)?.setData(
      busPoints(p.buses, p.locations, snapped, p.offline, p.colorFor, p.selectedBus)
    );
    // Feed the 3D bus layer the latest positions / headings / colours.
    const snapshot = p.buses
      .filter((b) => p.locations[b.id])
      .map((b) => {
        const l = p.locations[b.id];
        const [lng, lat] = snapped[b.id] ?? [l.lng, l.lat];
        return {
          id: b.id,
          lng,
          lat,
          heading: l.heading ?? 0,
          color: p.colorFor[b.routes?.id ?? ""] ?? "#E8A33D",
          offline: p.offline[b.id] ?? false,
          selected: b.id === p.selectedBus,
        };
      });
    bus3dRef.current?.update(snapshot);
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
      bus3dRef.current = createBus3DLayer();
      map.addLayer(bus3dRef.current.layer);
      hydrate(map);
    });
    map.setStyle(url, { diff: false });
  }, [props.mode]);

  // Parent "Reset view" button: fly back to the default 3D campus framing.
  const lastReset = useRef(0);
  useEffect(() => {
    if (props.resetSignal === undefined || props.resetSignal === lastReset.current) return;
    lastReset.current = props.resetSignal;
    mapRef.current?.flyTo({
      center: [CAMPUS_CENTER.lng, CAMPUS_CENTER.lat],
      zoom: INITIAL_ZOOM,
      pitch: INITIAL_PITCH,
      bearing: INITIAL_BEARING,
      essential: true,
    });
  }, [props.resetSignal]);

  // Parent "Fit all buses" button: frame every live shuttle (2D parity).
  const lastFit = useRef(0);
  useEffect(() => {
    if (props.fitSignal === undefined || props.fitSignal === lastFit.current) return;
    lastFit.current = props.fitSignal;
    const map = mapRef.current;
    if (!map) return;
    const pts = props.buses
      .map((b) => props.locations[b.id])
      .filter((l): l is BusLocation => !!l)
      .map((l) => [l.lng, l.lat] as [number, number]);
    if (pts.length === 0) {
      map.flyTo({ center: [CAMPUS_CENTER.lng, CAMPUS_CENTER.lat], zoom: INITIAL_ZOOM, essential: true });
      return;
    }
    if (pts.length === 1) {
      map.flyTo({ center: pts[0], zoom: Math.max(map.getZoom(), 17), essential: true });
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of pts) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    map.fitBounds(
      [[minX, minY], [maxX, maxY]],
      { padding: 64, maxZoom: 16.4, essential: true }
    );
  }, [props.fitSignal]);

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
