/*
 * Layer effects: a drop shadow, glows, a stroke, a bevel and overlays, drawn
 * from the shape of a layer's pixels and kept as settings, like Photoshop's
 * layer styles.
 *
 * Each tile's effects are worked out on the GPU from the layer near it: its
 * pixels (masked) are gathered with a margin as far as the effects reach (the
 * "apron"), a jump-flood pass finds every pixel's distance to the shape's edge
 * (strokes, glows, spread and choke), and blurred copies of the shape, made at
 * a reduced size where they're wide, soften shadows and bevels. A tile comes
 * out in parts: what goes under the layer (shadow, outer glow), the layer with
 * the effects inside its shape, and what goes over it outside the shape (an
 * outside stroke, an outer bevel). The parts are cached as tiles and made
 * again only for the tiles a change reaches.
 */

import type { BlendMode } from "./blend";
import { BLEND_INDEX } from "./blend";
import { getGpu, giveTileTexture, T, takeTileTexture } from "./context";
import { styled, type Doc, type Layer, type LayerEffect, type LayerStyle } from "./document";
import { renderFill } from "./fills";
import { bindTarget, createProgram, deleteTexture, type GL, type Program } from "./gl";
import { spread } from "./livefilters";
import { FULL, type MaskTile } from "./selection";
import { BLEND_GLSL } from "./shaders";
import { Tile } from "./tile";

/** What the effects read about the layer near a tile. */
export interface FxSource {
  /** The layer's pixels at tile n (premultiplied), null where it has none. */
  content(n: number): WebGLTexture | null;
  /** Whether tile n has any pixels, before they're made. */
  has(n: number): boolean;
  /** Its layer mask at tile n; null without one. */
  mask(n: number): { tex: WebGLTexture | null; fill: number } | null;
  /** Its vector mask's coverage at tile n; undefined without one. */
  vmask(n: number): MaskTile | undefined;
}

export interface FxPart {
  tile: Tile;
  blend: BlendMode;
  opacity: number;
}

export interface FxTile {
  /** Drawn under the layer, each with its own blending: a drop shadow, an outer glow. */
  under: FxPart[];
  /** The layer's pixels with the effects inside its shape (null: none here); undefined: as they are. */
  body?: Tile | null;
  /** Drawn over the layer outside its shape: an outside stroke, an outer bevel's light and shade. */
  over: FxPart[];
}

export const EFFECT_KINDS: LayerEffect["kind"][] = ["dropShadow", "innerShadow", "outerGlow", "innerGlow", "bevel", "stroke", "colourOverlay", "gradientOverlay"];

export const EFFECT_NAMES: Record<LayerEffect["kind"], string> = {
  dropShadow: "Drop shadow",
  innerShadow: "Inner shadow",
  outerGlow: "Outer glow",
  innerGlow: "Inner glow",
  bevel: "Bevel & emboss",
  stroke: "Stroke",
  colourOverlay: "Colour overlay",
  gradientOverlay: "Gradient overlay",
};

export const EFFECT_ICONS: Record<LayerEffect["kind"], string> = {
  dropShadow: "square-stack",
  innerShadow: "square-dashed",
  outerGlow: "sun",
  innerGlow: "sun-dim",
  bevel: "box",
  stroke: "square",
  colourOverlay: "paint-bucket",
  gradientOverlay: "blend",
};

/** The largest size or distance an effect takes, in pixels. */
export const MAX_EFFECT_SIZE = 250;

/** An effect with Photoshop's starting values. */
export function defaultEffect(kind: LayerEffect["kind"]): LayerEffect {
  const base: LayerEffect = {
    kind,
    enabled: true,
    blend: "normal",
    opacity: 1,
    colour: [0, 0, 0],
    angle: 120,
    distance: 5,
    spread: 0,
    size: 5,
    position: "outside",
    source: "edge",
    style: "inner",
    depth: 1,
    up: true,
    soften: 0,
    altitude: 30,
    shadowColour: [0, 0, 0],
    shadowBlend: "multiply",
    shadowOpacity: 0.75,
  };
  switch (kind) {
    case "dropShadow":
    case "innerShadow":
      return { ...base, blend: "multiply", opacity: 0.75 };
    case "outerGlow":
    case "innerGlow":
      return { ...base, blend: "screen", opacity: 0.75, colour: [255, 255, 190] };
    case "bevel":
      return { ...base, blend: "screen", opacity: 0.75, colour: [255, 255, 255] };
    case "stroke":
      return { ...base, size: 3, colour: [0, 0, 0] };
    case "colourOverlay":
      return { ...base, colour: [255, 0, 0] };
    case "gradientOverlay":
      return {
        ...base,
        gradient: {
          kind: "gradient",
          stops: [
            { at: 0, c: [0, 0, 0, 1] },
            { at: 1, c: [255, 255, 255, 1] },
          ],
          shape: "linear",
          angle: 90,
          scale: 100,
          reverse: false,
        },
      };
  }
}

