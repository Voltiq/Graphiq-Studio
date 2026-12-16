/*
 * Brush tips. Round and square tips are drawn by the dab shader; image tips are grey bitmaps (255 paints
 * fully, 0 not at all) that it samples, scaled and turned to each dab. A few come with the app, made
 * here from fixed random seeds so they're the same everywhere; more can be made from a selection.
 */

export const TIP_SIZE = 128;

export interface TipImage {
  id: string;
  name: string;
  width: number;
  height: number;
  /** One byte a pixel, rows top first. */
  data: Uint8Array;
}

/** A small, fast random sequence from a seed (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function blank(): Float32Array {
  return new Float32Array(TIP_SIZE * TIP_SIZE);
}

function toBytes(f: Float32Array): Uint8Array {
  const out = new Uint8Array(f.length);
  for (let i = 0; i < f.length; i++) out[i] = Math.round(Math.min(1, Math.max(0, f[i])) * 255);
  return out;
}

/** Adds a soft disc at (cx, cy) of radius r and strength a (canvas units 0–1). */
function disc(f: Float32Array, cx: number, cy: number, r: number, a: number, soft = 0.25) {
  const S = TIP_SIZE;
  const x0 = Math.max(0, Math.floor((cx - r) * S));
  const x1 = Math.min(S - 1, Math.ceil((cx + r) * S));
  const y0 = Math.max(0, Math.floor((cy - r) * S));
  const y1 = Math.min(S - 1, Math.ceil((cy + r) * S));
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot((x + 0.5) / S - cx, (y + 0.5) / S - cy) / r;
      if (d >= 1) continue;
      const v = d < 1 - soft ? 1 : (1 - d) / soft;
      const i = y * S + x;
      f[i] = f[i] + (1 - f[i]) * v * a;
    }
}

/** Value noise in 0–1 at (x, y), smooth between whole-number points. */
function noise2(x: number, y: number, seed: number): number {
  const h = (i: number, j: number) => {
    let n = (i * 374761393 + j * 668265263 + seed * 1442695041) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = h(xi, yi) + (h(xi + 1, yi) - h(xi, yi)) * sx;
  const b = h(xi, yi + 1) + (h(xi + 1, yi + 1) - h(xi, yi + 1)) * sx;
  return a + (b - a) * sy;
}

/** Chalk: a disc broken up by grain, ragged at the edge. */
function chalk(): Uint8Array {
  const f = blank();
  const S = TIP_SIZE;
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S - 0.5;
      const v = (y + 0.5) / S - 0.5;
      const n = noise2(x / 6, y / 6, 3) * 0.6 + noise2(x / 2, y / 2, 4) * 0.4;
      const edge = 0.46 - n * 0.12;
      const d = Math.hypot(u, v);
      if (d > edge) continue;
      f[y * S + x] = Math.min(1, Math.max(0, (n - 0.28) * 2.2)) * Math.min(1, (edge - d) * 30);
    }
  return toBytes(f);
}

/** Charcoal: a soft, streaky smear. */
function charcoal(): Uint8Array {
  const f = blank();
  const S = TIP_SIZE;
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const u = (x + 0.5) / S - 0.5;
      const v = (y + 0.5) / S - 0.5;
      const d = Math.hypot(u * 1.15, v);
      if (d > 0.5) continue;
      const streak = noise2(x / 1.5, y / 14, 7);
      const grain = noise2(x / 3, y / 3, 8);
      const fall = 1 - Math.pow(d / 0.5, 2);
      f[y * S + x] = Math.max(0, streak * 1.2 - 0.25) * (0.6 + grain * 0.6) * fall;
    }
  return toBytes(f);
}

/** Spatter: a cluster of drops of different sizes. */
function spatter(): Uint8Array {
  const f = blank();
  const r = rng(11);
  for (let i = 0; i < 46; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.pow(r(), 0.8) * 0.42;
    const size = 0.012 + Math.pow(r(), 3) * 0.07 * (1 - d);
    disc(f, 0.5 + Math.cos(a) * d, 0.5 + Math.sin(a) * d, size, 0.85 + r() * 0.15, 0.3);
  }
  return toBytes(f);
}

/** Bristles: the marks of a flat brush's hairs, side by side. */
function bristles(): Uint8Array {
  const f = blank();
  const r = rng(23);
  for (let i = 0; i < 26; i++) {
    const x = 0.08 + r() * 0.84;
    const y = 0.5 + (r() - 0.5) * 0.1;
    const len = 0.03 + r() * 0.05;
    for (let k = 0; k < 6; k++) disc(f, x, y + (k - 2.5) * len * 0.35, 0.012 + r() * 0.012, 0.5 + r() * 0.5, 0.6);
  }
  return toBytes(f);
}

