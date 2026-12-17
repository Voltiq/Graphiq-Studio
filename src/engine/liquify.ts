/*
 * Liquify: pixels pushed, twirled, puckered and bloated with a brush, and put back with Reconstruct.
 *
 * What the brush paints is a displacement field: for each spot of the image, how far away (in image
 * pixels) the pixel shown there comes from. It's kept on the GPU at up to 2048 texels a side, in 32-bit
 * floats, and read between its texels, so a few thousand pixels of push stay smooth. The layer is read
 * from a texture array, a tile per layer, so a pixel can come from anywhere. A freeze mask, painted
 * with its own brush, keeps the brush off what it covers.
 */

import { getGpu, giveTileTexture, T, takeTileTexture } from "./context";
import type { AdjustView, Doc, Layer } from "./document";
import { bindTarget, createProgram, type GL, type Program } from "./gl";

export type LiquifyTool = "push" | "twirl" | "twirl-left" | "pucker" | "bloat" | "reconstruct" | "freeze" | "thaw";

/** A field texel at image point p, read between texels (stored values are image pixels). */
const FIELD_GLSL = `
uniform highp sampler2D u_field;
uniform vec2 u_fsize;
uniform float u_s;
vec2 fieldTexel(ivec2 i) { return texelFetch(u_field, clamp(i, ivec2(0), ivec2(u_fsize) - 1), 0).xy; }
vec2 fieldAt(vec2 p) {
  vec2 f = p * u_s - 0.5;
  vec2 b = floor(f);
  vec2 w = f - b;
  ivec2 i = ivec2(b);
  return mix(mix(fieldTexel(i), fieldTexel(i + ivec2(1, 0)), w.x), mix(fieldTexel(i + ivec2(0, 1)), fieldTexel(i + ivec2(1, 1)), w.x), w.y);
}`;

const VS = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

/** One dab of the brush on the field: field texels in, field texels out. */
const DAB_FS = `#version 300 es
precision highp float;
precision highp int;
${FIELD_GLSL}
uniform sampler2D u_freeze;
uniform vec2 u_c;
uniform float u_r;
uniform float u_pressure;
uniform int u_mode;
uniform vec2 u_delta;
uniform float u_amount;
out vec4 o;
void main() {
  ivec2 F = ivec2(gl_FragCoord.xy);
  vec2 p = (vec2(F) + 0.5) / u_s;
  vec2 d0 = fieldTexel(F);
  float t = length(p - u_c) / u_r;
  float w = t < 1.0 ? (1.0 - t * t) * (1.0 - t * t) : 0.0;
  w *= u_pressure * (1.0 - texelFetch(u_freeze, F, 0).r);
  vec2 d = d0;
  if (w > 0.0) {
    if (u_mode == 0) {
      vec2 q = p - w * u_delta;
      d = fieldAt(q) - w * u_delta;
    } else if (u_mode == 1) {
      float a = -u_amount * w;
      vec2 r = p - u_c;
      vec2 q = u_c + vec2(cos(a) * r.x - sin(a) * r.y, sin(a) * r.x + cos(a) * r.y);
      d = (q - p) + fieldAt(q);
    } else if (u_mode == 2) {
      vec2 q = u_c + (p - u_c) * (1.0 + u_amount * w);
      d = (q - p) + fieldAt(q);
    } else {
      d = d0 * (1.0 - min(1.0, u_amount * w));
    }
  }
  o = vec4(d, 0.0, 1.0);
}`;

/** The freeze brush: a soft-edged disc, put on with MAX (freeze) or taken off (thaw). */
const FREEZE_FS = `#version 300 es
precision highp float;
uniform vec2 u_c;
uniform float u_r;
uniform float u_s;
uniform float u_pressure;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy / u_s;
  float t = length(p - u_c) / u_r;
  o = vec4(clamp((1.0 - t) * 5.0, 0.0, 1.0) * u_pressure);
}`;

