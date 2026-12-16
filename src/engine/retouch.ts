/*
 * What the retouch tools paint with. A stroke in mode 3 moves the layer towards a target picture, tile
 * by tile, as far as the brush covers it; this file makes those targets:
 * - a snapshot of the layer (or of every layer merged) as it was when the stroke began, so a stroke
 *   never reads its own paint;
 * - the snapshot moved by an offset and passed through a per-pixel effect (clone: moved, nothing else;
 *   red-eye, dodge and the like: not moved, an effect), made on the GPU as the stroke reaches each tile;
 * - or pixels worked out on the CPU for a rectangle (healing), written over the snapshot.
 */

import { BLEND_INDEX } from "./blend";
import type { Doc, Layer } from "./document";
import { getGpu, giveTileTexture, T, takeTileTexture } from "./context";
import { bindTarget, createProgram, type Program } from "./gl";
import { QUAD_VS } from "./shaders";
import { mergeTile } from "./renderer";
import type { Tile } from "./tile";
import type { Rect } from "./selection";

/** The pixels a stroke reads: the active layer, or every visible layer merged, frozen at the stroke's start. */
export class Snapshot {
  private layers: { tiles: (Tile | null)[]; opacity: number; blend: Layer["blend"] }[];
  private merged = new Map<number, WebGLTexture | null>();
  private readonly mergedAll: boolean;

  constructor(
    readonly doc: Doc,
    layer: Layer,
    all: boolean,
  ) {
    this.mergedAll = all;
    const from = all ? doc.layers.filter((l) => l.visible && l.opacity > 0) : [layer];
    this.layers = from.map((l) => ({ tiles: l.tiles.map((t) => t?.retain() ?? null), opacity: l.opacity, blend: l.blend }));
  }

  /** Tile `idx` of the snapshot; null where it's empty (or past the canvas). */
  tile(idx: number): WebGLTexture | null {
    if (idx < 0 || idx >= this.doc.tileCount) return null;
    if (!this.mergedAll) return this.layers[0]?.tiles[idx]?.tex() ?? null;
    if (this.merged.has(idx)) return this.merged.get(idx)!;
    const passes = this.layers
      .map((l) => ({ tile: l.tiles[idx], opacity: l.opacity, mode: BLEND_INDEX[l.blend] }))
      .filter((p) => p.tile);
    let tex: WebGLTexture | null = null;
    if (passes.length) {
      tex = takeTileTexture();
      mergeTile(this.doc, idx, passes, tex);
    }
    this.merged.set(idx, tex);
    return tex;
  }

  release() {
    for (const l of this.layers) for (const t of l.tiles) t?.release();
    for (const tex of this.merged.values()) if (tex) giveTileTexture(tex);
    this.merged.clear();
    this.layers = [];
  }
}

/**
 * Per-pixel effect: GLSL for `vec4 effect(vec4 c, ivec2 g)`, c premultiplied at image pixel g (read from
 * g + u_shift). It may read neighbours with `fetchAt(g + u_shift + d)` up to a tile away, and has the
 * values `u_v` and `u_w`.
 */
export const NO_EFFECT = "vec4 effect(vec4 c, ivec2 g) { return c; }";

const programs = new Map<string, Program>();

function program(effect: string): Program {
  let p = programs.get(effect);
  if (p) return p;
  p = createProgram(
    getGpu().gl,
    QUAD_VS,
    `#version 300 es
precision highp float;
precision highp int;
${[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => `uniform sampler2D u_t${i};`).join("\n")}
uniform ivec2 u_base;
uniform ivec2 u_origin;
uniform ivec2 u_shift;
uniform ivec2 u_canvas;
uniform int u_has;
uniform vec4 u_v;
uniform vec4 u_w;
out vec4 o;
const int T = ${T};
// The snapshot at image pixel g (clamped to the canvas): read from the 3 × 3 tiles round the source.
vec4 fetchAt(ivec2 g) {
  g = clamp(g, ivec2(0), u_canvas - 1);
  ivec2 l = g - u_base;
  ivec2 t = l / T;
  if (l.x < 0 || l.y < 0 || t.x > 2 || t.y > 2) return vec4(0.0);
  int k = t.y * 3 + t.x;
  if ((u_has & (1 << k)) == 0) return vec4(0.0);
  ivec2 q = l - t * T;
  if (k == 0) return texelFetch(u_t0, q, 0);
  if (k == 1) return texelFetch(u_t1, q, 0);
  if (k == 2) return texelFetch(u_t2, q, 0);
  if (k == 3) return texelFetch(u_t3, q, 0);
  if (k == 4) return texelFetch(u_t4, q, 0);
  if (k == 5) return texelFetch(u_t5, q, 0);
  if (k == 6) return texelFetch(u_t6, q, 0);
  if (k == 7) return texelFetch(u_t7, q, 0);
  return texelFetch(u_t8, q, 0);
}
// Out of the canvas reads nothing when cloning from past the edge.
vec4 fetchSource(ivec2 g) {
  return (g.x < 0 || g.y < 0 || g.x >= u_canvas.x || g.y >= u_canvas.y) ? vec4(0.0) : fetchAt(g);
}
${effect}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 g = u_origin + p;
  o = effect(fetchSource(g + u_shift), g);
}`,
  );
  programs.set(effect, p);
  return p;
}

