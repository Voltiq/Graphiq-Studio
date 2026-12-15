/*
 * The selection: an 8-bit mask, tile by tile like the layers, so soft edges
 * (anti-aliased shapes, feathering, a colour range) are real and painting,
 * filling and filters fade out along them.
 *
 * A tile of the mask is `null` where nothing is selected, `FULL` where all of
 * it is, and otherwise a one-channel texture. Selections are immutable and
 * ref-counted: the document holds the current one, undo steps hold the ones
 * before and after them, and the textures go back to the pool when nobody
 * does.
 *
 * On screen the selection is outlined by marching ants drawn on the GPU: the
 * mask is drawn at screen resolution into a one-channel texture (only when the
 * view or the selection changes), and a second pass marks every pixel where it
 * crosses one half, with a dash pattern that moves.
 */

import { getGpu, giveMaskTexture, T, takeMaskTexture } from "./context";
import type { Doc } from "./document";
import { bindTarget, createProgram, createTexture, deleteTexture, type Program } from "./gl";
import { QUAD_VS } from "./shaders";

export const FULL = "full" as const;
export type MaskTile = WebGLTexture | null | typeof FULL;
export type SelectMode = "replace" | "add" | "subtract" | "intersect" | "xor";
export const SELECT_MODES: SelectMode[] = ["replace", "add", "subtract", "intersect", "xor"];

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export class Selection {
  private refs = 0;
  constructor(
    readonly tiles: MaskTile[],
    /** Holds every selected pixel; may be larger than the tightest box. */
    readonly bounds: Rect,
  ) {}

  retain(): this {
    this.refs++;
    return this;
  }

  release() {
    if (--this.refs > 0) return;
    for (const t of this.tiles) if (t && t !== FULL) giveMaskTexture(t);
    this.tiles.length = 0;
  }

  /** True when every tile is FULL: the whole canvas is selected. */
  get isAll(): boolean {
    return this.tiles.every((t) => t === FULL);
  }
}

// ----- Programs -----

/** Kind of a mask tile for the shaders: 0 nothing selected, 1 all of it, 2 the texture. */
export const kindOf = (t: MaskTile): number => (t === null ? 0 : t === FULL ? 1 : 2);

const COMBINE_FS = `#version 300 es
precision highp float;
uniform sampler2D u_a;
uniform int u_aKind;
uniform sampler2D u_b;
uniform int u_bKind;
uniform int u_mode;
out vec4 o;
float sel(sampler2D t, int kind, ivec2 p) { return kind == 0 ? 0.0 : kind == 1 ? 1.0 : texelFetch(t, p, 0).r; }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float a = sel(u_a, u_aKind, p);
  float b = sel(u_b, u_bKind, p);
  float v = b;
  if (u_mode == 1) v = max(a, b);
  else if (u_mode == 2) v = a * (1.0 - b);
  else if (u_mode == 3) v = min(a, b);
  else if (u_mode == 4) v = abs(a - b);
  o = vec4(v);
}`;

/** A quick-mask stroke over a mask value: 1 adds, 2 takes away, as much as its coverage (capped by opacity). */
const MASK_STROKE_GLSL = `
uniform sampler2D u_stroke;
uniform int u_strokeMode;
uniform float u_strokeOpacity;
float withStroke(float v, float coverage) {
  if (u_strokeMode == 0) return v;
  float a = clamp(coverage, 0.0, 1.0) * u_strokeOpacity;
  return u_strokeMode == 1 ? v + (1.0 - v) * a : v * (1.0 - a);
}
`;

/** One tile of the mask drawn into the screen-sized mask; `u_kind` 0 none, 1 all, 2 the texture; a quick-mask stroke on top. */
const SCREEN_FS = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform int u_kind;
in vec2 v_uv;
out vec4 o;
${MASK_STROKE_GLSL}
void main() {
  float v = u_kind == 0 ? 0.0 : u_kind == 1 ? 1.0 : texture(u_tex, v_uv).r;
  o = vec4(withStroke(v, u_strokeMode > 0 ? texture(u_stroke, v_uv).r : 0.0));
}`;

/** Bakes a quick-mask stroke into a mask tile. */
const MASK_BAKE_FS = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform int u_kind;
out vec4 o;
${MASK_STROKE_GLSL}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float v = u_kind == 0 ? 0.0 : u_kind == 1 ? 1.0 : texelFetch(u_tex, p, 0).r;
  o = vec4(withStroke(v, texelFetch(u_stroke, p, 0).r));
}`;