/** Leaves: a scattered handful of small leaf shapes. */
function leaves(): Uint8Array {
  const f = blank();
  const S = TIP_SIZE;
  const r = rng(37);
  for (let i = 0; i < 7; i++) {
    const cx = 0.5 + (r() - 0.5) * 0.5;
    const cy = 0.5 + (r() - 0.5) * 0.5;
    const ang = r() * Math.PI;
    const len = 0.12 + r() * 0.1;
    const wid = len * 0.42;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    for (let y = 0; y < S; y++)
      for (let x = 0; x < S; x++) {
        const dx = (x + 0.5) / S - cx;
        const dy = (y + 0.5) / S - cy;
        const u = (dx * c + dy * s) / len;
        const v = (-dx * s + dy * c) / wid;
        if (Math.abs(u) >= 1) continue;
        const half = Math.sqrt(1 - u * u);
        if (Math.abs(v) >= half) continue;
        const i2 = y * S + x;
        f[i2] = Math.max(f[i2], Math.min(1, (half - Math.abs(v)) * 6) * (0.75 + 0.25 * (1 - Math.abs(v) * 2)));
      }
  }
  return toBytes(f);
}

const BUILT_IN: { id: string; name: string; make: () => Uint8Array }[] = [
  { id: "chalk", name: "Chalk", make: chalk },
  { id: "charcoal", name: "Charcoal", make: charcoal },
  { id: "spatter", name: "Spatter", make: spatter },
  { id: "bristles", name: "Bristles", make: bristles },
  { id: "leaves", name: "Leaves", make: leaves },
];

const made = new Map<string, TipImage>();
const custom = new Map<string, TipImage>();
let version = 0;

/** Bumps when the custom tips change, for caches to notice. */
export function tipsVersion() {
  return version;
}

/** Every image tip: the app's, then the ones made from selections. */
export function imageTips(): TipImage[] {
  return [...BUILT_IN.map((b) => tipImage(b.id)!), ...custom.values()];
}

export function tipImage(id: string): TipImage | null {
  const c = custom.get(id);
  if (c) return c;
  let t = made.get(id);
  if (!t) {
    const b = BUILT_IN.find((x) => x.id === id);
    if (!b) return null;
    t = { id, name: b.name, width: TIP_SIZE, height: TIP_SIZE, data: b.make() };
    made.set(id, t);
  }
  return t;
}

export function isCustomTip(id: string) {
  return custom.has(id);
}

export function addCustomTip(tip: TipImage) {
  custom.set(tip.id, tip);
  version++;
}

export function removeCustomTip(id: string) {
  custom.delete(id);
  version++;
}

export function customTips(): TipImage[] {
  return [...custom.values()];
}

/**
 * A tip from pixels (premultiplied RGBA): dark, opaque pixels paint, light or clear ones don't. The tip
 * is cropped to what paints and scaled to fit in `max` pixels.
 */
export function tipFromPixels(rgba: Uint8Array | Uint8ClampedArray, w: number, h: number, max = 256): { width: number; height: number; data: Uint8Array } | null {
  const ink = new Float32Array(w * h);
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const a = rgba[i + 3] / 255;
      // Premultiplied: the light in the pixel over white is rgb + (1 - a); ink is how far from white.
      const l = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255 + (1 - a);
      const v = Math.min(1, Math.max(0, 1 - l));
      ink[y * w + x] = v;
      if (v > 0.02) {
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
    }
  if (x1 < 0) return null;
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  const k = Math.min(1, max / Math.max(cw, ch));
  const ow = Math.max(1, Math.round(cw * k));
  const oh = Math.max(1, Math.round(ch * k));
  const out = new Uint8Array(ow * oh);
  // Box filter: each output pixel averages the source pixels it covers.
  for (let oy = 0; oy < oh; oy++) {
    const sy0 = y0 + oy / k;
    const sy1 = y0 + (oy + 1) / k;
    for (let ox = 0; ox < ow; ox++) {
      const sx0 = x0 + ox / k;
      const sx1 = x0 + (ox + 1) / k;
      let sum = 0;
      let n = 0;
      for (let sy = Math.floor(sy0); sy < Math.ceil(sy1); sy++)
        for (let sx = Math.floor(sx0); sx < Math.ceil(sx1); sx++) {
          sum += ink[sy * w + sx];
          n++;
        }
      out[oy * ow + ox] = Math.round((sum / Math.max(1, n)) * 255);
    }
  }
  return { width: ow, height: oh, data: out };
}

/** Stores the custom tips as text (for local storage). */
export function saveCustomTips(): string {
  return JSON.stringify(
    customTips().map((t) => {
      let s = "";
      for (let i = 0; i < t.data.length; i++) s += String.fromCharCode(t.data[i]);
      return { id: t.id, name: t.name, width: t.width, height: t.height, data: btoa(s) };
    }),
  );
}

export function loadCustomTips(text: string | null) {
  if (!text) return;
  try {
    for (const t of JSON.parse(text) as { id: string; name: string; width: number; height: number; data: string }[]) {
      const s = atob(t.data);
      const data = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) data[i] = s.charCodeAt(i);
      if (data.length === t.width * t.height) custom.set(t.id, { ...t, data });
    }
    version++;
  } catch {
    // A broken entry is dropped.
  }
}