const on = (style: LayerStyle) => style.effects.filter((e) => e.enabled);

/** How far the style's effects reach past the layer's pixels, in pixels (at most a tile). */
export function reachOf(style: LayerStyle): number {
  let r = 0;
  for (const e of on(style)) {
    if (e.kind === "dropShadow" || e.kind === "innerShadow") r = Math.max(r, e.distance + e.size);
    else if (e.kind === "outerGlow" || e.kind === "innerGlow" || e.kind === "stroke") r = Math.max(r, e.size);
    else if (e.kind === "bevel") r = Math.max(r, e.size * 1.5 + e.soften);
  }
  return r > 0 ? Math.min(T, Math.ceil(r) + 2) : 0;
}

// ----- GPU programs -----

const VS = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float;
precision highp int;
out vec4 o;
`;

/** One tile of the layer, masked, into its place in the apron. */
const APRON_FS = `${HEAD}
uniform vec2 u_off;
uniform sampler2D u_src;
uniform bool u_hasSrc;
uniform sampler2D u_mask;
uniform int u_maskKind;
uniform float u_maskFill;
uniform sampler2D u_vmask;
uniform int u_vmaskKind;
uniform vec2 u_origin;
uniform vec2 u_canvas;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy - u_off);
  vec2 img = u_origin + vec2(p);
  if (img.x >= u_canvas.x || img.y >= u_canvas.y) { o = vec4(0.0); return; }
  vec4 c = u_hasSrc ? texelFetch(u_src, p, 0) : vec4(0.0);
  float m = 1.0;
  if (u_maskKind > 0) {
    vec4 mt = u_maskKind == 2 ? texelFetch(u_mask, p, 0) : vec4(0.0);
    m = clamp(dot(mt.rgb, vec3(0.2126, 0.7152, 0.0722)) + (1.0 - mt.a) * u_maskFill, 0.0, 1.0);
  }
  if (u_vmaskKind == 2) m *= texelFetch(u_vmask, p, 0).r;
  else if (u_vmaskKind == 3) m = 0.0;
  o = c * m;
}`;

/** Jump flooding: each pixel's nearest pixel inside the shape (xy) and outside it (zw), -1 for none yet. */
const JFA_FS = `${HEAD}
uniform sampler2D u_apron;
uniform sampler2D u_prev;
uniform int u_step;
uniform int u_size;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 me = vec2(p);
  if (u_step == 0) {
    bool inside = texelFetch(u_apron, p, 0).a >= 0.5;
    o = inside ? vec4(me, -1.0, -1.0) : vec4(-1.0, -1.0, me);
    return;
  }
  vec2 bi = vec2(-1.0);
  vec2 bo = vec2(-1.0);
  float di = 1e20;
  float dOut = 1e20;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      ivec2 q = p + ivec2(x, y) * u_step;
      if (q.x < 0 || q.y < 0 || q.x >= u_size || q.y >= u_size) continue;
      vec4 s = texelFetch(u_prev, q, 0);
      if (s.x >= 0.0) {
        vec2 d = s.xy - me;
        float dd = dot(d, d);
        if (dd < di) { di = dd; bi = s.xy; }
      }
      if (s.z >= 0.0) {
        vec2 d = s.zw - me;
        float dd = dot(d, d);
        if (dd < dOut) { dOut = dd; bo = s.zw; }
      }
    }
  }
  o = vec4(bi, bo);
}`;

/** The shape near the tile: its coverage and signed distance to its edge (negative inside). */
const SHAPE = `
uniform sampler2D u_apron;
uniform sampler2D u_jfa;
uniform int u_size;
bool outOfApron(ivec2 q) { return q.x < 0 || q.y < 0 || q.x >= u_size || q.y >= u_size; }
float alphaAt(ivec2 q) { return outOfApron(q) ? 0.0 : texelFetch(u_apron, q, 0).a; }
float sdAt(ivec2 q) {
  if (outOfApron(q)) return 1e4;
  float a = texelFetch(u_apron, q, 0).a;
  vec4 s = texelFetch(u_jfa, q, 0);
  vec2 me = vec2(q);
  if (a >= 0.5) {
    float d = s.z < 0.0 ? 1e4 : length(s.zw - me);
    return -(d - 1.0) + (0.5 - a);
  }
  float d = s.x < 0.0 ? 1e4 : length(s.xy - me);
  return (d - 1.0) + (0.5 - a);
}
// The shape grown or shrunk by r pixels.
float dil(ivec2 q, float r) { float a = alphaAt(q); return r <= 0.0 ? a : max(a, clamp(r + 0.5 - sdAt(q), 0.0, 1.0)); }
float ero(ivec2 q, float r) { float a = alphaAt(q); return r <= 0.0 ? a : min(a, clamp(-sdAt(q) - r + 0.5, 0.0, 1.0)); }
`;

/** A shape to blur, averaged over u_f × u_f pixels a texel: grown (0), shrunk and turned inside out (1), shrunk (2), as it is (3). */
const FIELD_FS = `${HEAD}
${SHAPE}
uniform int u_kind;
uniform float u_r;
uniform int u_f;
float value(ivec2 q) {
  if (u_kind == 0) return dil(q, u_r);
  if (u_kind == 1) return 1.0 - ero(q, u_r);
  if (u_kind == 2) return ero(q, u_r);
  return alphaAt(q);
}
void main() {
  ivec2 j = ivec2(gl_FragCoord.xy);
  float sum = 0.0;
  for (int y = 0; y < u_f; y++) for (int x = 0; x < u_f; x++) sum += value(j * u_f + ivec2(x, y));
  o = vec4(sum / float(u_f * u_f));
}`;

const BLUR_FS = `${HEAD}
uniform sampler2D u_in;
uniform ivec2 u_dir;
uniform float u_s;
uniform int u_k;
uniform int u_w;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float g = -0.5 / max(u_s * u_s, 1e-4);
  float sum = 0.0;
  float ws = 0.0;
  for (int i = -u_k; i <= u_k; i++) {
    float w = exp(float(i * i) * g);
    sum += w * texelFetch(u_in, clamp(p + u_dir * i, ivec2(0), ivec2(u_w - 1)), 0).r;
    ws += w;
  }
  o = vec4(sum / ws);
}`;

/**
 * One part of a tile (u_out): the layer with the effects inside it (0), the drop shadow (1), the outer
 * glow (2), the outside of the stroke (3), the outer bevel's light (4) and shade (5).
 */
const OUT_FS = `${HEAD}
${BLEND_GLSL}
${SHAPE}
uniform int u_out;
uniform int u_m;
uniform vec2 u_origin;
uniform sampler2D u_content;
uniform bool u_hasContent;
uniform float u_fill;
uniform sampler2D u_grad;
// Blurred shapes: drop shadow, inner shadow, bevel; each texel u_fx.x pixels wide, u_fx.y texels across.
uniform sampler2D u_fDs;
uniform sampler2D u_fIs;
uniform sampler2D u_fBv;
uniform vec2 u_fxDs;
uniform vec2 u_fxIs;
uniform vec2 u_fxBv;

