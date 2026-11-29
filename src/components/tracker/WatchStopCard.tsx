import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Link } from "react-router-dom";
import { Bell, BellRing, LogIn, MapPin, Smartphone } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { usePushNotifications } from "@/hooks/usePushNotifications";
import { useSavedStops } from "@/hooks/useSavedStops";
import type { Stop } from "@/lib/types";

export const LEAD_OPTIONS = [3, 5, 10, 15, 20, 30];

/**
 * Lets a signed-in student watch the observed stop and receive a push alert
 * when an approaching shuttle is within their chosen lead time.
 */
export function WatchStopCard({ stop }: { stop: Stop | null }) {
  const { session } = useAuth();
  const push = usePushNotifications();
  const savedStops = useSavedStops();
  if (!stop) return null;
  const entry = savedStops.saved.find((s) => s.stop_id === stop.id);

  if (!session?.user?.id) {
    return (
      <div className="rounded-2xl border border-primary/20 bg-primary/[0.04] p-4">
        <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-primary">
          <MapPin className="h-3.5 w-3.5" />
          Watch {stop.name}
        </p>
        <p className="mt-1.5 text-sm text-foreground/90">
          Get a push alert right before your shuttle arrives at this stop.
        </p>
        <Button asChild size="sm" className="mt-2.5 h-8 gap-1.5 rounded-xl text-xs">
          <Link to="/login">
            <LogIn className="h-3.5 w-3.5" /> Sign in to watch
          </Link>
        </Button>
      </div>
    );
  }

  if (!push.supported) {
    return (
      <div className="rounded-2xl border border-border/70 bg-card p-4">
        <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          <Smartphone className="h-3.5 w-3.5" /> Notifications unavailable
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          Your browser doesn't support push notifications, so alerts can&apos;t be sent here.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-border/70 bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
          <MapPin className="h-3.5 w-3.5" /> Watch this stop
        </p>
        <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-bold text-primary">
          <Bell className="h-3 w-3" /> {stop.name}
        </span>
      </div>
      {push.error && (
        <p className="mt-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-700">
          {push.error}
        </p>
      )}

      <div className="mt-3 space-y-3">
        {!push.enabled && (
          <Button
            size="sm"
            className="h-9 w-full gap-1.5 rounded-xl"
            disabled={push.busy}
            onClick={() => push.enable()}
          >
            <BellRing className="h-4 w-4" />
            {push.busy ? "Enabling…" : "Turn on notifications"}
          </Button>
        )}

        <div className="flex items-center gap-3 rounded-xl border border-border/70 bg-background/40 p-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold">
              {entry ? "Watching this stop" : "Save this stop"}
            </p>
            <p className="text-[11px] text-muted-foreground">
              {entry
                ? `Alert me ${entry.minutes_before} min before arrival`
                : "Get alerted as a shuttle approaches"}
            </p>
          </div>
          {entry && (
            <Select
              value={String(entry.minutes_before)}
              onValueChange={(v) =>
                savedStops.updateMinutes(entry.id, Number(v))
              }
            >
              <SelectTrigger className="h-8 w-[104px] rounded-xl text-xs">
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
          )}
        </div>

        {entry ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 w-full gap-1.5 rounded-xl text-xs text-muted-foreground"
            onClick={() => savedStops.remove(entry.id)}
          >
            Stop watching {stop.name}
          </Button>
        ) : (
          <Button
            size="sm"
            className="h-9 w-full gap-1.5 rounded-xl"
            variant="outline"
            disabled={!push.enabled}
            onClick={() => savedStops.add(stop.id, 3)}
          >
            <Bell className="h-4 w-4" />
            Add {stop.name} to My stops
          </Button>
        )}
      </div>
    </div>
  );
}
