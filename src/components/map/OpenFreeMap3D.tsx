// 3D campus view built on MapLibre GL JS + OpenFreeMap vector tiles.
//
// OpenFreeMap streams OpenMapTiles vector tiles keylessly (© OpenStreetMap
// contributors). We load the map pitched into 3D and add a `fill-extrusion`
// layer so every building rises out of the ground, then overlay the live
// transit (routes / stops / buses) as data-driven GeoJSON layers on top.
//
// Tiles are cached locally using IndexedDB for offline support.
// Caching is viewport-based and non-blocking for maximum speed.
import { useEffect, useRef, useState, useCallback } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { CAMPUS_CENTER, DEFAULT_MIN_ZOOM } from "@/lib/constants";
import {
  getViewportTiles,
  cacheViewportTiles,
  getCachedCount,
  getTile,
  prefetchStyleAssets,
} from "@/lib/tileCache";
import type { BusLocation, LiveBusWithStops, Route, Stop } from "@/lib/types";
import { CheckCircle, Database } from "lucide-react";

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
}

// Keyless OpenFreeMap vector styles: liberty (light) / dark-matter (dark).
const LIGHT_STYLE = "https://tiles.openfreemap.org/styles/liberty";
const DARK_STYLE = "https://tiles.openfreemap.org/styles/dark-matter";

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
  colorFor: Record<string, string>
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
              color: colorFor[b.routes?.id ?? ""] ?? "#E8A33D",
            },
          };
        }
      ),
  };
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

  if (!map.getLayer("buses-halo")) {
    map.addLayer({
      id: "buses-halo",
      type: "circle",
      source: "buses",
      paint: {
        "circle-radius": 15,
        "circle-color": "#ffffff",
        "circle-opacity": 0.9,
      },
    });
  }
  if (!map.getLayer("buses-dot")) {
    map.addLayer({
      id: "buses-dot",
      type: "circle",
      source: "buses",
      paint: {
        "circle-radius": 12,
        "circle-color": ["get", "color"],
        "circle-opacity": ["case", ["get", "offline"], 0.5, 1],
        "circle-stroke-width": 2,
        "circle-stroke-color": "#ffffff",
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
  // OpenFreeMap vector style exposes a single vector source (id `openmaptiles`).
  const vectorSource = Object.entries(style.sources).find(
    ([, s]) => (s as { type?: string }).type === "vector"
  )?.[0];
  if (!vectorSource) return;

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
}

export function OpenFreeMap3D(props: OpenFreeMap3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [cachingStatus, setCachingStatus] = useState<"idle" | "caching" | "done" | "error">("idle");
  const [cacheProgress, setCacheProgress] = useState({ loaded: 0, total: 0 });
  const [cachedCount, setCachedCount] = useState(0);
  const [cleanupCaching, setCleanupCaching] = useState<(() => void) | null>(null);

  // Latest props through refs so callbacks can be re-bound without rebuilding.
  const propsRef = useRef(props);
  propsRef.current = props;

  // Initialize tile caching on mount
  useEffect(() => {
    let mounted = true;

    const initCaching = async () => {
      // Check if we already have cached tiles
      const alreadyCached = await hasCachedTiles();
      const count = await getCachedTileCount();
      if (mounted) {
        setCachedCount(count);
        if (count > 0) {
          setCachingStatus("done");
        }
      }

      if (!mounted) return;

      // Set up fetch interceptors for caching
      const cleanupTiles = setupTileCaching();
      const cleanupStyles = setupStyleCaching();

      if (mounted) {
        setCleanupCaching(() => {
          cleanupTiles();
          cleanupStyles();
        });
      }

      // If not already cached, start pre-caching in background
      if (!alreadyCached || count < 50) {
        if (mounted) setCachingStatus("caching");

        const cacheProgressCallback: CacheProgress = {
          onProgress: (loaded, total) => {
            if (mounted) setCacheProgress({ loaded, total });
          },
          onComplete: () => {
            if (mounted) {
              setCachingStatus("done");
              setCachedCount(loaded);
            }
          },
          onError: () => {
            if (mounted) setCachingStatus("error");
          },
        };

        // Start caching in background (don't await)
        precacheCampusTiles(cacheProgressCallback).then(({ cached }) => {
          if (mounted) setCachedCount(cached);
        });
      }
    };

    initCaching();

    return () => {
      mounted = false;
      cleanupCaching?.();
    };
  }, []);

  // Create the MapLibre map once (mount-only).
  useEffect(() => {
    const container = containerRef.current;
    if (!container || mapRef.current) return;

    const map = new maplibregl.Map({
      container,
      style: propsRef.current.mode === "dark" ? DARK_STYLE : LIGHT_STYLE,
      center: [CAMPUS_CENTER.lng, CAMPUS_CENTER.lat],
      zoom: 17.4,
      minZoom: DEFAULT_MIN_ZOOM,
      pitch: 58,
      bearing: -18,
      maxBounds: [
        [CAMPUS_CENTER.lng - 0.05, CAMPUS_CENTER.lat - 0.05],
        [CAMPUS_CENTER.lng + 0.05, CAMPUS_CENTER.lat + 0.05],
      ],
      attributionControl: {
        compact: true,
        customAttribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://openfreemap.org">OpenFreeMap</a>',
      },
    });

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
    map.dragRotate.enable();
    map.touchZoomRotate.enableRotation();

    // Add transit layers immediately (they only hold empty sources until data
    // arrives), then the extrusion once the vector style loads.
    map.on("load", () => {
      ensureLayers(map);
      addBuildings3D(map, propsRef.current.mode);
      hydrate(map);
    });

    // Selection + fly-to helpers.
    map.on("click", "buses-dot", (e) => {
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

    mapRef.current = map;
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(container);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      busPoints(p.buses, p.locations, p.offline, p.colorFor)
    );
  }

  // Re-hydrate whenever the underlying data changes.
  useEffect(() => {
    if (mapRef.current?.isStyleLoaded()) hydrate(mapRef.current);
  }, [props.routes, props.stops, props.buses, props.locations, props.offline, props.selectedRoute, props.selectedStop, props.colorFor]);

  // Switch light/dark, re-adding the extrusion if the style needs reloading.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const url = props.mode === "dark" ? DARK_STYLE : LIGHT_STYLE;
    if (map.getStyle()?.sprite && map.getStyle()?.name) {
      map.setStyle(url);
      map.once("styledata", () => {
        ensureLayers(map);
        addBuildings3D(map, props.mode);
        hydrate(map);
      });
    }
    addBuildings3D(map, props.mode);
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

      {/* Caching status indicator */}
      {cachingStatus === "caching" && (
        <div className="absolute bottom-4 left-4 right-4 sm:left-auto sm:right-4 sm:w-72 z-10">
          <div className="rounded-xl border border-border/80 bg-background/95 backdrop-blur-sm p-4 shadow-lg">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-primary/10 border border-primary/20 grid place-items-center">
                <Download className="h-5 w-5 text-primary animate-bounce" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold">Caching map tiles</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {cacheProgress.loaded} / {cacheProgress.total} tiles
                </p>
              </div>
            </div>
            <div className="mt-3 h-1.5 rounded-full bg-muted overflow-hidden">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300"
                style={{
                  width: `${cacheProgress.total > 0 ? (cacheProgress.loaded / cacheProgress.total) * 100 : 0}%`,
                }}
              />
            </div>
          </div>
        </div>
      )}

      {cachingStatus === "done" && cachedCount > 0 && (
        <div className="absolute bottom-4 left-4 sm:left-auto sm:right-4 z-10">
          <div className="flex items-center gap-2 rounded-full border border-border/80 bg-background/95 backdrop-blur-sm px-3 py-1.5 shadow-sm">
            <CheckCircle className="h-4 w-4 text-green-600" />
            <span className="text-xs font-medium text-muted-foreground">
              {cachedCount} tiles cached
            </span>
          </div>
        </div>
      )}

      {cachingStatus === "error" && (
        <div className="absolute bottom-4 left-4 sm:left-auto sm:right-4 z-10">
          <div className="flex items-center gap-2 rounded-full border border-border/80 bg-background/95 backdrop-blur-sm px-3 py-1.5 shadow-sm">
            <WifiOff className="h-4 w-4 text-amber-600" />
            <span className="text-xs font-medium text-muted-foreground">
              Offline mode
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

export default OpenFreeMap3D;
