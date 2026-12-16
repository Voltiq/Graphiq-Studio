/*
 * Tone mappings for Levels and Curves, worked out on the CPU into a lookup
 * table of 256 entries per channel that the GPU then applies (see adjust.ts).
 * Each has a composite (RGB) mapping and one per channel; a channel's own
 * mapping comes first and the composite one after it, as in GIMP.
 */

export type Channel = "rgb" | "r" | "g" | "b";
export const CHANNELS: Channel[] = ["rgb", "r", "g", "b"];
const COLOUR: Exclude<Channel, "rgb">[] = ["r", "g", "b"];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/* ---------- Levels ---------- */

export interface LevelsChannel {
  inBlack: number;
  inWhite: number;
  /** Above 1 brightens the midtones. */
  gamma: number;
  outBlack: number;
  outWhite: number;
}
export type Levels = Record<Channel, LevelsChannel>;

export const GAMMA_MIN = 0.1;
export const GAMMA_MAX = 9.99;

export const neutralLevelsChannel = (): LevelsChannel => ({ inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 });
export const neutralLevels = (): Levels => ({ rgb: neutralLevelsChannel(), r: neutralLevelsChannel(), g: neutralLevelsChannel(), b: neutralLevelsChannel() });

export function levelsMap(l: LevelsChannel, x: number): number {
  const n = clamp((x - l.inBlack) / Math.max(1, l.inWhite - l.inBlack), 0, 1);
  return l.outBlack + (l.outWhite - l.outBlack) * Math.pow(n, 1 / l.gamma);
}

/** Where the midtone handle sits between black and white for a gamma: the input that comes out halfway. */
export const gammaToInput = (l: LevelsChannel) => l.inBlack + (l.inWhite - l.inBlack) * Math.pow(0.5, l.gamma);

/** The gamma that puts the midtone handle at input `x`. */
export function inputToGamma(l: LevelsChannel, x: number): number {
  const n = clamp((x - l.inBlack) / Math.max(1, l.inWhite - l.inBlack), 0.001, 0.999);
  return roundGamma(Math.log(n) / Math.log(0.5));
}

export const roundGamma = (g: number) => clamp(Math.round(g * 100) / 100, GAMMA_MIN, GAMMA_MAX);

export function isNeutralLevels(l: LevelsChannel): boolean {
  return l.inBlack === 0 && l.inWhite === 255 && l.gamma === 1 && l.outBlack === 0 && l.outWhite === 255;
}

/**
 * The gammas for the colour channels that turn `px` (straight RGB 0–255) neutral grey: each channel's
 * midtone moves so the pixel's value comes out at the average of the three.
 */
export function greyPointGammas(levels: Levels, px: [number, number, number]): Record<"r" | "g" | "b", number> {
  const n = COLOUR.map((c, i) => {
    const l = levels[c];
    return clamp((px[i] - l.inBlack) / Math.max(1, l.inWhite - l.inBlack), 0.004, 0.996);
  });
  const target = (n[0] + n[1] + n[2]) / 3;
  const g = n.map((v) => roundGamma(Math.log(v) / Math.log(target)));
  return { r: g[0], g: g[1], b: g[2] };
}

/* ---------- Curves ---------- */

/** Points sorted by input, both 0–255; the first and last are the ends. */
export type CurvePoints = [number, number][];
export type Curves = Record<Channel, CurvePoints>;

export const straightCurve = (): CurvePoints => [
  [0, 0],
  [255, 255],
];
export const straightCurves = (): Curves => ({ rgb: straightCurve(), r: straightCurve(), g: straightCurve(), b: straightCurve() });

export function isStraight(p: CurvePoints): boolean {
  return p.every(([x, y]) => x === y);
}

/**
 * The curve through the points as 256 outputs: a natural cubic spline, as Photoshop draws it (it may
 * overshoot between points that are close; the result is clamped), flat past the end points.
 */
export function curveTable(points: CurvePoints): Float64Array {
  const out = new Float64Array(256);
  const n = points.length;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  // Second derivatives, with zero at both ends (natural spline), from the tridiagonal system.
  const m = new Float64Array(n);
  if (n > 2) {
    const a = new Float64Array(n);
    const b = new Float64Array(n);
    const c = new Float64Array(n);
    const d = new Float64Array(n);
    for (let i = 1; i < n - 1; i++) {
      const h0 = xs[i] - xs[i - 1];
      const h1 = xs[i + 1] - xs[i];
      a[i] = h0;
      b[i] = 2 * (h0 + h1);
      c[i] = h1;
      d[i] = 6 * ((ys[i + 1] - ys[i]) / h1 - (ys[i] - ys[i - 1]) / h0);
    }
    // Thomas algorithm over rows 1..n-2.
    for (let i = 2; i < n - 1; i++) {
      const w = a[i] / b[i - 1];
      b[i] -= w * c[i - 1];
      d[i] -= w * d[i - 1];
    }
    for (let i = n - 2; i >= 1; i--) m[i] = (d[i] - (i < n - 2 ? c[i] * m[i + 1] : 0)) / b[i];
  }
  let k = 0;
  for (let x = 0; x < 256; x++) {
    let y: number;
    if (x <= xs[0]) y = ys[0];
    else if (x >= xs[n - 1]) y = ys[n - 1];
    else {
      while (xs[k + 1] < x) k++;
      const h = xs[k + 1] - xs[k];
      const t = (x - xs[k]) / h;
      const u = 1 - t;
      y = u * ys[k] + t * ys[k + 1] + ((u * u * u - u) * m[k] + (t * t * t - t) * m[k + 1]) * (h * h) / 6;
    }
    out[x] = clamp(y, 0, 255);
  }
  return out;
}

