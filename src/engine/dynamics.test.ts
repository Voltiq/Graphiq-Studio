import { describe, expect, it } from "vitest";
import { DAB_STRIDE, Dynamics, hsvToRgb, needsColour, PLAIN_SHAPE, rgbToHsv } from "./dynamics";
import { imageTips, rng, tipFromPixels, TIP_SIZE } from "./tips";

describe("brush dynamics", () => {
  it("passes plain dabs through with the colour", () => {
    const d = new Dynamics(PLAIN_SHAPE, [1, 0, 0]);
    const out = d.apply([10, 20, 5, 0.5, 30, 20, 5, 0.5]);
    expect(out.length).toBe(2 * DAB_STRIDE);
    expect([...out.subarray(0, 4)]).toEqual([10, 20, 5, 0.5]);
    expect(out[4]).toBe(0);
    expect(out[5]).toBe(1);
    expect([...out.subarray(8, 12)]).toEqual([1, 0, 0, 1]);
  });

  it("turns with the stroke when the angle follows it", () => {
    const d = new Dynamics({ ...PLAIN_SHAPE, angleMode: "direction" }, [0, 0, 0]);
    // Down the image (y grows) is a quarter turn clockwise: −90°.
    const out = d.apply([0, 0, 5, 1, 0, 10, 5, 1]);
    expect(out[DAB_STRIDE + 4]).toBeCloseTo(-Math.PI / 2);
  });

  it("scatters across the stroke within the limit and keeps the size jitter below the size", () => {
    const d = new Dynamics({ ...PLAIN_SHAPE, scatter: 1, sizeJitter: 0.5 }, [0, 0, 0], 3);
    const dabs: number[] = [];
    for (let i = 0; i < 50; i++) dabs.push(i * 2, 100, 10, 1);
    const out = d.apply(dabs);
    for (let i = 1; i < 50; i++) {
      const y = out[i * DAB_STRIDE + 1];
      const r = out[i * DAB_STRIDE + 2];
      expect(Math.abs(y - 100)).toBeLessThanOrEqual(20 + 1e-6);
      expect(r).toBeGreaterThanOrEqual(5);
      expect(r).toBeLessThanOrEqual(10);
    }
  });

  it("jitters the colour only when asked", () => {
    expect(needsColour(PLAIN_SHAPE)).toBe(false);
    expect(needsColour({ ...PLAIN_SHAPE, hueJitter: 0.2 })).toBe(true);
    const [h, s, v] = rgbToHsv(0.2, 0.6, 0.4);
    const [r, g, b] = hsvToRgb(h, s, v);
    expect(r).toBeCloseTo(0.2);
    expect(g).toBeCloseTo(0.6);
    expect(b).toBeCloseTo(0.4);
  });
});

describe("brush tips", () => {
  it("makes the app's image tips the same every time", () => {
    const tips = imageTips();
    expect(tips.length).toBeGreaterThanOrEqual(5);
    for (const t of tips) {
      expect(t.data.length).toBe(TIP_SIZE * TIP_SIZE);
      expect(Math.max(...t.data)).toBeGreaterThan(100);
    }
    const a = rng(5);
    const b = rng(5);
    expect(a()).toBe(b());
  });

  it("makes a tip from the dark pixels, cropped and scaled down", () => {
    // 20 × 10, white with a black 4 × 4 square.
    const w = 20;
    const h = 10;
    const px = new Uint8Array(w * h * 4).fill(255);
    for (let y = 3; y < 7; y++) for (let x = 5; x < 9; x++) px.set([0, 0, 0, 255], (y * w + x) * 4);
    const tip = tipFromPixels(px, w, h)!;
    expect(tip.width).toBe(4);
    expect(tip.height).toBe(4);
    expect([...tip.data].every((v) => v === 255)).toBe(true);
    expect(tipFromPixels(new Uint8Array(16).fill(255), 2, 2)).toBeNull();
    const big = tipFromPixels(new Uint8Array(600 * 300 * 4).fill(0).map((_, i) => (i % 4 === 3 ? 255 : 0)), 600, 300, 256)!;
    expect(big.width).toBe(256);
    expect(big.height).toBe(128);
  });
});