/** Marching ants where the screen mask crosses one half: black and white dashes that move with `u_phase`. */
const ANTS_FS = `#version 300 es
precision highp float;
uniform sampler2D u_mask;
uniform float u_phase;
uniform float u_dash;
out vec4 o;
bool inside(ivec2 p) { return texelFetch(u_mask, p, 0).r >= 0.5; }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(u_mask, 0);
  bool c = inside(p);
  bool edge = false;
  if (p.x > 0 && inside(p - ivec2(1, 0)) != c) edge = true;
  if (p.x < size.x - 1 && inside(p + ivec2(1, 0)) != c) edge = true;
  if (p.y > 0 && inside(p - ivec2(0, 1)) != c) edge = true;
  if (p.y < size.y - 1 && inside(p + ivec2(0, 1)) != c) edge = true;
  if (!edge) discard;
  float k = mod(floor((gl_FragCoord.x + gl_FragCoord.y + u_phase) / u_dash), 2.0);
  o = vec4(vec3(k), 1.0);
}`;

/** Quick mask: everything not selected is tinted. */
const TINT_FS = `#version 300 es
precision highp float;
uniform sampler2D u_mask;
uniform vec4 u_color;
out vec4 o;
void main() {
  float s = texelFetch(u_mask, ivec2(gl_FragCoord.xy), 0).r;
  o = u_color * (1.0 - s);
}`;

