import { describe, expect, it } from "vitest";
import { invertMat3, mulMat3, project, squareToQuad } from "../engine/resample";
import { isConvex, perspectiveSize, type Quad } from "./perspective";

const quad: Quad = [
  [100, 50],
  [420, 90],
  [380, 400],
  [60, 330],
];

describe("perspective crop", () => {
  it("maps the unit square's corners onto the four corners", () => {
    const m = squareToQuad(quad);
    const unit: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    unit.forEach(([u, v], i) => {
      const [x, y] = project(m, u, v);
      expect(x).toBeCloseTo(quad[i][0], 6);
      expect(y).toBeCloseTo(quad[i][1], 6);
    });
  });

  it("inverts and composes", () => {
    const m = squareToQuad(quad);
    const back = mulMat3(invertMat3(m), m);
    const [x, y] = project(back, 0.3, 0.7);
    expect(x).toBeCloseTo(0.3, 9);
    expect(y).toBeCloseTo(0.7, 9);
  });

  it("tells a four-sided shape from a crossed or dented one", () => {
    expect(isConvex(quad)).toBe(true);
    expect(isConvex([quad[0], quad[2], quad[1], quad[3]])).toBe(false);
    expect(isConvex([quad[0], quad[1], [200, 150], quad[3]])).toBe(false);
  });

  it("comes out at the opposite edges' mean lengths, or the size typed", () => {
    const s = { docId: 1, size: [500, 500] as [number, number], quad: [[0, 0], [300, 0], [300, 200], [0, 200]] as Quad, w: null, h: null, fresh: false };
    expect(perspectiveSize(s)).toEqual([300, 200]);
    expect(perspectiveSize({ ...s, w: 640, h: 480 })).toEqual([640, 480]);
  });
});
