import { describe, expect, it } from "vitest";
import {
  parseLevels,
  parsePositiveMeters,
  resolveBuildingHeight,
  resolveHeightForTags,
} from "../height";

describe("parsePositiveMeters", () => {
  it("parses plain metre values", () => {
    expect(parsePositiveMeters("12")).toBe(12);
    expect(parsePositiveMeters("12.5 m")).toBe(12.5);
    expect(parsePositiveMeters(" 8m ")).toBe(8);
  });

  it("rejects junk / non-positive values", () => {
    expect(parsePositiveMeters("abc")).toBeNull();
    expect(parsePositiveMeters("0")).toBeNull();
    expect(parsePositiveMeters("")).toBeNull();
    expect(parsePositiveMeters(undefined)).toBeNull();
  });
});

describe("parseLevels", () => {
  it("parses sensible level counts", () => {
    expect(parseLevels("4")).toBe(4);
    expect(parseLevels("1")).toBe(1);
  });

  it("rejects junk and caps absurd values", () => {
    expect(parseLevels("0")).toBeNull();
    expect(parseLevels("-2")).toBeNull();
    expect(parseLevels("abc")).toBeNull();
    expect(parseLevels("100")).toBe(40); // skyscraper guard
    expect(parseLevels(undefined)).toBeNull();
  });
});

describe("resolveBuildingHeight", () => {
  it("uses the explicit height first (clamped 2..80)", () => {
    expect(resolveBuildingHeight({ height: "14" }, 1, 0.5)).toBe(14);
    expect(resolveBuildingHeight({ height: "200" }, 1, 0.5)).toBe(80);
    expect(resolveBuildingHeight({ height: "1" }, 1, 0.5)).toBe(2);
  });

  it("falls back to building:levels * 3.2", () => {
    expect(resolveBuildingHeight({ "building:levels": "5" }, 1, 0.5)).toBe(16);
  });

  it("applies deterministic jitter around the typed default when nothing is tagged", () => {
    // default bucket defaultHeight = 10 → 0.8x / 1.2x
    expect(resolveBuildingHeight({}, 1, 0)).toBe(8);
    expect(resolveBuildingHeight({}, 1, 1)).toBe(12);
    // university bucket defaultHeight = 13 → 0.8x
    expect(resolveBuildingHeight({ building: "university" }, 1, 0)).toBe(10.4);
  });
});

describe("resolveHeightForTags", () => {
  it("always returns a stable positive height", () => {
    for (const osmId of [1, 2, 12345]) {
      const h = resolveHeightForTags({}, osmId);
      expect(h).toBeGreaterThanOrEqual(3);
      expect(h).toBeLessThanOrEqual(13 * 1.2 + 1e-6);
      // Deterministic per id.
      expect(resolveHeightForTags({}, osmId)).toBe(h);
    }
  });
});
