import { describe, expect, it } from "vitest";
import { curve } from "./pen";

describe("pressure curve", () => {
  it("is straight at 0 and keeps the ends", () => {
    expect(curve(0.3, 0)).toBeCloseTo(0.3);
    for (const s of [-1, -0.4, 0.5, 1]) {
      expect(curve(0, s)).toBe(0);
      expect(curve(1, s)).toBe(1);
    }
  });
  it("makes light touches count for more when soft, less when firm", () => {
    expect(curve(0.25, 1)).toBeGreaterThan(0.25);
    expect(curve(0.25, -1)).toBeLessThan(0.25);
    expect(curve(2, 0)).toBe(1);
  });
});
