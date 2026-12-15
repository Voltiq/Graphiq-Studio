import { describe, expect, it } from "vitest";
import { applyAffine, compose, dragTransform, IDENTITY, insideQuad, invertAffine, isExact, type Affine } from "./xform";

const box = { x: 100, y: 50, w: 200, h: 100 };
const keys = { shift: false, alt: false };
const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));

describe("affine", () => {
  it("composes and inverts", () => {
    const m: Affine = [2, 0.5, -0.3, 1.5, 10, -4];
    close(compose(m, invertAffine(m)), IDENTITY);
    close(applyAffine(compose([1, 0, 0, 1, 5, 0], [2, 0, 0, 2, 0, 0]), 3, 4), [11, 8]);
  });
  it("knows when no resampling is needed", () => {
    expect(isExact(IDENTITY)).toBe(true);
    expect(isExact([0, 1, -1, 0, 30, 2])).toBe(true);
    expect(isExact([1, 0, 0, 1, 0.5, 0])).toBe(false);
    expect(isExact([1.5, 0, 0, 1, 0, 0])).toBe(false);
  });
});

describe("dragging the move box", () => {
  it("moves by whole pixels, straight with Shift", () => {
    close(dragTransform({ kind: "move" }, box, IDENTITY, [0, 0], [10.4, 3.6], keys), [1, 0, 0, 1, 10, 4]);
    close(dragTransform({ kind: "move" }, box, IDENTITY, [0, 0], [10, 3], { shift: true, alt: false }), [1, 0, 0, 1, 10, 0]);
  });
  it("scales from the opposite corner, or the centre with Alt", () => {
    const m = dragTransform({ kind: "scale", hx: 1, hy: 1 }, box, IDENTITY, [300, 150], [500, 250], keys);
    close(applyAffine(m, 100, 50), [100, 50]);
    close(applyAffine(m, 300, 150), [500, 250]);
    const c = dragTransform({ kind: "scale", hx: 1, hy: 0.5 }, box, IDENTITY, [300, 100], [400, 100], { shift: false, alt: true });
    close(applyAffine(c, 200, 100), [200, 100]);
    close(applyAffine(c, 300, 100), [400, 100]);
  });
  it("keeps the ratio with Shift", () => {
    const m = dragTransform({ kind: "scale", hx: 1, hy: 1 }, box, IDENTITY, [300, 150], [500, 160], { shift: true, alt: false });
    expect(m[0]).toBeCloseTo(m[3], 6);
    expect(m[0]).toBeCloseTo(2, 6);
  });
  it("rotates about the centre, in 15° steps with Shift", () => {
    const m = dragTransform({ kind: "rotate" }, box, IDENTITY, [300, 100], [200, 200], keys);
    close(applyAffine(m, 200, 100), [200, 100]);
    close(m.slice(0, 4), [0, 1, -1, 0]);
    expect(isExact(m)).toBe(true);
    const s = dragTransform({ kind: "rotate" }, box, IDENTITY, [300, 100], [300, 120], { shift: true, alt: false });
    expect((Math.atan2(s[1], s[0]) * 180) / Math.PI).toBeCloseTo(15, 6);
  });
  it("hit-tests a turned box", () => {
    const quad: [number, number][] = [[0, -10], [10, 0], [0, 10], [-10, 0]];
    expect(insideQuad(quad, 0, 0)).toBe(true);
    expect(insideQuad(quad, 8, 8)).toBe(false);
  });
});
