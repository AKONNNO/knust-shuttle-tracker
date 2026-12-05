import { describe, expect, it } from "vitest";
import { parseOsmResponse, type OverpassResponse } from "../overpass";

const P = (lat: number, lon: number) => ({ lat, lon });

describe("parseOsmResponse", () => {
  it("parses a standalone building way into a closed outer ring", () => {
    const fixture: OverpassResponse = {
      elements: [
        {
          type: "way",
          id: 100,
          tags: { building: "yes" },
          geometry: [
            P(6.67, -1.57),
            P(6.67, -1.569),
            P(6.669, -1.569),
            P(6.669, -1.57),
            P(6.67, -1.57),
          ],
        },
      ],
    };

    const out = parseOsmResponse(fixture);
    expect(out.buildings).toHaveLength(1);
    expect(out.roads).toHaveLength(0);
    expect(out.green).toHaveLength(0);
    expect(out.water).toHaveLength(0);

    const b = out.buildings[0];
    expect(b.osmType).toBe("way");
    expect(b.id).toBe("way/100");
    expect(b.rings.outer).toHaveLength(4); // closing duplicate is dropped
    expect(b.rings.holes).toHaveLength(0);
  });

  it("parses a multipolygon building with a courtyard hole", () => {
    const fixture: OverpassResponse = {
      elements: [
        {
          type: "relation",
          id: 200,
          tags: { building: "yes" },
          members: [
            {
              type: "way",
              ref: 1,
              role: "outer",
              geometry: [P(0, 0), P(0, 1), P(1, 1), P(1, 0), P(0, 0)],
            },
            {
              type: "way",
              ref: 2,
              role: "inner",
              geometry: [P(0.25, 0.25), P(0.25, 0.75), P(0.75, 0.75), P(0.75, 0.25), P(0.25, 0.25)],
            },
          ],
        },
      ],
    };

    const out = parseOsmResponse(fixture);
    expect(out.buildings).toHaveLength(1);
    const b = out.buildings[0];
    expect(b.osmType).toBe("relation");
    expect(b.id).toBe("relation/200");
    expect(b.rings.outer).toHaveLength(4);
    expect(b.rings.holes).toHaveLength(1);
  });

  it("classifies road / green / water ground ways", () => {
    const fixture: OverpassResponse = {
      elements: [
        {
          type: "way",
          id: 300,
          tags: { highway: "residential" },
          geometry: [P(0, 0), P(0, 1), P(1, 1)],
        },
        {
          type: "way",
          id: 301,
          tags: { leisure: "park" },
          geometry: [P(0, 0), P(0, 1), P(1, 1), P(1, 0), P(0, 0)],
        },
        {
          type: "way",
          id: 302,
          tags: { natural: "water" },
          geometry: [P(0, 0), P(0, 1), P(1, 1), P(1, 0), P(0, 0)],
        },
      ],
    };

    const out = parseOsmResponse(fixture);
    expect(out.buildings).toHaveLength(0);
    expect(out.roads.map((r) => r.id)).toEqual(["way/300"]);
    expect(out.green.map((g) => g.id)).toEqual(["way/301"]);
    expect(out.water.map((w) => w.id)).toEqual(["way/302"]);
  });

  it("falls back to the longest closed member when outer members won't stitch", () => {
    const fixture: OverpassResponse = {
      elements: [
        {
          type: "relation",
          id: 400,
          tags: { building: "yes" },
          members: [
            {
              type: "way",
              ref: 1,
              role: "outer",
              geometry: [P(0, 0), P(0, 1), P(1, 1), P(1, 0), P(0, 0)],
            },
            {
              type: "way",
              ref: 2,
              role: "outer",
              // Disjoint closed ring — cannot be stitched with member 1.
              geometry: [P(5, 5), P(5, 6), P(6, 6), P(6, 5), P(5, 5)],
            },
          ],
        },
      ],
    };

    const out = parseOsmResponse(fixture);
    expect(out.buildings).toHaveLength(1);
    // stitchMembers fails (disjoint) → longestClosedMember picks the closed ring.
    expect(out.buildings[0].rings.outer).toHaveLength(4);
  });

  it("ignores member ways of relations so they aren't duplicated as standalone buildings", () => {
    const fixture: OverpassResponse = {
      elements: [
        {
          type: "relation",
          id: 500,
          tags: { building: "yes" },
          members: [{ type: "way", ref: 99, role: "outer", geometry: [P(0, 0), P(0, 1), P(1, 1), P(1, 0), P(0, 0)] }],
        },
        {
          type: "way",
          id: 99,
          tags: { building: "yes" },
          geometry: [P(0, 0), P(0, 1), P(1, 1), P(1, 0), P(0, 0)],
        },
      ],
    };

    const out = parseOsmResponse(fixture);
    expect(out.buildings).toHaveLength(1);
    expect(out.buildings[0].id).toBe("relation/500");
  });
});
