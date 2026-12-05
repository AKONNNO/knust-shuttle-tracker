import { describe, expect, it } from "vitest";
import { buildBuildingsGeometry, disposeBuildingGeometry } from "../buildingsGeometry";
import type { OsmDataSet } from "../types";

// A tiny local-metres dataset (footprints in the XZ plane used by the scene).
const TWO_BUILDINGS: OsmDataSet = {
  buildings: [
    {
      id: "way/1",
      osmType: "way",
      osmId: 1,
      tags: { building: "yes" },
      rings: { outer: [[0, 0], [10, 0], [10, 10], [0, 10]], holes: [] },
    },
    {
      id: "way/2",
      osmType: "way",
      osmId: 2,
      tags: { building: "university" },
      rings: {
        outer: [[20, 0], [30, 0], [30, 10], [20, 10]],
        holes: [[[22, 2], [24, 2], [24, 4], [22, 4]]],
      },
    },
  ],
  roads: [],
  green: [],
  water: [],
};

describe("buildBuildingsGeometry", () => {
  it("round-trips both buildings into a merged mesh with per-building metadata", () => {
    const out = buildBuildingsGeometry(TWO_BUILDINGS, "light");

    expect(out.buildings).toHaveLength(2);
    expect(out.standalone.size).toBe(2);
    expect(out.standalone.has("way/1")).toBe(true);
    expect(out.standalone.has("way/2")).toBe(true);

    const meta1 = out.meta["way/1"];
    const meta2 = out.meta["way/2"];
    expect(meta1.osmType).toBe("way");
    expect(meta1.height).toBeGreaterThanOrEqual(2);
    expect(meta2.height).toBeGreaterThanOrEqual(2);
    expect(meta2.bucket).toBe("university");
    expect(meta1.color).toHaveLength(3);

    const merged = out.geometry;
    const position = merged.getAttribute("position");
    expect(position.count).toBeGreaterThan(0);
    expect(position.count % 3).toBe(0);

    // The face→building map covers every triangle in the merged mesh, and both
    // building indices appear (merge preserves the build order).
    expect(out.faceToBuilding).toHaveLength(Math.floor(position.count / 3));
    const seen = new Set([...out.faceToBuilding]);
    expect(seen.has(0)).toBe(true);
    expect(seen.has(1)).toBe(true);

    disposeBuildingGeometry(out);
  });

  it("handles an empty dataset without throwing", () => {
    const empty: OsmDataSet = { buildings: [], roads: [], green: [], water: [] };
    const out = buildBuildingsGeometry(empty, "dark");
    expect(out.buildings).toHaveLength(0);
    disposeBuildingGeometry(out);
  });
});
