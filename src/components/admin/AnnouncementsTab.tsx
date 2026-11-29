import { useEffect, useState } from "react";
import { Megaphone, Plus, Trash2, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Announcement } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";

function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function AnnouncementsTab() {
  const [items, setItems] = useState<Announcement[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");

  const load = async () => {
    const { data, error } = await supabase
      .from("announcements")
      .select("id, title, message, starts_at, ends_at, is_active, created_by, created_at")
      .order("created_at", { ascending: false });
    if (!error) setItems((data ?? []) as Announcement[]);
    setLoading(false);
  };

  useEffect(() => {
    load();
  }, []);

  const create = async () => {
    if (!title.trim() || !message.trim() || !startsAt) {
      toast.error("Title, message and a start time are required.");
      return;
    }
    setSaving(true);
    const { error } = await supabase.from("announcements").insert({
      title: title.trim(),
      message: message.trim(),
      starts_at: new Date(startsAt).toISOString(),
      ends_at: endsAt ? new Date(endsAt).toISOString() : null,
      is_active: true,
    });
    setSaving(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Announcement published — students see it instantly.");
    setTitle("");
    setMessage("");
    setStartsAt("");
    setEndsAt("");
    load();
  };

  const toggle = async (a: Announcement) => {
    const { error } = await supabase
      .from("announcements")
      .update({ is_active: !a.is_active })
      .eq("id", a.id);
    if (error) toast.error(error.message);
    else load();
  };

  const remove = async (id: string) => {
    const { error } = await supabase.from("announcements").delete().eq("id", id);
    if (error) toast.error(error.message);
    else load();
  };

  return (
    <div className="space-y-5">
      <div className="rounded-3xl border border-border/70 bg-card p-5 shadow-sm">
        <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-primary">
          <Megaphone className="h-3.5 w-3.5" />
          New announcement
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Input placeholder="Headline — e.g. “Sunday service reduced”" value={title} onChange={(e) => setTitle(e.target.value)} className="rounded-xl" />
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs text-muted-foreground">
              Starts
              <Input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className="mt-1 rounded-xl" />
            </label>
            <label className="text-xs text-muted-foreground">
              Ends (optional)
              <Input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className="mt-1 rounded-xl" />
            </label>
          </div>
        </div>
        <Textarea placeholder="Details students should know…" value={message} onChange={(e) => setMessage(e.target.value)} rows={3} className="mt-3 rounded-xl" />
        <div className="mt-3 flex justify-end">
          <Button onClick={create} disabled={saving} className="gap-1.5 rounded-xl">
            {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Publish
          </Button>
        </div>
      </div>

      <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
        <Megaphone className="h-3.5 w-3.5" />
        All announcements
      </p>
      {loading ? (
        <div className="grid place-items-center rounded-3xl border border-border/70 bg-card py-16 text-muted-foreground">
          <LoaderCircle className="h-6 w-6 animate-spin" />
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-border bg-card/60 p-8 text-center text-sm text-muted-foreground">
          No announcements yet — publish your first service update above.
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((a) => {
            const live = a.is_active;
            const starts = new Date(a.starts_at).toLocaleString(undefined, {
              month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
            });
            const ends = a.ends_at
              ? new Date(a.ends_at).toLocaleString(undefined, {
                  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
                })
              : null;
            return (
              <div key={a.id} className="flex items-start gap-3 rounded-2xl border border-border/70 bg-card p-4 shadow-sm">
                <span className={"mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl " + (live ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground")}>
                  <Megaphone className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-bold leading-tight">{a.title}</p>
                    <span className={"rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide " + (live ? "bg-emerald-100 text-emerald-800" : "bg-zinc-100 text-zinc-500")}>
                      {live ? "Live" : "Paused"}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">{a.message}</p>
                  <p className="mt-1.5 text-[11px] text-muted-foreground">
                    {starts}{ends ? ` → ${ends}` : " · no end time"}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Switch checked={live} onCheckedChange={() => toggle(a)} aria-label="Active" />
                  <Button variant="ghost" size="icon" className="h-8 w-8 rounded-xl text-muted-foreground hover:text-destructive" onClick={() => remove(a.id)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
