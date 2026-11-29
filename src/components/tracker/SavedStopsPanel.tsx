import { useMemo } from "react";
import { Bell, BellOff, BellRing, MapPin, Trash2, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAuth } from "@/hooks/useAuth";
import { usePushNotifications } from "@/hooks/usePushNotifications";
import { useSavedStops } from "@/hooks/useSavedStops";
import type { LiveBusWithStops, Stop } from "@/lib/types";
import { etaSeconds, formatDuration, lineToPoints, routeTravelDistance } from "@/lib/geo";
import { LEAD_OPTIONS } from "@/components/tracker/WatchStopCard";

interface SavedStopsPanelProps {
  buses: LiveBusWithStops[];
  offline: Record<string, boolean>;
}

/** Nearest arrival (bus + minutes) for a single stop, or null. */
function nearestArrival(stop: Pick<Stop, "id" | "lat" | "lng">, buses: LiveBusWithStops[], offline: Record<string, boolean>) {
  let best: { name: string; etaSec: number } | null = null;
  for (const b of buses) {
    if (offline[b.id] || !b.bus_locations || !b.routes?.geometry) continue;
    if (!b.routesStopsSorted.some((s) => s.id === stop.id)) continue;
    const line = lineToPoints(b.routes.geometry);
    if (line.length < 2) continue;
    const travel = routeTravelDistance(
      { lat: b.bus_locations.lat, lng: b.bus_locations.lng },
      stop,
      line,
      b.routes.is_loop
    );
    if (!travel || travel.passed) continue;
    const eta = etaSeconds(travel.remainingM, b.bus_locations.speed);
    if (!best || eta < best.etaSec) best = { name: b.name, etaSec: eta };
  }
  return best;
}

export function SavedStopsPanel({ buses, offline }: SavedStopsPanelProps) {
  const { session } = useAuth();
  const push = usePushNotifications();
  const savedStops = useSavedStops();

  const etaByStop = useMemo(() => {
    const m: Record<string, { name: string; etaSec: number } | null> = {};
    for (const e of savedStops.saved) {
      if (e.stop) m[e.stop_id] = nearestArrival(e.stop, buses, offline);
    }
    return m;
  }, [savedStops.saved, buses, offline]);

  if (!session?.user?.id) return null;

  return (
    <div className="rounded-2xl border border-border/70 bg-card p-4 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          <MapPin className="h-3.5 w-3.5" /> My stops
        </p>
        <Button
          variant="ghost"
          size="sm"
          className={"h-7 gap-1.5 rounded-xl px-2 text-[11px] " + (push.enabled ? "text-primary" : "text-muted-foreground")}
          onClick={push.enabled ? push.disable : push.enable}
          disabled={!push.supported || push.busy}
        >
          {push.enabled ? <BellRing className="h-3.5 w-3.5" /> : push.permission === "denied" ? <BellOff className="h-3.5 w-3.5" /> : <Bell className="h-3.5 w-3.5" />}
          {push.enabled ? "Alerts on" : "Alerts off"}
        </Button>
      </div>

      {savedStops.loading ? (
        <div className="grid place-items-center py-6 text-muted-foreground">
          <LoaderCircle className="h-5 w-5 animate-spin" />
        </div>
      ) : savedStops.saved.length === 0 ? (
        <div className="mt-3 rounded-xl border border-dashed border-border bg-background/40 p-4 text-center">
          <Bell className="mx-auto mb-1 h-5 w-5 text-muted-foreground" />
          <p className="text-sm font-semibold">No saved stops yet</p>
          <p className="text-xs text-muted-foreground">
            Tap a stop on the map and choose “Add to My stops” to get alerts before your shuttle arrives.
          </p>
        </div>
      ) : (
        <ul className="mt-3 space-y-2">
          {savedStops.saved.map((e) => {
            const eta = etaByStop[e.stop_id];
            return (
              <li key={e.id} className="flex items-center gap-2 rounded-xl border border-border/70 bg-background/40 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold">{e.stop?.name ?? "Unknown stop"}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {eta ? (
                      <>
                        <span className="font-semibold text-foreground/80">{eta.name}</span> in {formatDuration(eta.etaSec)}
                      </>
                    ) : (
                      "Awaiting a shuttle"
                    )}
                  </p>
                </div>
                <Select
                  value={String(e.minutes_before)}
                  onValueChange={(v) => savedStops.updateMinutes(e.id, Number(v))}
                >
                  <SelectTrigger className="h-8 w-[86px] rounded-xl text-[11px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LEAD_OPTIONS.map((m) => (
                      <SelectItem key={m} value={String(m)}>
                        {m} min
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 rounded-xl text-muted-foreground hover:text-destructive"
                  onClick={() => savedStops.remove(e.id)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {push.error && <p className="mt-2 text-xs font-semibold text-amber-700">{push.error}</p>}
      {push.permission === "denied" && (
        <p className="mt-2 text-[11px] text-muted-foreground">
          Notifications are blocked in your browser. Unblock them in site settings to receive alerts.
        </p>
      )}
    </div>
  );
}
