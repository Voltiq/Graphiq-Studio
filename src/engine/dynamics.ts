/*
 * Brush shape and dynamics: what each dab looks like beyond its place and size. The dab path lays dabs
 * along the stroke (x, y, radius, flow); this turns each into a dab for the shader with its angle,
 * roundness and colour, after scatter and jitter. Pure, so the brush previews use it too.
 */

import { rng } from "./tips";

export interface BrushShape {
  /** "round", "square", or an image tip's id. */
  tip: string;
  /** Degrees, anticlockwise from the right. */
  angle: number;
  /** Height over width, 0.05–1. */
  roundness: number;
  /** "fixed": the angle above; "direction": along the stroke; "tilt": where the pen leans (then the angle above). */
  angleMode: "fixed" | "direction" | "tilt";
  /** How far dabs stray from the path, across it, in brush diameters (0–2). */
  scatter: number;
  /** 0–1: how much smaller a dab may be. */
  sizeJitter: number;
  /** 0–1: how far a dab may turn, up to half a turn either way. */
  angleJitter: number;
  /** 0–1: how far the colour's hue may stray, up to half the wheel either way. */
  hueJitter: number;
  /** 0–1: how much darker a dab may be. */
  brightJitter: number;
  /** 0–1: paper grain showing through the paint. */
  grain: number;
  /** Size of the grain, in image pixels. */
  grainScale: number;
  /** Dual brush: a second tip of this size (pixels) breaks the paint up into its dots; 0 is off. */
  dual: number;
  /** Wet edges: the paint pools at the edge of the stroke and is thinner inside. */
  wet: boolean;
}

export const PLAIN_SHAPE: BrushShape = {
  tip: "round",
  angle: 0,
  roundness: 1,
  angleMode: "fixed",
  scatter: 0,
  sizeJitter: 0,
  angleJitter: 0,
  hueJitter: 0,
  brightJitter: 0,
  grain: 0,
  grainScale: 24,
  dual: 0,
  wet: false,
};

/** Floats per dab for the shader: x, y, radius, flow; angle, roundness, -, -; r, g, b, 1. */
export const DAB_STRIDE = 12;

/** Whether the shape needs dabs of their own colour (an RGBA stroke). */
export function needsColour(s: BrushShape) {
  return s.hueJitter > 0 || s.brightJitter > 0;
}

export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d + 6) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, max === 0 ? 0 : d / max, max];
}

export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  h = ((h % 1) + 1) % 1;
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  switch (i % 6) {
    case 0:
      return [v, t, p];
    case 1:
      return [q, v, p];
    case 2:
      return [p, v, t];
    case 3:
      return [p, q, v];
    case 4:
      return [t, p, v];
    default:
      return [v, p, q];
  }
}

/** Turns path dabs into shader dabs for one stroke; keeps the direction and random sequence between calls. */
export class Dynamics {
  private rand: () => number;
  private last: [number, number] | null = null;
  private dir = 0;
  private hsv: [number, number, number];

  constructor(
    private readonly s: BrushShape,
    private readonly color: [number, number, number],
    seed = 1,
  ) {
    this.rand = rng(seed);
    this.hsv = rgbToHsv(...color);
  }

  /** `dabs` in fours (x, y, radius, flow); `tilt` the pen's lean (degrees, x and y) while they were laid. */
  apply(dabs: ArrayLike<number>, tilt: [number, number] | null = null): Float32Array {
    const s = this.s;
    const n = Math.floor(dabs.length / 4);
    const out = new Float32Array(n * DAB_STRIDE);
    const base = (s.angle * Math.PI) / 180;
    for (let i = 0; i < n; i++) {
      let x = dabs[i * 4];
      let y = dabs[i * 4 + 1];
      let r = dabs[i * 4 + 2];
      const flow = dabs[i * 4 + 3];
      if (this.last) {
        const dx = x - this.last[0];
        const dy = y - this.last[1];
        if (dx * dx + dy * dy > 1e-6) this.dir = Math.atan2(-dy, dx);
      }
      this.last = [x, y];
      let angle = base;
      if (s.angleMode === "direction") angle = this.dir + base;
      else if (s.angleMode === "tilt" && tilt && (tilt[0] || tilt[1])) angle = Math.atan2(-tilt[1], tilt[0]) + base;
      if (s.angleJitter > 0) angle += (this.rand() * 2 - 1) * s.angleJitter * Math.PI;
      if (s.sizeJitter > 0) r *= 1 - s.sizeJitter * this.rand();
      if (s.scatter > 0) {
        // Across the stroke, either side.
        const off = (this.rand() * 2 - 1) * s.scatter * 2 * dabs[i * 4 + 2];
        x += -Math.sin(this.dir) * off;
        y += -Math.cos(this.dir) * off;
      }
      let [cr, cg, cb] = this.color;
      if (s.hueJitter > 0 || s.brightJitter > 0) {
        const [h, sat, v] = this.hsv;
        const hh = h + (this.rand() * 2 - 1) * s.hueJitter * 0.5;
        const vv = v * (1 - s.brightJitter * this.rand());
        [cr, cg, cb] = hsvToRgb(hh, sat, vv);
      }
      out.set([x, y, r, flow, angle, Math.min(1, Math.max(0.05, s.roundness)), 0, 0, cr, cg, cb, 1], i * DAB_STRIDE);
    }
    return out;
  }
}

/** How far past its radius a dab of this shape may reach (a square's corners, turned). */
export function reach(s: BrushShape) {
  return s.tip === "round" ? 1 : Math.SQRT2;
}
