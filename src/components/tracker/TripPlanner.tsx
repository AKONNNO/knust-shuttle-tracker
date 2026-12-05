import { useMemo } from "react";
import { ArrowDownUp, ArrowRight, MapPin, Route as RouteIcon, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import type { LiveBusWithStops, Stop } from "@/lib/types";
import type { RouteEntity } from "@/hooks/useRoutes";
import { etaSeconds, lineToPoints, routeTravelDistance } from "@/lib/geo";

interface TripOption {
  routeId: string;
  routeName: string;
  busName: string;
  boardMins: number;
  rideMins: number;
  totalMins: number;
  color: string;
}

interface TripPlannerProps {
  routes: RouteEntity[];
  buses: LiveBusWithStops[];
  stops: Stop[];
  offline: Record<string, boolean>;
  colorFor: Record<string, string>;
  fromId: string;
  toId: string;
  onFromChange: (id: string) => void;
  onToChange: (id: string) => void;
}

const CRUISE_MPS = 8; // nominal campus-shuttle cruise speed

export function TripPlanner({ routes, buses, stops, offline, colorFor, fromId, toId, onFromChange, onToChange }: TripPlannerProps) {

  const options = useMemo<TripOption[]>(() => {
    if (!fromId || !toId || fromId === toId) return [];
    const pointA = stops.find((s) => s.id === fromId);
    const pointB = stops.find((s) => s.id === toId);
    if (!pointA || !pointB) return [];
    const result: TripOption[] = [];

    for (const r of routes) {
      const ordered = r.route_stops.slice().sort((a, b) => a.position - b.position);
      const hasA = ordered.some((rs) => rs.stop_id === fromId);
      const hasB = ordered.some((rs) => rs.stop_id === toId);
      if (!hasA || !hasB) continue;
      const line = lineToPoints(r.geometry);
      if (line.length < 2) continue;

      // Earliest approaching shuttle on this route.
      let bestBus: LiveBusWithStops | null = null;
      let bestEta = Infinity;
      for (const b of buses) {
        if (b.route_id !== r.id || offline[b.id] || !b.bus_locations) continue;
        const travel = routeTravelDistance(
          { lat: b.bus_locations.lat, lng: b.bus_locations.lng },
          pointA, line, r.is_loop
        );
        if (!travel || travel.passed) continue;
        const eta = etaSeconds(travel.remainingM, b.bus_locations.speed);
        if (eta < bestEta) {
          bestEta = eta;
          bestBus = b;
        }
      }
      if (!bestBus) continue;

      const hop = routeTravelDistance(pointA, pointB, line, r.is_loop);
      if (!hop || (hop.passed && !r.is_loop) || hop.remainingM < 60) continue;

      const rideMins = Math.max(1, Math.round(hop.remainingM / CRUISE_MPS / 60));
      const boardMins = Math.max(1, Math.round(bestEta / 60));
      result.push({
        routeId: r.id,
        routeName: r.name,
        busName: bestBus.name,
        boardMins,
        rideMins,
        totalMins: boardMins + rideMins,
        color: colorFor[r.id] ?? "#0e7c41",
      });
    }
    result.sort((a, b) => a.totalMins - b.totalMins);
    return result.slice(0, 4);
  }, [fromId, toId, stops, routes, buses, offline, colorFor]);

  const fromStop = stops.find((s) => s.id === fromId);
  const toStop = stops.find((s) => s.id === toId);

  const swap = () => {
    onFromChange(toId);
    onToChange(fromId);
  };

  return (
    <div className="rounded-2xl border border-border/70 bg-card p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          <MapPin className="h-3.5 w-3.5" /> Trip planner
        </p>
        {(fromId || toId) && (
          <button
            onClick={() => {
              onFromChange("");
              onToChange("");
            }}
            className="text-[11px] font-semibold text-muted-foreground hover:text-foreground"
          >
            <X className="inline h-3 w-3 mr-0.5" />
            Clear
          </button>
        )}
      </div>

      <div className="mt-3 grid grid-cols-[1fr_auto_1fr] items-end gap-2">
        <label className="space-y-1">
          <span className="flex items-center gap-1 text-xs font-semibold text-muted-foreground">
            <span className="h-2 w-2 rounded-full bg-emerald-500" /> From
          </span>
          <Select value={fromId} onValueChange={onFromChange}>
            <SelectTrigger className="h-9 rounded-xl text-xs">
              <SelectValue placeholder="Pick a stop" />
            </SelectTrigger>
            <SelectContent>
              {stops.map((s) => (
                <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        <Button variant="ghost" size="icon" className="h-9 w-9 rounded-xl" onClick={swap} title="Swap stops">
          <ArrowDownUp className="h-4 w-4" />
        </Button>
        <label className="space-y-1">
          <span className="flex items-center gap-1 text-xs font-semibold text-muted-foreground">
            <span className="h-2 w-2 rounded-full bg-red-500" /> To
          </span>
          <Select value={toId} onValueChange={onToChange}>
            <SelectTrigger className="h-9 rounded-xl text-xs">
              <SelectValue placeholder="Pick a stop" />
            </SelectTrigger>
            <SelectContent>
              {stops.map((s) => (
                <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      </div>

      {fromId && toId && fromId !== toId ? (
        options.length === 0 ? (
          <p className="mt-3 rounded-xl bg-muted/50 px-3 py-2.5 text-xs text-muted-foreground">
            No direct shuttle route from “{fromStop?.name}” to “{toStop?.name}” is running right now.
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {options.map((o) => (
              <li key={o.routeId} className="flex items-center gap-3 rounded-xl border border-border/70 bg-background/40 px-3 py-2.5">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-white" style={{ background: o.color }}>
                  <RouteIcon className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold">{o.routeName}</p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {o.busName} · board in ~{o.boardMins} min
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-sm font-extrabold tabular-nums">
                    {o.totalMins}
                    <span className="text-xs text-muted-foreground"> min</span>
                  </p>
                  <p className="text-[11px] text-muted-foreground">~{o.rideMins} min ride</p>
                </div>
              </li>
            ))}
          </ul>
        )
      ) : (
        <div className="mt-3 flex items-center gap-2 rounded-xl bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
          <ArrowRight className="h-3.5 w-3.5 shrink-0" />
          Choose a start and destination stop to see the next shuttle and how long your ride takes.
        </div>
      )}
    </div>
  );
}
