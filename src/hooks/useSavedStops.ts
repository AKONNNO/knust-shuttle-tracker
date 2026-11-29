import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import type { SavedStop, Stop } from "@/lib/types";

export interface SavedStopWithStop extends SavedStop {
  stop: Pick<Stop, "id" | "name" | "lat" | "lng"> | null;
}

export interface SavedStopsState {
  saved: SavedStopWithStop[];
  loading: boolean;
  error: string | null;
  isSaved: (stopId: string) => boolean;
  /** Add (or update) a watched stop. Returns the created/updated row. */
  add: (stopId: string, minutesBefore: number) => Promise<SavedStopWithStop | null>;
  updateMinutes: (savedId: string, minutesBefore: number) => Promise<void>;
  remove: (savedId: string) => Promise<void>;
  reload: () => Promise<void>;
}

export function useSavedStops(): SavedStopsState {
  const { session } = useAuth();
  const [saved, setSaved] = useState<SavedStopWithStop[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session?.user.id) {
      setSaved([]);
      return;
    }
    setLoading(true);
    const { data, error: err } = await supabase
      .from("saved_stops")
      .select("id, user_id, stop_id, minutes_before, created_at, stops(id, name, lat, lng)")
      .eq("user_id", session.user.id)
      .order("created_at");
    if (err) setError(err.message);
    else
      setSaved(
        (data ?? []).map((r) => ({
          id: r.id,
          user_id: r.user_id,
          stop_id: r.stop_id,
          minutes_before: r.minutes_before,
          created_at: r.created_at,
          stop: (r.stops as Stop | null) ?? null,
        }))
      );
    setLoading(false);
  }, [session?.user?.id]);

  useEffect(() => {
    load();
  }, [load]);

  const add = useCallback(
    async (stopId: string, minutesBefore: number): Promise<SavedStopWithStop | null> => {
      if (!session?.user.id) return null;
      const clamp = Math.max(1, Math.min(30, minutesBefore));
      const { data, error: err } = await supabase
        .from("saved_stops")
        .upsert(
          { user_id: session.user.id, stop_id: stopId, minutes_before: clamp },
          { onConflict: "user_id,stop_id" }
        )
        .select("id, user_id, stop_id, minutes_before, created_at, stops(id, name, lat, lng)")
        .single();
      if (err) {
        setError(err.message);
        return null;
      }
      const row: SavedStopWithStop = {
        id: data.id,
        user_id: data.user_id,
        stop_id: data.stop_id,
        minutes_before: data.minutes_before,
        created_at: data.created_at,
        stop: (data.stops as Stop | null) ?? null,
      };
      setSaved((cur) => {
        const rest = cur.filter((s) => s.stop_id !== stopId);
        return [...rest, row].sort((a, b) => a.stop_id.localeCompare(b.stop_id));
      });
      return row;
    },
    [session?.user?.id]
  );

  const updateMinutes = useCallback(async (savedId: string, minutesBefore: number) => {
    const clamp = Math.max(1, Math.min(30, minutesBefore));
    const { error: err } = await supabase
      .from("saved_stops")
      .update({ minutes_before: clamp })
      .eq("id", savedId);
    if (err) setError(err.message);
    else setSaved((cur) => cur.map((s) => (s.id === savedId ? { ...s, minutes_before: clamp } : s)));
  }, []);

  const remove = useCallback(async (savedId: string) => {
    const { error: err } = await supabase.from("saved_stops").delete().eq("id", savedId);
    if (err) setError(err.message);
    else setSaved((cur) => cur.filter((s) => s.id !== savedId));
  }, []);

  const isSaved = useCallback(
    (stopId: string) => saved.some((s) => s.stop_id === stopId),
    [saved]
  );

  return useMemo(
    () => ({ saved, loading, error, isSaved, add, updateMinutes, remove, reload: load }),
    [saved, loading, error, isSaved, add, updateMinutes, remove, load]
  );
}
