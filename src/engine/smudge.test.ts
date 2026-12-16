import { describe, expect, it } from "vitest";
import { falloff, SmudgeCore } from "./smudge";

describe("smudge", () => {
  it("falls off from the hard core to nothing past the edge", () => {
    expect(falloff(0, 10, 0.5)).toBe(1);
    expect(falloff(4, 10, 0.5)).toBe(1);
    expect(falloff(8, 10, 0.5)).toBeGreaterThan(0);
    expect(falloff(8, 10, 0.5)).toBeLessThan(1);
    expect(falloff(11, 10, 0.5)).toBe(0);
  });

  it("drags colour along the stroke and fades it", () => {
    // A 64 × 1 strip, opaque: red on the left half, white on the right.
    const W = 64;
    const tile = new Uint8ClampedArray(512 * 512 * 4);
    for (let y = 0; y < 12; y++)
      for (let x = 0; x < W; x++) {
        const i = (y * 512 + x) * 4;
        tile.set(x < 32 ? [255, 0, 0, 255] : [255, 255, 255, 255], i);
      }
    const core = new SmudgeCore(W, 12, 1, () => tile);
    for (let x = 20; x <= 50; x++) core.dab(x, 6, 3, 0.5, 0.8);
    const px = core.tiles.get(0)!;
    const g = (x: number) => px[(6 * 512 + x) * 4 + 1];
    // Red carried into the white: green is down just past the border, less so further on.
    expect(g(36)).toBeLessThan(200);
    expect(g(36)).toBeLessThan(g(49));
    // The source tile is untouched; changed tiles are reported.
    expect(tile[(6 * 512 + 36) * 4 + 1]).toBe(255);
    expect(core.takeChanged().has(0)).toBe(true);
  });
});