/** A tile of the liquified layer. */
const OUT_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
uniform sampler2DArray u_src;
uniform int u_cols;
uniform vec2 u_canvas;
uniform vec2 u_origin;
uniform sampler2D u_freeze;
uniform bool u_tint;
${FIELD_GLSL}
out vec4 o;
vec4 srcTexel(ivec2 q) {
  ivec2 t = q / ${T};
  return texelFetch(u_src, ivec3(q - t * ${T}, t.y * u_cols + t.x), 0);
}
vec4 px(ivec2 q) { return srcTexel(clamp(q, ivec2(0), ivec2(u_canvas) - 1)); }
vec4 pxl(vec2 p) {
  vec2 f = p - 0.5;
  vec2 b = floor(f);
  vec2 w = f - b;
  ivec2 i = ivec2(b);
  return mix(mix(px(i), px(i + ivec2(1, 0)), w.x), mix(px(i + ivec2(0, 1)), px(i + ivec2(1, 1)), w.x), w.y);
}
void main() {
  vec2 p = u_origin + gl_FragCoord.xy;
  vec2 d = fieldAt(p);
  vec4 c = dot(d, d) < 1e-6 ? px(ivec2(p)) : pxl(p + d);
  if (u_tint) {
    float f = texture(u_freeze, p * u_s / u_fsize).r;
    c = mix(c, vec4(0.86, 0.16, 0.24, 1.0), 0.45 * f);
  }
  o = c;
}`;

let progs: { dab: Program; freeze: Program; out: Program } | null = null;
function programs(gl: GL) {
  if (!progs) progs = { dab: createProgram(gl, VS, DAB_FS), freeze: createProgram(gl, VS, FREEZE_FS), out: createProgram(gl, VS, OUT_FS) };
  return progs;
}

/** A liquify in progress on one layer; it stands in for the layer's tiles while the dialog is open. */
export class Liquify implements AdjustView {
  readonly layerId: number;
  readonly touchesEmpty = true;
  readonly cost = 2;
  /** Shows the frozen areas tinted red. */
  showFrozen = true;
  private readonly gl: GL;
  private readonly src: WebGLTexture;
  /** The field, and a second one to draw each dab into before it's copied back. */
  private readonly field: WebGLTexture;
  private readonly spare: WebGLTexture;
  private readonly freeze: WebGLTexture;
  private readonly fbField: WebGLFramebuffer;
  private readonly fbSpare: WebGLFramebuffer;
  private readonly fbFreeze: WebGLFramebuffer;
  /** Field texels per image pixel, and the field's size. */
  readonly s: number;
  readonly fw: number;
  readonly fh: number;
  /** Tiles the brush has been over: the only ones that can have changed. */
  readonly touched = new Set<number>();
  /** Tiles with some of the freeze mask on them. */
  private readonly frozen = new Set<number>();
  /** Tiles as last drawn for the screen, and the ones that are out of date. */
  private readonly cache = new Map<number, WebGLTexture>();
  private readonly stale = new Set<number>();

  constructor(
    readonly doc: Doc,
    layer: Layer,
  ) {
    const gl = (this.gl = getGpu().gl);
    if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("Liquify needs graphics that can draw in floating point.");
    if (doc.tileCount > (gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number)) throw new Error("This image is too big for Liquify on this PC's graphics.");
    this.layerId = layer.id;
    // Compiled now, so the first dab doesn't wait for them.
    programs(gl);
    this.s = Math.min(1, 2048 / Math.max(doc.width, doc.height));
    this.fw = Math.max(1, Math.ceil(doc.width * this.s));
    this.fh = Math.max(1, Math.ceil(doc.height * this.s));

    // The layer, a tile per array layer.
    gl.activeTexture(gl.TEXTURE0);
    this.src = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.src);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, T, T, doc.tileCount);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    layer.tiles.forEach((tile, idx) => {
      if (!tile) return;
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tile.tex(), 0);
      gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, idx, 0, 0, T, T);
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);

    const make = (format: number, filter: number) => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, this.fw, this.fh);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const f = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.viewport(0, 0, this.fw, this.fh);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      return [tex, f] as const;
    };
    [this.field, this.fbField] = make(gl.RG32F, gl.NEAREST);
    [this.spare, this.fbSpare] = make(gl.RG32F, gl.NEAREST);
    [this.freeze, this.fbFreeze] = make(gl.R8, gl.LINEAR);
    doc.adjusting = this;
  }

  /** The field texels a brush at (cx, cy) of radius r covers, clipped to the field. */
  private rectOf(cx: number, cy: number, r: number) {
    const x0 = Math.max(0, Math.floor((cx - r) * this.s) - 1);
    const y0 = Math.max(0, Math.floor((cy - r) * this.s) - 1);
    const x1 = Math.min(this.fw, Math.ceil((cx + r) * this.s) + 1);
    const y1 = Math.min(this.fh, Math.ceil((cy + r) * this.s) + 1);
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  }

  /** The image tiles a brush at (cx, cy) of radius r reaches. */
  private tilesNear(cx: number, cy: number, r: number): number[] {
    const d = this.doc;
    const out: number[] = [];
    const c0 = Math.max(0, Math.floor((cx - r) / T));
    const c1 = Math.min(d.cols - 1, Math.floor((cx + r) / T));
    const r0 = Math.max(0, Math.floor((cy - r) / T));
    const r1 = Math.min(d.rows - 1, Math.floor((cy + r) / T));
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) out.push(row * d.cols + col);
    return out;
  }

  private redraw(idx: Iterable<number>) {
    for (const i of idx) {
      this.stale.add(i);
      this.doc.dirty.add(i);
    }
  }

  /**
   * One dab at (cx, cy), radius r image pixels, pressure 0–1. `delta` is how far the pointer moved
   * since the last dab (Push); `amount` how hard the others work.
   */
  dab(tool: LiquifyTool, cx: number, cy: number, r: number, pressure: number, delta: [number, number] = [0, 0], amount = 0) {
    const gl = this.gl;
    const rect = this.rectOf(cx, cy, r);
    if (!rect) return;
    const tiles = this.tilesNear(cx, cy, r);
    if (tool === "freeze" || tool === "thaw") {
      const p = programs(gl).freeze;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbFreeze);
      gl.viewport(0, 0, this.fw, this.fh);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(rect.x, rect.y, rect.w, rect.h);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.blendEquation(tool === "freeze" ? gl.MAX : gl.FUNC_REVERSE_SUBTRACT);
      gl.useProgram(p.program);
      gl.bindVertexArray(getGpu().quad);
      gl.uniform2f(p.u.u_c, cx, cy);
      gl.uniform1f(p.u.u_r, r);
      gl.uniform1f(p.u.u_s, this.s);
      gl.uniform1f(p.u.u_pressure, tool === "freeze" ? 1 : pressure);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.blendEquation(gl.FUNC_ADD);
      gl.disable(gl.BLEND);
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      for (const i of tiles) this.frozen.add(i);
      if (this.showFrozen) this.redraw(tiles);
      return;
    }
    const p = programs(gl).dab;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbSpare);
    gl.viewport(0, 0, this.fw, this.fh);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(rect.x, rect.y, rect.w, rect.h);
    gl.disable(gl.BLEND);
    gl.useProgram(p.program);
    gl.bindVertexArray(getGpu().quad);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.field);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.freeze);
    gl.uniform1i(p.u.u_field, 0);
    gl.uniform1i(p.u.u_freeze, 1);
    gl.uniform2f(p.u.u_fsize, this.fw, this.fh);
    gl.uniform1f(p.u.u_s, this.s);
    gl.uniform2f(p.u.u_c, cx, cy);
    gl.uniform1f(p.u.u_r, r);
    gl.uniform1f(p.u.u_pressure, pressure);
    const mode = tool === "push" ? 0 : tool === "twirl" || tool === "twirl-left" ? 1 : tool === "pucker" || tool === "bloat" ? 2 : 3;
    gl.uniform1i(p.u.u_mode, mode);
    gl.uniform2f(p.u.u_delta, delta[0], delta[1]);
    gl.uniform1f(p.u.u_amount, tool === "twirl-left" || tool === "bloat" ? -amount : amount);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.SCISSOR_TEST);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    // The dab's texels back into the field.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.fbSpare);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.fbField);
    gl.blitFramebuffer(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h, rect.x, rect.y, rect.x + rect.w, rect.y + rect.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    for (const i of tiles) this.touched.add(i);
    this.redraw(tiles);
  }

  /** Everything put back (and, with `freeze`, the freeze mask cleared too). */
  restoreAll(freeze = false) {
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    for (const fb of freeze ? [this.fbField, this.fbSpare, this.fbFreeze] : [this.fbField, this.fbSpare]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.viewport(0, 0, this.fw, this.fh);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.redraw([...this.touched, ...(freeze ? this.frozen : [])]);
    if (freeze) this.frozen.clear();
  }

  /** Clears the freeze mask. */
  thawAll() {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbFreeze);
    gl.viewport(0, 0, this.fw, this.fh);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.redraw(this.frozen);
    this.frozen.clear();
  }

  setShowFrozen(on: boolean) {
    this.showFrozen = on;
    this.redraw(this.frozen);
  }

  /** Tile `idx` liquified into `tex`; `tint` shows the freeze mask. */
  private draw(idx: number, tex: WebGLTexture, tint: boolean) {
    const gl = this.gl;
    const d = this.doc;
    const p = programs(gl).out;
    bindTarget(gl, tex, T, T);
    gl.disable(gl.BLEND);
    gl.useProgram(p.program);
    gl.bindVertexArray(getGpu().quad);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.src);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.field);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.freeze);
    gl.uniform1i(p.u.u_src, 0);
    gl.uniform1i(p.u.u_field, 1);
    gl.uniform1i(p.u.u_freeze, 2);
    gl.uniform1i(p.u.u_cols, d.cols);
    gl.uniform2f(p.u.u_canvas, d.width, d.height);
    gl.uniform2f(p.u.u_origin, (idx % d.cols) * T, Math.floor(idx / d.cols) * T);
    gl.uniform2f(p.u.u_fsize, this.fw, this.fh);
    gl.uniform1f(p.u.u_s, this.s);
    gl.uniform1i(p.u.u_tint, tint ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
  }

  /** For the compositor: tile `idx` as it is now, or undefined where nothing has changed. */
  render(idx: number): WebGLTexture | undefined {
    const tint = this.showFrozen && this.frozen.has(idx);
    if (!this.touched.has(idx) && !tint) return undefined;
    let tex = this.cache.get(idx);
    if (!tex) {
      tex = takeTileTexture();
      this.cache.set(idx, tex);
      this.stale.add(idx);
    }
    if (this.stale.delete(idx)) this.draw(idx, tex, tint);
    return tex;
  }

  /** The changed tiles, for the history step: new textures the caller owns. */
  result(): Map<number, WebGLTexture> {
    const out = new Map<number, WebGLTexture>();
    for (const idx of this.touched) {
      const tex = takeTileTexture();
      this.draw(idx, tex, false);
      out.set(idx, tex);
    }
    return out;
  }

  dispose() {
    const gl = this.gl;
    if (this.doc.adjusting === this) this.doc.adjusting = null;
    this.redraw([...this.touched, ...this.frozen]);
    for (const t of this.cache.values()) giveTileTexture(t);
    this.cache.clear();
    for (const t of [this.src, this.field, this.spare, this.freeze]) gl.deleteTexture(t);
    for (const f of [this.fbField, this.fbSpare, this.fbFreeze]) gl.deleteFramebuffer(f);
  }
}
