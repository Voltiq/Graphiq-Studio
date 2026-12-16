/*
 * Adjustments: colour changes worked out per pixel on the GPU. Each one is a
 * GLSL function `vec4 adjust(vec4 c)` on straight RGBA (0–1) with its values
 * as uniforms; one program template wraps it with what they all share:
 * unpremultiplying, the selection (soft edges blend), and leaving everything
 * past the canvas edge alone.
 *
 * While a dialog is open, an AdjustPreview stands in for the layer's tiles
 * when the composite is rebuilt (see renderer.ts), so the canvas shows the
 * change without touching the layer. OK renders the tiles for real into one
 * history step.
 */

import { getGpu, T, takeTileTexture } from "./context";
import type { AdjustView, Doc, Layer } from "./document";
import { bindTarget, createProgram, createTexture, type Program } from "./gl";
import { FULL } from "./selection";
import { Tile } from "./tile";
import { isIdentityLut, type Lut } from "./tone";

export interface ParamSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step?: number;
  default: number;
  unit?: string;
  /** The slider fills from its middle (negative and positive). */
  bipolar?: boolean;
  /** A checkbox (0 or 1) instead of a slider. */
  check?: boolean;
}

export type AdjustId =
  | "invert"
  | "invertAlpha"
  | "brightnessContrast"
  | "hueSaturation"
  | "exposure"
  | "vibrance"
  | "blackWhite"
  | "sepia"
  | "posterize"
  | "threshold"
  | "whiteBalance"
  | "levels"
  | "curves";

export interface AdjustDef {
  id: AdjustId;
  /** English, for t(). */
  name: string;
  icon: string;
  keys?: string[];
  /** Uniforms (`uniform float u_<key>;` for each param) and `vec4 adjust(vec4 c)`. */
  glsl: string;
  params: ParamSpec[];
  /** Also changes fully transparent pixels, so empty tiles need it too. */
  touchesEmpty?: boolean;
  /** Maps each channel through a lookup table (`lut()` in GLSL) given with the values. */
  lut?: boolean;
  /** Its own dialog instead of the sliders. */
  dialog?: "levels" | "curves";
}

export type Params = Record<string, number>;

const decl = (params: ParamSpec[]) => params.map((p) => `uniform float u_${p.key};`).join("\n");

function def(d: Omit<AdjustDef, "glsl"> & { body: string }): AdjustDef {
  const { body, ...rest } = d;
  return { ...rest, glsl: `${decl(d.params)}\n${body}` };
}

