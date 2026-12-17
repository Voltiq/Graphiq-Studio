/*
 * Filters: changes that look at a pixel's neighbours, such as blurs and sharpening.
 *
 * A filter turns its values into a plan of GPU passes:
 * - low passes work on the whole picture at a reduced size, each reading the one before (large blurs:
 *   a blur hundreds of pixels wide is the same at a quarter of the size, for a fraction of the work);
 * - tile passes run for each tile, each reading the one before over the tile and a margin round it;
 *   the last one makes the tile, inside the selection.
 *
 * Every pass can read the layer anywhere at full size (`px`, `pxl`): while a filter is in use the layer
 * is copied into a texture array, one tile per layer. It can also read the last low pass (`low`) and a
 * mipmapped copy of the picture (`pyr`, `lod`) for blurs whose size changes from place to place.
 *
 * Pixels are premultiplied throughout, which is what blurring needs: a transparent pixel adds nothing.
 * Past the canvas edge, the edge pixels repeat.
 */

import { HELPERS, type ColourContext, type ParamSpec, type Params } from "./adjust";
import { getGpu, T, takeTileTexture } from "./context";
import type { AdjustView, Doc, Layer } from "./document";
import { bindTarget, createProgram, deleteTexture, type GL, type Program } from "./gl";
import { FULL } from "./selection";
import { Tile } from "./tile";

/** One GPU pass: GLSL declaring its own uniforms and `vec4 run()`. */
export interface Pass {
  /** Names the program: within a filter, the same key must always mean the same GLSL. */
  key: string;
  glsl: string;
  uniforms?: Record<string, number | number[]>;
}

export interface TilePass extends Pass {
  /** Pixels round the tile this pass makes as well, in x and y, for the pass after it to read. */
  margin?: [number, number];
}

export interface LowPass extends Pass {
  /** Image pixels per texel of this pass. */
  scale: number;
}

export interface Plan {
  low?: LowPass[];
  tile: TilePass[];
  /** How far a pixel's change reaches, in pixels (Infinity: anywhere), for which empty tiles can change. */
  reach: number;
  /** GPU work per tile in compositing passes, for the frame budget while previewing. */
  cost: number;
  /** Reads the mipmapped picture (`pyr`, `lod`). */
  pyramid?: boolean;
  /**
   * What the mipmapped picture holds instead of the layer: GLSL defining `vec4 source(ivec2 q)` for an
   * image pixel, premultiplied. It's kept at half-float precision where the GPU can, so it may hold
   * linear light and values past 1 (highlights boosted before a lens blur spreads them).
   */
  source?: Pass;
}

export interface FilterContext {
  width: number;
  height: number;
  colours: ColourContext;
}

export type FilterId =
  | "gaussianBlur"
  | "boxBlur"
  | "motionBlur"
  | "radialBlur"
  | "surfaceBlur"
  | "lensBlur"
  | "tiltShift"
  | "unsharpMask"
  | "smartSharpen"
  | "highPass"
  | "shadowsHighlights"
  | "addNoise"
  | "reduceNoise"
  | "median"
  | "dustScratches"
  | "emboss"
  | "findEdges"
  | "outline"
  | "oilPaint"
  | "pixelate"
  | "crystallise"
  | "halftone"
  | "glow"
  | "twirl"
  | "pinch"
  | "spherise"
  | "ripple"
  | "wave"
  | "polar"
  | "displace"
  | "clouds"
  | "fractalNoise"
  | "vignette"
  | "lensFlare"
  | "gradient";

export interface FilterDef {
  id: FilterId;
  /** English, for t(). */
  name: string;
  icon: string;
  keys?: string[];
  params: ParamSpec[];
  groups?: { key: string; label: string }[];
  groupLabel?: string;
  defaultGroup?: string;
  /** Changes fully transparent pixels (renders, fills), so every tile in the selection changes. */
  touchesEmpty?: boolean;
  /** Values that place a point, in percent of the canvas: clicking the canvas sets them. */
  point?: { x: string; y: string };
  /** The passes for these values, or null when they change nothing. */
  plan(p: Params, ctx: FilterContext): Plan | null;
}

const VS = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