/**
 * Makes the tiles a stroke paints towards: the snapshot read `shift` pixels away (source = here + shift)
 * through `effect`, whose values `u_v` and `u_w` are set from `values`. Each tile is made once, when the
 * stroke first needs it; `reset` drops them (a new shift, say).
 */
export class ShiftTarget {
  private made = new Map<number, WebGLTexture>();
  shift: [number, number] = [0, 0];
  values: number[] = [];
  /** Tiles to use instead of making them (healing writes its own). */
  override = new Map<number, WebGLTexture>();

  constructor(
    readonly snap: Snapshot,
    private readonly effect = NO_EFFECT,
  ) {}

  tile = (idx: number): WebGLTexture | null => {
    const own = this.override.get(idx);
    if (own) return own;
    let tex = this.made.get(idx);
    if (tex) return tex;
    tex = takeTileTexture();
    this.render(idx, tex);
    this.made.set(idx, tex);
    return tex;
  };

  private render(idx: number, target: WebGLTexture) {
    const doc = this.snap.doc;
    const { gl, quad } = getGpu();
    const r = doc.tileRect(idx);
    const sx = r.x + this.shift[0];
    const sy = r.y + this.shift[1];
    // The 3 × 3 tiles round where the moved tile starts: it reads from the middle four, and effects
    // that look at neighbours reach into the rest.
    const bx = Math.floor(sx / T) - 1;
    const by = Math.floor(sy / T) - 1;
    const tiles: (WebGLTexture | null)[] = [];
    for (let ty = by; ty < by + 3; ty++)
      for (let tx = bx; tx < bx + 3; tx++) tiles.push(tx < 0 || ty < 0 || tx >= doc.cols || ty >= doc.rows ? null : this.snap.tile(ty * doc.cols + tx));
    const p = program(this.effect);
    gl.useProgram(p.program);
    gl.bindVertexArray(quad);
    gl.disable(gl.BLEND);
    bindTarget(gl, target, T, T);
    gl.uniform4f(p.u.u_rect, 0, 0, T, T);
    gl.uniform4f(p.u.u_uv, 0, 0, 1, 1);
    gl.uniform2f(p.u.u_target, T, T);
    gl.uniform1f(p.u.u_flip, 1);
    let has = 0;
    tiles.forEach((t, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.uniform1i(p.u[`u_t${i}`], i);
      if (t) has |= 1 << i;
    });
    gl.uniform1i(p.u.u_has, has);
    gl.uniform2i(p.u.u_base, bx * T, by * T);
    gl.uniform2i(p.u.u_origin, r.x, r.y);
    gl.uniform2i(p.u.u_shift, this.shift[0], this.shift[1]);
    gl.uniform2i(p.u.u_canvas, doc.width, doc.height);
    const v = [...this.values, 0, 0, 0, 0, 0, 0, 0, 0];
    if (p.u.u_v) gl.uniform4f(p.u.u_v, v[0], v[1], v[2], v[3]);
    if (p.u.u_w) gl.uniform4f(p.u.u_w, v[4], v[5], v[6], v[7]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    for (let i = 0; i < 9; i++) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Forgets the tiles made so far (they're made again from the new shift or values). */
  reset() {
    for (const tex of this.made.values()) giveTileTexture(tex);
    this.made.clear();
  }

  release() {
    this.reset();
    for (const tex of this.override.values()) giveTileTexture(tex);
    this.override.clear();
  }
}

// ----- Rectangles of pixels, for healing on the CPU -----

/** The rectangle's pixels (premultiplied RGBA, rows top first) from tiles given by `tile`; empty tiles read as transparent. */
export function readRect(doc: Doc, tile: (idx: number) => WebGLTexture | null, rect: Rect): Uint8Array {
  const { gl } = getGpu();
  const out = new Uint8Array(rect.w * rect.h * 4);
  const buf = new Uint8Array(T * T * 4);
  for (const idx of doc.tilesIn(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h)) {
    const tex = tile(idx);
    if (!tex) continue;
    const r = doc.tileRect(idx);
    const x0 = Math.max(r.x, rect.x);
    const y0 = Math.max(r.y, rect.y);
    const x1 = Math.min(r.x + r.w, rect.x + rect.w);
    const y1 = Math.min(r.y + r.h, rect.y + rect.h);
    if (x1 <= x0 || y1 <= y0) continue;
    bindTarget(gl, tex, T, T);
    gl.readPixels(x0 - r.x, y0 - r.y, x1 - x0, y1 - y0, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const w = x1 - x0;
    for (let row = 0; row < y1 - y0; row++) out.set(buf.subarray(row * w * 4, (row + 1) * w * 4), ((y0 - rect.y + row) * rect.w + (x0 - rect.x)) * 4);
  }
  return out;
}

/** A one-channel mask (a stroke's coverage, or a selection's) over the rectangle, 0–255. */
export function readMask(doc: Doc, tile: (idx: number) => WebGLTexture | "full" | null, rect: Rect): Uint8Array {
  const { gl } = getGpu();
  const out = new Uint8Array(rect.w * rect.h);
  const buf = new Uint8Array(T * T * 4);
  for (const idx of doc.tilesIn(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h)) {
    const tex = tile(idx);
    if (!tex) continue;
    const r = doc.tileRect(idx);
    const x0 = Math.max(r.x, rect.x);
    const y0 = Math.max(r.y, rect.y);
    const x1 = Math.min(r.x + r.w, rect.x + rect.w);
    const y1 = Math.min(r.y + r.h, rect.y + rect.h);
    if (x1 <= x0 || y1 <= y0) continue;
    const w = x1 - x0;
    if (tex === "full") {
      for (let row = y0; row < y1; row++) out.fill(255, (row - rect.y) * rect.w + (x0 - rect.x), (row - rect.y) * rect.w + (x1 - rect.x));
      continue;
    }
    bindTarget(gl, tex, T, T);
    gl.readPixels(x0 - r.x, y0 - r.y, w, y1 - y0, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    for (let row = 0; row < y1 - y0; row++) {
      const o = (y0 - rect.y + row) * rect.w + (x0 - rect.x);
      for (let x = 0; x < w; x++) out[o + x] = buf[(row * w + x) * 4];
    }
  }
  return out;
}

/** Tile `idx` of `base` (or transparent) with the part of `pixels` (covering `rect`) that falls in it written over. */
export function tileWithRect(doc: Doc, base: WebGLTexture | null, idx: number, pixels: Uint8Array | Uint8ClampedArray, rect: Rect): WebGLTexture {
  const { gl } = getGpu();
  const tex = takeTileTexture();
  bindTarget(gl, tex, T, T);
  if (base) {
    // Copy the base in through a read framebuffer.
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, base, 0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, T, T);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
  } else {
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }
  const r = doc.tileRect(idx);
  const x0 = Math.max(r.x, rect.x);
  const y0 = Math.max(r.y, rect.y);
  const x1 = Math.min(r.x + r.w, rect.x + rect.w);
  const y1 = Math.min(r.y + r.h, rect.y + rect.h);
  if (x1 > x0 && y1 > y0) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, rect.w);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x0 - rect.x);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y0 - rect.y);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x0 - r.x, y0 - r.y, x1 - x0, y1 - y0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

/** The rectangle grown by `m` on each side, kept on the canvas. */
export function grow(doc: Doc, r: Rect, m: number): Rect {
  const x0 = Math.max(0, Math.floor(r.x - m));
  const y0 = Math.max(0, Math.floor(r.y - m));
  const x1 = Math.min(doc.width, Math.ceil(r.x + r.w + m));
  const y1 = Math.min(doc.height, Math.ceil(r.y + r.h + m));
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}