export const ADJUSTMENTS: AdjustDef[] = [
  def({
    id: "levels",
    name: "Levels",
    icon: "chart-column",
    keys: ["Ctrl+L"],
    params: [],
    lut: true,
    dialog: "levels",
    body: `vec4 adjust(vec4 c) { return vec4(lut(c.rgb), c.a); }`,
  }),
  def({
    id: "curves",
    name: "Curves",
    icon: "spline",
    keys: ["Ctrl+Shift+M"],
    params: [],
    lut: true,
    dialog: "curves",
    body: `vec4 adjust(vec4 c) { return vec4(lut(c.rgb), c.a); }`,
  }),
  def({
    id: "brightnessContrast",
    name: "Brightness / Contrast",
    icon: "sun",
    keys: ["Ctrl+Shift+T"],
    params: [
      { key: "brightness", label: "Brightness", min: -100, max: 100, default: 0, bipolar: true },
      { key: "contrast", label: "Contrast", min: -100, max: 100, default: 0, bipolar: true },
    ],
    body: `
vec4 adjust(vec4 c) {
  // Brightness bends the midtones and keeps black and white; contrast turns about the middle grey.
  vec3 v = pow(c.rgb, vec3(exp2(-1.5 * u_brightness / 100.0)));
  float k = tan(0.7853982 * (1.0 + clamp(u_contrast / 100.0, -1.0, 0.98)));
  return vec4((v - 0.5) * k + 0.5, c.a);
}`,
  }),
  def({
    id: "hueSaturation",
    name: "Hue / Saturation",
    icon: "palette",
    keys: ["Ctrl+Shift+U", "Ctrl+U"],
    params: [
      { key: "hue", label: "Hue", min: -180, max: 180, default: 0, unit: "°", bipolar: true },
      { key: "saturation", label: "Saturation", min: -100, max: 100, default: 0, bipolar: true },
      { key: "lightness", label: "Lightness", min: -100, max: 100, default: 0, bipolar: true },
      { key: "colorize", label: "Colourise", min: 0, max: 1, default: 0, check: true },
    ],
    body: `
vec4 adjust(vec4 c) {
  vec3 hsl = rgb2hsl(c.rgb);
  float s = u_saturation / 100.0;
  if (u_colorize > 0.5) {
    // Every pixel takes the hue; saturation starts at a quarter.
    hsl.x = fract((u_hue + 360.0) / 360.0);
    hsl.y = s >= 0.0 ? 0.25 + 0.75 * s : 0.25 * (1.0 + s);
  } else {
    hsl.x = fract(hsl.x + u_hue / 360.0 + 1.0);
    hsl.y = clamp(hsl.y * (1.0 + s), 0.0, 1.0);
  }
  vec3 v = hsl2rgb(hsl);
  float l = u_lightness / 100.0;
  v = l >= 0.0 ? mix(v, vec3(1.0), l) : mix(v, vec3(0.0), -l);
  return vec4(v, c.a);
}`,
  }),
  def({
    id: "exposure",
    name: "Exposure",
    icon: "aperture",
    params: [
      { key: "exposure", label: "Exposure", min: -5, max: 5, step: 0.01, default: 0, bipolar: true },
      { key: "offset", label: "Offset", min: -0.5, max: 0.5, step: 0.001, default: 0, bipolar: true },
      { key: "gamma", label: "Gamma", min: 0.01, max: 9.99, step: 0.01, default: 1 },
    ],
    body: `
vec4 adjust(vec4 c) {
  // In linear light, as a camera would: stops double the light.
  vec3 l = toLinear(c.rgb) * exp2(u_exposure) + u_offset;
  l = pow(max(l, 0.0), vec3(1.0 / u_gamma));
  return vec4(toSrgb(clamp(l, 0.0, 1.0)), c.a);
}`,
  }),
  def({
    id: "vibrance",
    name: "Vibrance",
    icon: "droplets",
    params: [
      { key: "vibrance", label: "Vibrance", min: -100, max: 100, default: 0, bipolar: true },
      { key: "saturation", label: "Saturation", min: -100, max: 100, default: 0, bipolar: true },
    ],
    body: `
vec4 adjust(vec4 c) {
  vec3 v = c.rgb;
  float g = luma(v);
  float sat = max(v.r, max(v.g, v.b)) - min(v.r, min(v.g, v.b));
  // Vibrance moves dull colours more than vivid ones.
  v = mix(vec3(g), v, 1.0 + u_vibrance / 100.0 * (1.0 - sat));
  v = mix(vec3(luma(v)), v, 1.0 + u_saturation / 100.0);
  return vec4(v, c.a);
}`,
  }),
  def({
    id: "whiteBalance",
    name: "White balance",
    icon: "thermometer",
    params: [
      { key: "temperature", label: "Temperature", min: -100, max: 100, default: 0, bipolar: true },
      { key: "tint", label: "Tint", min: -100, max: 100, default: 0, bipolar: true },
    ],
    body: `
vec4 adjust(vec4 c) {
  // Gains on the channels in linear light, scaled so brightness stays put.
  float t = u_temperature / 100.0, n = u_tint / 100.0;
  vec3 gain = vec3(1.0 + 0.3 * t, 1.0 - 0.25 * n, 1.0 - 0.3 * t);
  gain /= dot(gain, vec3(0.2126, 0.7152, 0.0722));
  return vec4(toSrgb(clamp(toLinear(c.rgb) * gain, 0.0, 1.0)), c.a);
}`,
  }),
  def({
    id: "blackWhite",
    name: "Black and white",
    icon: "contrast",
    keys: ["Ctrl+Shift+G"],
    params: [
      { key: "reds", label: "Reds", min: -200, max: 300, default: 40, unit: "%" },
      { key: "yellows", label: "Yellows", min: -200, max: 300, default: 60, unit: "%" },
      { key: "greens", label: "Greens", min: -200, max: 300, default: 40, unit: "%" },
      { key: "cyans", label: "Cyans", min: -200, max: 300, default: 60, unit: "%" },
      { key: "blues", label: "Blues", min: -200, max: 300, default: 20, unit: "%" },
      { key: "magentas", label: "Magentas", min: -200, max: 300, default: 80, unit: "%" },
    ],
    body: `
vec4 adjust(vec4 c) {
  // The grey is the smallest channel, plus the step to the middle one weighted by the
  // two-channel colour (yellow, cyan, magenta) and the step to the largest weighted by
  // the one-channel colour (red, green, blue).
  vec3 v = c.rgb;
  float hi, mid, lo, primary, secondary;
  if (v.r >= v.g && v.r >= v.b) {
    hi = v.r; primary = u_reds;
    if (v.g >= v.b) { mid = v.g; lo = v.b; secondary = u_yellows; } else { mid = v.b; lo = v.g; secondary = u_magentas; }
  } else if (v.g >= v.b) {
    hi = v.g; primary = u_greens;
    if (v.r >= v.b) { mid = v.r; lo = v.b; secondary = u_yellows; } else { mid = v.b; lo = v.r; secondary = u_cyans; }
  } else {
    hi = v.b; primary = u_blues;
    if (v.r >= v.g) { mid = v.r; lo = v.g; secondary = u_magentas; } else { mid = v.g; lo = v.r; secondary = u_cyans; }
  }
  float g = lo + (mid - lo) * secondary / 100.0 + (hi - mid) * primary / 100.0;
  return vec4(vec3(g), c.a);
}`,
  }),
  def({
    id: "posterize",
    name: "Posterize",
    icon: "layers-2",
    keys: ["Ctrl+Shift+P"],
    params: [{ key: "levels", label: "Levels", min: 2, max: 64, default: 4 }],
    body: `
vec4 adjust(vec4 c) {
  float n = floor(u_levels);
  return vec4(min(floor(c.rgb * n), n - 1.0) / (n - 1.0), c.a);
}`,
  }),
  def({
    id: "threshold",
    name: "Threshold",
    icon: "square-split-horizontal",
    params: [{ key: "level", label: "Level", min: 1, max: 255, default: 128 }],
    body: `
vec4 adjust(vec4 c) {
  return vec4(vec3(luma(c.rgb) * 255.0 >= u_level - 0.5 ? 1.0 : 0.0), c.a);
}`,
  }),
  // Without values: applied straight away.
  def({ id: "invert", name: "Invert colours", icon: "circle-dot", keys: ["Ctrl+Shift+I"], params: [], body: `vec4 adjust(vec4 c) { return vec4(1.0 - c.rgb, c.a); }` }),
  def({
    id: "invertAlpha",
    name: "Invert alpha",
    icon: "blend",
    keys: ["Ctrl+Alt+I"],
    params: [],
    touchesEmpty: true,
    body: `vec4 adjust(vec4 c) { return vec4(c.rgb, 1.0 - c.a); }`,
  }),
  def({
    id: "sepia",
    name: "Sepia",
    icon: "coffee",
    keys: ["Ctrl+Shift+E"],
    params: [],
    body: `
vec4 adjust(vec4 c) {
  vec3 v = c.rgb;
  return vec4(dot(v, vec3(0.393, 0.769, 0.189)), dot(v, vec3(0.349, 0.686, 0.168)), dot(v, vec3(0.272, 0.534, 0.131)), c.a);
}`,
  }),
];