const fragment = (params: ParamSpec[], glsl: string, final: boolean) => `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DArray;
${final ? "#define FINAL" : ""}
uniform sampler2DArray u_src;
uniform int u_cols;
uniform vec2 u_canvas;
uniform vec4 u_rect;
uniform float u_unit;
uniform sampler2D u_prev;
uniform vec4 u_prevRect;
uniform sampler2D u_low;
uniform vec3 u_lowSize;
uniform sampler2D u_pyr;
uniform vec3 u_pyrSize;
uniform sampler2D u_mask;
uniform bool u_hasMask;
out vec4 o;
// The pixel being made, in this pass's units, and its centre in image pixels.
ivec2 P;
vec2 img;
${HELPERS}
vec4 srcTexel(ivec2 q) {
  ivec2 t = q / ${T};
  return texelFetch(u_src, ivec3(q - t * ${T}, t.y * u_cols + t.x), 0);
}
// The layer at an image pixel, the edge repeating past the canvas.
vec4 px(ivec2 q) { return srcTexel(clamp(q, ivec2(0), ivec2(u_canvas) - 1)); }
// The layer between pixels (centres at .5).
vec4 pxl(vec2 p) {
  vec2 f = p - 0.5;
  vec2 b = floor(f);
  vec2 w = f - b;
  ivec2 i = ivec2(b);
  return mix(mix(px(i), px(i + ivec2(1, 0)), w.x), mix(px(i + ivec2(0, 1)), px(i + ivec2(1, 1)), w.x), w.y);
}
// The previous pass at a pixel of its own units.
vec4 prev(ivec2 q) {
  ivec2 lo = ivec2(u_prevRect.xy);
  return texelFetch(u_prev, clamp(q, lo, lo + ivec2(u_prevRect.zw) - 1) - lo, 0);
}
// The previous pass between its pixels, at an image position (centres at .5).
vec4 prevl(vec2 p) {
  vec2 f = p - 0.5;
  vec2 b = floor(f);
  vec2 w = f - b;
  ivec2 i = ivec2(b);
  return mix(mix(prev(i), prev(i + ivec2(1, 0)), w.x), mix(prev(i + ivec2(0, 1)), prev(i + ivec2(1, 1)), w.x), w.y);
}
// The last low pass, between its texels, at an image position.
vec4 low(vec2 p) { return texture(u_low, p / (u_lowSize.xy * u_lowSize.z)); }
vec4 lowTexel(ivec2 q) { return texelFetch(u_low, clamp(q, ivec2(0), ivec2(u_lowSize.xy) - 1), 0); }
// The mipmapped picture at an image position and level (0 is its full size, u_pyrSize.z pixels a texel).
vec4 pyr(vec2 p, float level) { return textureLod(u_pyr, p / (u_pyrSize.xy * u_pyrSize.z), level); }
// The picture averaged over about \`size\` image pixels.
vec4 lod(vec2 p, float size) {
  float s = size / u_pyrSize.z;
  return s < 1.0 ? mix(pxl(p), pyr(p, 0.0), max(s, 0.0)) : pyr(p, log2(s));
}
${params.map((p) => `uniform float u_${p.key};`).join("\n")}
${glsl}
void main() {
  P = ivec2(gl_FragCoord.xy) + ivec2(u_rect.xy);
  img = (vec2(P) + 0.5) * u_unit;
#ifdef FINAL
  vec4 s = srcTexel(P);
  float m = u_hasMask ? texelFetch(u_mask, P - ivec2(u_rect.xy), 0).r : 1.0;
  if (P.x >= int(u_canvas.x) || P.y >= int(u_canvas.y)) m = 0.0;
  if (m <= 0.0) { o = s; return; }
  vec4 r = clamp(run(), 0.0, 1.0);
  r.rgb = min(r.rgb, vec3(r.a));
  o = mix(s, r, m);
#else
  o = run();
#endif
}`;

const programs = new Map<string, Program>();

function program(def: FilterDef | null, pass: Pass, final: boolean): Program {
  const key = `${def?.id ?? ""}/${pass.key}/${final ? 1 : 0}`;
  let p = programs.get(key);
  if (!p) {
    p = createProgram(getGpu().gl, VS, fragment(def?.params ?? [], pass.glsl, final));
    programs.set(key, p);
  }
  return p;
}

