import { describe, expect, it } from "vitest";
import type { Doc } from "../engine/document";
import { boxPoint, cropCursor, cropHit, fitInside, insideImage, straightenAngle } from "./crop";

const doc = { width: 1000, height: 600 } as Doc;

describe("crop", () => {
  it("finds a box's corners as it turns", () => {
    const b = { cx: 500, cy: 300, w: 200, h: 100, angle: 90 };
    const [x, y] = boxPoint(b, 0, 0);
    expect(x).toBeCloseTo(550);
    expect(y).toBeCloseTo(200);
  });

  it("levels a line, or makes it upright when that's nearer", () => {
    expect(straightenAngle(0, 0, 100, 10)).toBeCloseTo(5.71, 2);
    expect(straightenAngle(0, 0, 100, -10)).toBeCloseTo(-5.71, 2);
    expect(straightenAngle(0, 0, 10, 100)).toBeCloseTo(-5.71, 2);
    expect(straightenAngle(100, 10, 0, 0)).toBeCloseTo(5.71, 2);
  });

  it("shrinks a turned box to stay in the image, keeping its shape", () => {
    const b = fitInside(doc, { cx: 500, cy: 300, w: 1000, h: 600, angle: 10 });
    expect(insideImage(doc, b)).toBe(true);
    expect(b.w / b.h).toBeCloseTo(1000 / 600, 6);
    expect(b.w).toBeLessThan(1000);
    // Upright and inside already: as it is.
    expect(fitInside(doc, { cx: 500, cy: 300, w: 1000, h: 600, angle: 0 }).w).toBeCloseTo(1000);
  });

  it("tells handles, the inside and the outside apart", () => {
    const b = { cx: 500, cy: 300, w: 400, h: 200, angle: 0 };
    expect(cropHit(b, 300, 200, 5)).toEqual({ kind: "size", u: 0, v: 0 });
    expect(cropHit(b, 500, 400, 5)).toEqual({ kind: "size", u: 0.5, v: 1 });
    expect(cropHit(b, 500, 300, 5)).toEqual({ kind: "move" });
    expect(cropHit(b, 900, 300, 5)).toEqual({ kind: "rotate" });
    expect(cropCursor({ kind: "size", u: 1, v: 0.5 }, 0)).toBe("ew");
    expect(cropCursor({ kind: "size", u: 1, v: 0.5 }, 90)).toBe("ns");
    expect(cropCursor({ kind: "size", u: 1, v: 1 }, 0)).toBe("nwse");
  });
});
