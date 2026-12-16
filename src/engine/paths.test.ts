import { describe, expect, it } from "vitest";
import { bezierAt, corner, deleteNode, flatten, hitNode, hitSegment, insertNode, moveHandle, pathBounds, pullHandles, reverseSub, segments, snap45, transformPath, type VectorPath } from "./paths";

const square: VectorPath = { id: 1, name: "Path 1", subs: [{ closed: true, nodes: [corner(0, 0), corner(100, 0), corner(100, 100), corner(0, 100)] }] };
const curve = (): VectorPath => ({ id: 2, name: "Path 2", subs: [{ closed: false, nodes: [pullHandles(corner(0, 0), 0, -50), pullHandles(corner(100, 0), 100, 50)] }] });

describe("paths", () => {
  it("flattens straight segments to their corners, and curves within the tolerance", () => {
    const [sq] = flatten(square);
    expect(sq.closed).toBe(true);
    expect(sq.points).toEqual([[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]]);
    const [c] = flatten(curve(), 0.25);
    const seg = segments(curve().subs[0])[0];
    for (let i = 1; i < c.points.length; i++) {
      const a = c.points[i - 1];
      const b = c.points[i];
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      // The curve near each chord's middle is within the tolerance (checked against a fine sampling).
      let best = Infinity;
      for (let k = 0; k <= 2000; k++) {
        const p = bezierAt(seg, k / 2000);
        best = Math.min(best, Math.hypot(p[0] - mid[0], p[1] - mid[1]));
      }
      expect(best).toBeLessThan(0.3);
    }
  });
  it("splits a curve without changing its shape", () => {
    const p = curve();
    const q = insertNode(p, 0, 0, 0.3);
    expect(q.subs[0].nodes).toHaveLength(3);
    const before = segments(p.subs[0])[0];
    const [a, b] = segments(q.subs[0]);
    for (const t of [0.1, 0.2, 0.3]) {
      const x = bezierAt(before, t);
      const y = bezierAt(a, t / 0.3);
      expect(y[0]).toBeCloseTo(x[0], 6);
      expect(y[1]).toBeCloseTo(x[1], 6);
    }
    const z = bezierAt(b, 0.5);
    const w = bezierAt(before, 0.3 + 0.35);
    expect(z[0]).toBeCloseTo(w[0], 6);
    expect(z[1]).toBeCloseTo(w[1], 6);
  });
  it("keeps a smooth anchor's handles in line, unless told not to", () => {
    const n = pullHandles(corner(0, 0), 10, 0);
    expect(n).toMatchObject({ ix: -10, iy: 0, smooth: true });
    const m = moveHandle(n, "out", 0, 20, false);
    expect(m.ix).toBeCloseTo(0);
    expect(m.iy).toBeCloseTo(-10);
    const f = moveHandle(n, "out", 0, 20, true);
    expect(f).toMatchObject({ ix: -10, iy: 0, smooth: false });
  });
  it("finds anchors, handles and segments near a point", () => {
    expect(hitNode(square, 98, 3, 6)).toEqual({ sub: 0, node: 1, part: "anchor" });
    expect(hitNode(curve(), 0, -48, 6)).toEqual({ sub: 0, node: 0, part: "out" });
    expect(hitNode(curve(), 0, -48, 6, () => false)).toBeNull();
    const s = hitSegment(square, 50, 2, 4)!;
    expect(s.sub).toBe(0);
    expect(s.seg).toBe(0);
    expect(s.t).toBeCloseTo(0.5, 2);
    expect(hitSegment(square, 50, 50, 4)).toBeNull();
  });
  it("deletes, reverses, transforms and measures", () => {
    const d = deleteNode(square, 0, 2);
    expect(d.subs[0].nodes.map((n) => [n.x, n.y])).toEqual([[0, 0], [100, 0], [0, 100]]);
    expect(deleteNode({ ...square, subs: [{ closed: false, nodes: [corner(1, 1)] }] }, 0, 0).subs).toHaveLength(0);
    const r = reverseSub(curve().subs[0]);
    expect(r.nodes[0]).toMatchObject({ x: 100, y: 0, ox: 100, oy: -50 });
    const t = transformPath(square, [1, 0, 0, 1, -10, 5]);
    expect(t.subs[0].nodes[2]).toMatchObject({ x: 90, y: 105, ix: 90, iy: 105 });
    expect(pathBounds(square)).toEqual({ x: 0, y: 0, w: 100, h: 100 });
    const [x, y] = snap45(0, 0, 10, 9);
    expect(x).toBeCloseTo(y);
  });
});
