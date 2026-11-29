import type { Occupancy } from "./types";
import { UsersRound, UserPlus, AlertTriangle } from "lucide-react";
import type { LucideIcon } from "lucide-react";

export const OCCUPANCY_ORDER: Occupancy[] = ["low", "busy", "full"];

export const OCCUPANCY_META: Record<
  Occupancy,
  { label: string; icon: LucideIcon; chip: string; dot: string }
> = {
  low: {
    label: "Low",
    icon: UsersRound,
    chip: "bg-emerald-100 text-emerald-800",
    dot: "bg-emerald-500",
  },
  busy: {
    label: "Busy",
    icon: UserPlus,
    chip: "bg-amber-100 text-amber-800",
    dot: "bg-amber-500",
  },
  full: {
    label: "Full",
    icon: AlertTriangle,
    chip: "bg-red-100 text-red-700",
    dot: "bg-red-500",
  },
};

/** Standard color used on the map/bus markers for a given occupancy. */
export function occupancyColor(occupancy: Occupancy | null | undefined): string {
  switch (occupancy) {
    case "full":
      return "#dc2626";
    case "busy":
      return "#f59e0b";
    case "low":
      return "#10b981";
    default:
      return "";
  }
}
