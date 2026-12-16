import { describe, expect, it } from "vitest";
import { findSource, heal, pushPull } from "./heal";

describe("push-pull fill", () => {
  it("keeps known pixels and fills a gap from round it", () => {
    const w = 9;
    const h = 9;
    const v = new Float32Array(w * h);
    const wt = new Float32Array(w * h).fill(1);
    for (let i = 0; i < w * h; i++) v[i] = 50;
    // A hole in the middle.
    for (let y = 3; y < 6; y++) for (let x = 3; x < 6; x++) {
      wt[y * w + x] = 0;
      v[y * w + x] = 999;
    }
    const out = pushPull(v, wt, w, h, 1);
    for (let i = 0; i < w * h; i++) expect(out[i]).toBeCloseTo(50, 3);
  });

  it("fills between two values with something between them", () => {
    const w = 16;
    const v = new Float32Array(w);
    const wt = new Float32Array(w);
    v[0] = 0;
    wt[0] = 1;
    v[15] = 100;
    wt[15] = 1;
    const out = pushPull(v, wt, w, 1, 1);
    expect(out[0]).toBe(0);
    expect(out[15]).toBe(100);
    for (let x = 1; x < 15; x++) {
      expect(out[x]).toBeGreaterThanOrEqual(0);
      expect(out[x]).toBeLessThanOrEqual(100);
    }
    expect(out[3]).toBeLessThan(out[12]);
  });
});

/** A w × h premultiplied RGBA picture from a function giving grey levels. */
function picture(w: number, h: number, f: (x: number, y: number) => number) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      px[i] = px[i + 1] = px[i + 2] = f(x, y);
      px[i + 3] = 255;
    }
  return px;
}

describe("healing", () => {
  it("takes the source's texture and the destination's light", () => {
    const w = 40;
    const h = 40;
    // The destination is bright, the source darker with stripes.
    const dst = picture(w, h, () => 200);
    const src = picture(w, h, (x) => 100 + (x % 2) * 20);
    const mask = new Uint8Array(w * h);
    for (let y = 10; y < 30; y++) for (let x = 10; x < 30; x++) mask[y * w + x] = 255;
    const out = heal(dst, src, mask, w, h);
    // Inside: the stripes survive, lifted to the destination's level (stripes 200 / 220 less the source's outside average 110 → about 190 / 210).
    const a = out[(20 * w + 20) * 4];
    const b = out[(20 * w + 21) * 4];
    expect(Math.abs(b - a)).toBeGreaterThan(14);
    expect((a + b) / 2).toBeGreaterThan(185);
    expect((a + b) / 2).toBeLessThan(215);
    // Outside: the destination as it was.
    expect(out[(2 * w + 2) * 4]).toBe(200);
    expect(out[(2 * w + 2) * 4 + 3]).toBe(255);
  });
});

describe("spot healing source", () => {
  it("picks a patch whose surroundings match, clear of the painted area", () => {
    const w = 120;
    const h = 120;
    // Left half dark, right half light; a speck to heal in the light half.
    const img = picture(w, h, (x) => (x < 60 ? 40 : 220));
    const mask = new Uint8Array(w * h);
    for (let y = 55; y < 65; y++) for (let x = 85; x < 95; x++) mask[y * w + x] = 255;
    const off = findSource(img, mask, w, h)!;
    expect(off).not.toBeNull();
    // The source box and ring stay in the light half.
    expect(85 + off[0] - 3).toBeGreaterThanOrEqual(60);
    expect(Math.hypot(off[0], off[1])).toBeGreaterThan(10);
  });
});
