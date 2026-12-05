import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import * as L from "leaflet";
import { Compass, Crosshair, Bus as BusIcon, Route, LoaderCircle, Moon, Sun, Box, RefreshCcw, Eye, EyeOff } from "lucide-react";
import { useLiveBuses } from "@/hooks/useLiveBuses";
import { useRoutes } from "@/hooks/useRoutes";
import { useStops } from "@/hooks/useStops";
import { useGeolocation } from "@/hooks/useGeolocation";
import { useCommentCounts } from "@/hooks/useCommentCounts";
import { CampusMap, type MapMode } from "@/components/map/CampusMap";
import { BusLayer } from "@/components/map/BusLayer";

// The 3D views are code-split so 2D users never download the MapLibre engine
// (OpenFreeMap3D) or the R3F/three stack (Campus3DScene) — they only load once
// the user switches to 3D for the first time.
const OpenFreeMap3D = lazy(() =>
  // Transient import failures (a hot reload invalidating the chunk mid-flight,
  // or a stale service worker response) are recoverable — retry once so the 3D
  // switch heals itself instead of bouncing to the error overlay.
  import("@/components/map/OpenFreeMap3D").catch(() =>
    import("@/components/map/OpenFreeMap3D")
  )
);
const Campus3DScene = lazy(() =>
  import("@/components/three/Campus3DScene").then((m) => ({ default: m.Campus3DScene }))
);
import {
  getInitialTrackerView,
  TRACKER_VIEW_KEY,
  type TrackerView,
} from "@/components/three/tracker-3d";
import { addRouteLayers, addStopLayers, updateRoutes, updateStops } from "@/components/map/mapLayers";
import { addOrUpdateSource, routeFeatures } from "@/components/map/sources";
import { RouteFilter } from "@/components/tracker/RouteFilter";
import { StopSearchCommand } from "@/components/tracker/StopSearchCommand";
import { BusCard, type BusEtaInfo } from "@/components/tracker/BusCard";
import { NearestStopCard } from "@/components/tracker/NearestStopCard";
import { StopArrivals } from "@/components/tracker/StopArrivals";
import { WatchStopCard } from "@/components/tracker/WatchStopCard";
import { SavedStopsPanel } from "@/components/tracker/SavedStopsPanel";
import { AnnouncementBanner } from "@/components/tracker/AnnouncementBanner";
import { TripPlanner } from "@/components/tracker/TripPlanner";
import { RideCommentsCard } from "@/components/tracker/RideCommentsCard";
import { routeColor } from "@/lib/routeColors";
import type { LiveBusWithStops, Stop } from "@/lib/types";
import {
  computeNextStop,
  etaSeconds,
  formatDuration,
  haversineMeters,
  lineToPoints,
  routeNetworkBounds,
  snapBusLocations,
} from "@/lib/geo";
import { Button } from "@/components/ui/button";
import { CAMPUS_CENTER, THREED_VIEW_USED_KEY } from "@/lib/constants";
import { getCachedCount } from "@/lib/tileCache";

// Minimum cached tiles before 3D map is considered ready
const TILE_CACHE_READY_THRESHOLD = 20;

interface UpcomingStop {
  name: string;
  distanceM: number;
  etaSec: number;
  isNext: boolean;
}

function computeUpcoming(bus: LiveBusWithStops): UpcomingStop[] | null {
  if (!bus.bus_locations || !bus.routes?.geometry) return null;
  const line = lineToPoints(bus.routes.geometry);
  const stops = bus.routesStopsSorted;
  if (!stops.length || line.length < 2) return null;
  const res = computeNextStop(
    { lat: bus.bus_locations.lat, lng: bus.bus_locations.lng },
    line,
    stops,
    bus.routes.is_loop
  );
  if (!res) return null;
  const speed = bus.bus_locations.speed;
  const count = res.stops.length - res.nextIndex;
  let acc = res.remainingToNext;
  const list: UpcomingStop[] = [];
  for (let k = 0; k < count; k++) {
    const idx = res.nextIndex + k;
    const entry = res.stops[idx];
    list.push({
      name: entry.stop.name,
      distanceM: Math.round(acc),
      etaSec: etaSeconds(acc, speed),
      isNext: k === 0,
    });
    if (k < count - 1) {
      const next = res.stops[idx + 1];
      acc += Math.max(0, next.along - entry.along);
    }
  }
  return list;
}