/** Averages `u_n` × `u_n` of a plan's `source` into each texel. */
const SOURCE_SHRINK = `
uniform float u_n;
vec4 run() {
  int n = int(u_n);
  ivec2 at = P * n;
  vec4 sum = vec4(0.0);
  for (int y = 0; y < n; y++) for (int x = 0; x < n; x++) sum += source(at + ivec2(x, y));
  return sum / float(n * n);
}`;

/** Averages `u_n` × `u_n` pixels into each texel: the pyramid's full size. */
const SHRINK: Pass = {
  key: "shrink",
  glsl: `
uniform float u_n;
vec4 run() {
  int n = int(u_n);
  ivec2 at = P * n;
  vec4 sum = vec4(0.0);
  for (int y = 0; y < n; y++) for (int x = 0; x < n; x++) sum += px(at + ivec2(x, y));
  return sum / float(n * n);
}`,
};

interface Surface {
  tex: WebGLTexture;
  w: number;
  h: number;
  /** Image pixels per texel. */
  scale: number;
}

type Rect = [number, number, number, number];

/**
 * A filter at work on one layer: the layer copied where every pass can read it, the low passes for the
 * current values, and the textures the tile passes hand on. Make one per dialog (or repeat) and dispose
 * of it after: the copy is as big as the layer.
 */
export class FilterSession {
  readonly layerId: number;
  private readonly gl: GL;
  private readonly src: WebGLTexture;
  private readonly float: boolean;
  private readonly content: boolean[];
  private pyramid: Surface | null = null;
  private pyramidKey = "";
  private pyramidFloat = false;
  private lowOut: Surface | null = null;
  private readonly temps = new Map<string, WebGLTexture>();
  private plan: Plan | null = null;
  private near: { reach: number; tiles: boolean[] } | null = null;

