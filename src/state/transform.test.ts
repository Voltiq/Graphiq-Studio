import { describe, expect, it } from "vitest";
import { applyXf, boxToQuad, dragXf, isAffine, quadOf } from "../engine/xform";
import { fromNumbers, xfNumbers } from "./transform";

const box = { x: 100, y: 50, w: 200, h: 100 };
const keys = { shift: false, alt: false };

describe("free transform", () => {
  it("takes an affine transform apart into numbers and back", () => {
    const n = { x: 260, y: 140, w: 150, h: -80, angle: 30, skew: 12 };
    const m = fromNumbers(box, n);
    const back = xfNumbers(box, m);
    for (const k of ["x", "y", "w", "h", "angle", "skew"] as const) expect(back[k]).toBeCloseTo(n[k], 6);
  });

  it("distorts a corner anywhere, keeping the other three", () => {
    const x = dragXf({ kind: "distort", corner: 2 }, box, [1, 0, 0, 1, 0, 0], [300, 150], [340, 190], keys)!;
    expect(isAffine(x)).toBe(false);
    const q = quadOf(box, x);
    expect(q[0][0]).toBeCloseTo(100);
    expect(q[1][0]).toBeCloseTo(300);
    expect(q[2][0]).toBeCloseTo(340);
    expect(q[2][1]).toBeCloseTo(190);
    expect(q[3][1]).toBeCloseTo(150);
  });

  it("skews a side along itself, which stays affine", () => {
    const x = dragXf({ kind: "skew", side: 0 }, box, [1, 0, 0, 1, 0, 0], [200, 50], [230, 80], keys)!;
    expect(isAffine(x)).toBe(true);
    const q = quadOf(box, x);
    expect(q[0]).toEqual([130, 50].map((v) => expect.closeTo(v, 6)));
    expect(q[2][0]).toBeCloseTo(300);
  });

  it("moves a corner and its neighbour apart for perspective", () => {
    const x = dragXf({ kind: "perspective", corner: 1 }, box, [1, 0, 0, 1, 0, 0], [300, 50], [330, 52], keys)!;
    const q = quadOf(box, x);
    expect(q[1][0]).toBeCloseTo(330);
    expect(q[0][0]).toBeCloseTo(70);
    expect(q[2][0]).toBeCloseTo(300);
  });

  it("refuses a drag that would cross the box", () => {
    expect(dragXf({ kind: "distort", corner: 0 }, box, [1, 0, 0, 1, 0, 0], [100, 50], [400, 300], keys)).toBeNull();
  });

  it("scales and moves through the perspective", () => {
    const p = boxToQuad(box, [[100, 50], [300, 70], [300, 130], [100, 150]]);
    const moved = dragXf({ kind: "move" }, box, p, [0, 0], [10, 5], keys)!;
    const [x, y] = applyXf(moved, 300, 50);
    expect(x).toBeCloseTo(310);
    expect(y).toBeCloseTo(75);
  });
});
