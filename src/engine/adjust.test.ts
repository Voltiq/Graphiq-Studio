import { describe, expect, it } from "vitest";
import { ADJUST, ADJUSTMENTS, defaults, isIdentity } from "./adjust";
import { ADJUST_MENU } from "../state/adjust";

describe("adjustments", () => {
  it("declares a uniform for every value and defaults inside the ranges", () => {
    for (const d of ADJUSTMENTS) {
      expect(d.glsl).toContain("vec4 adjust(vec4 c)");
      for (const p of d.params) {
        expect(d.glsl).toContain(`uniform float u_${p.key};`);
        expect(p.default).toBeGreaterThanOrEqual(p.min);
        expect(p.default).toBeLessThanOrEqual(p.max);
      }
    }
  });

  it("knows which values change nothing", () => {
    expect(isIdentity(ADJUST.hueSaturation, defaults(ADJUST.hueSaturation))).toBe(true);
    expect(isIdentity(ADJUST.hueSaturation, { ...defaults(ADJUST.hueSaturation), hue: 10 })).toBe(false);
    // Black and white changes the picture at its defaults; invert has no values at all.
    expect(isIdentity(ADJUST.blackWhite, defaults(ADJUST.blackWhite))).toBe(false);
    expect(isIdentity(ADJUST.invert, {})).toBe(false);
  });

  it("puts every adjustment in the menu once", () => {
    const listed = ADJUST_MENU.filter((id) => id !== "-");
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual(ADJUSTMENTS.map((d) => d.id).sort());
  });
});