  constructor(
    readonly doc: Doc,
    layer: Layer,
    readonly def: FilterDef,
    params: Params,
    private readonly colours: ColourContext,
    /** Filters the whole layer, whatever is selected (a live filter). */
    private readonly whole = false,
  ) {
    const g = getGpu();
    const gl = (this.gl = g.gl);
    this.layerId = layer.id;
    this.float = !!gl.getExtension("EXT_color_buffer_float");
    if (doc.tileCount > (gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number)) throw new Error("This image is too big for filters on this PC's graphics.");

    // The layer, a tile per array layer (fresh storage starts transparent, which empty tiles are).
    gl.activeTexture(gl.TEXTURE0);
    const src = (this.src = gl.createTexture()!);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, src);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, T, T, doc.tileCount);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    this.content = [];
    for (let idx = 0; idx < doc.tileCount; idx++) {
      const tile = layer.tiles[idx];
      this.content.push(!!tile);
      if (!tile) continue;
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tile.tex(), 0);
      gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, idx, 0, 0, T, T);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    this.set(params);
  }

  /** New values: works out the plan and runs its low passes. */
  set(params: Params) {
    this.plan = this.def.plan(params, { width: this.doc.width, height: this.doc.height, colours: this.colours });
    this.params = { ...params };
    if (!this.plan) return;
    if (this.plan.pyramid || this.plan.source) this.buildPyramid(this.plan.source);
    this.runLow(this.plan.low ?? []);
  }

  private params: Params = {};

  /**
   * The layer's tiles at `changed` are now `tiles`' (a live filter's layer was painted on): copies
   * them in and makes the passes over the whole picture again. Cheaper than a new session, which
   * has to set aside room for the whole layer.
   */
  update(tiles: (Tile | null)[], changed: Iterable<number>) {
    const gl = this.gl;
    const fb = gl.createFramebuffer()!;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.src);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.clearColor(0, 0, 0, 0);
    for (const idx of changed) {
      const tile = tiles[idx];
      this.content[idx] = !!tile;
      if (tile) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tile.tex(), 0);
        gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, idx, 0, 0, T, T);
      } else {
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.src, 0, idx);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    this.near = null;
    this.pyramidKey = "";
    this.set(this.params);
  }

  private get sel() {
    return this.whole ? null : this.doc.selection;
  }

  /** How far (in pixels) a pixel's change reaches with the current values. */
  get reach(): number {
    return this.plan?.reach ?? 0;
  }

  /** Whether the current values change anything. */
  get active() {
    return !!this.plan;
  }

  get cost() {
    return this.plan?.cost ?? 0;
  }

  /** Whether tile `idx` can change: some of it is selected and something is near enough to reach it. */
  affects(idx: number): boolean {
    const sel = this.sel;
    if (sel && !sel.tiles[idx]) return false;
    if (!this.plan) return false;
    if (this.def.touchesEmpty || this.content[idx]) return true;
    return this.reached(this.plan.reach)[idx];
  }

  private reached(reach: number): boolean[] {
    if (this.near?.reach === reach) return this.near.tiles;
    const { cols, rows } = this.doc;
    const any = this.content.some(Boolean);
    const r = Number.isFinite(reach) ? Math.ceil(reach / T) : Infinity;
    const tiles = this.content.map((_, idx) => {
      if (!any) return false;
      if (r === Infinity) return true;
      const tx = idx % cols;
      const ty = Math.floor(idx / cols);
      for (let y = Math.max(0, ty - r); y <= Math.min(rows - 1, ty + r); y++)
        for (let x = Math.max(0, tx - r); x <= Math.min(cols - 1, tx + r); x++) if (this.content[y * cols + x]) return true;
      return false;
    });
    this.near = { reach, tiles };
    return tiles;
  }

  /** Renders tile `idx` filtered into `target` (a tile texture). */
  render(idx: number, target: WebGLTexture) {
    const plan = this.plan;
    if (!plan) return;
    const r = this.doc.tileRect(idx);
    let prev: { tex: WebGLTexture; rect: Rect } | null = null;
    plan.tile.forEach((pass, i) => {
      const final = i === plan.tile.length - 1;
      if (final) {
        this.draw(pass, true, [r.x, r.y, T, T], 1, target, prev, idx);
        return;
      }
      const [mx, my] = pass.margin ?? [0, 0];
      const x0 = Math.max(0, r.x - mx);
      const y0 = Math.max(0, r.y - my);
      const x1 = Math.min(this.doc.width, r.x + T + mx);
      const y1 = Math.min(this.doc.height, r.y + T + my);
      const tex = this.temp(`t${i}`, T + 2 * mx, T + 2 * my, false);
      const rect: Rect = [x0, y0, x1 - x0, y1 - y0];
      this.draw(pass, false, rect, 1, tex, prev);
      prev = { tex, rect };
    });
  }

  private runLow(passes: LowPass[]) {
    let prev: { tex: WebGLTexture; rect: Rect } | null = null;
    this.lowOut = null;
    passes.forEach((pass, i) => {
      const w = Math.ceil(this.doc.width / pass.scale);
      const h = Math.ceil(this.doc.height / pass.scale);
      const tex = this.temp(`l${i}`, w, h, true);
      const rect: Rect = [0, 0, w, h];
      this.draw(pass, false, rect, pass.scale, tex, prev);
      prev = { tex, rect };
      this.lowOut = { tex, w, h, scale: pass.scale };
    });
  }

  /** The mipmapped picture (or the plan's `source`), made again only when what it holds changes. */
  private buildPyramid(source?: Pass) {
    const key = source ? `${source.key}:${JSON.stringify(source.uniforms ?? {})}` : "layer";
    if (this.pyramid && this.pyramidKey === key) return;
    const gl = this.gl;
    let n = 1;
    while (Math.max(this.doc.width, this.doc.height) / n > 4096) n *= 2;
    const w = Math.ceil(this.doc.width / n);
    const h = Math.ceil(this.doc.height / n);
    const float = !!source && this.float;
    let tex = this.pyramid && this.pyramidFloat === float ? this.pyramid.tex : null;
    if (this.pyramid && !tex) deleteTexture(gl, this.pyramid.tex);
    // Unbound while it's drawn into.
    this.pyramid = null;
    if (!tex) {
      gl.activeTexture(gl.TEXTURE0);
      tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(w, h))) + 1, float ? gl.RGBA16F : gl.RGBA8, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    if (source) this.draw({ key: `pyr-${source.key}`, glsl: source.glsl + SOURCE_SHRINK, uniforms: { ...source.uniforms, u_n: n } }, false, [0, 0, w, h], n, tex, null);
    else this.draw({ ...SHRINK, uniforms: { u_n: n } }, false, [0, 0, w, h], n, tex, null, undefined, true);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.pyramid = { tex, w, h, scale: n };
    this.pyramidKey = key;
    this.pyramidFloat = float;
  }

  /** A texture for passes to hand on, kept for the session (by name and size). */
  private temp(name: string, w: number, h: number, linear: boolean): WebGLTexture {
    const key = `${name}:${w}x${h}`;
    let tex = this.temps.get(key);
    if (tex) return tex;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, this.float ? gl.RGBA16F : gl.RGBA8, w, h);
    const f = linear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.temps.set(key, tex);
    return tex;
  }

  private draw(pass: Pass, final: boolean, rect: Rect, unit: number, target: WebGLTexture, prev: { tex: WebGLTexture; rect: Rect } | null, idx?: number, internal = false) {
    const g = getGpu();
    const gl = this.gl;
    const prog = program(internal ? null : this.def, pass, final);
    const u = prog.u;
    gl.useProgram(prog.program);
    gl.bindVertexArray(g.quad);
    gl.disable(gl.BLEND);
    bindTarget(gl, target, rect[2], rect[3]);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.src);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, prev?.tex ?? null);
    gl.activeTexture(gl.TEXTURE2);
    // A low pass never reads the low result (it may be the texture being drawn).
    const low = unit === 1 ? this.lowOut : null;
    gl.bindTexture(gl.TEXTURE_2D, low?.tex ?? null);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, internal ? null : (this.pyramid?.tex ?? null));
    const sel = this.sel;
    const mask = final && idx !== undefined && sel ? sel.tiles[idx] : FULL;
    const hasMask = !!mask && mask !== FULL;
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, hasMask ? mask : null);
    gl.activeTexture(gl.TEXTURE0);

    gl.uniform1i(u.u_src, 0);
    gl.uniform1i(u.u_prev, 1);
    gl.uniform1i(u.u_low, 2);
    gl.uniform1i(u.u_pyr, 3);
    gl.uniform1i(u.u_mask, 4);
    gl.uniform1i(u.u_hasMask, hasMask ? 1 : 0);
    gl.uniform1i(u.u_cols, this.doc.cols);
    gl.uniform2f(u.u_canvas, this.doc.width, this.doc.height);
    gl.uniform4f(u.u_rect, rect[0], rect[1], rect[2], rect[3]);
    gl.uniform1f(u.u_unit, unit);
    if (prev) gl.uniform4f(u.u_prevRect, prev.rect[0], prev.rect[1], prev.rect[2], prev.rect[3]);
    if (low) gl.uniform3f(u.u_lowSize, low.w, low.h, low.scale);
    if (this.pyramid) gl.uniform3f(u.u_pyrSize, this.pyramid.w, this.pyramid.h, this.pyramid.scale);
    if (!internal) for (const p of this.def.params) if (u[`u_${p.key}`]) gl.uniform1f(u[`u_${p.key}`], this.params[p.key] ?? p.default);
    for (const [name, v] of Object.entries(pass.uniforms ?? {})) {
      const loc = u[name];
      if (!loc) continue;
      if (typeof v === "number") gl.uniform1f(loc, v);
      else if (v.length === 2) gl.uniform2fv(loc, v);
      else if (v.length === 3) gl.uniform3fv(loc, v);
      else if (v.length === 4) gl.uniform4fv(loc, v);
      else gl.uniform1fv(loc, v);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    for (const unitNo of [4, 3, 2, 1]) {
      gl.activeTexture(gl.TEXTURE0 + unitNo);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
  }

  dispose() {
    const gl = this.gl;
    gl.deleteTexture(this.src);
    if (this.pyramid) deleteTexture(gl, this.pyramid.tex);
    for (const tex of this.temps.values()) deleteTexture(gl, tex);
    this.temps.clear();
    this.pyramid = null;
    this.lowOut = null;
  }
}

