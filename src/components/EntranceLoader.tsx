import { useEffect, useState } from "react";
import { Bus, MapPin } from "lucide-react";

const STORAGE_KEY = "knust-shuttle-entrance-seen";
const DURATION = 5000; // ms

const STATUS_MSGS = [
  "Warming up the engine…",
  "Connecting to campus network…",
  "Locating shuttles on the map…",
  "Almost ready to roll…",
];

/**
 * Full-screen brand cloak shown once per visit (new session) for ~5s,
 * then it fades out and never reappears until the next time the site
 * is entered anew (new tab / new session).
 */
export function EntranceLoader() {
  // If we've already welcomed this session, render nothing at all.
  const [visible, setVisible] = useState(() => {
    if (typeof window === "undefined") return false;
    return !sessionStorage.getItem(STORAGE_KEY);
  });
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState(0);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (!visible) return;

    const tick = window.setInterval(() => {
      setProgress((p) => Math.min(100, p + 1));
    }, DURATION / 100);

    const statusTick = window.setInterval(() => {
      setStatus((s) => (s + 1) % STATUS_MSGS.length);
    }, DURATION / STATUS_MSGS.length);

    const fadeOut = window.setTimeout(() => {
      window.clearInterval(tick);
      window.clearInterval(statusTick);
      setLeaving(true);
      window.setTimeout(() => {
        sessionStorage.setItem(STORAGE_KEY, "1");
        setVisible(false);
      }, 500);
    }, DURATION);

    return () => {
      window.clearInterval(tick);
      window.clearInterval(statusTick);
      window.clearTimeout(fadeOut);
    };
  }, [visible]);

  if (!visible) return null;

  return (
    <div
      className={`fixed inset-0 z-[100] overflow-hidden bg-[#0E3B26] text-[#F6EFDD] transition-opacity duration-500 ${
        leaving ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
    >
      {/* Soft depth blobs */}
      <div className="pointer-events-none absolute -left-40 top-1/4 h-96 w-96 rounded-full bg-[#164A2E] blur-3xl" />
      <div className="pointer-events-none absolute -right-40 bottom-1/4 h-96 w-96 rounded-full bg-[#133F27] blur-3xl" />

      <div className="relative flex h-full w-full flex-col items-center justify-center gap-10 px-6">
        {/* Brand */}
        <div className="animate-in fill-mode-both fade-in slide-in-from-bottom-3 text-center duration-700">
          <p className="text-xl font-extrabold tracking-tight">KNUST Shuttle</p>
          <p className="mt-1 text-[11px] font-semibold uppercase tracking-[0.3em] text-[#F6EFDD]/60">
            Campus Transit Live
          </p>
        </div>

        {/* Bus visual */}
        <div className="relative animate-in fill-mode-both zoom-in-95 duration-700 delay-150">
          <span className="absolute -inset-6 animate-ping rounded-full bg-[#3B8E5F]/30" />
          <span className="absolute -inset-6 rounded-full bg-[#3B8E5F]/10" />
          <div className="relative grid h-24 w-24 animate-float place-items-center rounded-[1.75rem] bg-[#F5A623] text-[#3A2606] shadow-[0_24px_60px_-16px_rgba(245,166,35,0.55)] max-sm:h-20 max-sm:w-20">
            <Bus className="h-12 w-12 max-sm:h-10 max-sm:w-10" />
          </div>
          <span className="absolute -right-2 -top-2 grid h-9 w-9 animate-bounce place-items-center rounded-xl bg-[#F6EFDD] text-[#0E3B26] shadow-lg">
            <MapPin className="h-4 w-4" />
          </span>
        </div>

        {/* Progress */}
        <div className="w-full max-w-sm animate-in fill-mode-both fade-in duration-700 delay-300">
          <div className="mb-2.5 flex items-center justify-between gap-4">
            <span className="truncate text-xs font-bold uppercase tracking-[0.2em] text-[#F6EFDD]/70">
              {STATUS_MSGS[status]}
            </span>
            <span className="shrink-0 text-sm font-extrabold tabular-nums text-[#F5A623]">
              {Math.round(progress)}%
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-[#F6EFDD]/10">
            <div
              className="h-full rounded-full bg-[#F5A623] transition-[width] duration-100 ease-linear"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
