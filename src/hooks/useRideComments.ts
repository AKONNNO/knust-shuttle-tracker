import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { RideComment } from "@/lib/types";

const COMMENT_SELECT = "id, bus_id, user_id, author_name, body, created_at";

interface RideCommentsState {
  comments: RideComment[];
  loading: boolean;
  sending: boolean;
  addComment: (body: string, authorName: string | null) => Promise<boolean>;
  removeComment: (id: string) => Promise<void>;
}

/** Merge + dedupe by id, sorted newest-first, capped so the thread stays light. */
function mergeComments(current: RideComment[], incoming: RideComment[]): RideComment[] {
  const map = new Map<string, RideComment>();
  for (const c of incoming) if (c?.id) map.set(c.id, c);
  for (const c of current) if (c?.id && !map.has(c.id)) map.set(c.id, c);
  return [...map.values()]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, 50);
}

/**
 * Live comment thread for a single ride (bus). Subscribes to realtime inserts
 * and deletes, and reconciles any dropped events with a slow poll. New rows are
 * always merged (never replacing the thread), so a just-posted remark can't be
 * wiped out by a stale initial fetch racing against the insert.
 */
export function useRideComments(busId: string | null): RideCommentsState {
  const [comments, setComments] = useState<RideComment[]>([]);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    if (!busId) {
      setComments([]);
      setLoading(false);
      return;
    }
    const { data, error } = await supabase
      .from("ride_comments")
      .select(COMMENT_SELECT)
      .eq("bus_id", busId)
      .order("created_at", { ascending: false })
      .limit(50);
    if (!error) setComments((prev) => mergeComments(prev, (data ?? []) as RideComment[]));
    setLoading(false);
  }, [busId]);

  useEffect(() => {
    setLoading(true);
    load();

    if (!busId) return;

    const chan = supabase
      .channel(`ride-comments-${busId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "ride_comments",
          filter: `bus_id=eq.${busId}`,
        },
        (payload) => {
          if (payload.eventType === "INSERT") {
            const row = payload.new as RideComment | null;
            if (row?.id) setComments((prev) => mergeComments(prev, [row]));
          } else if (payload.eventType === "DELETE") {
            const id = (payload.old as { id?: string } | null)?.id;
            if (id) setComments((prev) => prev.filter((c) => c.id !== id));
          }
        }
      )
      .subscribe();

    // Safety net: re-sync with the source of truth so no event is ever lost.
    const poll = window.setInterval(load, 20_000);

    return () => {
      supabase.removeChannel(chan);
      window.clearInterval(poll);
    };
  }, [busId, load]);

  const addComment = useCallback(
    async (body: string, authorName: string | null): Promise<boolean> => {
      if (!busId || !body.trim()) return false;
      setSending(true);
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        setSending(false);
        return false;
      }
      const { data, error } = await supabase
        .from("ride_comments")
        .insert({
          bus_id: busId,
          user_id: user.id,
          author_name: authorName,
          body: body.trim(),
        })
        .select(COMMENT_SELECT)
        .single();
      setSending(false);
      if (!error && data) {
        setComments((prev) => mergeComments(prev, [data as RideComment]));
      }
      return !error;
    },
    [busId]
  );

  const removeComment = useCallback(async (id: string) => {
    const { error } = await supabase.from("ride_comments").delete().eq("id", id);
    if (!error) setComments((prev) => prev.filter((c) => c.id !== id));
  }, []);

  return { comments, loading, sending, addComment, removeComment };
}