/** The layer's tiles filtered (inside the selection), for a history step. */
export function filterTiles(s: FilterSession): Map<number, Tile | null> {
  const out = new Map<number, Tile | null>();
  if (!s.active) return out;
  for (let idx = 0; idx < s.doc.tileCount; idx++) {
    if (!s.affects(idx)) continue;
    const tex = takeTileTexture();
    s.render(idx, tex);
    out.set(idx, new Tile(tex));
  }
  return out;
}

let previewTex: WebGLTexture | null = null;

/** The texture a preview renders into, good until the next render. */
export function previewTarget(): WebGLTexture {
  if (!previewTex) {
    const { gl } = getGpu();
    gl.activeTexture(gl.TEXTURE0);
    previewTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, previewTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, T, T);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  return previewTex;
}

/** Stands in for the layer's tiles while a filter dialog is open. */
export class FilterPreview implements AdjustView {
  readonly layerId: number;
  readonly touchesEmpty = true;
  private on = true;

  constructor(private readonly s: FilterSession) {
    this.layerId = s.layerId;
    s.doc.adjusting = this;
    this.redraw();
  }

  get cost() {
    return this.s.cost;
  }

  /** New values, or the original shown (`on` false) for comparing. */
  set(params: Params, on = true) {
    const before = this.marked();
    this.s.set(params);
    this.on = on;
    this.redraw(before);
  }