uniform vec2 u_dsOff;
uniform vec3 u_dsCol;
uniform vec3 u_ogCol;
uniform vec2 u_ogSize;
uniform bool u_isOn;
uniform vec2 u_isOff;
uniform vec3 u_isCol;
uniform float u_isOp;
uniform int u_isMode;
uniform bool u_igOn;
uniform vec3 u_igCol;
uniform float u_igOp;
uniform int u_igMode;
uniform vec2 u_igSize;
uniform bool u_igCentre;
uniform bool u_stOn;
uniform vec3 u_stCol;
uniform float u_stOp;
uniform int u_stMode;
uniform float u_stIn;
uniform float u_stOut;
uniform bool u_coOn;
uniform vec3 u_coCol;
uniform float u_coOp;
uniform int u_coMode;
uniform bool u_goOn;
uniform float u_goOp;
uniform int u_goMode;
uniform int u_bvStyle;
uniform float u_bvK;
uniform vec3 u_bvL;
uniform vec3 u_bvHiCol;
uniform float u_bvHiOp;
uniform int u_bvHiMode;
uniform vec3 u_bvShCol;
uniform float u_bvShOp;
uniform int u_bvShMode;

float field(sampler2D t, vec2 info, vec2 pos) { return texture(t, pos / (info.x * info.y)).r; }

// The bevel's light (x) and shade (y) at an apron position; flip turns the slope over (a pillow's outside).
vec2 bevel(vec2 pos, float flip) {
  float h = u_fxBv.x;
  float gx = (field(u_fBv, u_fxBv, pos + vec2(h, 0.0)) - field(u_fBv, u_fxBv, pos - vec2(h, 0.0))) / (2.0 * h);
  float gy = (field(u_fBv, u_fxBv, pos + vec2(0.0, h)) - field(u_fBv, u_fxBv, pos - vec2(0.0, h))) / (2.0 * h);
  vec3 n = normalize(vec3(-gx * u_bvK * flip, -gy * u_bvK * flip, 1.0));
  // Facing the light lightens, facing away darkens, by as much either way.
  float s = dot(n.xy, u_bvL.xy) * 2.0;
  return vec2(clamp(s, 0.0, 1.0), clamp(-s, 0.0, 1.0));
}