export const ADJUST: Record<AdjustId, AdjustDef> = Object.fromEntries(ADJUSTMENTS.map((d) => [d.id, d])) as Record<AdjustId, AdjustDef>;

export function defaults(d: AdjustDef): Params {
  return Object.fromEntries(d.params.map((p) => [p.key, p.default]));
}

/** Whether `p` (and `lut`) change nothing (an adjustment at its defaults that are a no-op). */
export function isIdentity(d: AdjustDef, p: Params, lut?: Lut | null): boolean {
  if (d.lut) return !lut || isIdentityLut(lut);
  if (!d.params.length) return false;
  const neutral: Partial<Record<AdjustId, Params>> = {
    brightnessContrast: { brightness: 0, contrast: 0 },
    hueSaturation: { hue: 0, saturation: 0, lightness: 0, colorize: 0 },
    exposure: { exposure: 0, offset: 0, gamma: 1 },
    vibrance: { vibrance: 0, saturation: 0 },
    whiteBalance: { temperature: 0, tint: 0 },
  };
  const n = neutral[d.id];
  return !!n && Object.entries(n).every(([k, v]) => p[k] === v);
}

const HELPERS = `
uniform sampler2D u_lut;
// The lookup table, between its entries for values that fall between (semi-transparent pixels).
float lut1(float v, int ch) {
  float x = clamp(v, 0.0, 1.0) * 255.0;
  int i = min(int(x), 254);
  return mix(texelFetch(u_lut, ivec2(i, 0), 0)[ch], texelFetch(u_lut, ivec2(i + 1, 0), 0)[ch], x - float(i));
}
vec3 lut(vec3 c) { return vec3(lut1(c.r, 0), lut1(c.g, 1), lut1(c.b, 2)); }
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 rgb2hsl(vec3 c) {
  float hi = max(c.r, max(c.g, c.b)), lo = min(c.r, min(c.g, c.b));
  float l = (hi + lo) * 0.5, d = hi - lo;
  if (d < 1e-6) return vec3(0.0, 0.0, l);
  float s = l > 0.5 ? d / (2.0 - hi - lo) : d / (hi + lo);
  float h = hi == c.r ? (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0) : hi == c.g ? (c.b - c.r) / d + 2.0 : (c.r - c.g) / d + 4.0;
  return vec3(h / 6.0, s, l);
}
float hue2rgb(float p, float q, float t) {
  t = fract(t);
  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
  if (t < 0.5) return q;
  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
  return p;
}
vec3 hsl2rgb(vec3 hsl) {
  if (hsl.y < 1e-6) return vec3(hsl.z);
  float q = hsl.z < 0.5 ? hsl.z * (1.0 + hsl.y) : hsl.z + hsl.y - hsl.z * hsl.y;
  float p = 2.0 * hsl.z - q;
  return vec3(hue2rgb(p, q, hsl.x + 1.0 / 3.0), hue2rgb(p, q, hsl.x), hue2rgb(p, q, hsl.x - 1.0 / 3.0));
}`;

