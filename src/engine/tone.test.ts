import { describe, expect, it } from "vitest";
import {
  autoColour,
  autoContrast,
  autoLevels,
  clipRange,
  curvesLut,
  curveTable,
  emptyHistogram,
  gradientLut,
  gammaToInput,
  greyPointGammas,
  inputToGamma,
  isIdentityLut,
  levelsLut,
  levelsMap,
  neutralLevels,
  neutralLevelsChannel,
  straightCurves,
} from "./tone";

describe("levels", () => {
  it("changes nothing at its defaults", () => {
    expect(isIdentityLut(levelsLut(neutralLevels()))).toBe(true);
  });

  it("maps the input range to the output range with a gamma", () => {
    const l = { ...neutralLevelsChannel(), inBlack: 50, inWhite: 200 };
    expect(levelsMap(l, 50)).toBe(0);
    expect(levelsMap(l, 20)).toBe(0);
    expect(levelsMap(l, 200)).toBe(255);
    expect(levelsMap(l, 125)).toBeCloseTo(127.5);
    // Gamma 2 brightens: the middle input comes out at sqrt(0.5).
    expect(levelsMap({ ...l, gamma: 2 }, 125)).toBeCloseTo(255 * Math.SQRT1_2);
    // Output white below output black inverts.
    expect(levelsMap({ ...neutralLevelsChannel(), outBlack: 255, outWhite: 0 }, 0)).toBe(255);
  });

  it("puts the midtone handle where the input comes out halfway, and back", () => {
    const l = { ...neutralLevelsChannel(), inBlack: 20, inWhite: 220, gamma: 1.6 };
    const x = gammaToInput(l);
    expect(levelsMap(l, x)).toBeCloseTo(127.5);
    expect(inputToGamma(l, x)).toBeCloseTo(1.6);
  });

  it("applies a channel before the composite", () => {
    const l = neutralLevels();
    l.r = { ...l.r, inWhite: 128 };
    l.rgb = { ...l.rgb, outWhite: 128 };
    const lut = levelsLut(l);
    // Red 128 → 255 by its channel, then → 128 by the composite; green only by the composite.
    expect(lut[128 * 4]).toBe(128);
    expect(lut[128 * 4 + 1]).toBe(64);
  });

  it("turns a picked pixel grey with the grey point", () => {
    const l = neutralLevels();
    const px: [number, number, number] = [160, 128, 96];
    const g = greyPointGammas(l, px);
    l.r.gamma = g.r;
    l.g.gamma = g.g;
    l.b.gamma = g.b;
    const out = (["r", "g", "b"] as const).map((c, i) => levelsMap(l[c], px[i]));
    expect(Math.max(...out) - Math.min(...out)).toBeLessThan(2.5);
  });

  it("stretches each channel to its range with Auto", () => {
    const h = emptyHistogram();
    for (let v = 40; v <= 200; v++) h.r[v] = 10;
    for (let v = 10; v <= 250; v++) h.g[v] = 10;
    h.b[128] = 100;
    const l = autoLevels(h, neutralLevels());
    expect([l.r.inBlack, l.r.inWhite]).toEqual([40, 200]);
    expect([l.g.inBlack, l.g.inWhite]).toEqual([10, 250]);
    // A single value can't be stretched.
    expect([l.b.inBlack, l.b.inWhite]).toEqual([0, 255]);
  });

  it("lets a few stray pixels go at each end", () => {
    const bins = new Uint32Array(256);
    bins[0] = 1;
    bins[255] = 1;
    for (let v = 30; v <= 220; v++) bins[v] = 100;
    expect(clipRange(bins)).toEqual([30, 220]);
  });
});

describe("curves", () => {
  it("changes nothing when straight", () => {
    expect(isIdentityLut(curvesLut(straightCurves()))).toBe(true);
  });

  it("goes through every point, smoothly", () => {
    const pts: [number, number][] = [
      [0, 0],
      [64, 40],
      [192, 220],
      [255, 255],
    ];
    const t = curveTable(pts);
    for (const [x, y] of pts) expect(t[x]).toBeCloseTo(y);
    // An S curve: darker below the middle, lighter above.
    expect(t[100]).toBeLessThan(100);
    expect(t[160]).toBeGreaterThan(160);
    for (let x = 1; x < 256; x++) expect(t[x]).toBeGreaterThanOrEqual(t[x - 1]);
  });

  it("is flat past its end points and straight with two", () => {
    const t = curveTable([
      [30, 10],
      [200, 240],
    ]);
    expect(t[0]).toBe(10);
    expect(t[255]).toBe(240);
    expect(t[115]).toBeCloseTo(125);
  });

  it("applies the composite curve after a channel's", () => {
    const c = straightCurves();
    c.r = [
      [0, 255],
      [255, 0],
    ];
    c.rgb = [
      [0, 0],
      [255, 128],
    ];
    const lut = curvesLut(c);
    expect(lut[0]).toBe(128);
    expect(lut[255 * 4]).toBe(0);
    expect(lut[255 * 4 + 1]).toBe(128);
  });
});

describe("auto", () => {
  it("stretches all channels alike for contrast", () => {
    const h = emptyHistogram();
    for (let v = 50; v <= 150; v++) h.r[v] = 10;
    for (let v = 30; v <= 200; v++) h.b[v] = 10;
    const l = autoContrast(h);
    expect([l.rgb.inBlack, l.rgb.inWhite]).toEqual([30, 200]);
    expect(l.r).toEqual(neutralLevelsChannel());
  });

  it("evens out a colour cast", () => {
    // Every channel spans 0–255, but red sits high and blue low.
    const h = emptyHistogram();
    for (let v = 0; v < 256; v++) {
      h.r[v] = v;
      h.g[v] = 128;
      h.b[v] = 255 - v;
    }
    h.total = 256 * 128;
    const l = autoColour(h);
    expect(l.r.gamma).toBeLessThan(1);
    expect(l.b.gamma).toBeGreaterThan(1);
    expect(l.g.gamma).toBeCloseTo(1, 1);
  });

  it("makes gradients through their stops", () => {
    const lut = gradientLut([
      [0, [0, 0, 0]],
      [0.5, [255, 0, 0]],
      [1, [255, 255, 255]],
    ]);
    expect([...lut.slice(0, 3)]).toEqual([0, 0, 0]);
    expect([...lut.slice(128 * 4, 128 * 4 + 3)]).toEqual([255, 1, 1]);
    expect([...lut.slice(255 * 4, 255 * 4 + 3)]).toEqual([255, 255, 255]);
  });
});
