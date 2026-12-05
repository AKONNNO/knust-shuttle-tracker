import { useEffect, useMemo, useState } from "react";
import * as L from "leaflet";
import { Box, MapPin, Route as RouteIcon, Search } from "lucide-react";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Button } from "@/components/ui/button";
import type { Stop } from "@/lib/types";
import type { RouteEntity } from "@/hooks/useRoutes";

interface StopSearchCommandProps {
  stops: Stop[];
  routes: RouteEntity[];
  colorFor: Record<string, string>;
  map: L.Map | null;
  onSelectStop: (stopId: string) => void;
  onSelectRoute: (routeId: string) => void;
  onOpenR3F?: () => void;
}

/**
 * Cmd/Ctrl+K command palette for the tracker: jump straight to a stop or
 * filter the map to a route by typing its name.
 */
export function StopSearchCommand({
  stops,
  routes,
  colorFor,
  map,
  onSelectStop,
  onSelectRoute,
  onOpenR3F,
}: StopSearchCommandProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const q = query.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!q) return { stops: [], routes: [] };
    return {
      stops: stops.filter((s) => s.name.toLowerCase().includes(q)).slice(0, 9),
      routes: routes.filter((r) => r.name.toLowerCase().includes(q)).slice(0, 5),
    };
  }, [q, stops, routes]);

  const showR3FCommand = !!onOpenR3F && q.includes("r3f");

  return (
    <>
      <Button
        variant="outline"
        className="h-10 w-full sm:w-72 justify-start gap-2 rounded-xl border-border/70 bg-card/70 text-muted-foreground shadow-sm backdrop-blur"
        onClick={() => setOpen(true)}
      >
        <Search className="h-4 w-4" />
        <span className="text-sm font-medium">Search stops, routes…</span>
        <kbd className="ml-auto hidden h-5 items-center gap-0.5 rounded-md border border-border bg-muted px-1.5 font-sans text-[10px] font-semibold text-muted-foreground sm:inline-flex">
          Ctrl K
        </kbd>
      </Button>

      <CommandDialog open={open} onOpenChange={setOpen}>
        <CommandInput placeholder="Search stops and routes…" value={query} onValueChange={setQuery} />
        <CommandList>
          {!q ? (
            <CommandEmpty>Type to find a stop or route.</CommandEmpty>
          ) : matches.stops.length === 0 && matches.routes.length === 0 && !showR3FCommand ? (
            <CommandEmpty>No results for "{query}".</CommandEmpty>
          ) : null}
          {showR3FCommand && (
            <>
              <CommandGroup heading="Views">
                <CommandItem
                  value="r3f-scene"
                  onSelect={() => {
                    setOpen(false);
                    onOpenR3F!();
                  }}
                >
                  <Box className="h-4 w-4 text-amber-500" />
                  <span className="font-semibold">Open R3F 3D campus scene</span>
                </CommandItem>
              </CommandGroup>
              {(matches.stops.length > 0 || matches.routes.length > 0) && <CommandSeparator />}
            </>
          )}
          {matches.stops.length > 0 && (
            <>
              <CommandGroup heading="Stops">
                {matches.stops.map((s) => (
                  <CommandItem
                    key={s.id}
                    value={`stop:${s.name}`}
                    onSelect={() => {
                      setOpen(false);
                      onSelectStop(s.id);
                      if (map) map.flyTo([s.lat, s.lng], Math.max(map.getZoom(), 16), { duration: 0.9 });
                    }}
                  >
                    <MapPin className="h-4 w-4 text-primary" />
                    <span className="font-semibold">{s.name}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandSeparator />
            </>
          )}
          {matches.routes.length > 0 && (
            <CommandGroup heading="Routes">
              {matches.routes.map((r) => (
                <CommandItem
                  key={r.id}
                  value={`route:${r.name}`}
                  onSelect={() => {
                    setOpen(false);
                    onSelectRoute(r.id);
                  }}
                >
                  <RouteIcon className="h-4 w-4" style={{ color: colorFor[r.id] }} />
                  <span className="font-semibold">{r.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </CommandDialog>
    </>
  );
}
