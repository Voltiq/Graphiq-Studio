import { describe, expect, it } from "vitest";
import { gradientLine } from "./fills";

describe("gradient fill line", () => {
  const doc = { width: 200, height: 100 };

  it("crosses the canvas through its middle, bottom to top at 90°", () => {
    const { a, b } = gradientLine(doc, 90, 100, "linear");
    expect(a[0]).toBeCloseTo(100);
    expect(a[1]).toBeCloseTo(100);
    expect(b[0]).toBeCloseTo(100);
    expect(b[1]).toBeCloseTo(0);
  });

  it("runs left to right at 0°, scaled", () => {
    const { a, b } = gradientLine(doc, 0, 50, "linear");
    expect(a).toEqual([50, 50]);
    expect(b).toEqual([150, 50]);
  });

  it("starts radial shapes in the middle", () => {
    const { a, b } = gradientLine(doc, 0, 100, "radial");
    expect(a).toEqual([100, 50]);
    expect(b).toEqual([200, 50]);
  });
});