  /** Tile `idx` filtered, in a texture good until the next call; undefined where nothing changes. */
  render(idx: number): WebGLTexture | undefined {
    if (!this.on || !this.s.affects(idx)) return undefined;
    const tex = previewTarget();
    this.s.render(idx, tex);
    return tex;
  }

  private marked(): number[] {
    const out: number[] = [];
    for (let idx = 0; idx < this.s.doc.tileCount; idx++) if (this.s.affects(idx)) out.push(idx);
    return out;
  }

  private redraw(also: number[] = []) {
    for (const idx of also) this.s.doc.dirty.add(idx);
    for (const idx of this.marked()) this.s.doc.dirty.add(idx);
  }

  dispose() {
    const before = this.marked();
    if (this.s.doc.adjusting === this) this.s.doc.adjusting = null;
    this.redraw(before);
  }
}

// ----- Blurs, shared by the filters that need one -----

/** Taps either side that a blur may take at full size; wider ones work at a reduced size. */
const FULL_TAPS = 36;
/** Taps either side at the reduced size. */
const LOW_TAPS = 18;

/** One direction of a Gaussian (or box) blur, reading `read` at offset `i`. */
const sep = (read: string) => `
uniform float u_s;
uniform float u_k;
uniform float u_box;
vec4 run() {
  int k = int(u_k);
  float g = -0.5 / max(u_s * u_s, 1e-4);
  vec4 sum = vec4(0.0);
  float ws = 0.0;
  for (int i = -k; i <= k; i++) {
    float d = float(i);
    float w = u_box > 0.5 ? clamp(u_s + 1.0 - abs(d), 0.0, 1.0) : exp(d * d * g);
    sum += w * ${read};
    ws += w;
  }
  return sum / ws;
}`;

export interface Blur {
  low: LowPass[];
  /** Tile passes ending with the blurred tile (empty when it comes from the low passes). */
  tile: TilePass[];
  /** GLSL for the blurred picture at the pixel being made, in the pass after `tile`. */
  at: string;
  /** Key part naming which way it was made, for programs that read `at`. */
  way: "full" | "low";
  reach: number;
  cost: number;
  pyramid: boolean;
}

/** A Gaussian blur of standard deviation `r` pixels, or a box blur of radius `r`. */
export function blur(r: number, box = false): Blur {
  const extent = Math.max(1, Math.ceil(box ? r : r * 3));
  if (extent <= FULL_TAPS) {
    const uniforms = { u_s: r, u_k: extent, u_box: box ? 1 : 0 };
    const taps = 2 * extent + 1;
    return {
      low: [],
      tile: [
        { key: "blurH", glsl: sep("px(P + ivec2(i, 0))"), uniforms, margin: [0, extent] },
        { key: "blurV", glsl: sep("prev(P + ivec2(0, i))"), uniforms },
      ],
      at: "prev(P)",
      way: "full",
      reach: extent,
      cost: Math.max(1, Math.round((taps * (2 + (2 * extent) / T)) / 8)),
      pyramid: false,
    };
  }
  let f = 2;
  while (extent / f > LOW_TAPS) f *= 2;
  const s = r / f;
  const uniforms = { u_s: s, u_k: Math.ceil(box ? s : s * 3), u_box: box ? 1 : 0 };
  return {
    low: [
      { key: "lowBlurH", scale: f, glsl: sep("pyr(img + vec2(d * u_unit, 0.0), log2(u_unit / u_pyrSize.z))"), uniforms },
      { key: "lowBlurV", scale: f, glsl: sep("prev(P + ivec2(0, i))"), uniforms },
    ],
    tile: [],
    at: "low(img)",
    way: "low",
    reach: extent,
    cost: 2,
    pyramid: true,
  };
}

