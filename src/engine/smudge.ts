/*
 * The smudge tool's paint: each dab lays down the colour the brush carries and picks up some of what is
 * under it, so colour drags along the stroke and fades. This runs dab by dab on the CPU over the tiles
 * the stroke touches (premultiplied RGBA bytes), since every dab reads what the one before it left.
 */

const T = 512;

/** Brush falloff as the dab shader draws it: 1 within the hard core, easing to 0 at the edge. */
export function falloff(d: number, r: number, hardness: number): number {
  if (d >= r + 0.5) return 0;
  const edge = Math.min(1, Math.max(0, r - d + 0.5));
  if (hardness >= 0.995) return edge;
  const inner = r * hardness;
  const t = Math.min(1, Math.max(0, (d - inner) / (r + 0.5 - inner)));
  return edge * (1 - t * t * (3 - 2 * t));
}

export class SmudgeCore {
  /** The working pixels of each tile touched, premultiplied RGBA. */
  readonly tiles = new Map<number, Uint8ClampedArray>();
  /** The colour the brush carries, per pixel of the dab (premultiplied, 0–255). */
  private carry: Float32Array | null = null;
  private carryR = 0;
  /** Tiles changed since `takeChanged`, with the box changed in each (image pixels). */
  private changed = new Map<number, { x0: number; y0: number; x1: number; y1: number }>();

  constructor(
    readonly width: number,
    readonly height: number,
    private readonly cols: number,
    /** Tile `idx`'s pixels as the stroke starts; null for an empty tile. */
    private readonly load: (idx: number) => Uint8Array | Uint8ClampedArray | null,
  ) {}

  private tile(idx: number): Uint8ClampedArray {
    let t = this.tiles.get(idx);
    if (!t) {
      const src = this.load(idx);
      t = src ? Uint8ClampedArray.from(src) : new Uint8ClampedArray(T * T * 4);
      this.tiles.set(idx, t);
    }
    return t;
  }

  private at(x: number, y: number): [Uint8ClampedArray, number, number] {
    const idx = (y >> 9) * this.cols + (x >> 9);
    return [this.tile(idx), (((y & (T - 1)) << 9) | (x & (T - 1))) * 4, idx];
  }

  /**
   * One dab at (cx, cy) of radius r: lays down the carried colour at `strength` (0–1) through the
   * brush's falloff, then picks up what it left. The first dab only picks up.
   */
  dab(cx: number, cy: number, r: number, hardness: number, strength: number) {
    const R = Math.ceil(r + 1);
    const size = 2 * R + 1;
    const x0 = Math.round(cx);
    const y0 = Math.round(cy);
    const first = !this.carry || this.carryR !== R;
    if (first) {
      this.carry = new Float32Array(size * size * 4);
      this.carryR = R;
    }
    const carry = this.carry!;
    for (let dy = -R; dy <= R; dy++) {
      const y = y0 + dy;
      if (y < 0 || y >= this.height) continue;
      for (let dx = -R; dx <= R; dx++) {
        const x = x0 + dx;
        if (x < 0 || x >= this.width) continue;
        const k = ((dy + R) * size + (dx + R)) * 4;
        const [px, i, idx] = this.at(x, y);
        if (first) {
          for (let c = 0; c < 4; c++) carry[k + c] = px[i + c];
          continue;
        }
        const f = falloff(Math.hypot(x + 0.5 - cx, y + 0.5 - cy), r, hardness);
        if (f <= 0) continue;
        const a = strength * f;
        for (let c = 0; c < 4; c++) {
          const v = px[i + c] + (carry[k + c] - px[i + c]) * a;
          px[i + c] = v;
          // What the brush holds now: mostly its own colour at high strength, the picture's at low.
          carry[k + c] = carry[k + c] + (v - carry[k + c]) * (1 - strength) * f;
        }
        const box = this.changed.get(idx);
        const lx = x & (T - 1);
        const ly = y & (T - 1);
        if (!box) this.changed.set(idx, { x0: lx, y0: ly, x1: lx + 1, y1: ly + 1 });
        else {
          if (lx < box.x0) box.x0 = lx;
          if (ly < box.y0) box.y0 = ly;
          if (lx + 1 > box.x1) box.x1 = lx + 1;
          if (ly + 1 > box.y1) box.y1 = ly + 1;
        }
      }
    }
  }

  /** The tiles changed since the last call, with the box in each (tile pixels), to send to the GPU. */
  takeChanged(): Map<number, { x0: number; y0: number; x1: number; y1: number }> {
    const out = this.changed;
    this.changed = new Map();
    return out;
  }
}
