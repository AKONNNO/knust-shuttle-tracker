import { useState } from "react";
import { Megaphone, X } from "lucide-react";
import { useAnnouncements } from "@/hooks/useAnnouncements";

const DISMISS_KEY = "shuttle-dismissed-announcements";

/** Top-of-page banner showing the latest active service announcement. */
export function AnnouncementBanner() {
  const { announcements } = useAnnouncements();
  const [dismissed, setDismissed] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(DISMISS_KEY);
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });

  const visible = announcements.filter((a) => !dismissed.includes(a.id)).slice(0, 1);
  if (!visible.length) return null;
  const a = visible[0];

  const close = () => {
    const next = [...dismissed, a.id];
    setDismissed(next);
    try {
      localStorage.setItem(DISMISS_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="flex items-start gap-2.5 rounded-2xl border border-amber-300/50 bg-amber-50 px-3.5 py-2.5 text-amber-900">
      <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-amber-500/15 text-amber-700">
        <Megaphone className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold leading-snug">{a.title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-amber-800/90">{a.message}</p>
      </div>
      <button
        onClick={close}
        aria-label="Dismiss announcement"
        className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-lg text-amber-700/70 hover:bg-amber-500/15 hover:text-amber-900"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