/** A table looked up at a fractional input. */
function lookup(table: Float64Array, x: number): number {
  const v = clamp(x, 0, 255);
  const i = Math.min(254, Math.floor(v));
  return table[i] + (table[i + 1] - table[i]) * (v - i);
}

/* ---------- Lookup tables ---------- */

/** 256 RGBA entries: each colour channel's output for every input, alpha unused. */
export type Lut = Uint8Array;

function buildLut(map: (c: Exclude<Channel, "rgb">, x: number) => number): Lut {
  const lut = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    COLOUR.forEach((c, j) => (lut[i * 4 + j] = clamp(Math.round(map(c, i)), 0, 255)));
    lut[i * 4 + 3] = 255;
  }
  return lut;
}

export const levelsLut = (l: Levels): Lut => buildLut((c, x) => levelsMap(l.rgb, levelsMap(l[c], x)));

export function curvesLut(curves: Curves): Lut {
  const master = curveTable(curves.rgb);
  const own = { r: curveTable(curves.r), g: curveTable(curves.g), b: curveTable(curves.b) };
  return buildLut((c, x) => lookup(master, own[c][x]));
}

export function isIdentityLut(lut: Lut): boolean {
  for (let i = 0; i < 256; i++) if (lut[i * 4] !== i || lut[i * 4 + 1] !== i || lut[i * 4 + 2] !== i) return false;
  return true;
}

/* ---------- Histograms ---------- */

export interface Histogram {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  /** Luminance (Rec. 601), what the composite channel shows. */
  luma: Uint32Array;
  /** Pixels counted. */
  total: number;
  /** Pixels each count stands for (a big picture is sampled). */
  scale: number;
}

export function emptyHistogram(): Histogram {
  return { r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), luma: new Uint32Array(256), total: 0, scale: 1 };
}

export const channelBins = (h: Histogram, c: Channel): Uint32Array => (c === "rgb" ? h.luma : h[c]);

/** The darkest and lightest values once `clip` of the pixels at each end are let go. */
export function clipRange(bins: Uint32Array, clip = 0.001): [number, number] {
  let total = 0;
  for (const v of bins) total += v;
  if (!total) return [0, 255];
  const cut = total * clip;
  let lo = 0;
  for (let acc = 0; lo < 255 && acc + bins[lo] <= cut; lo++) acc += bins[lo];
  let hi = 255;
  for (let acc = 0; hi > 0 && acc + bins[hi] <= cut; hi--) acc += bins[hi];
  return hi - lo < 2 ? [0, 255] : [lo, hi];
}

/** Auto: stretches each colour channel to its own range (0.1 % clipped at each end), as Photoshop's per-channel contrast. */
export function autoLevels(h: Histogram, levels: Levels): Levels {
  const next: Levels = { ...levels };
  for (const c of COLOUR) {
    const [lo, hi] = clipRange(h[c]);
    next[c] = { ...neutralLevelsChannel(), inBlack: lo, inWhite: hi };
  }
  return next;
}

/**
 * The bins as heights 0–1 for drawing: scaled so a few spikes (a flat background, say) don't flatten
 * everything else.
 */
export function binHeights(bins: Uint32Array): number[] {
  const sorted = [...bins].sort((a, b) => b - a);
  // The tenth largest: flat colour areas make single spikes that would otherwise set the scale.
  const scale = Math.max(1, sorted[10] * 1.25);
  return [...bins].map((v) => Math.min(1, v / scale));
}

/** Auto contrast: one stretch for all three channels together, so colours don't shift. */
export function autoContrast(h: Histogram): Levels {
  const all = new Uint32Array(256);
  for (let v = 0; v < 256; v++) all[v] = h.r[v] + h.g[v] + h.b[v];
  const [lo, hi] = clipRange(all);
  const l = neutralLevels();
  l.rgb = { ...l.rgb, inBlack: lo, inWhite: hi };
  return l;
}

/**
 * Auto colour: each channel stretched to its own range, then its midtones moved so the three channels
 * average the same (a cast over the whole picture goes).
 */
export function autoColour(h: Histogram): Levels {
  const l = autoLevels(h, neutralLevels());
  if (!h.total) return l;
  const means = COLOUR.map((c) => {
    let sum = 0;
    for (let v = 0; v < 256; v++) sum += h[c][v] * levelsMap(l[c], v);
    return sum / h.total / 255;
  });
  const target = (means[0] + means[1] + means[2]) / 3;
  if (target <= 0.02 || target >= 0.98) return l;
  COLOUR.forEach((c, i) => {
    const m = clamp(means[i], 0.01, 0.99);
    l[c] = { ...l[c], gamma: roundGamma(Math.log(m) / Math.log(target)) };
  });
  return l;
}

/** A gradient's stops, 0–1 positions with RGB 0–255, as a table of 256 colours. */
export function gradientLut(stops: [number, [number, number, number]][]): Lut {
  const lut = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    let k = 0;
    while (k < stops.length - 2 && stops[k + 1][0] < x) k++;
    const [p0, c0] = stops[k];
    const [p1, c1] = stops[Math.min(k + 1, stops.length - 1)];
    const f = p1 > p0 ? clamp((x - p0) / (p1 - p0), 0, 1) : 0;
    for (let j = 0; j < 3; j++) lut[i * 4 + j] = Math.round(c0[j] + (c1[j] - c0[j]) * f);
    lut[i * 4 + 3] = 255;
  }
  return lut;
}
