import { describe, expect, it } from "vitest";
import {
  computeNextStop,
  etaSeconds,
  formatDuration,
  routeTravelDistance,
} from "../geo";
import type { Stop, TriPoint } from "../types";

// A straight east-west line on the equator (lat 0) keeps the math simple:
// 1 degree of longitude ≈ 111,194.93 m.
const DEG_M = 2 * 6371000 * Math.asin(Math.sin((0.5 * Math.PI) / 180));
const LINE: TriPoint[] = [
  { lat: 0, lng: 0 },
  { lat: 0, lng: 1 },
  { lat: 0, lng: 2 },
  { lat: 0, lng: 3 },
  { lat: 0, lng: 4 },
];

function makeStops(...lngs: number[]): Stop[] {
  return lngs.map((lng, i) => ({
    id: `s${i}`,
    name: `S${i}`,
    lat: 0,
    lng,
    created_by: null,
    created_at: "",
  }));
}

const STOPS = makeStops(1, 2, 3, 4);
const pt = (lng: number): TriPoint => ({ lat: 0, lng });

function expectNear(actual: number, expected: number, tol = 10) {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol);
}

describe("computeNextStop", () => {
  it("wraps around on a loop route after the last stop", () => {
    // Bus at 4.4 clamps to the polyline end (4.0); on a loop the next stop is
    // the first one, one degree ahead around the loop.
    const res = computeNextStop(pt(4.4), LINE, STOPS, true)!;
    expect(res.nextIndex).toBe(0);
    expect(res.stops[0].stop.id).toBe("s0");
    expect(res.done).toBe(false);
    expectNear(res.remainingToNext, DEG_M);
  });

  it("applies hysteresis so a bus at a stop targets the following stop", () => {
    const res = computeNextStop(pt(1), LINE, STOPS, true)!;
    expect(res.nextIndex).toBe(1);
    expect(res.stops[1].stop.id).toBe("s1");
  });

  it("marks the route as done when a one-way bus passes the final stop", () => {
    // Final stop sits before the polyline end (lng 3 of 0..4) so a clamped
    // position past it still registers as "done".
    const shortStops = makeStops(1, 2, 3);
    const res = computeNextStop(pt(4.4), LINE, shortStops, false)!;
    expect(res.nextIndex).toBe(shortStops.length - 1);
    expect(res.done).toBe(true);
    expect(res.remainingToNext).toBe(0);
  });

  it("picks the normal next stop on a one-way route", () => {
    const res = computeNextStop(pt(2.3), LINE, STOPS, false)!;
    expect(res.nextIndex).toBe(2);
    expect(res.done).toBe(false);
  });

  it("returns null for degenerate input", () => {
    expect(computeNextStop(pt(1), LINE, [], true)).toBeNull();
    expect(computeNextStop(pt(1), [pt(0)], STOPS, true)).toBeNull();
  });
});

describe("routeTravelDistance", () => {
  it("wraps around on a loop instead of reporting 'passed'", () => {
    const res = routeTravelDistance(pt(4), pt(0.5), LINE, true)!;
    expect(res.passed).toBe(false);
    expectNear(res.remainingM, 0.5 * DEG_M);
  });

  it("reports a passed destination on a one-way route", () => {
    const res = routeTravelDistance(pt(4), pt(0.5), LINE, false)!;
    expect(res.passed).toBe(true);
    expect(res.remainingM).toBe(0);
  });

  it("measures forward distance on a one-way route", () => {
    const res = routeTravelDistance(pt(0.5), pt(2), LINE, false)!;
    expect(res.passed).toBe(false);
    expectNear(res.remainingM, 1.5 * DEG_M);
  });
});

describe("etaSeconds", () => {
  it("divides metres by speed", () => {
    expect(etaSeconds(800, 8)).toBe(100);
    expect(etaSeconds(1000, 12.5)).toBe(80);
  });

  it("falls back to the cruise speed when speed is missing or slow", () => {
    expect(etaSeconds(800, 0)).toBe(100);
    expect(etaSeconds(800, null)).toBe(100);
    expect(etaSeconds(800, undefined)).toBe(100);
  });

  it("returns 0 for zero/negative distances", () => {
    expect(etaSeconds(0, 8)).toBe(0);
    expect(etaSeconds(-5, 8)).toBe(0);
  });
});

describe("formatDuration", () => {
  it("formats seconds, minutes and hours", () => {
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(59)).toBe("59s");
    expect(formatDuration(60)).toBe("1 min");
    expect(formatDuration(90)).toBe("1 min");
    expect(formatDuration(3660)).toBe("1 hr 1 min");
  });
});