// How far the glow shows at distance x from where it starts: solid to a, fading out by b.
float glow(float x, vec2 ab) { return x <= ab.x ? 1.0 : 1.0 - smoothstep(ab.x, max(ab.y, ab.x + 1e-3), x); }

vec4 part(vec3 col, float a) { return vec4(col * a, a); }

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 q = p + ivec2(u_m);
  vec2 pos = vec2(q) + 0.5;
  vec2 img = u_origin + vec2(p);
  float am = alphaAt(q);
  if (u_out == 1) { o = part(u_dsCol, field(u_fDs, u_fxDs, pos - u_dsOff) * (1.0 - am)); return; }
  if (u_out == 2) { o = part(u_ogCol, glow(sdAt(q), u_ogSize) * (1.0 - am)); return; }
  if (u_out == 3) { o = part(u_stCol, clamp(u_stOut + 0.5 - sdAt(q), 0.0, 1.0) * (1.0 - am)); return; }
  if (u_out == 4 || u_out == 5) {
    vec2 b = bevel(pos, u_bvStyle == 3 ? -1.0 : 1.0) * (1.0 - am);
    o = u_out == 4 ? part(u_bvHiCol, b.x) : part(u_bvShCol, b.y);
    return;
  }
  // The layer, with what's inside its shape over it, each blended as it says and kept inside the shape.
  vec4 c = u_hasContent ? texelFetch(u_content, p, 0) : vec4(0.0);
  float a = c.a;
  if (a <= 0.0) { o = vec4(0.0); return; }
  vec4 P = vec4(c.rgb / a, 1.0) * u_fill;
  if (u_goOn) P = composite(P, texelFetch(u_grad, p, 0) * u_goOp, u_goMode, img);
  if (u_coOn) P = composite(P, part(u_coCol, u_coOp), u_coMode, img);
  if (u_igOn) {
    float x = -sdAt(q);
    float g = u_igCentre ? 1.0 - glow(x, vec2(0.0, u_igSize.y)) : glow(x, u_igSize);
    P = composite(P, part(u_igCol, g * u_igOp), u_igMode, img);
  }
  if (u_isOn) P = composite(P, part(u_isCol, field(u_fIs, u_fxIs, pos - u_isOff) * u_isOp), u_isMode, img);
  if (u_stOn && u_stIn > 0.0) P = composite(P, part(u_stCol, clamp(u_stIn + 0.5 + sdAt(q), 0.0, 1.0) * u_stOp), u_stMode, img);
  if (u_bvStyle == 0 || u_bvStyle == 2 || u_bvStyle == 3) {
    vec2 b = bevel(pos, 1.0);
    P = composite(P, part(u_bvHiCol, b.x * u_bvHiOp), u_bvHiMode, img);
    P = composite(P, part(u_bvShCol, b.y * u_bvShOp), u_bvShMode, img);
  }
  o = P * a;
}`;

let progs: { apron: Program; jfa: Program; field: Program; blur: Program; out: Program } | null = null;
let floatOk: boolean | null = null;

function programs() {
  const { gl } = getGpu();
  if (floatOk === null) floatOk = !!gl.getExtension("EXT_color_buffer_float");
  progs ??= {
    apron: createProgram(gl, VS, APRON_FS),
    jfa: createProgram(gl, VS, JFA_FS),
    field: createProgram(gl, VS, FIELD_FS),
    blur: createProgram(gl, VS, BLUR_FS),
    out: createProgram(gl, VS, OUT_FS),
  };
  return progs;
}

// Working textures, kept a moment between tiles (a change remakes many tiles in a row).
const pool = new Map<string, WebGLTexture[]>();
let poolTimer = 0;

function take(gl: GL, w: number, h: number, half: boolean, linear: boolean): WebGLTexture {
  const key = `${w}x${h}:${half ? 1 : 0}${linear ? 1 : 0}`;
  const t = pool.get(key)?.pop();
  if (t) return t;
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, half ? gl.RGBA16F : gl.RGBA8, w, h);
  const f = linear ? gl.LINEAR : gl.NEAREST;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  (tex as { key?: string }).key = key;
  return tex;
}

function give(tex: WebGLTexture) {
  const key = (tex as { key?: string }).key!;
  let list = pool.get(key);
  if (!list) pool.set(key, (list = []));
  list.push(tex);
  if (!poolTimer)
    poolTimer = window.setTimeout(() => {
      poolTimer = 0;
      const { gl } = getGpu();
      for (const l of pool.values()) for (const t of l) deleteTexture(gl, t);
      pool.clear();
    }, 3000);
}

function uniforms(gl: GL, p: Program, values: Record<string, number | number[] | boolean>) {
  for (const [k, v] of Object.entries(values)) {
    const loc = p.u[k];
    if (!loc) continue;
    if (typeof v === "boolean") gl.uniform1i(loc, v ? 1 : 0);
    else if (typeof v === "number") gl.uniform1f(loc, v);
    else if (v.length === 2) gl.uniform2f(loc, v[0], v[1]);
    else if (v.length === 3) gl.uniform3f(loc, v[0], v[1], v[2]);
    else gl.uniform4f(loc, v[0], v[1], v[2], v[3]);
  }
}

function ints(gl: GL, p: Program, values: Record<string, number>) {
  for (const [k, v] of Object.entries(values)) if (p.u[k]) gl.uniform1i(p.u[k], v);
}

const rgb = (c: [number, number, number]) => [c[0] / 255, c[1] / 255, c[2] / 255];

/** Where a shadow falls from its shape, in image pixels (y down), for light from `angle` degrees. */
function offset(e: LayerEffect): [number, number] {
  const a = (e.angle * Math.PI) / 180;
  return [-Math.cos(a) * e.distance, Math.sin(a) * e.distance];
}

/** A blurred shape: kind as FIELD_FS takes it, grown or shrunk by r, blurred by sigma. */
interface Field {
  tex: WebGLTexture;
  /** Pixels a texel, texels across. */
  info: [number, number];
}

function makeField(gl: GL, A: number, apron: WebGLTexture, jfa: WebGLTexture | null, kind: number, r: number, sigma: number): { field: Field; passes: number } {
  const p = programs();
  let f = 1;
  while (sigma / (f * 2) >= 2 && f < 16) f *= 2;
  const W = Math.ceil(A / f);
  const tex = take(gl, W, W, !!floatOk, true);
  bindTarget(gl, tex, W, W);
  gl.useProgram(p.field.program);
  bindShape(gl, p.field, apron, jfa, A);
  ints(gl, p.field, { u_kind: kind, u_f: f });
  uniforms(gl, p.field, { u_r: r });
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  const s = sigma / f;
  if (s >= 0.3) {
    const tmp = take(gl, W, W, !!floatOk, true);
    gl.useProgram(p.blur.program);
    ints(gl, p.blur, { u_in: 0, u_k: Math.ceil(s * 3), u_w: W });
    uniforms(gl, p.blur, { u_s: s });
    for (const [from, to, dir] of [
      [tex, tmp, [1, 0]],
      [tmp, tex, [0, 1]],
    ] as const) {
      bindTarget(gl, to, W, W);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, from);
      gl.uniform2i(p.blur.u.u_dir, dir[0], dir[1]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    give(tmp);
  }
  return { field: { tex, info: [f, W] }, passes: ((W * W) / (T * T)) * (f * f + 2 * Math.ceil(s * 3)) * 0.1 };
}

function bindShape(gl: GL, p: Program, apron: WebGLTexture, jfa: WebGLTexture | null, A: number) {
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, apron);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, jfa);
  gl.activeTexture(gl.TEXTURE0);
  ints(gl, p, { u_apron: 1, u_jfa: 2, u_size: A });
}

const INSIDE: LayerEffect["kind"][] = ["innerShadow", "innerGlow", "colourOverlay", "gradientOverlay"];

/**
 * Tile `idx` of the layer's effects, made now. `cost` is the GPU work it took, in compositing passes.
 */
export function renderEffects(doc: Doc, layer: Layer, idx: number, src: FxSource): { fx: FxTile; cost: number } {
  const { gl, quad } = getGpu();
  const style = layer.style!;
  const effects = style.hidden ? [] : on(style);
  const get = <K extends LayerEffect["kind"]>(k: K) => effects.find((e) => e.kind === k);
  const fx: FxTile = { under: [], over: [] };
  const M = reachOf(style);
  const cols = doc.cols;
  const tx = idx % cols;
  const ty = Math.floor(idx / cols);
  const near: number[] = [];
  const nearAt: [number, number, number][] = [];
  if (M > 0)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const x = tx + dx;
        const y = ty + dy;
        if (x < 0 || y < 0 || x >= cols || y >= doc.rows) continue;
        const n = y * cols + x;
        if (src.has(n)) {
          near.push(n);
          nearAt.push([n, dx, dy]);
        }
      }
  const centre = src.has(idx);
  const stroke = get("stroke");
  const bevel = get("bevel");
  const inside = centre && (style.fill < 1 || effects.some((e) => INSIDE.includes(e.kind)) || (!!stroke && stroke.position !== "outside") || (!!bevel && bevel.style !== "outer"));
  if (!near.length && !inside) return { fx, cost: 0 };
  const p = programs();
  gl.bindVertexArray(quad);
  gl.disable(gl.BLEND);
  let cost = 0;
  const A = T + 2 * M;
  const shaped = M > 0 && near.length > 0;
  const { x: ox, y: oy } = doc.tileRect(idx);

  // The layer near the tile, masked.
  let apron: WebGLTexture | null = null;
  let jfa: WebGLTexture | null = null;
  const fields: Field[] = [];
  if (shaped) {
    apron = take(gl, A, A, false, false);
    bindTarget(gl, apron, A, A);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(p.apron.program);
    ints(gl, p.apron, { u_src: 0, u_mask: 1, u_vmask: 2 });
    uniforms(gl, p.apron, { u_canvas: [doc.width, doc.height] });
    for (const [n, dx, dy] of nearAt) {
      const vx = M + dx * T;
      const vy = M + dy * T;
      const c = src.content(n);
      const m = src.mask(n);
      const v = src.vmask(n);
      // Making the pixels may have used other programs.
      gl.useProgram(p.apron.program);
      gl.bindVertexArray(quad);
      bindTarget(gl, apron, A, A);
      gl.viewport(vx, vy, T, T);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, c);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, m?.tex ?? null);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, v && v !== FULL ? v : null);
      gl.activeTexture(gl.TEXTURE0);
      uniforms(gl, p.apron, { u_off: [vx, vy], u_hasSrc: !!c, u_maskFill: m?.fill ?? 1, u_origin: [(tx + dx) * T, (ty + dy) * T] });
      ints(gl, p.apron, { u_maskKind: m ? (m.tex ? 2 : 1) : 0, u_vmaskKind: v === undefined ? 0 : v === FULL ? 1 : v ? 2 : 3 });
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      cost += 0.25;
    }
    // Every pixel's nearest pixel inside and outside the shape.
    if (floatOk) {
      let a = take(gl, A, A, true, false);
      let b = take(gl, A, A, true, false);
      gl.useProgram(p.jfa.program);
      ints(gl, p.jfa, { u_apron: 1, u_prev: 0, u_size: A });
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, apron);
      gl.activeTexture(gl.TEXTURE0);
      const steps = [0];
      for (let k = 1 << Math.ceil(Math.log2(M)); k >= 1; k >>= 1) steps.push(k);
      steps.push(1);
      for (const k of steps) {
        bindTarget(gl, b, A, A);
        gl.bindTexture(gl.TEXTURE_2D, a);
        gl.uniform1i(p.jfa.u.u_step, k);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        [a, b] = [b, a];
      }
      give(b);
      jfa = a;
      cost += ((A * A) / (T * T)) * steps.length * 0.6;
    }
  }

  const field = (kind: number, r: number, sigma: number): Field => {
    const f = makeField(gl, A, apron!, jfa, kind, r, sigma);
    fields.push(f.field);
    cost += f.passes;
    return f.field;
  };
  const none: Field = { tex: null as unknown as WebGLTexture, info: [1, 1] };
  const ds = get("dropShadow");
  const is = get("innerShadow");
  const og = get("outerGlow");
  const ig = get("innerGlow");
  const co = get("colourOverlay");
  const go = get("gradientOverlay");
  const fDs = shaped && ds ? field(0, ds.size * ds.spread, (ds.size * (1 - ds.spread)) / 3) : none;
  const fIs = shaped && is && inside ? field(1, is.size * is.spread, (is.size * (1 - is.spread)) / 3) : none;
  const fBv = shaped && bevel ? field(bevel.style === "inner" ? 2 : bevel.style === "outer" ? 0 : 3, bevel.style === "inner" || bevel.style === "outer" ? bevel.size * 0.35 : 0, Math.hypot(bevel.size / 5, bevel.soften / 2)) : none;
  let grad: WebGLTexture | null = null;
  if (inside && go?.gradient) {
    grad = takeTileTexture();
    renderFill(doc, go.gradient, idx, grad);
    cost++;
  }

  // The parts.
  const content = centre ? src.content(idx) : null;
  gl.useProgram(p.out.program);
  gl.bindVertexArray(quad);
  gl.disable(gl.BLEND);
  bindShape(gl, p.out, apron ?? fallbackTex(gl), jfa ?? fallbackTex(gl), shaped ? A : 0);
  const unit = (u: number, tex: WebGLTexture | null) => {
    gl.activeTexture(gl.TEXTURE0 + u);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  };
  unit(0, content);
  unit(3, grad);
  unit(4, fDs.tex);
  unit(5, fIs.tex);
  unit(6, fBv.tex);
  gl.activeTexture(gl.TEXTURE0);
  ints(gl, p.out, { u_content: 0, u_grad: 3, u_fDs: 4, u_fIs: 5, u_fBv: 6, u_m: M });
  const mode = (b: BlendMode) => BLEND_INDEX[b];
  const light = bevel ? bevelLight(bevel) : [0, 0, 1];
  uniforms(gl, p.out, {
    u_origin: [ox, oy],
    u_hasContent: !!content,
    u_fill: style.fill,
    u_fxDs: fDs.info,
    u_fxIs: fIs.info,
    u_fxBv: fBv.info,
    u_dsOff: ds ? offset(ds) : [0, 0],
    u_dsCol: ds ? rgb(ds.colour) : [0, 0, 0],
    u_ogCol: og ? rgb(og.colour) : [0, 0, 0],
    u_ogSize: og ? [og.size * og.spread, og.size] : [0, 0],
    u_isOn: !!is && fIs !== none,
    u_isOff: is ? offset(is) : [0, 0],
    u_isCol: is ? rgb(is.colour) : [0, 0, 0],
    u_isOp: is?.opacity ?? 0,
    u_igOn: !!ig && shaped,
    u_igCol: ig ? rgb(ig.colour) : [0, 0, 0],
    u_igOp: ig?.opacity ?? 0,
    u_igSize: ig ? [ig.size * ig.spread, ig.size] : [0, 0],
    u_igCentre: ig?.source === "centre",
    u_stOn: !!stroke && shaped,
    u_stCol: stroke ? rgb(stroke.colour) : [0, 0, 0],
    u_stOp: stroke?.opacity ?? 0,
    u_stIn: !stroke ? 0 : stroke.position === "inside" ? stroke.size : stroke.position === "centre" ? stroke.size / 2 : 0,
    u_stOut: !stroke ? 0 : stroke.position === "outside" ? stroke.size : stroke.position === "centre" ? stroke.size / 2 : 0,
    u_coOn: !!co,
    u_coCol: co ? rgb(co.colour) : [0, 0, 0],
    u_coOp: co?.opacity ?? 0,
    u_goOn: !!grad,
    u_goOp: go?.opacity ?? 0,
    u_bvK: bevel ? (bevel.up ? 1 : -1) * bevel.depth * bevel.size * 0.2 : 0,
    u_bvL: light,
    u_bvHiCol: bevel ? rgb(bevel.colour) : [1, 1, 1],
    u_bvHiOp: bevel?.opacity ?? 0,
    u_bvShCol: bevel ? rgb(bevel.shadowColour) : [0, 0, 0],
    u_bvShOp: bevel?.shadowOpacity ?? 0,
  });
  ints(gl, p.out, {
    u_isMode: mode(is?.blend ?? "normal"),
    u_igMode: mode(ig?.blend ?? "normal"),
    u_stMode: mode(stroke?.blend ?? "normal"),
    u_coMode: mode(co?.blend ?? "normal"),
    u_goMode: mode(go?.blend ?? "normal"),
    u_bvHiMode: mode(bevel?.blend ?? "screen"),
    u_bvShMode: mode(bevel?.shadowBlend ?? "multiply"),
    u_bvStyle: bevel && shaped ? ["inner", "outer", "emboss", "pillow"].indexOf(bevel.style) : -1,
  });
  const draw = (out: number): Tile => {
    const tex = takeTileTexture();
    // A new texture is bound where the content was: put the content back.
    unit(0, content);
    bindTarget(gl, tex, T, T);
    gl.uniform1i(p.out.u.u_out, out);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    cost++;
    return new Tile(tex).retain();
  };
  if (shaped) {
    if (ds) fx.under.push({ tile: draw(1), blend: ds.blend, opacity: ds.opacity });
    if (og) fx.under.push({ tile: draw(2), blend: og.blend, opacity: og.opacity });
  }
  if (inside) fx.body = draw(0);
  if (shaped) {
    if (stroke && stroke.position !== "inside") fx.over.push({ tile: draw(3), blend: stroke.blend, opacity: stroke.opacity });
    if (bevel && bevel.style !== "inner") {
      fx.over.push({ tile: draw(4), blend: bevel.blend, opacity: bevel.opacity });
      fx.over.push({ tile: draw(5), blend: bevel.shadowBlend, opacity: bevel.shadowOpacity });
    }
  }
  for (const u of [0, 1, 2, 3, 4, 5, 6]) unit(u, null);
  gl.activeTexture(gl.TEXTURE0);
  if (grad) giveTileTexture(grad);
  for (const f of fields) give(f.tex);
  if (jfa) give(jfa);
  if (apron) give(apron);
  // Measured: a tile of effects takes about two and a half times what the passes above count.
  return { fx, cost: Math.ceil(cost * 2.5) };
}

let fallback: WebGLTexture | null = null;
function fallbackTex(gl: GL): WebGLTexture {
  if (!fallback) {
    fallback = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, fallback);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
  }
  return fallback;
}

/** The direction light comes from, in image space (y down, z towards the viewer). */
function bevelLight(e: LayerEffect): [number, number, number] {
  const a = (e.angle * Math.PI) / 180;
  const h = (e.altitude * Math.PI) / 180;
  return [Math.cos(h) * Math.cos(a), -Math.cos(h) * Math.sin(a), Math.sin(h)];
}

// ----- The cache -----

interface Cached {
  doc: Doc;
  /** What every tile depends on: when any of these changes, all are made again. */
  whole: unknown[];
  reach: number;
  src: (Tile | null)[];
  mask: (Tile | null)[] | null;
  filterMask: (Tile | null)[] | null;
  out: (FxTile | undefined)[];
}

const cache = new Map<Layer, Cached>();

function releaseFx(fx: FxTile | undefined) {
  if (!fx) return;
  for (const p of fx.under) p.tile.release();
  for (const p of fx.over) p.tile.release();
  fx.body?.release();
}

function drop(layer: Layer) {
  const c = cache.get(layer);
  if (!c) return;
  c.out.forEach(releaseFx);
  cache.delete(layer);
}

/** Whether the layer shows with its effects now (it isn't being moved or previewed). */
export function hasEffects(doc: Doc, layer: Layer): boolean {
  return styled(layer) && !layer.children && !layer.adjust && doc.floating?.layerId !== layer.id && doc.adjusting?.layerId !== layer.id;
}

function wholeKey(doc: Doc, layer: Layer, vpath: unknown): unknown[] {
  const m = layer.mask;
  return [layer.style, layer.fill, layer.filters, layer.filterMask?.fill, layer.filterMask?.enabled, m?.enabled, m?.fill, layer.vmask?.enabled, vpath, doc.width, doc.height, layer.tiles.length];
}

/**
 * Brings each layer's effects up to date with its pixels, masks and style, marking the tiles that
 * change. `vpath` gives a layer's vector mask path (its identity changes with it).
 */
export function syncEffects(doc: Doc, vpath: (l: Layer) => unknown) {
  const layers = new Set(doc.renderLayers);
  for (const [layer, c] of [...cache]) if (c.doc === doc && !layers.has(layer)) drop(layer);
  for (const layer of layers) {
    if (!styled(layer) || layer.children || layer.adjust) {
      drop(layer);
      continue;
    }
    const whole = wholeKey(doc, layer, vpath(layer));
    let c = cache.get(layer);
    if (c && whole.some((v, i) => v !== c!.whole[i])) {
      drop(layer);
      c = undefined;
    }
    if (!c) {
      cache.set(layer, {
        doc,
        whole,
        reach: reachOf(layer.style!),
        src: layer.tiles.slice(),
        mask: layer.mask?.tiles.slice() ?? null,
        filterMask: layer.filterMask?.tiles.slice() ?? null,
        out: new Array(doc.tileCount).fill(undefined),
      });
      doc.markAllDirty();
      continue;
    }
    const changed = new Set<number>();
    layer.tiles.forEach((t, i) => t !== c!.src[i] && changed.add(i));
    layer.mask?.tiles.forEach((t, i) => t !== c!.mask?.[i] && changed.add(i));
    layer.filterMask?.tiles.forEach((t, i) => t !== c!.filterMask?.[i] && changed.add(i));
    if (!changed.size) continue;
    c.src = layer.tiles.slice();
    c.mask = layer.mask?.tiles.slice() ?? null;
    c.filterMask = layer.filterMask?.tiles.slice() ?? null;
    // Live filters can reach anywhere: all again.
    const redo = layer.filters?.some((f) => f.enabled) ? null : spread(doc, changed, c.reach);
    for (let idx = 0; idx < doc.tileCount; idx++) {
      if (redo && !redo.has(idx)) continue;
      releaseFx(c.out[idx]);
      c.out[idx] = undefined;
      doc.dirty.add(idx);
    }
  }
}

/** The layer's effects for tile `idx`, made now if they aren't yet. Undefined before it's synced. */
export function effectsTile(doc: Doc, layer: Layer, idx: number, src: () => FxSource): { fx: FxTile; cost: number } | undefined {
  if (!hasEffects(doc, layer)) return undefined;
  const c = cache.get(layer);
  if (!c || c.whole[0] !== layer.style) return undefined;
  const had = c.out[idx];
  if (had) return { fx: had, cost: 0 };
  const r = renderEffects(doc, layer, idx, src());
  c.out[idx] = r.fx;
  return r;
}

/** The tiles the effects hold, so they aren't counted as unused. */
export function effectTiles(into: Set<Tile>) {
  for (const c of cache.values())
    for (const fx of c.out) {
      if (!fx) continue;
      for (const p of fx.under) into.add(p.tile);
      for (const p of fx.over) into.add(p.tile);
      if (fx.body) into.add(fx.body);
    }
}

/** Frees the effects of a document's layers (it's closing). */
export function dropEffects(doc: Doc) {
  for (const [layer, c] of [...cache]) if (c.doc === doc) drop(layer);
}
