// Shared helpers for the 3D campus view: view-mode persistence and the scene
// colour palette that follows the existing light/dark map-mode toggle.

import type { BuildingType } from "@/lib/osm/buildingPalette";
import { buildingStyle } from "@/lib/osm/buildingPalette";
import { CAMPUS_CENTER } from "@/lib/constants";
import { createProjector, projectLngLat } from "@/lib/osm/projection";

export const TRACKER_VIEW_KEY = "tracker-view";

const CAMPUS_PROJ = createProjector(CAMPUS_CENTER.lat, CAMPUS_CENTER.lng);

/**
 * Project [lat, lng] to world [x, z]. Building geometry maps a footprint at
 * local (x, z_local) to world (x, -z_local); this applies the same flip so
 * transit aligns exactly with the blocks.
 */
export function projectToWorld(lat: number, lng: number): [number, number] {
  const [x, zl] = projectLngLat(lng, lat, CAMPUS_PROJ);
  return [x, -zl];
}

export type TrackerView = "2d" | "3d";

export function getInitialTrackerView(): TrackerView {
  return localStorage.getItem(TRACKER_VIEW_KEY) === "3d" ? "3d" : "2d";
}

export interface ScenePalette {
  background: string;
  ground: string;
  road: string;
  green: string;
  water: string;
  fog: string;
  accent: string;
  shadow: string;
}

export const SCENE_PALETTE: Record<"light" | "dark", ScenePalette> = {
  light: {
    background: "#d9e6da",
    ground: "#c7d9c4",
    road: "#b9bdbe",
    green: "#a7cb8f",
    water: "#9cc4e2",
    fog: "#d9e6da",
    accent: "#0f7c41",
    shadow: "#0f2f1d",
  },
  dark: {
    background: "#0d1f16",
    ground: "#16281f",
    road: "#2c3430",
    green: "#24452b",
    water: "#17384e",
    fog: "#0d1f16",
    accent: "#3fbf6f",
    shadow: "#000000",
  },
};

/** Convenience: style (colour) for a building bucket in the given mode. */
export function bucketStyle(bucket: BuildingType, mode: "light" | "dark") {
  return buildingStyle(bucket, mode);
}
