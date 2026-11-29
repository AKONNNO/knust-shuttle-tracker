import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Announcement } from "@/lib/types";

interface AnnouncementsState {
  announcements: Announcement[];
  loading: boolean;
  reload: () => Promise<void>;
}

/** Active (currently visible) service announcements, kept live via realtime. */
export function useAnnouncements(): AnnouncementsState {
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from("announcements")
      .select("id, title, message, starts_at, ends_at, is_active, created_by, created_at")
      .eq("is_active", true)
      .lte("starts_at", now)
      .or(`ends_at.is.null,ends_at.gte.${now}`)
      .order("starts_at", { ascending: true });
    if (!error) setAnnouncements((data ?? []) as Announcement[]);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
    const chan = supabase
      .channel("announcements-live")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "announcements" },
        () => load()
      )
      .subscribe();
    return () => {
      supabase.removeChannel(chan);
    };
  }, [load]);

  return { announcements, loading, reload: load };
}