export default function Tracker() {
  const { buses, locations, offline, loading } = useLiveBuses();
  const { routes, orderedStopsFor } = useRoutes();
  const { stops } = useStops();
  const { position: me } = useGeolocation(true);
  const [map, setMap] = useState<L.Map | null>(null);
  const [selectedRoute, setSelectedRoute] = useState<string | null>(null);
  const [selectedBus, setSelectedBus] = useState<string | null>(null);
  const [selectedStop, setSelectedStop] = useState<string | null>(null);
  const [fitRequested, setFitRequested] = useState(0);
  const [mapMode, setMapMode] = useState<MapMode>(() =>
    localStorage.getItem("map-mode") === "dark" ? "dark" : "light"
  );
  const [viewMode, setViewMode] = useState<TrackerView>("2d"); // Default to 2D
  const [r3fFallback, setR3fFallback] = useState(false); // R3F scene replaces OpenFreeMap3D when it fails
  // True when the user explicitly opened the R3F scene (search "r3f"): the
  // "vector 3D unavailable" warning is then hidden since nothing failed.
  const [r3fExplicit, setR3fExplicit] = useState(false);
  const [hasEnoughCache, setHasEnoughCache] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  // Imperative "reset view" / "fit all buses" signals for the 3D map (the
  // Leaflet map handles both directly, see below).
  const [reset3d, setReset3d] = useState(0);
  const [fit3d, setFit3d] = useState(0);
  const [tripFromId, setTripFromId] = useState("");
  const [tripToId, setTripToId] = useState("");
  const tripFromRef = useRef("");
  const tripToRef = useRef("");
  const boundsAppliedRef = useRef(false);

  // Check if 3D map tiles are cached on mount
  useEffect(() => {
    getCachedCount().then((count) => {
      setHasEnoughCache(count >= TILE_CACHE_READY_THRESHOLD);
      // If enough cache exists, allow user to switch to 3D
      if (count >= TILE_CACHE_READY_THRESHOLD) {
        const saved = getInitialTrackerView();
        // Only switch to 3D if explicitly saved as preferred
        if (saved === "3d") {
          setViewMode("3d");
        }
      }
    });
  }, []);

  // Remember the user's preferred map look across visits.
  useEffect(() => {
    localStorage.setItem("map-mode", mapMode);
  }, [mapMode]);

  // Persist the 2D/3D choice.
  useEffect(() => {
    localStorage.setItem(TRACKER_VIEW_KEY, viewMode);
  }, [viewMode]);

  // Switch between the Leaflet map and the 3D scene. Nulling the map on the
  // way out avoids any marker/animation touching a removed Leaflet instance.
  function switchView(v: TrackerView) {
    setViewMode(v);
    if (v === "3d") {
      // First 3D use arms the idle campus-tile pre-cache (main.tsx) for later
      // visits, and warms the tiles right now so this load is fast.
      localStorage.setItem(THREED_VIEW_USED_KEY, "1");
      import("@/lib/buildingsCache").then((m) => m.prefetchCampusTiles());
      // OpenFreeMap3D stays the primary 3D view: give it a fresh chance each
      // time 3D is entered explicitly. If it fails to load it automatically
      // falls back to the R3F scene via onFatalError.
      setR3fFallback(false);
      setR3fExplicit(false);
      // Preflight the MapLibre chunk: if the module can't be fetched right now
      // (e.g. a stale service worker serving HTML for /src URLs), route to the
      // R3F fallback scene instead of letting lazy() reject and blank the map.
      import("@/components/map/OpenFreeMap3D").catch(() => setR3fFallback(true));
      if (map) setMap(null);
    }
  }

  const colorFor = useMemo(() => {
    const m: Record<string, string> = {};
    routes.forEach((r, i) => (m[r.id] = routeColor(i)));
    return m;
  }, [routes]);

  const routesByStop = useMemo(() => {
    const m: Record<string, string[]> = {};
    for (const r of routes) {
      for (const rs of r.route_stops) {
        (m[rs.stop_id] ??= []).push(r.name);
      }
    }
    return m;
  }, [routes]);

  // Attach sorted stops per route onto the live-bus objects for ETA math.
  const busesWithStops: LiveBusWithStops[] = useMemo(
    () =>
      buses.map((b) => ({
        ...b,
        routesStopsSorted: b.routes ? orderedStopsFor(b.routes.id) : [],
      })),
    [buses, orderedStopsFor]
  );

  // Map-match raw GPS fixes onto route polylines: buses render (and ETAs
  // compute) from the road corridor, not from drifted positions that can land
  // inside buildings. Fixes >120 m off their route stay raw.
  const snappedLocations = useMemo(
    () => snapBusLocations(busesWithStops, locations),
    [busesWithStops, locations]
  );

  // The same map-matched positions folded into the bus objects for ETA math.
  const busesSnapped: LiveBusWithStops[] = useMemo(
    () =>
      busesWithStops.map((b) => {
        const loc = snappedLocations[b.id];
        return loc ? { ...b, bus_locations: loc } : b;
      }),
    [busesWithStops, snappedLocations]
  );

  // GPS accuracy proxy per bus: metres between the raw GPS fix and its
  // map-matched position. Null when unmatched (no route / fix far off-route).
  // snapBusLocations returns a new object when matched, so an identity check
  // separates matched fixes from pass-through raw ones.
  const gpsAccuracyM = useMemo(() => {
    const out: Record<string, number | null> = {};
    for (const [id, raw] of Object.entries(locations)) {
      const snapped = snappedLocations[id];
      out[id] = snapped && snapped !== raw ? haversineMeters(raw, snapped) : null;
    }
    return out;
  }, [locations, snappedLocations]);

  // Nearest stop from the user's location (falls back to a map-tapped stop).
  const nearestStop = useMemo<Stop | null>(() => {
    if (!me) return null;
    let best: Stop | null = null;
    let bestD = Infinity;
    for (const s of stops) {
      const d = haversineMeters({ lat: me.lat, lng: me.lng }, s);
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return best;
  }, [me, stops]);

  const arrivalsStop: Stop | null = useMemo(() => {
    if (selectedStop) return stops.find((s) => s.id === selectedStop) ?? null;
    return nearestStop;
  }, [selectedStop, stops, nearestStop]);

  // Map layers for routes + stops (respect current route filter).
  useEffect(() => {
    if (!map) return;
    addRouteLayers(map);
    addStopLayers(map);

    const filtered =
      selectedRoute === null
        ? routes
        : routes.filter((r) => r.id === selectedRoute);
    updateRoutes(
      map,
      routeFeatures(filtered.map((r) => ({ geometry: r.geometry, color: colorFor[r.id] })))
    );

    const stopList = selectedRoute === null ? stops : orderedStopsFor(selectedRoute);
    updateStops(
      map,
      stopList.map((s) => ({ ...s, selected: s.id === selectedStop })),
      {
        onStopClick: (s) => {
          setSelectedStop((cur) => (cur === s.id ? null : s.id));
          fillTripPlanner(s.id);
          map.flyTo([s.lat, s.lng], Math.max(map.getZoom(), 16), { duration: 0.8 });
        },
      }
    );
  }, [map, routes, stops, selectedRoute, selectedStop, colorFor, orderedStopsFor]);

  // Keep the view pinned to the designated route network (never anywhere else).
  useEffect(() => {
    if (!map || routes.length === 0) return;
    const box = routeNetworkBounds(routes.map((r) => r.geometry), stops);
    if (!box) return;
    const bounds = L.latLngBounds(box.sw, box.ne).pad(0.14);
    map.setMaxBounds(bounds);
    if (!boundsAppliedRef.current) {
      boundsAppliedRef.current = true;
      map.fitBounds(bounds.pad(0.1), { animate: false, maxZoom: 15.4 });
    }
  }, [map, routes, stops]);

  // Own-location blue dot.
  useEffect(() => {
    if (!map) return;
    addOrUpdateSource(
      map,
      "me-dot",
      me
        ? {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: { type: "Point", coordinates: [me.lng, me.lat] },
                properties: {},
              },
            ],
          }
        : { type: "FeatureCollection", features: [] }
    );
  }, [map, me]);

  // Fly to the selected bus when the user picks it (or on fit-request).
  useEffect(() => {
    if (!map || !selectedBus) return;
    const loc = snappedLocations[selectedBus];
    if (loc) {
      map.flyTo([loc.lat, loc.lng], Math.max(map.getZoom(), 16.4), { duration: 1.2 });
    }
  }, [map, selectedBus, snappedLocations, fitRequested]);

  function fitAll() {
    if (!map) {
      // 3D mode: the MapLibre map fits the buses itself via its fit signal.
      setFit3d((n) => n + 1);
      return;
    }
    const points = busesSnapped
      .map((b) => snappedLocations[b.id])
      .filter(Boolean)
      .map((l) => [l!.lat, l!.lng] as [number, number]);
    if (points.length) {
      // Leaflet's fitBounds accepts a list of [lat, lng] tuples directly.
      map.fitBounds(points, { padding: [64, 64], maxZoom: 16.4 });
      return;
    }
    map.flyTo([CAMPUS_CENTER.lat, CAMPUS_CENTER.lng], 15.2);
  }

  // Reset the active view to its default framing (works in both 2D and 3D).
  function resetView() {
    setReset3d((n) => n + 1);
    map?.flyTo([CAMPUS_CENTER.lat, CAMPUS_CENTER.lng], 15.2);
  }

  const fillTripPlanner = (stopId: string) => {
    if (!tripFromRef.current) {
      tripFromRef.current = stopId;
      setTripFromId(stopId);
    } else if (!tripToRef.current) {
      tripToRef.current = stopId;
      setTripToId(stopId);
    } else {
      tripFromRef.current = stopId;
      tripToRef.current = "";
      setTripFromId(stopId);
      setTripToId("");
    }
  };

  const handleTripFromChange = (id: string) => {
    tripFromRef.current = id;
    setTripFromId(id);
  };
  const handleTripToChange = (id: string) => {
    tripToRef.current = id;
    setTripToId(id);
  };

  const filteredBuses = useMemo(
    () =>
      selectedRoute === null
        ? busesSnapped
        : busesSnapped.filter((b) => b.route_id === selectedRoute),
    [busesSnapped, selectedRoute]
  );

  const selectedBusObj = busesSnapped.find((b) => b.id === selectedBus) ?? null;
  const selectedUpcoming = selectedBusObj ? computeUpcoming(selectedBusObj) : null;

  // Live remark counts per shuttle, shown as chips on the bus cards.
  const notedBusIds = useMemo(() => filteredBuses.map((b) => b.id), [filteredBuses]);
  const commentCounts = useCommentCounts(notedBusIds);

  // Refresh "live" selection if the bus disappears.
  useEffect(() => {
    if (selectedBus && !buses.some((b) => b.id === selectedBus)) {
      setSelectedBus(null);
    }
  }, [buses, selectedBus]);

  const etaFor = (bus: LiveBusWithStops): BusEtaInfo => {
    if (!bus.bus_locations || !bus.routes?.geometry) {
      return { nextStopName: null, etaLabel: null, remainingM: null };
    }
    const line = lineToPoints(bus.routes.geometry);
    if (!bus.routesStopsSorted.length || line.length < 2) {
      return { nextStopName: null, etaLabel: null, remainingM: null };
    }
    const res = computeNextStop(
      { lat: bus.bus_locations.lat, lng: bus.bus_locations.lng },
      line,
      bus.routesStopsSorted,
      bus.routes.is_loop
    );
    if (!res) return { nextStopName: null, etaLabel: null, remainingM: null };
    const next = res.stops[res.nextIndex];
    return {
      nextStopName: next.stop.name,
      etaLabel: formatDuration(etaSeconds(res.remainingToNext, bus.bus_locations.speed)),
      remainingM: Math.round(res.remainingToNext),
    };
  };

  const liveCount = busesSnapped.filter((b) => !offline[b.id]).length;

  return (
    <div className="space-y-4">
      <AnnouncementBanner />

      {/* Page header: title + route selector (always visible above the map) */}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight">Live Tracker</h1>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Follow every KNUST shuttle on campus and check real-time arrivals at your stop.
            </p>
          </div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/10 px-3 py-1.5 text-[11px] font-bold text-primary">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
            </span>
            {liveCount} bus{liveCount === 1 ? "" : "es"} live
          </div>
        </div>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <RouteFilter routes={routes} selected={selectedRoute} colorFor={colorFor} onChange={setSelectedRoute} />
          </div>
          <StopSearchCommand
            stops={stops}
            routes={routes}
            colorFor={colorFor}
            map={map}
            onSelectStop={setSelectedStop}
            onSelectRoute={setSelectedRoute}
            onOpenR3F={() => {
              setViewMode("3d");
              setR3fFallback(true);
              setR3fExplicit(true);
              if (map) setMap(null);
            }}
          />
        </div>
      </div>

      <div className="lg:grid lg:grid-cols-[1fr_384px] lg:gap-4 items-start">
        {/* Map */}
        <div className="relative z-0 h-[56dvh] lg:h-[calc(100dvh-15rem)] lg:sticky lg:top-20 rounded-[1.5rem] overflow-hidden border border-border/60 shadow-[0_10px_45px_-18px_rgba(20,60,40,0.4)] bg-card">
          {viewMode === "3d" ? (
            <Suspense
              fallback={
                <div className="grid h-full w-full place-items-center bg-background/60 backdrop-blur-sm">
                  <div className="glass flex flex-col items-center gap-2.5 rounded-2xl px-6 py-4 shadow-sm">
                    <LoaderCircle className="h-7 w-7 animate-spin text-primary" />
                    <p className="text-xs font-semibold text-muted-foreground">Loading 3D view…</p>
                  </div>
                </div>
              }
            >
              {r3fFallback ? (
              // Fallback: react-three-fiber scene when OpenFreeMap3D can't load.
              <Campus3DScene
                mode={mapMode}
                routes={routes}
                stops={stops}
                buses={busesWithStops}
                locations={snappedLocations}
                offline={offline}
                selectedRoute={selectedRoute}
                selectedBus={selectedBus}
                selectedStop={selectedStop}
                colorFor={colorFor}
                onSelectRoute={setSelectedRoute}
                onSelectBus={setSelectedBus}
                onSelectStop={(id) => {
                  setSelectedStop(id);
                  if (id) fillTripPlanner(id);
                }}
              />
            ) : (
              <OpenFreeMap3D
                mode={mapMode}
                routes={routes}
                stops={stops}
                buses={busesWithStops}
                locations={snappedLocations}
                offline={offline}
                selectedRoute={selectedRoute}
                selectedBus={selectedBus}
                selectedStop={selectedStop}
                colorFor={colorFor}
                onSelectRoute={setSelectedRoute}
                onSelectBus={setSelectedBus}
                onSelectStop={(id) => {
                  setSelectedStop(id);
                  if (id) fillTripPlanner(id);
                }}
                onSwitchTo2D={() => switchView("2d")}
                onFatalError={() => {
                  setR3fFallback(true);
                  setR3fExplicit(false);
                }}
                resetSignal={reset3d}
                fitSignal={fit3d}
              />
              )}
            </Suspense>
          ) : (
            <>
              <CampusMap onReady={setMap} className="h-full w-full" dragRotate basemap={mapMode} />

              {/* Live bus markers (interpolated + heading-aware) */}
              {map && <BusLayer map={map} locations={snappedLocations} offline={offline} />}
            </>
          )}

          {/* Notice while the R3F fallback 3D scene is active */}
          {viewMode === "3d" && r3fFallback && !r3fExplicit && (
            <div className="absolute top-2.5 left-2.5 z-[1000] glass rounded-full pl-2.5 pr-2 py-1.5 flex items-center gap-2 text-[11px] font-bold">
              <Box className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              <span className="text-muted-foreground">Vector 3D unavailable — showing backup 3D view</span>
              <button
                onClick={() => setR3fFallback(false)}
                className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-primary hover:bg-primary/25 transition-colors"
              >
                <RefreshCcw className="h-3 w-3" />
                Retry
              </button>
            </div>
          )}

          {/* Controls — hideable via the eye button */}
          <div className="absolute bottom-2.5 right-2.5 z-[1000] flex flex-col items-end gap-1.5">
            {controlsVisible ? (
              <>
                {/* Segmented 2D | 3D toggle */}
                <div className="glass rounded-2xl p-1.5">
                  <div className="grid grid-cols-2 gap-0.5 rounded-xl bg-muted/70 p-0.5 text-[11px] font-extrabold">
                    <button
                      type="button"
                      onClick={() => switchView("2d")}
                      className={
                        "rounded-lg px-3 py-1 transition-colors " +
                        (viewMode === "2d"
                          ? "bg-card text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground")
                      }
                    >
                      2D
                    </button>
                    <button
                      type="button"
                      onClick={() => switchView("3d")}
                      className={
                        "rounded-lg px-3 py-1 transition-colors flex items-center gap-1 " +
                        (viewMode === "3d"
                          ? "bg-card text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground")
                      }
                    >
                      3D
                      {!hasEnoughCache && (
                        <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" title="Caching tiles for fast 3D..." />
                      )}
                      {hasEnoughCache && (
                        <span className="h-1.5 w-1.5 rounded-full bg-green-500" title="3D ready - instant loading!" />
                      )}
                    </button>
                  </div>
                </div>
                <div className="glass rounded-2xl p-1.5 flex flex-col gap-1.5">
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-9 w-9 rounded-xl"
                    title={mapMode === "dark" ? "Switch to light map" : "Switch to dark map"}
                    onClick={() => setMapMode((m) => (m === "dark" ? "light" : "dark"))}
                  >
                    {mapMode === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                  </Button>
                  <Button size="icon" variant="ghost" className="h-9 w-9 rounded-xl" title="Fit all buses"
                    onClick={fitAll}>
                    <Crosshair className="h-4 w-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-9 w-9 rounded-xl"
                    title="Reset view"
                    onClick={resetView}
                  >
                    <Compass className="h-4 w-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-9 w-9 rounded-xl"
                    title="Hide map controls"
                    onClick={() => setControlsVisible(false)}
                  >
                    <EyeOff className="h-4 w-4" />
                  </Button>
                </div>
              </>
            ) : (
              <button
                type="button"
                title="Show map controls"
                onClick={() => setControlsVisible(true)}
                className="glass grid h-9 w-9 place-items-center rounded-xl text-muted-foreground hover:text-foreground transition-colors"
              >
                <Eye className="h-4 w-4" />
              </button>
            )}
          </div>

        {/* Selected bus tracking tag */}
        {selectedBusObj && selectedBusObj.bus_locations && (
          <div className="absolute top-2.5 left-1/2 -translate-x-1/2 z-10 glass rounded-full pl-2 pr-3 py-1.5 flex items-center gap-2 text-xs font-bold">
            <span
              className="h-2 w-2 rounded-full"
              style={{ background: colorFor[selectedBusObj.routes?.id ?? ""] ?? "#0f7c41" }}
            />
            Tracking {selectedBusObj.name}
            {selectedUpcoming?.[0] && (
              <span className="text-muted-foreground font-semibold">
                → {selectedUpcoming[0].name} · {formatDuration(selectedUpcoming[0].etaSec)}
              </span>
            )}
          </div>
        )}
        </div>

      {/* Sidebar */}
      <div className="mt-4 lg:mt-0 space-y-4 lg:max-h-[calc(100dvh-7rem)] lg:overflow-y-auto lg:pr-1 scrollbar-none">
        <NearestStopCard stops={stops} routeNamesByStop={routesByStop} />

        <SavedStopsPanel buses={busesSnapped} offline={offline} />

        <TripPlanner
          routes={routes}
          buses={busesSnapped}
          stops={stops}
          offline={offline}
          colorFor={colorFor}
          fromId={tripFromId}
          toId={tripToId}
          onFromChange={handleTripFromChange}
          onToChange={handleTripToChange}
        />

        <StopArrivals stop={arrivalsStop} buses={busesSnapped} colorFor={colorFor} offline={offline} />

        {arrivalsStop && <WatchStopCard stop={arrivalsStop} />}

        {selectedBusObj && selectedBusObj.bus_locations && (
          <div className="rounded-2xl border border-primary/25 bg-card p-4 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-primary">
                <Route className="h-3.5 w-3.5" />
                {selectedBusObj.name} · next stops
              </p>
              <button
                onClick={() => setSelectedBus(null)}
                className="text-[11px] font-semibold text-muted-foreground hover:text-foreground"
              >
                Clear
              </button>
            </div>
            <div className="mt-3 space-y-1">
              {selectedUpcoming?.map((s, i) => (
                <div
                  key={s.name + i}
                  className={
                    "flex items-center gap-3 rounded-xl px-3 py-2 " +
                    (s.isNext ? "bg-primary/[0.07] ring-1 ring-primary/20" : "")
                  }
                >
                  <span
                    className={
                      "grid h-7 w-7 shrink-0 place-items-center rounded-full text-[10px] font-extrabold " +
                      (s.isNext ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")
                    }
                  >
                    {i + 1}
                  </span>
                  <span className="text-sm font-semibold leading-tight">{s.name}</span>
                  <span className="ml-auto text-xs font-bold text-muted-foreground">
                    {formatDuration(s.etaSec)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {selectedBusObj && (
          <RideCommentsCard bus={selectedBusObj} onClose={() => setSelectedBus(null)} />
        )}

        {/* Buses */}
        <div>
          <p className="mb-2 inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
            <BusIcon className="h-3.5 w-3.5" />
            Shuttles on campus
          </p>
          {loading ? (
            <div className="grid place-items-center py-10 text-muted-foreground">
              <LoaderCircle className="h-6 w-6 animate-spin" />
            </div>
          ) : filteredBuses.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border bg-card/60 p-6 text-center">
              <div className="mx-auto mb-2 grid h-10 w-10 place-items-center rounded-xl bg-muted text-muted-foreground">
                <BusIcon className="h-5 w-5" />
              </div>
              <p className="text-sm font-semibold">No shuttles running</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {selectedRoute ? "Try another route or All routes." : "Check back soon — service may have ended."}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredBuses.map((b) => (
                <BusCard
                  key={b.id}
                  bus={b}
                  routeColor={colorFor[b.routes?.id ?? ""] ?? routeColor(0)}
                  offline={offline[b.id] ?? false}
                  eta={etaFor(b)}
                  selected={selectedBus === b.id}
                  commentCount={commentCounts[b.id] ?? 0}
                  gpsAccuracyM={gpsAccuracyM[b.id] ?? null}
                  onSelect={() => {
                    setSelectedBus((cur) => (cur === b.id ? null : b.id));
                    setFitRequested((n) => n + 1);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
    </div>
  );
}
