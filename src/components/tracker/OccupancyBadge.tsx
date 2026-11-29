import type { Occupancy } from "@/lib/types";
import { OCCUPANCY_META } from "@/lib/occupancy";

/** Compact color-coded crowdedness pill (green low / amber busy / red full). */
export function OccupancyBadge({
  occupancy,
  size = "sm",
}: {
  occupancy: Occupancy | null | undefined;
  size?: "xs" | "sm" | "md";
}) {
  if (!occupancy) return null;
  const meta = OCCUPANCY_META[occupancy];
  const Icon = meta.icon;
  const pad =
    size === "xs" ? "px-1.5 py-0.5 text-[10px] gap-1" : size === "md" ? "px-2.5 py-1 text-xs gap-1.5" : "px-2 py-0.5 text-[10px] gap-1";
  return (
    <span
      title={`${meta.label} — reported by the driver`}
      className={`inline-flex items-center rounded-full font-bold uppercase tracking-wide ${meta.chip} ${pad}`}
    >
      <Icon className={size === "xs" ? "h-2.5 w-2.5" : "h-3.5 w-3.5"} />
      {meta.label}
    </span>
  );
}