const VS = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

const fragment = (glsl: string) => `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform bool u_hasSrc;
uniform sampler2D u_mask;
uniform bool u_hasMask;
uniform vec2 u_origin;
uniform vec2 u_canvas;
out vec4 o;
${HELPERS}
${glsl}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 s = u_hasSrc ? texelFetch(u_src, p, 0) : vec4(0.0);
  vec2 img = u_origin + gl_FragCoord.xy;
  float m = u_hasMask ? texelFetch(u_mask, p, 0).r : 1.0;
  if (img.x > u_canvas.x || img.y > u_canvas.y) m = 0.0;
  if (m <= 0.0) { o = s; return; }
  vec4 c = s.a > 0.0 ? vec4(s.rgb / s.a, s.a) : vec4(0.0);
  vec4 r = mix(c, clamp(adjust(c), 0.0, 1.0), m);
  o = vec4(r.rgb * r.a, r.a);
}`;

const programs = new Map<AdjustId, Program>();

function program(d: AdjustDef): Program {
  let p = programs.get(d.id);
  if (!p) {
    p = createProgram(getGpu().gl, VS, fragment(d.glsl));
    programs.set(d.id, p);
  }
  return p;
}

/** Whether tile `idx` of `layer` can change: it has pixels (or the adjustment fills empty ones) and some of it is selected. */
function affects(doc: Doc, layer: Layer, d: AdjustDef, idx: number): boolean {
  if (!layer.tiles[idx] && !d.touchesEmpty) return false;
  return !doc.selection || !!doc.selection.tiles[idx];
}

let lutTex: WebGLTexture | null = null;
let lutLoaded: Lut | null = null;

