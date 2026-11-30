import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useGeolocation } from "@/hooks/useGeolocation";
import type { Bus, LineGeometry, Stop, Trip, TriPoint } from "@/lib/types";
import {
  DRIVER_LOCATION_INTERVAL_MS,
  FINAL_STOP_RADIUS_M,
  LOOP_WRAP_HYSTERESIS_M,
} from "@/lib/constants";
import {
  haversineMeters,
  lineToPoints,
  projectOnPolyline,
  routeTravelDistance,
  totalLineLength,
} from "@/lib/geo";

/** A bus joined with its assigned route name for the driver console. */
export type DriverBus = Bus & { routes: { name: string } | null };

interface DriverSessionState {
  /** The bus assigned to this driver (even when hidden from the tracker). */
  myBus: DriverBus | null;
  activeTrip: Trip | null;
  position: ReturnType<typeof useGeolocation>["position"];
  gpsError: string | null;
  cumulativeMeters: number;
  tripSeconds: number;
  wakeLockActive: boolean;
  /** Metres travelled along the route polyline since the lap began. */
  routeProgressM: number;
  /** Length of the route polyline (loop length / one-way span). */
  routeTotalM: number;
  /** Completed loops of a loop route (0 on one-way routes). */
  routeLaps: number;
  /** One-way routes only: whether the shuttle is within the final-stop radius. */
  nearFinalStop: boolean;
  /** One-way routes only: metres remaining along the route to the last stop. */
  remainingToFinalM: number;
  loading: boolean;
  startTrip: () => Promise<void>;
  endTrip: () => Promise<void>;
  refresh: () => Promise<void>;
}

