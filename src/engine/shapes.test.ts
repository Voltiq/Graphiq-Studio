import { describe, expect, it } from "vitest";
import { corners, dragBox, hitsShape, isEmptyShape, normBox, withBox, type ShapeSpec } from "./shapes";

const spec = (p: Partial<ShapeSpec>): ShapeSpec => ({ kind: "rect", x: 0, y: 0, w: 100, h: 50, fill: [0, 0, 0, 1], stroke: null, width: 4, radius: 8, sides: 5, inner: 0.5, startCap: "none", endCap: "arrow", ...p });

describe("shapes", () => {
  it("draws boxes from a drag: any direction, square with Shift, from the middle with Alt", () => {
    expect(dragBox("rect", 50, 50, 10, 20, false, false)).toEqual({ x: 10, y: 20, w: 40, h: 30 });
    expect(dragBox("ellipse", 0, 0, 30, 10, true, false)).toEqual({ x: 0, y: 0, w: 30, h: 30 });
    expect(dragBox("rect", 50, 50, 60, 70, false, true)).toEqual({ x: 40, y: 30, w: 20, h: 40 });
  });
  it("keeps a line's direction, and Shift steps it by 45°", () => {
    expect(dragBox("line", 10, 10, 0, 20, false, false)).toEqual({ x: 10, y: 10, w: -10, h: 10 });
    const b = dragBox("line", 0, 0, 100, 8, true, false);
    expect(b.h).toBeCloseTo(0);
    expect(b.w).toBeCloseTo(Math.hypot(100, 8));
    const l = spec({ kind: "line", x: 100, y: 0, w: -100, h: 40 });
    expect(normBox(l)).toEqual({ x: 0, y: 0, w: 100, h: 40 });
    expect(withBox(l, { x: 10, y: 10, w: 50, h: 20 })).toEqual({ x: 60, y: 10, w: -50, h: 20 });
  });
  it("puts a polygon's and star's corners on the box, from the top", () => {
    const p = corners(spec({ kind: "polygon", sides: 4, w: 100, h: 100 }));
    expect(p).toHaveLength(4);
    expect(p[0][0]).toBeCloseTo(50);
    expect(p[0][1]).toBeCloseTo(0);
    const s = corners(spec({ kind: "star", sides: 5, w: 100, h: 100, inner: 0.4 }));
    expect(s).toHaveLength(10);
    expect(Math.hypot(s[1][0] - 50, s[1][1] - 50)).toBeCloseTo(20);
  });
  it("hits the box, or near the line", () => {
    expect(hitsShape(spec({}), 50, 25)).toBe(true);
    expect(hitsShape(spec({}), 150, 25)).toBe(false);
    const l = spec({ kind: "line", x: 0, y: 0, w: 100, h: 0, width: 10, stroke: [0, 0, 0, 1] });
    expect(hitsShape(l, 50, 4)).toBe(true);
    expect(hitsShape(l, 50, 9)).toBe(false);
  });
  it("knows a shape with nothing to draw", () => {
    expect(isEmptyShape(spec({ w: 0 }))).toBe(true);
    expect(isEmptyShape(spec({ fill: null }))).toBe(true);
    expect(isEmptyShape(spec({ fill: null, stroke: [0, 0, 0, 1] }))).toBe(false);
  });
});