/** A plan that blurs, then makes the tile with `glsl` (which reads the blur as `BLURRED`). */
export function afterBlur(b: Blur, key: string, glsl: string, extra = 1): Plan {
  return {
    low: b.low,
    tile: [...b.tile, { key: `${key}-${b.way}`, glsl: glsl.split("BLURRED").join(b.at) }],
    reach: b.reach,
    cost: b.cost + extra,
    pyramid: b.pyramid,
  };
}

/** The blur alone as the plan (its last pass makes the tile). */
export function blurOnly(b: Blur): Plan {
  if (b.way === "full") return { low: [], tile: b.tile, reach: b.reach, cost: b.cost, pyramid: false };
  return afterBlur(b, "lowRead", "vec4 run() { return low(img); }");
}

export const straight = `
vec3 unpremul(vec4 c, vec3 fallback) { return c.a > 0.0 ? c.rgb / c.a : fallback; }`;

/** Taps along a line: `u_n` of them `u_step` apart along `u_dir`, centred, read with `read` (pxl or prevl). */
export const line = (read: string) => `
uniform vec2 u_dir;
uniform float u_n;
uniform float u_step;
vec4 run() {
  int n = int(u_n);
  vec4 sum = vec4(0.0);
  for (int i = 0; i < n; i++) sum += ${read}(img + u_dir * (float(i) - (u_n - 1.0) * 0.5) * u_step);
  return sum / u_n;
}`;

/**
 * The picture averaged over a disc (or a polygon of `blades` sides, turned by `turn` radians) of radius
 * `r` round `p`: `u_n` samples on a golden-angle spiral. Each comes from `tap(p, gap)`, premultiplied
 * linear light averaged over about the gap between samples; the average goes back to sRGB.
 */
export const DISC = `
uniform float u_n;
vec4 disc(vec2 p, float r, float blades, float turn) {
  int n = int(u_n);
  float gap = r * sqrt(3.14159265 / u_n);
  vec4 sum = vec4(0.0);
  for (int i = 0; i < n; i++) {
    float a = float(i) * 2.39996323 + turn;
    float d = sqrt((float(i) + 0.5) / u_n) * r;
    if (blades > 2.5) {
      float seg = 6.28318531 / blades;
      float m = mod(a - turn, seg) - seg * 0.5;
      d *= cos(seg * 0.5) / cos(m);
    }
    sum += tap(p + d * vec2(cos(a), sin(a)), gap);
  }
  sum /= u_n;
  if (sum.a <= 0.0) return vec4(0.0);
  vec3 c = toSrgb(clamp(sum.rgb / sum.a, 0.0, 1.0));
  return vec4(c * sum.a, sum.a);
}`;

/** A disc's taps from the mipmapped `source`, at the level that averages over the gap. */
export const PYR_TAP = `
vec4 tap(vec2 p, float gap) { return pyr(p, max(0.0, log2(max(gap, 1e-3) / u_pyrSize.z))); }`;

/** A disc's taps straight from the layer, for small discs that need every pixel. */
export const PX_TAP = `
vec4 tap(vec2 p, float gap) {
  vec4 s = pxl(p);
  return vec4(toLinear(unpremul(s, vec3(0.0))) * s.a, s.a);
}`;

/**
 * The layer in linear light with the parts brighter than `u_level` boosted up to `u_boost` times, as a
 * lens shows highlights: blurred, they spread into bright shapes instead of fading into the dark.
 */
export const highlights = (boost: number, level: number): Pass => ({
  key: "highlights",
  uniforms: { u_boost: boost, u_level: level },
  glsl: `
uniform float u_boost;
uniform float u_level;
vec4 source(ivec2 q) {
  vec4 s = px(q);
  if (s.a <= 0.0) return vec4(0.0);
  vec3 c = s.rgb / s.a;
  float w = 1.0 + u_boost * smoothstep(u_level, min(1.0, u_level + 0.1), max(c.r, max(c.g, c.b)));
  return vec4(toLinear(c) * w * s.a, s.a);
}`,
});