export function useDriverSession(): DriverSessionState {
  const { session } = useAuth();
  const user = session?.user ?? null;
  const [myBus, setMyBus] = useState<DriverBus | null>(null);
  const [activeTrip, setActiveTrip] = useState<Trip | null>(null);
  const [loading, setLoading] = useState(true);
  const [cumulativeMeters, setCumulativeMeters] = useState(0);
  const [tripSeconds, setTripSeconds] = useState(0);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [routeProgressM, setRouteProgressM] = useState(0);
  const [routeTotalM, setRouteTotalM] = useState(0);
  const [routeLaps, setRouteLaps] = useState(0);
  const [nearFinalStop, setNearFinalStop] = useState(false);
  const [remainingToFinalM, setRemainingToFinalM] = useState(0);

  const { position, error: gpsError } = useGeolocation(true);

  // Refs that don't need to re-render.
  const myBusRef = useRef<DriverBus | null>(null);
  const tripRef = useRef<Trip | null>(null);
  const metersRef = useRef(0);
  const lastPosRef = useRef<{ lat: number; lng: number } | null>(null);
  const lastPushRef = useRef(0);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const routeLineRef = useRef<TriPoint[]>([]);
  const routeStopsRef = useRef<Stop[]>([]);
  const isLoopRef = useRef(false);
  const prevAlongRef = useRef<number | null>(null);
  const wrapCountRef = useRef(0);
  const finalAlertedRef = useRef(false);

  const resetRouteProgress = () => {
    setRouteProgressM(0);
    setRouteTotalM(0);
    setRouteLaps(0);
    setNearFinalStop(false);
    setRemainingToFinalM(0);
    prevAlongRef.current = null;
    wrapCountRef.current = 0;
    finalAlertedRef.current = false;
  };

  const refresh = useCallback(async () => {
    if (!user?.id) return;
    const [{ data: buses }, { data: trips }] = await Promise.all([
      supabase
        .from("buses")
        .select("id, name, route_id, driver_id, is_active, created_at, routes(name)")
        .eq("driver_id", user.id)
        .maybeSingle(),
      supabase
        .from("trips")
        .select("*")
        .eq("driver_id", user.id)
        .is("ended_at", null)
        .order("started_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const bus = (buses ?? null) as unknown as DriverBus | null;
    const trip = (trips ?? null) as Trip | null;
    myBusRef.current = bus;
    tripRef.current = trip;
    setMyBus(bus);
    setActiveTrip(trip);
    setLoading(false);

    if (trip) {
      setCumulativeMeters(trip.distance_m ?? 0);
      metersRef.current = trip.distance_m ?? 0;
    } else {
      setCumulativeMeters(0);
      metersRef.current = 0;
      lastPosRef.current = null;
      resetRouteProgress();
    }
  }, [user?.id]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Keep the assignment live: pick up admin changes in realtime and re-sync
  // periodically so the driver always sees which shuttle they own.
  useEffect(() => {
    if (!user?.id) return;
    const chan = supabase
      .channel("driver-assignment")
      .on("postgres_changes", { event: "*", schema: "public", table: "buses" }, () => {
        refresh();
      })
      .subscribe();
    const poll = window.setInterval(refresh, 30_000);
    return () => {
      supabase.removeChannel(chan);
      window.clearInterval(poll);
    };
  }, [user?.id, refresh]);

  // Load the assigned route's geometry + ordered stops for progress/completion math.
  useEffect(() => {
    if (!myBus?.route_id) {
      routeLineRef.current = [];
      routeStopsRef.current = [];
      isLoopRef.current = false;
      return;
    }
    supabase
      .from("routes")
      .select("id, is_loop, geometry, route_stops(stop_id, position, stops(*))")
      .eq("id", myBus.route_id)
      .maybeSingle()
      .then(({ data }) => {
        const route = data as unknown as {
          is_loop: boolean;
          geometry: LineGeometry | null;
          route_stops: Array<{ position: number; stops: Stop | null }> | null;
        } | null;
        if (!route) return;
        isLoopRef.current = !!route.is_loop;
        routeLineRef.current = lineToPoints(route.geometry);
        routeStopsRef.current = [...(route.route_stops ?? [])]
          .sort((a, b) => a.position - b.position)
          .map((rs) => rs.stops)
          .filter((s): s is Stop => !!s);
      });
  }, [myBus?.id]);

  // Wake lock: hold the screen on while a trip is live.
  useEffect(() => {
    if (activeTrip) {
      let sentinel: WakeLockSentinel | null = null;
      const acquire = async () => {
        try {
          if ("wakeLock" in navigator) {
            sentinel = await (navigator as any).wakeLock.request("screen");
            wakeLockRef.current = sentinel;
            setWakeLockActive(true);
          }
        } catch {
          setWakeLockActive(false);
        }
      };
      acquire();
      const onVis = () => {
        if (document.visibilityState === "visible") acquire();
      };
      document.addEventListener("visibilitychange", onVis);
      return () => {
        document.removeEventListener("visibilitychange", onVis);
        sentinel?.release().catch(() => {});
        wakeLockRef.current = null;
        setWakeLockActive(false);
      };
    }
  }, [!!activeTrip]);

  // Trip duration ticker.
  useEffect(() => {
    if (!activeTrip) {
      setTripSeconds(0);
      return;
    }
    const started = new Date(activeTrip.started_at).getTime();
    const tick = () => setTripSeconds(Math.max(0, Math.floor((Date.now() - started) / 1000)));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [activeTrip]);

  // Distances + throttled location reporting (~1 push / DRIVER_LOCATION_INTERVAL_MS).
  useEffect(() => {
    if (!position || !tripRef.current || !myBusRef.current) return;

    const now = Date.now();
    if (lastPosRef.current) {
      const d = haversineMeters(lastPosRef.current, position);
      // Ignore implausible jumps > 400 m (GPS noise / signal drop).
      if (d < 400) {
        metersRef.current += d;
        setCumulativeMeters(Math.round(metersRef.current));
      }
    }
    lastPosRef.current = { lat: position.lat, lng: position.lng };

    // Route progress — where the shuttle is along its line, plus completion signals.
    const line = routeLineRef.current;
    if (line.length >= 2) {
      const prog = projectOnPolyline(position, line);
      if (prog) {
        const total = totalLineLength(line);
        const along = prog.alongDistance;
        setRouteTotalM(Math.round(total));
        setRouteProgressM(Math.round(along));

        if (isLoopRef.current) {
          // Crossing back past the loop start counts as one completed lap.
          if (prevAlongRef.current != null && along < prevAlongRef.current - LOOP_WRAP_HYSTERESIS_M) {
            wrapCountRef.current += 1;
          }
          prevAlongRef.current = along;
          setRouteLaps(wrapCountRef.current);
        } else {
          const lastStop = routeStopsRef.current[routeStopsRef.current.length - 1];
          if (lastStop) {
            const travel = routeTravelDistance(position, lastStop, line, false);
            const remaining = travel ? travel.remainingM : Math.max(0, total - along);
            setRemainingToFinalM(Math.round(remaining));
            const near = remaining <= FINAL_STOP_RADIUS_M;
            setNearFinalStop(near);
            if (near && !finalAlertedRef.current) {
              finalAlertedRef.current = true;
              if (typeof navigator !== "undefined" && "vibrate" in navigator) {
                navigator.vibrate([200, 100, 200]);
              }
            } else if (!near) {
              finalAlertedRef.current = false;
            }
          }
        }
      }
    }

    if (now - lastPushRef.current < DRIVER_LOCATION_INTERVAL_MS) return;
    lastPushRef.current = now;

    const heading =
      typeof position.heading === "number" && !isNaN(position.heading)
        ? position.heading
        : 0;
    supabase
      .from("bus_locations")
      .upsert(
        {
          bus_id: myBusRef.current.id,
          lat: position.lat,
          lng: position.lng,
          heading,
          speed: Math.round((position.speed ?? 0) * 3.6) / 3.6,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "bus_id" }
      )
      .then(({ error }) => {
        if (error) console.warn("[driver] location push failed", error.message);
      });
  }, [position]);

  const startTrip = async () => {
    if (!myBusRef.current) return;
    const { data, error } = await supabase
      .from("trips")
      .insert({
        bus_id: myBusRef.current.id,
        driver_id: user?.id ?? null,
        route_id: myBusRef.current.route_id,
        distance_m: 0,
      })
      .select()
      .single();
    if (error) throw new Error(error.message);
    metersRef.current = 0;
    setCumulativeMeters(0);
    setActiveTrip((data ?? null) as Trip | null);
    tripRef.current = (data ?? null) as Trip | null;
    lastPushRef.current = 0;
    prevAlongRef.current = null;
    wrapCountRef.current = 0;
    finalAlertedRef.current = false;
  };

  const endTrip = async () => {
    if (!tripRef.current) return;
    const distance = Math.round(metersRef.current);
    const { error } = await supabase
      .from("trips")
      .update({ ended_at: new Date().toISOString(), distance_m: distance })
      .eq("id", tripRef.current.id);
    if (error) throw new Error(error.message);
    setActiveTrip(null);
    tripRef.current = null;
    lastPosRef.current = null;
    resetRouteProgress();
  };

  return {
    myBus,
    activeTrip,
    position,
    gpsError,
    cumulativeMeters,
    tripSeconds,
    wakeLockActive,
    routeProgressM,
    routeTotalM,
    routeLaps,
    nearFinalStop,
    remainingToFinalM,
    loading,
    startTrip,
    endTrip,
    refresh,
  };
}
