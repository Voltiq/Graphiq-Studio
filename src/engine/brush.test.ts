import { describe, expect, it } from "vitest";
import { DabPath, type DabSettings } from "./brush";

const base: DabSettings = { size: 20, hardness: 1, flow: 1, spacing: 0.25, smoothing: 0, pressureSize: false, pressureFlow: false, aliased: false };

const dabs = (out: number[]) => Array.from({ length: out.length / 4 }, (_, i) => out.slice(i * 4, i * 4 + 4));

describe("dab path", () => {
  it("puts a dab where the stroke starts, then one every spacing × diameter", () => {
    const path = new DabPath(base);
    const out: number[] = [];
    path.add(0, 0, 1, out);
    path.add(100, 0, 1, out);
    const xs = dabs(out).map((d) => d[0]);
    expect(xs[0]).toBe(0);
    // 20 px brush at 25 % spacing: every 5 px.
    expect(xs[1]).toBeCloseTo(5);
    expect(xs.length).toBe(21);
  });

  it("keeps the spacing across short moves", () => {
    const path = new DabPath(base);
    const out: number[] = [];
    path.add(0, 0, 1, out);
    for (let x = 1; x <= 20; x++) path.add(x, 0, 1, out);
    expect(dabs(out).map((d) => Math.round(d[0]))).toEqual([0, 5, 10, 15, 20]);
  });

  it("follows the pressure for size and flow when asked", () => {
    const path = new DabPath({ ...base, pressureSize: true, pressureFlow: true });
    const out: number[] = [];
    path.add(0, 0, 0.5, out);
    const [, , r, f] = dabs(out)[0];
    expect(r).toBe(5);
    expect(f).toBe(0.5);
  });

  it("puts the pencil's pixels on pixel centres", () => {
    const path = new DabPath({ ...base, size: 1, aliased: true });
    const out: number[] = [];
    path.add(3.2, 4.9, 1, out);
    expect(dabs(out)[0].slice(0, 3)).toEqual([3.5, 4.5, 0.5]);
  });

  it("with smoothing, trails the pointer and catches up at the end", () => {
    const path = new DabPath({ ...base, smoothing: 0.8 });
    const out: number[] = [];
    path.add(0, 0, 1, out);
    path.add(100, 0, 1, out);
    const trailing = Math.max(...dabs(out).map((d) => d[0]));
    expect(trailing).toBeLessThan(60);
    path.finish(100, 0, 1, out);
    expect(Math.max(...dabs(out).map((d) => d[0]))).toBeGreaterThan(95);
  });
});