/** Mask tiles to the screen: image pixels through `u_xf` (the move tools' transform and the view), y down. */
const SCREEN_VS = `#version 300 es
in vec2 a_pos;
uniform vec4 u_rect;
uniform vec4 u_uv;
uniform vec2 u_target;
uniform mat3 u_xf;
out vec2 v_uv;
void main() {
  vec2 p = (u_xf * vec3(u_rect.xy + a_pos * u_rect.zw, 1.0)).xy;
  v_uv = u_uv.xy + a_pos * u_uv.zw;
  vec2 clip = p / u_target * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

let programs: { combine: Program; screen: Program; ants: Program; tint: Program; bake: Program } | null = null;

function progs() {
  if (!programs) {
    const { gl } = getGpu();
    programs = {
      combine: createProgram(gl, QUAD_VS, COMBINE_FS),
      screen: createProgram(gl, SCREEN_VS, SCREEN_FS),
      ants: createProgram(gl, QUAD_VS, ANTS_FS),
      tint: createProgram(gl, QUAD_VS, TINT_FS),
      bake: createProgram(gl, QUAD_VS, MASK_BAKE_FS),
    };
  }
  return programs;
}

function quad(u: Record<string, WebGLUniformLocation>, rect: [number, number, number, number], uv: [number, number, number, number], target: [number, number], flip = 1) {
  const { gl } = getGpu();
  gl.uniform4f(u.u_rect, ...rect);
  gl.uniform4f(u.u_uv, ...uv);
  gl.uniform2f(u.u_target, ...target);
  gl.uniform1f(u.u_flip, flip);
}

// ----- Making masks -----

export function unionRect(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function intersectRect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) };
}

/** `r` grown to whole pixels and clipped to the canvas. */
export function clipRect(doc: Doc, r: Rect): Rect {
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(doc.width, Math.ceil(r.x + r.w));
  const y1 = Math.min(doc.height, Math.ceil(r.y + r.h));
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

let raster: OffscreenCanvasRenderingContext2D | null = null;

function rasterContext(): OffscreenCanvasRenderingContext2D {
  if (!raster) {
    const c = new OffscreenCanvas(T, T);
    raster = c.getContext("2d", { willReadFrequently: false })!;
  }
  return raster;
}

/** Uploads what the raster canvas holds (white with coverage in alpha) into a new mask tile. */
function uploadRaster(): WebGLTexture {
  const { gl } = getGpu();
  const tex = takeMaskTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // Premultiplied white keeps the coverage in red. (Premultiplying on upload is the app's setting
  // everywhere; see context.ts. It's set here only to make that plain.)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, T, T, gl.RED, gl.UNSIGNED_BYTE, rasterContext().canvas);
  return tex;
}

/**
 * A mask from a shape: `draw` fills the shape in image pixels on a 2D context
 * (anti-aliased, unless `aliased`). Tiles that `inside` says are entirely in
 * the shape are FULL without being drawn.
 */
export function maskFromShape(
  doc: Doc,
  bounds: Rect,
  draw: (ctx: OffscreenCanvasRenderingContext2D) => void,
  opts: { inside?: (r: Rect) => boolean; aliased?: boolean } = {},
): MaskTile[] {
  const tiles: MaskTile[] = new Array(doc.tileCount).fill(null);
  const b = clipRect(doc, bounds);
  if (!b.w || !b.h) return tiles;
  const ctx = rasterContext();
  ctx.imageSmoothingEnabled = false;
  for (const idx of doc.tilesIn(b.x, b.y, b.x + b.w, b.y + b.h)) {
    const r = doc.tileRect(idx);
    if (opts.inside?.(r)) {
      tiles[idx] = FULL;
      continue;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, T, T);
    ctx.setTransform(1, 0, 0, 1, -r.x, -r.y);
    ctx.fillStyle = "#fff";
    draw(ctx);
    if (opts.aliased) threshold(ctx);
    tiles[idx] = uploadRaster();
  }
  return tiles;
}

/** Hard edges: coverage of one half or more becomes full, the rest nothing. */
function threshold(ctx: OffscreenCanvasRenderingContext2D) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const img = ctx.getImageData(0, 0, T, T);
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) d[i] = d[i] >= 128 ? 255 : 0;
  ctx.putImageData(img, 0, 0);
}

export function rectMask(doc: Doc, r: Rect): MaskTile[] {
  const x0 = Math.round(r.x);
  const y0 = Math.round(r.y);
  const x1 = Math.round(r.x + r.w);
  const y1 = Math.round(r.y + r.h);
  return maskFromShape(doc, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, (ctx) => ctx.fillRect(x0, y0, x1 - x0, y1 - y0), {
    inside: (t) => t.x >= x0 && t.y >= y0 && t.x + t.w <= x1 && t.y + t.h <= y1,
  });
}

export function ellipseMask(doc: Doc, r: Rect, aliased = false): MaskTile[] {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const rx = r.w / 2;
  const ry = r.h / 2;
  const inEllipse = (x: number, y: number) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
  return maskFromShape(
    doc,
    r,
    (ctx) => {
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(rx, 0.01), Math.max(ry, 0.01), 0, 0, Math.PI * 2);
      ctx.fill();
    },
    {
      aliased,
      // A tile is inside when its four corners are (an ellipse is convex).
      inside: (t) => rx > 0 && ry > 0 && inEllipse(t.x, t.y) && inEllipse(t.x + t.w, t.y) && inEllipse(t.x, t.y + t.h) && inEllipse(t.x + t.w, t.y + t.h),
    },
  );
}

/** A freehand or polygon lasso: the points in image pixels, closed, filled even-odd. */
export function polygonMask(doc: Doc, points: [number, number][], aliased = false): { tiles: MaskTile[]; bounds: Rect } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of points) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const bounds = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  const tiles = maskFromShape(
    doc,
    bounds,
    (ctx) => {
      ctx.beginPath();
      points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill("evenodd");
    },
    { aliased },
  );
  return { tiles, bounds };
}

/** A mask from bytes, one per pixel of each tile (512 × 512, rows from the top); null where a tile has none. */
export function maskFromBytes(doc: Doc, bytes: (Uint8Array | null)[]): MaskTile[] {
  const { gl } = getGpu();
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const tiles = bytes.map((b): MaskTile => {
    if (!b) return null;
    let all = true;
    let none = true;
    for (let i = 0; i < b.length && (all || none); i++) {
      if (b[i] !== 255) all = false;
      if (b[i] !== 0) none = false;
    }
    if (none) return null;
    if (all) return FULL;
    const tex = takeMaskTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, T, T, gl.RED, gl.UNSIGNED_BYTE, b);
    return tex;
  });
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
  void doc;
  return tiles;
}

/**
 * The magic wand: the pixels whose colour is within `tolerance` (0–1) of the
 * one at (x, y), connected to it (or anywhere, when `global`). `source` gives
 * the texture of a tile to look at (a layer's, or the composite's); tiles are
 * read back only as the fill reaches them. Null when (x, y) is off the canvas.
 */
export function magicWand(
  doc: Doc,
  source: (idx: number) => WebGLTexture | null,
  x: number,
  y: number,
  tolerance: number,
  global: boolean,
): { tiles: MaskTile[]; bounds: Rect } | null {
  x = Math.floor(x);
  y = Math.floor(y);
  const W = doc.width;
  const H = doc.height;
  if (x < 0 || y < 0 || x >= W || y >= H) return null;
  const { gl } = getGpu();
  const cols = doc.cols;
  const n = doc.tileCount;
  const buf = new Uint8Array(T * T * 4);
  const read = (idx: number): Uint8Array | null => {
    const tex = source(idx);
    if (!tex) return null;
    bindTarget(gl, tex, T, T);
    gl.readPixels(0, 0, T, T, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf;
  };
  // The colour clicked, premultiplied: every transparent pixel is the same, whatever colour it once had.
  const seedIdx = (y >> 9) * cols + (x >> 9);
  const seedPx = read(seedIdx);
  const si = (((y & (T - 1)) << 9) | (x & (T - 1))) * 4;
  const r0 = seedPx ? seedPx[si] : 0;
  const g0 = seedPx ? seedPx[si + 1] : 0;
  const b0 = seedPx ? seedPx[si + 2] : 0;
  const a0 = seedPx ? seedPx[si + 3] : 0;
  const limit = 4 * (tolerance * 255) ** 2;
  const emptyMatches = r0 * r0 + g0 * g0 + b0 * b0 + a0 * a0 <= limit;

  /** 1 where tile `idx` matches the colour, 0 elsewhere (and past the canvas edge). */
  const matchTile = (idx: number): Uint8Array => {
    const out = new Uint8Array(T * T);
    const r = doc.tileRect(idx);
    const px = read(idx);
    if (!px) {
      if (emptyMatches) for (let ty = 0; ty < r.h; ty++) out.fill(1, ty * T, ty * T + r.w);
      return out;
    }
    for (let ty = 0; ty < r.h; ty++) {
      let i = ty * T;
      const end = i + r.w;
      for (; i < end; i++) {
        const k = i * 4;
        const dr = px[k] - r0;
        const dg = px[k + 1] - g0;
        const db = px[k + 2] - b0;
        const da = px[k + 3] - a0;
        if (dr * dr + dg * dg + db * db + da * da <= limit) out[i] = 1;
      }
    }
    return out;
  };

  // Per tile: 1 matches, 2 selected (0 neither).
  const state: (Uint8Array | undefined)[] = new Array(n);
  if (global) {
    for (let idx = 0; idx < n; idx++) {
      if (!source(idx)) {
        // An empty tile is all of one colour: no need to look at it.
        if (emptyMatches) state[idx] = new Uint8Array(T * T).fill(2);
        continue;
      }
      const m = matchTile(idx);
      for (let i = 0; i < m.length; i++) if (m[i]) m[i] = 2;
      state[idx] = m;
    }
  } else {
    const tile = (idx: number) => (state[idx] ??= matchTile(idx));
    // Scanline fill: take the run of matching pixels along a row, then look for runs in the rows above and below.
    const stack: number[] = [x, y];
    while (stack.length) {
      const py = stack.pop()!;
      const px0 = stack.pop()!;
      const rowBase = (py >> 9) * cols;
      const off = (py & (T - 1)) << 9;
      let a = tile(rowBase + (px0 >> 9));
      if (a[off | (px0 & (T - 1))] !== 1) continue;
      // Left end of the run.
      let l = px0;
      while (l > 0) {
        const nx = l - 1;
        if ((nx & (T - 1)) === T - 1) a = tile(rowBase + (nx >> 9));
        if (a[off | (nx & (T - 1))] !== 1) break;
        l = nx;
      }
      // Right end, marking the run on the way.
      let r = l;
      a = tile(rowBase + (l >> 9));
      for (;;) {
        a[off | (r & (T - 1))] = 2;
        const nx = r + 1;
        if (nx >= W) break;
        if ((nx & (T - 1)) === 0) a = tile(rowBase + (nx >> 9));
        if (a[off | (nx & (T - 1))] !== 1) break;
        r = nx;
      }
      // Runs in the neighbouring rows, one seed each.
      for (let ny = py - 1; ny <= py + 1; ny += 2) {
        if (ny < 0 || ny >= H) continue;
        const nBase = (ny >> 9) * cols;
        const nOff = (ny & (T - 1)) << 9;
        let b = tile(nBase + (l >> 9));
        let inRun = false;
        for (let i = l; i <= r; i++) {
          if (i > l && (i & (T - 1)) === 0) b = tile(nBase + (i >> 9));
          const m = b[nOff | (i & (T - 1))] === 1;
          if (m && !inRun) stack.push(i, ny);
          inRun = m;
        }
      }
    }
  }

  // Selected tiles to masks: all selected is FULL, none is nothing; the bounds cover the tiles with a selection.
  const bytes: (Uint8Array | null)[] = new Array(n).fill(null);
  let bx0 = Infinity;
  let by0 = Infinity;
  let bx1 = -Infinity;
  let by1 = -Infinity;
  for (let idx = 0; idx < n; idx++) {
    const st = state[idx];
    if (!st) continue;
    const r = doc.tileRect(idx);
    let count = 0;
    for (let ty = 0; ty < r.h; ty++) {
      let i = ty * T;
      const end = i + r.w;
      for (; i < end; i++) {
        if (st[i] === 2) {
          st[i] = 255;
          count++;
        } else st[i] = 0;
      }
    }
    if (!count) continue;
    if (count === r.w * r.h) st.fill(255);
    bytes[idx] = st;
    bx0 = Math.min(bx0, r.x);
    by0 = Math.min(by0, r.y);
    bx1 = Math.max(bx1, r.x + r.w);
    by1 = Math.max(by1, r.y + r.h);
  }
  if (bx1 < bx0) return { tiles: new Array(n).fill(null), bounds: { x: 0, y: 0, w: 0, h: 0 } };
  return { tiles: maskFromBytes(doc, bytes), bounds: { x: bx0, y: by0, w: bx1 - bx0, h: by1 - by0 } };
}

const MODE_INDEX: Record<SelectMode, number> = { replace: 0, add: 1, subtract: 2, intersect: 3, xor: 4 };

/**
 * The selection made by applying `shape` to `old` in `mode`. `shape`'s tiles
 * are taken over (freed or kept in the result). Returns null when nothing ends
 * up selected.
 */
export function combine(doc: Doc, old: Selection | null, shape: MaskTile[], shapeBounds: Rect, mode: SelectMode): Selection | null {
  const g = getGpu();
  const { gl } = g;
  const a = old?.tiles ?? new Array<MaskTile>(doc.tileCount).fill(null);
  if (mode === "replace" || !old) {
    if (mode === "subtract" || mode === "intersect") {
      // Nothing to take from or to keep.
      for (const t of shape) if (t && t !== FULL) giveMaskTexture(t);
      return null;
    }
    return shape.some((t) => t) ? new Selection(shape, clipRect(doc, shapeBounds)) : null;
  }
  const out: MaskTile[] = new Array(doc.tileCount).fill(null);
  const p = progs().combine;
  let program = false;
  for (let idx = 0; idx < doc.tileCount; idx++) {
    const ta = a[idx];
    const tb = shape[idx];
    // Answers that need no drawing.
    const ka = kindOf(ta);
    const kb = kindOf(tb);
    let quick: MaskTile | undefined;
    if (mode === "add") quick = ka === 1 || kb === 1 ? FULL : ka === 0 ? tb : kb === 0 ? ta : undefined;
    else if (mode === "subtract") quick = ka === 0 || kb === 1 ? null : kb === 0 ? ta : undefined;
    else if (mode === "intersect") quick = ka === 0 || kb === 0 ? null : ka === 1 ? tb : kb === 1 ? ta : undefined;
    else if (mode === "xor") quick = ka === 0 ? tb : kb === 0 ? ta : ka === 1 && kb === 1 ? null : undefined;
    if (quick !== undefined) {
      out[idx] = quick === ta && ta && ta !== FULL ? copyMask(ta) : quick;
      continue;
    }
    if (!program) {
      gl.useProgram(p.program);
      gl.bindVertexArray(g.quad);
      gl.disable(gl.BLEND);
      quad(p.u, [0, 0, T, T], [0, 0, 1, 1], [T, T]);
      gl.uniform1i(p.u.u_a, 0);
      gl.uniform1i(p.u.u_b, 1);
      gl.uniform1i(p.u.u_mode, MODE_INDEX[mode]);
      program = true;
    }
    const tex = takeMaskTexture();
    bindTarget(gl, tex, T, T);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, ka === 2 ? (ta as WebGLTexture) : null);
    gl.uniform1i(p.u.u_aKind, ka);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, kb === 2 ? (tb as WebGLTexture) : null);
    gl.uniform1i(p.u.u_bKind, kb);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    out[idx] = tex;
  }
  // The shape's own textures that weren't passed through.
  for (let i = 0; i < shape.length; i++) {
    const t = shape[i];
    if (t && t !== FULL && out[i] !== t) giveMaskTexture(t);
  }
  if (!out.some((t) => t)) return null;
  const bounds =
    mode === "add" || mode === "xor" ? unionRect(old.bounds, clipRect(doc, shapeBounds)) : mode === "intersect" ? intersectRect(old.bounds, clipRect(doc, shapeBounds)) : old.bounds;
  return new Selection(out, bounds);
}

function copyMask(src: WebGLTexture): WebGLTexture {
  const g = getGpu();
  const { gl } = g;
  const p = progs().combine;
  gl.useProgram(p.program);
  gl.bindVertexArray(g.quad);
  gl.disable(gl.BLEND);
  quad(p.u, [0, 0, T, T], [0, 0, 1, 1], [T, T]);
  gl.uniform1i(p.u.u_a, 0);
  gl.uniform1i(p.u.u_b, 1);
  gl.uniform1i(p.u.u_mode, 0);
  const tex = takeMaskTexture();
  bindTarget(gl, tex, T, T);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, src);
  gl.uniform1i(p.u.u_aKind, 0);
  gl.uniform1i(p.u.u_bKind, 2);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  return tex;
}

export function selectAll(doc: Doc): Selection {
  return new Selection(new Array(doc.tileCount).fill(FULL), { x: 0, y: 0, w: doc.width, h: doc.height });
}

/** Everything that `sel` leaves out. Null when that's nothing. */
export function invert(doc: Doc, sel: Selection | null): Selection | null {
  if (!sel) return selectAll(doc);
  const all = selectAll(doc);
  return combine(doc, sel, all.tiles.slice(), all.bounds, "xor") ?? null;
}

/**
 * The selection's mask read back, 0–255 per pixel, for the tightest box
 * around what's selected (at least half selected). Null when nothing is.
 */
export function tightBounds(doc: Doc, sel: Selection): Rect | null {
  const hit = tightCache.get(sel);
  if (hit !== undefined) return hit;
  const g = getGpu();
  const { gl } = g;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const buf = new Uint8Array(T * T * 4);
  const b = sel.bounds;
  const tiles = doc.tilesIn(b.x, b.y, b.x + b.w, b.y + b.h).filter((idx) => sel.tiles[idx]);
  // Outermost tiles first: once they've set the bounds, the tiles inside them can't change it and aren't read.
  const cols = tiles.map((i) => i % doc.cols);
  const rows = tiles.map((i) => Math.floor(i / doc.cols));
  const [c0, c1, r0, r1] = [Math.min(...cols), Math.max(...cols), Math.min(...rows), Math.max(...rows)];
  const depth = (i: number) => {
    const c = i % doc.cols;
    const r = Math.floor(i / doc.cols);
    return Math.min(c - c0, c1 - c, r - r0, r1 - r);
  };
  tiles.sort((a, b2) => depth(a) - depth(b2));
  for (const idx of tiles) {
    const t = sel.tiles[idx];
    const r = doc.tileRect(idx);
    if (r.x >= x0 && r.y >= y0 && r.x + r.w <= x1 && r.y + r.h <= y1) continue;
    if (t === FULL) {
      x0 = Math.min(x0, r.x);
      y0 = Math.min(y0, r.y);
      x1 = Math.max(x1, r.x + r.w);
      y1 = Math.max(y1, r.y + r.h);
      continue;
    }
    bindTarget(gl, t as WebGLTexture, T, T);
    gl.readPixels(0, 0, T, T, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    for (let y = 0; y < r.h; y++) {
      const row = y * T * 4;
      let first = -1;
      for (let x = 0; x < r.w; x++) {
        if (buf[row + x * 4] >= 128) {
          first = x;
          break;
        }
      }
      if (first < 0) continue;
      let last = first;
      for (let x = r.w - 1; x > first; x--) {
        if (buf[row + x * 4] >= 128) {
          last = x;
          break;
        }
      }
      x0 = Math.min(x0, r.x + first);
      x1 = Math.max(x1, r.x + last + 1);
      y0 = Math.min(y0, r.y + y);
      y1 = Math.max(y1, r.y + y + 1);
    }
  }
  const out = x1 > x0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  tightCache.set(sel, out);
  return out;
}

/** Tight boxes already found, by selection (they never change). */
const tightCache = new WeakMap<Selection, Rect | null>();

/** Tells `tightBounds` a selection's box when it is known without looking (the move tools know where they put it). */
export function knowTightBounds(sel: Selection, box: Rect | null) {
  tightCache.set(sel, box);
}

// ----- On screen -----

let screen: { tex: WebGLTexture; w: number; h: number; key: string } | null = null;

/**
 * Draws the selection's outline (and, for quick mask, the tint) over the view.
 * `phase` moves the ants. Called by drawView after the image.
 */
export function drawSelection(
  doc: Doc,
  sel: Selection | null,
  width: number,
  height: number,
  dpr: number,
  phase: number,
  quickMask: boolean,
  /** Where the move tools have taken it, if anywhere. */
  m: readonly number[] = [1, 0, 0, 1, 0, 0],
) {
  const g = getGpu();
  const { gl } = g;
  const v = doc.view;
  if (!v) return;
  const p = progs();
  // The mask at screen resolution, redrawn only when something changed.
  const key = `${v.x},${v.y},${v.zoom},${width},${height},${m.join(",")}`;
  if (!screen || screen.w !== width || screen.h !== height) {
    if (screen) deleteTexture(gl, screen.tex);
    screen = { tex: createTexture(gl, width, height, { format: "r8" }), w: width, h: height, key: "" };
    gl.bindTexture(gl.TEXTURE_2D, screen.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  }
  // A quick-mask stroke in progress changes the mask every frame.
  const live = quickMask && doc.stroke?.mask ? doc.stroke : null;
  if (screen.key !== key || screenFor !== sel || live || screenLive) {
    screenLive = !!live;
    screen.key = key;
    screenFor = sel;
    bindTarget(gl, screen.tex, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(p.screen.program);
    gl.bindVertexArray(g.quad);
    gl.disable(gl.BLEND);
    gl.uniform1i(p.screen.u.u_tex, 0);
    gl.uniform1i(p.screen.u.u_stroke, 1);
    gl.uniform1i(p.screen.u.u_strokeMode, 0);
    gl.activeTexture(gl.TEXTURE0);
    // Nothing bound to sample from while drawing into the screen mask (it may still be bound from the last frame).
    gl.bindTexture(gl.TEXTURE_2D, null);
    const ox = Math.round(v.x);
    const oy = Math.round(v.y);
    const z = v.zoom;
    const moved = m[0] !== 1 || m[1] !== 0 || m[2] !== 0 || m[3] !== 1;
    const filter = v.zoom >= 1 && !moved ? gl.NEAREST : gl.LINEAR;
    // Image to screen: the transform, then the view.
    gl.uniformMatrix3fv(p.screen.u.u_xf, false, [z * m[0], z * m[1], 0, z * m[2], z * m[3], 0, z * m[4] + ox, z * m[5] + oy, 1]);
    gl.uniform2f(p.screen.u.u_target, width, height);
    const todo = new Set<number>();
    if (sel) {
      const b = sel.bounds;
      for (const idx of doc.tilesIn(b.x, b.y, b.x + b.w, b.y + b.h)) if (sel.tiles[idx]) todo.add(idx);
    }
    if (live) {
      gl.uniform1i(p.screen.u.u_strokeMode, live.mode);
      gl.uniform1f(p.screen.u.u_strokeOpacity, live.opacity);
      for (const idx of live.tiles.keys()) todo.add(idx);
    }
    for (const idx of todo) {
      const t = sel ? sel.tiles[idx] : null;
      const r = doc.tileRect(idx);
      if (live) {
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, live.tiles.get(idx) ?? null);
        gl.uniform1i(p.screen.u.u_strokeMode, live.tiles.has(idx) ? live.mode : 0);
        gl.activeTexture(gl.TEXTURE0);
      }
      gl.uniform1i(p.screen.u.u_kind, kindOf(t));
      gl.bindTexture(gl.TEXTURE_2D, t && t !== FULL ? t : null);
      if (t && t !== FULL) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      }
      gl.uniform4f(p.screen.u.u_rect, r.x, r.y, r.w, r.h);
      gl.uniform4f(p.screen.u.u_uv, 0, 0, r.w / T, r.h / T);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (t && t !== FULL) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      }
    }
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, width, height);
  gl.bindVertexArray(g.quad);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, screen.tex);
  if (quickMask) {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(p.tint.program);
    gl.uniform1i(p.tint.u.u_mask, 0);
    gl.uniform4f(p.tint.u.u_color, 0.5, 0.06, 0.06, 0.5);
    // Over the picture only, not the space around it.
    quad(p.tint.u, [Math.round(v.x), Math.round(v.y), doc.width * v.zoom, doc.height * v.zoom], [0, 0, 1, 1], [width, height], -1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.BLEND);
    return;
  }
  gl.disable(gl.BLEND);
  gl.useProgram(p.ants.program);
  gl.uniform1i(p.ants.u.u_mask, 0);
  gl.uniform1f(p.ants.u.u_phase, phase);
  gl.uniform1f(p.ants.u.u_dash, Math.max(3, Math.round(4 * dpr)));
  quad(p.ants.u, [0, 0, width, height], [0, 0, 1, 1], [width, height]);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

let screenFor: Selection | null = null;
let screenLive = false;

/**
 * The selection with a quick-mask stroke baked in: tiles the stroke touched
 * are redrawn, the others are copied. Null when nothing is left selected.
 */
export function bakeMaskStroke(doc: Doc, sel: Selection | null, stroke: { mode: 1 | 2; opacity: number; tiles: Map<number, WebGLTexture> }): Selection | null {
  const g = getGpu();
  const { gl } = g;
  const p = progs();
  const out: MaskTile[] = new Array(doc.tileCount).fill(null);
  let bounds: Rect | null = sel ? sel.bounds : null;
  for (let idx = 0; idx < doc.tileCount; idx++) {
    const t = sel ? sel.tiles[idx] : null;
    const cov = stroke.tiles.get(idx);
    if (!cov) {
      out[idx] = t && t !== FULL ? copyMask(t) : t;
      continue;
    }
    if (stroke.mode === 2 && !t) continue;
    gl.useProgram(p.bake.program);
    gl.bindVertexArray(g.quad);
    gl.disable(gl.BLEND);
    quad(p.bake.u, [0, 0, T, T], [0, 0, 1, 1], [T, T]);
    gl.uniform1i(p.bake.u.u_tex, 0);
    gl.uniform1i(p.bake.u.u_stroke, 1);
    gl.uniform1i(p.bake.u.u_kind, kindOf(t));
    gl.uniform1i(p.bake.u.u_strokeMode, stroke.mode);
    gl.uniform1f(p.bake.u.u_strokeOpacity, stroke.opacity);
    const tex = takeMaskTexture();
    bindTarget(gl, tex, T, T);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t && t !== FULL ? t : null);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, cov);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    out[idx] = tex;
    const r = doc.tileRect(idx);
    if (stroke.mode === 1) bounds = bounds ? unionRect(bounds, r) : { ...r };
  }
  if (!out.some((t) => t) || !bounds) {
    for (const t of out) if (t && t !== FULL) giveMaskTexture(t);
    return null;
  }
  return new Selection(out, clipRect(doc, bounds));
}
