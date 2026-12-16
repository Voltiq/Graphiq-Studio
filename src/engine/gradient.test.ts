import { describe, expect, it } from "vitest";
import { colorAt, resolveStops, type GradientStop } from "./gradient";

const P: [number, number, number] = [255, 0, 0];
const S: [number, number, number] = [0, 0, 255];

describe("gradient stops", () => {
  it("works out primary and secondary and sorts by place", () => {
    const stops: GradientStop[] = [
      { at: 1, color: "secondary", alpha: 1 },
      { at: 0, color: "primary", alpha: 0.5 },
    ];
    expect(resolveStops(stops, P, S)).toEqual([
      { at: 0, c: [255, 0, 0, 0.5] },
      { at: 1, c: [0, 0, 255, 1] },
    ]);
  });

  it("mixes between the stops either side and holds the end colours past them", () => {
    const r = resolveStops(
      [
        { at: 0.2, color: [0, 0, 0], alpha: 1 },
        { at: 0.6, color: [200, 100, 0], alpha: 1 },
      ],
      P,
      S,
    );
    expect(colorAt(r, 0)).toEqual([0, 0, 0, 1]);
    colorAt(r, 0.4).forEach((v, i) => expect(v).toBeCloseTo([100, 50, 0, 1][i]));
    expect(colorAt(r, 1)).toEqual([200, 100, 0, 1]);
  });

  it("keeps the colour when fading to transparent, instead of darkening", () => {
    const r = resolveStops(
      [
        { at: 0, color: "primary", alpha: 1 },
        { at: 1, color: [0, 0, 0], alpha: 0 },
      ],
      P,
      S,
    );
    const mid = colorAt(r, 0.5);
    expect(mid[3]).toBeCloseTo(0.5);
    expect(mid[0]).toBeCloseTo(255);
  });

  it("falls back to primary to secondary with no stops", () => {
    expect(resolveStops([], P, S).map((s) => s.c)).toEqual([
      [255, 0, 0, 1],
      [0, 0, 255, 1],
    ]);
  });
});