function bindLut(lut: Lut) {
  const { gl } = getGpu();
  if (!lutTex) {
    lutTex = createTexture(gl, 256, 1);
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  }
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, lutTex);
  if (lut !== lutLoaded) {
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, lut);
    lutLoaded = lut;
  }
  gl.activeTexture(gl.TEXTURE0);
}

/** Renders tile `idx` of `layer` adjusted into `target`. */
function renderTile(doc: Doc, layer: Layer, d: AdjustDef, params: Params, idx: number, target: WebGLTexture, lut?: Lut | null) {
  const g = getGpu();
  const { gl } = g;
  const prog = program(d);
  const u = prog.u;
  const src = layer.tiles[idx];
  const mask = doc.selection ? doc.selection.tiles[idx] : FULL;
  const r = doc.tileRect(idx);
  gl.useProgram(prog.program);
  gl.bindVertexArray(g.quad);
  gl.disable(gl.BLEND);
  bindTarget(gl, target, T, T);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, mask && mask !== FULL ? mask : null);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, src ? src.tex() : null);
  gl.uniform1i(u.u_src, 0);
  gl.uniform1i(u.u_hasSrc, src ? 1 : 0);
  gl.uniform1i(u.u_mask, 1);
  gl.uniform1i(u.u_hasMask, mask && mask !== FULL ? 1 : 0);
  gl.uniform2f(u.u_origin, r.x, r.y);
  gl.uniform2f(u.u_canvas, doc.width, doc.height);
  for (const p of d.params) if (u[`u_${p.key}`]) gl.uniform1f(u[`u_${p.key}`], params[p.key] ?? p.default);
  if (d.lut && lut) {
    bindLut(lut);
    gl.uniform1i(u.u_lut, 2);
  }
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  if (d.lut) {
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.activeTexture(gl.TEXTURE0);
}

/** The layer's tiles adjusted (inside the selection), for a history step. */
export function adjustTiles(doc: Doc, layer: Layer, d: AdjustDef, params: Params, lut?: Lut | null): Map<number, Tile | null> {
  const out = new Map<number, Tile | null>();
  for (let idx = 0; idx < doc.tileCount; idx++) {
    if (!affects(doc, layer, d, idx)) continue;
    const tex = takeTileTexture();
    renderTile(doc, layer, d, params, idx, tex, lut);
    out.set(idx, new Tile(tex));
  }
  return out;
}

let previewTex: WebGLTexture | null = null;

/** Stands in for a layer's tiles while an adjustment dialog is open. */
export class AdjustPreview implements AdjustView {
  readonly layerId: number;
  readonly touchesEmpty: boolean;
  private params: Params;
  private lut: Lut | null;
  private on = true;

  constructor(
    private doc: Doc,
    layer: Layer,
    private d: AdjustDef,
    params: Params,
    lut: Lut | null = null,
  ) {
    this.layerId = layer.id;
    this.touchesEmpty = !!d.touchesEmpty;
    this.params = { ...params };
    this.lut = lut;
    doc.adjusting = this;
    this.redraw();
  }

  /** New values, or the original shown (`on` false) for comparing. */
  set(params: Params, on = true, lut: Lut | null = this.lut) {
    this.params = { ...params };
    this.lut = lut;
    this.on = on;
    this.redraw();
  }

  /** Tile `idx` adjusted, in a texture that's good until the next call; undefined where nothing changes. */
  render(idx: number): WebGLTexture | undefined {
    const layer = this.doc.layer(this.layerId);
    if (!this.on || !layer || !affects(this.doc, layer, this.d, idx) || isIdentity(this.d, this.params, this.lut)) return undefined;
    if (!previewTex) {
      const { gl } = getGpu();
      previewTex = createTexture(gl, T, T);
      gl.bindTexture(gl.TEXTURE_2D, previewTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    }
    renderTile(this.doc, layer, this.d, this.params, idx, previewTex, this.lut);
    return previewTex;
  }

  private redraw() {
    const layer = this.doc.layer(this.layerId);
    if (!layer) return;
    for (let idx = 0; idx < this.doc.tileCount; idx++) if (affects(this.doc, layer, this.d, idx)) this.doc.dirty.add(idx);
  }

  dispose() {
    if (this.doc.adjusting === this) this.doc.adjusting = null;
    this.redraw();
  }
}
