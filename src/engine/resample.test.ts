import { describe, expect, it } from "vitest";
import { kernel, resizeSteps, resolve } from "./resample";
import { rotatedSize } from "../state/resize";

describe("resampling", () => {
  it("has filters that keep flat colour flat", () => {
    // At any offset, the weights of whole-pixel taps add to one (bicubic, bilinear) or near it (Lanczos).
    for (const kind of ["bilinear", "bicubic"] as const)
      for (const off of [0, 0.25, 0.5, 0.9]) {
        let sum = 0;
        for (let i = -3; i <= 3; i++) sum += kernel(kind, i - off);
        expect(sum).toBeCloseTo(1, 6);
      }
    let sum = 0;
    for (let i = -3; i <= 3; i++) sum += kernel("lanczos", i - 0.5);
    expect(sum).toBeGreaterThan(0.97);
    expect(kernel("lanczos", 0)).toBe(1);
    expect(kernel("lanczos", 1)).toBeCloseTo(0, 10);
    expect(kernel("bicubic", 1.5)).toBeLessThan(0);
  });

  it("picks Lanczos to shrink and bicubic to enlarge", () => {
    expect(resolve("auto", 0.5)).toBe("lanczos");
    expect(resolve("auto", 2)).toBe("bicubic");
    expect(resolve("bilinear", 0.5)).toBe("bilinear");
  });

  it("halves first when shrinking past a quarter", () => {
    expect(resizeSteps(1000, 800, 500, 400)).toEqual([[500, 400]]);
    expect(resizeSteps(8000, 6000, 100, 6000)).toEqual([[4000, 6000], [2000, 6000], [1000, 6000], [500, 6000], [250, 6000], [100, 6000]]);
    for (const [w, h] of resizeSteps(8000, 6000, 33, 21).slice(0, -1)) expect(w >= 33 && h >= 21).toBe(true);
  });

  it("knows the size a turned image takes", () => {
    expect(rotatedSize(1300, 900, 90)).toEqual([900, 1300]);
    expect(rotatedSize(1300, 900, 0)).toEqual([1300, 900]);
    expect(rotatedSize(100, 100, 45)).toEqual([141, 141]);
  });
});
