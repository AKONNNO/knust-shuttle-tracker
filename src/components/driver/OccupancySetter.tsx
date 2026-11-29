import { useEffect, useState } from "react";
import { Check, LoaderCircle, UsersRound } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Occupancy } from "@/lib/types";
import { OCCUPANCY_META, OCCUPANCY_ORDER } from "@/lib/occupancy";

/**
 * One-tap fullness selector for drivers. Writes to bus_locations.occupancy,
 * which flows to the tracker over realtime.
 */
export function OccupancySetter({ busId }: { busId: string }) {
  const [current, setCurrent] = useState<Occupancy | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<Occupancy | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    supabase
      .from("bus_locations")
      .select("occupancy")
      .eq("bus_id", busId)
      .maybeSingle()
      .then(({ data }) => {
        if (!active) return;
        setCurrent((data?.occupancy ?? null) as Occupancy | null);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [busId]);

  const setOccupancy = async (value: Occupancy) => {
    setSaving(value);
    const { error } = await supabase
      .from("bus_locations")
      .update({ occupancy: value })
      .eq("bus_id", busId);
    setSaving(null);
    if (error) {
      toast.error("Could not update fullness. Try again.");
      return;
    }
    setCurrent(value);
    toast.success(`Marked as ${OCCUPANCY_META[value].label.toLowerCase()} — students can see it now.`);
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
        <LoaderCircle className="h-4 w-4 animate-spin" /> Loading fullness…
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-border/70 bg-background/40 p-3.5">
      <p className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
        <UsersRound className="h-3.5 w-3.5" /> How full is the shuttle?
      </p>
      <div className="mt-2.5 grid grid-cols-3 gap-2">
        {OCCUPANCY_ORDER.map((o) => {
          const meta = OCCUPANCY_META[o];
          const Icon = meta.icon;
          const selected = current === o;
          return (
            <button
              key={o}
              onClick={() => setOccupancy(o)}
              disabled={saving !== null}
              className={
                selected
                  ? `relative flex flex-col items-center gap-1 rounded-xl border-transparent px-2 py-2.5 text-[11px] font-bold shadow-sm ring-2 ${
                      o === "busy"
                        ? " ring-amber-400 bg-amber-50 text-amber-900"
                        : o === "full"
                          ? " ring-red-400 bg-red-50 text-red-800"
                          : " ring-emerald-400 bg-emerald-50 text-emerald-900"
                    }`
                  : "relative flex flex-col items-center gap-1 rounded-xl border border-border/70 bg-card px-2 py-2.5 text-[11px] font-bold text-muted-foreground transition-all hover:border-border hover:text-foreground"
              }
            >
              {saving === o ? (
                <LoaderCircle className="h-4 w-4 animate-spin" />
              ) : (
                <Icon className="h-4 w-4" />
              )}
              {meta.label}
              {selected && (
                <span className="absolute -right-1 -top-1 grid h-4 w-4 place-items-center rounded-full bg-foreground text-background">
                  <Check className="h-2.5 w-2.5" />
                </span>
              )}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-[11px] text-muted-foreground">
        {current ? `Currently reported: ${OCCUPANCY_META[current].label}` : "Tap to report seat availability."}
      </p>
    </div>
  );
}
