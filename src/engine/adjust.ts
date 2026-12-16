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
import { gradientLut, isIdentityLut, type Lut } from "./tone";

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
  /** A choice of these values instead of a slider. */
  options?: { value: number; label: string }[];
  /** Shown only while this group (one of the adjustment's `groups`) is picked. */
  group?: string;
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
  | "curves"
  | "colorBalance"
  | "channelMixer"
  | "photoFilter"
  | "selectiveColor"
  | "gradientMap"
  | "shadowsHighlights";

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
  /** Makes the lookup table from the values (and the colours in use), for the slider dialog. */
  lutFrom?: (p: Params, colours: ColourContext) => Lut;
  /** Its own dialog instead of the sliders. */
  dialog?: "levels" | "curves";
  /** Values shown a group at a time (tone ranges, output channels, colours), picked in the dialog. */
  groups?: { key: string; label: string }[];
  /** What the groups are, for the label over the picker. */
  groupLabel?: string;
  /** The group the dialog opens on (the first if not given). */
  defaultGroup?: string;
  /** How heavy its program is per pixel, in compositing passes (1 if not given), so the preview keeps frames even. */
  cost?: number;
  /** Changes nothing at its defaults, so OK there makes no history step. */
  neutralAtDefaults?: boolean;
}

export type Params = Record<string, number>;

/** The colours an adjustment may use: the primary and secondary colours, RGB 0–255. */
export interface ColourContext {
  primary: [number, number, number];
  secondary: [number, number, number];
}

const decl = (params: ParamSpec[]) => params.map((p) => `uniform float u_${p.key};`).join("\n");

function def(d: Omit<AdjustDef, "glsl"> & { body: string }): AdjustDef {
  const { body, ...rest } = d;
  return { ...rest, glsl: `${decl(d.params)}\n${body}` };
}

const COLOUR_RANGES = [
  ["reds", "Reds"],
  ["yellows", "Yellows"],
  ["greens", "Greens"],
  ["cyans", "Cyans"],
  ["blues", "Blues"],
  ["magentas", "Magentas"],
] as const;

const TONE_RANGES = [
  ["shadows", "Shadows"],
  ["midtones", "Midtones"],
  ["highlights", "Highlights"],
] as const;

const SELECTIVE_RANGES = [...COLOUR_RANGES, ["whites", "Whites"], ["neutrals", "Neutrals"], ["blacks", "Blacks"]] as const;

/** Photoshop's photo filters and their colours. */
export const PHOTO_FILTERS: [string, string][] = [
  ["Warming (85)", "#EC8A00"],
  ["Warming (LBA)", "#FA9600"],
  ["Warming (81)", "#EBB113"],
  ["Cooling (80)", "#006DFF"],
  ["Cooling (LBB)", "#005DFF"],
  ["Cooling (82)", "#00B5FF"],
  ["Red", "#EA1A1A"],
  ["Orange", "#F28419"],
  ["Yellow", "#F9E31C"],
  ["Green", "#19C919"],
  ["Cyan", "#1DCBEA"],
  ["Blue", "#1D35EA"],
  ["Violet", "#9B1DEA"],
  ["Magenta", "#E318E3"],
  ["Sepia", "#AC7A33"],
  ["Deep red", "#FF0000"],
  ["Deep blue", "#0022CD"],
  ["Deep emerald", "#008C00"],
  ["Deep yellow", "#FFD500"],
  ["Underwater", "#00C1B1"],
];

type Rgb = [number, number, number];
const hex = (h: string): Rgb => {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** Gradient maps: name and stops, or null for the primary and secondary colours. */
export const GRADIENTS: [string, [number, string][] | null][] = [
  ["Primary to secondary colour", null],
  ["Black to white", [[0, "#000000"], [1, "#FFFFFF"]]],
  ["Sepia", [[0, "#1A0F05"], [0.5, "#A0784A"], [1, "#F5E6C8"]]],
  ["Blue and gold", [[0, "#0B1D4D"], [0.55, "#7A7A8C"], [1, "#F0C860"]]],
  ["Cyanotype", [[0, "#06162E"], [0.5, "#2B6CB0"], [1, "#E6F0FF"]]],
  ["Sunset", [[0, "#2D0B46"], [0.35, "#C2185B"], [0.7, "#FF9800"], [1, "#FFF3C4"]]],
  ["Heat", [[0, "#000004"], [0.3, "#6A00A8"], [0.6, "#F0502A"], [0.85, "#FCD225"], [1, "#FFFFFF"]]],
  ["Duotone teal and orange", [[0, "#0D3B47"], [1, "#FFB46B"]]],
];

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
    neutralAtDefaults: true,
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
    neutralAtDefaults: true,
    cost: 4,
    groupLabel: "Range",
    groups: [{ key: "master", label: "Master" }, ...COLOUR_RANGES.map(([key, label]) => ({ key, label }))],
    params: [
      { key: "hue", label: "Hue", min: -180, max: 180, default: 0, unit: "°", bipolar: true, group: "master" },
      { key: "saturation", label: "Saturation", min: -100, max: 100, default: 0, bipolar: true, group: "master" },
      { key: "lightness", label: "Lightness", min: -100, max: 100, default: 0, bipolar: true, group: "master" },
      { key: "colorize", label: "Colourise", min: 0, max: 1, default: 0, check: true, group: "master" },
      ...COLOUR_RANGES.flatMap(([k]): ParamSpec[] => [
        { key: `${k}Hue`, label: "Hue", min: -180, max: 180, default: 0, unit: "°", bipolar: true, group: k },
        { key: `${k}Saturation`, label: "Saturation", min: -100, max: 100, default: 0, bipolar: true, group: k },
        { key: `${k}Lightness`, label: "Lightness", min: -100, max: 100, default: 0, bipolar: true, group: k },
      ]),
    ],
    body: `
// How much a hue (degrees) belongs to the range around the centre: all within 15°, none past 45°.
float rangeWeight(float h, float centre) {
  float d = abs(mod(h - centre + 540.0, 360.0) - 180.0);
  return clamp((45.0 - d) / 30.0, 0.0, 1.0);
}
vec4 adjust(vec4 c) {
  vec3 hsl = rgb2hsl(c.rgb);
  float hue = u_hue, sat = u_saturation, light = u_lightness;
  if (u_colorize < 0.5) {
    // The colour ranges add to the master values, by how much the pixel's hue is theirs (greys are none).
    float h = hsl.x * 360.0;
    float k = smoothstep(0.0, 0.1, max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)));
    vec3 r = rangeWeight(h, 0.0) * vec3(u_redsHue, u_redsSaturation, u_redsLightness)
      + rangeWeight(h, 60.0) * vec3(u_yellowsHue, u_yellowsSaturation, u_yellowsLightness)
      + rangeWeight(h, 120.0) * vec3(u_greensHue, u_greensSaturation, u_greensLightness)
      + rangeWeight(h, 180.0) * vec3(u_cyansHue, u_cyansSaturation, u_cyansLightness)
      + rangeWeight(h, 240.0) * vec3(u_bluesHue, u_bluesSaturation, u_bluesLightness)
      + rangeWeight(h, 300.0) * vec3(u_magentasHue, u_magentasSaturation, u_magentasLightness);
    hue += r.x * k;
    sat += r.y * k;
    light += r.z * k;
  }
  float s = clamp(sat / 100.0, -1.0, 1.0);
  if (u_colorize > 0.5) {
    // Every pixel takes the hue; saturation starts at a quarter.
    hsl.x = fract((hue + 360.0) / 360.0);
    hsl.y = s >= 0.0 ? 0.25 + 0.75 * s : 0.25 * (1.0 + s);
  } else {
    hsl.x = fract(hsl.x + hue / 360.0 + 1.0);
    hsl.y = clamp(hsl.y * (1.0 + s), 0.0, 1.0);
  }
  vec3 v = hsl2rgb(hsl);
  float l = clamp(light / 100.0, -1.0, 1.0);
  v = l >= 0.0 ? mix(v, vec3(1.0), l) : mix(v, vec3(0.0), -l);
  return vec4(v, c.a);
}`,
  }),
  def({
    id: "colorBalance",
    name: "Colour balance",
    icon: "scale",
    neutralAtDefaults: true,
    cost: 4,
    groupLabel: "Tones",
    groups: TONE_RANGES.map(([key, label]) => ({ key, label })),
    defaultGroup: "midtones",
    params: [
      ...TONE_RANGES.flatMap(([k]): ParamSpec[] => [
        { key: `${k}CyanRed`, label: "Cyan – red", min: -100, max: 100, default: 0, bipolar: true, group: k },
        { key: `${k}MagentaGreen`, label: "Magenta – green", min: -100, max: 100, default: 0, bipolar: true, group: k },
        { key: `${k}YellowBlue`, label: "Yellow – blue", min: -100, max: 100, default: 0, bipolar: true, group: k },
      ]),
      { key: "preserve", label: "Keep the brightness", min: 0, max: 1, default: 1, check: true },
    ],
    body: `
// How much a value belongs to the shadows, midtones and highlights (as GIMP weighs them).
vec3 toneWeights(float v) {
  const float a = 0.25, b = 0.333, s = 0.7;
  return vec3(
    clamp((v - b) / -a + 0.5, 0.0, 1.0) * s,
    clamp((v - b) / a + 0.5, 0.0, 1.0) * clamp((v + b - 1.0) / -a + 0.5, 0.0, 1.0) * s,
    clamp((v + b - 1.0) / a + 0.5, 0.0, 1.0) * s);
}
vec4 adjust(vec4 c) {
  mat3 m = mat3(
    vec3(u_shadowsCyanRed, u_shadowsMagentaGreen, u_shadowsYellowBlue),
    vec3(u_midtonesCyanRed, u_midtonesMagentaGreen, u_midtonesYellowBlue),
    vec3(u_highlightsCyanRed, u_highlightsMagentaGreen, u_highlightsYellowBlue)) / 100.0;
  vec3 o;
  for (int i = 0; i < 3; i++) {
    vec3 w = toneWeights(c.rgb[i]);
    o[i] = c.rgb[i] + w.x * m[0][i] + w.y * m[1][i] + w.z * m[2][i];
  }
  o = clamp(o, 0.0, 1.0);
  if (u_preserve > 0.5) {
    vec3 h = rgb2hsl(o);
    h.z = rgb2hsl(c.rgb).z;
    o = hsl2rgb(h);
  }
  return vec4(o, c.a);
}`,
  }),
  def({
    id: "channelMixer",
    name: "Channel mixer",
    icon: "git-merge",
    neutralAtDefaults: true,
    groupLabel: "Output channel",
    groups: [
      { key: "red", label: "Red" },
      { key: "green", label: "Green" },
      { key: "blue", label: "Blue" },
    ],
    params: [
      ...(["red", "green", "blue"] as const).flatMap((out): ParamSpec[] => [
        { key: `${out}Red`, label: "Red", min: -200, max: 200, default: out === "red" ? 100 : 0, unit: "%", bipolar: true, group: out },
        { key: `${out}Green`, label: "Green", min: -200, max: 200, default: out === "green" ? 100 : 0, unit: "%", bipolar: true, group: out },
        { key: `${out}Blue`, label: "Blue", min: -200, max: 200, default: out === "blue" ? 100 : 0, unit: "%", bipolar: true, group: out },
        { key: `${out}Constant`, label: "Constant", min: -200, max: 200, default: 0, unit: "%", bipolar: true, group: out },
      ]),
      { key: "monochrome", label: "Monochrome (from the red output)", min: 0, max: 1, default: 0, check: true },
    ],
    body: `
vec4 adjust(vec4 c) {
  vec3 v = c.rgb;
  vec3 o = vec3(
    dot(v, vec3(u_redRed, u_redGreen, u_redBlue)) + u_redConstant,
    dot(v, vec3(u_greenRed, u_greenGreen, u_greenBlue)) + u_greenConstant,
    dot(v, vec3(u_blueRed, u_blueGreen, u_blueBlue)) + u_blueConstant) / 100.0;
  if (u_monochrome > 0.5) o = vec3(o.r);
  return vec4(o, c.a);
}`,
  }),
  def({
    id: "photoFilter",
    name: "Photo filter",
    icon: "camera",
    cost: 3,
    params: [
      { key: "filter", label: "Filter", min: 0, max: PHOTO_FILTERS.length - 1, default: 0, options: PHOTO_FILTERS.map(([label], value) => ({ value, label })) },
      { key: "density", label: "Density", min: 0, max: 100, default: 25, unit: "%" },
      { key: "preserve", label: "Keep the brightness", min: 0, max: 1, default: 1, check: true },
    ],
    body: `
const vec3 FILTERS[${PHOTO_FILTERS.length}] = vec3[](${PHOTO_FILTERS.map(([, hex]) => {
      const n = parseInt(hex.slice(1), 16);
      return `vec3(${((n >> 16) & 255) / 255}, ${((n >> 8) & 255) / 255}, ${(n & 255) / 255})`;
    }).join(", ")});
vec4 adjust(vec4 c) {
  // Light through a coloured filter: each channel scaled by the filter's, by the density.
  vec3 f = FILTERS[int(u_filter + 0.5)];
  vec3 o = mix(c.rgb, c.rgb * f, u_density / 100.0);
  if (u_preserve > 0.5) {
    vec3 h = rgb2hsl(clamp(o, 0.0, 1.0));
    h.z = rgb2hsl(c.rgb).z;
    o = hsl2rgb(h);
  }
  return vec4(o, c.a);
}`,
  }),
  def({
    id: "selectiveColor",
    name: "Selective colour",
    icon: "pipette",
    neutralAtDefaults: true,
    cost: 4,
    groupLabel: "Colours",
    groups: SELECTIVE_RANGES.map(([key, label]) => ({ key, label })),
    params: [
      ...SELECTIVE_RANGES.flatMap(([k]): ParamSpec[] => [
        { key: `${k}Cyan`, label: "Cyan", min: -100, max: 100, default: 0, unit: "%", bipolar: true, group: k },
        { key: `${k}Magenta`, label: "Magenta", min: -100, max: 100, default: 0, unit: "%", bipolar: true, group: k },
        { key: `${k}Yellow`, label: "Yellow", min: -100, max: 100, default: 0, unit: "%", bipolar: true, group: k },
        { key: `${k}Black`, label: "Black", min: -100, max: 100, default: 0, unit: "%", bipolar: true, group: k },
      ]),
      {
        key: "relative",
        label: "Method",
        min: 0,
        max: 1,
        default: 1,
        options: [
          { value: 1, label: "Relative" },
          { value: 0, label: "Absolute" },
        ],
      },
    ],
    body: `
// One range's change to the channels: cyan, magenta and yellow take from red, green and blue, black
// from all three; relative changes by how much ink there is already.
vec3 inks(vec3 v, vec4 a) {
  a /= 100.0;
  vec3 d = ((-1.0 - a.xyz) * a.w - a.xyz) * (u_relative > 0.5 ? 1.0 - v : vec3(1.0));
  return clamp(d, -v, 1.0 - v);
}
vec4 adjust(vec4 c) {
  vec3 v = c.rgb;
  float hi = max(v.r, max(v.g, v.b)), lo = min(v.r, min(v.g, v.b));
  float mid = v.r + v.g + v.b - hi - lo;
  vec3 d = vec3(0.0);
  // The colours: the step from the largest channel to the middle one for red, green and blue,
  // from the middle one to the smallest for yellow, cyan and magenta.
  if (v.r == hi) d += (hi - mid) * inks(v, vec4(u_redsCyan, u_redsMagenta, u_redsYellow, u_redsBlack));
  if (v.g == hi) d += (hi - mid) * inks(v, vec4(u_greensCyan, u_greensMagenta, u_greensYellow, u_greensBlack));
  if (v.b == hi) d += (hi - mid) * inks(v, vec4(u_bluesCyan, u_bluesMagenta, u_bluesYellow, u_bluesBlack));
  if (v.b == lo) d += (mid - lo) * inks(v, vec4(u_yellowsCyan, u_yellowsMagenta, u_yellowsYellow, u_yellowsBlack));
  if (v.r == lo) d += (mid - lo) * inks(v, vec4(u_cyansCyan, u_cyansMagenta, u_cyansYellow, u_cyansBlack));
  if (v.g == lo) d += (mid - lo) * inks(v, vec4(u_magentasCyan, u_magentasMagenta, u_magentasYellow, u_magentasBlack));
  if (lo > 0.5) d += (lo - 0.5) * 2.0 * inks(v, vec4(u_whitesCyan, u_whitesMagenta, u_whitesYellow, u_whitesBlack));
  if (hi < 0.5) d += (0.5 - hi) * 2.0 * inks(v, vec4(u_blacksCyan, u_blacksMagenta, u_blacksYellow, u_blacksBlack));
  d += max(0.0, 1.0 - (abs(hi - 0.5) + abs(lo - 0.5))) * inks(v, vec4(u_neutralsCyan, u_neutralsMagenta, u_neutralsYellow, u_neutralsBlack));
  return vec4(v + d, c.a);
}`,
  }),
  def({
    id: "exposure",
    neutralAtDefaults: true,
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
    neutralAtDefaults: true,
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
    neutralAtDefaults: true,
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
  def({
    id: "shadowsHighlights",
    name: "Shadows / highlights",
    icon: "sun-moon",
    cost: 2,
    params: [
      { key: "shadows", label: "Shadows", min: 0, max: 100, default: 35, unit: "%" },
      { key: "highlights", label: "Highlights", min: 0, max: 100, default: 0, unit: "%" },
      { key: "colour", label: "Colour", min: -100, max: 100, default: 20, bipolar: true },
    ],
    body: `
vec4 adjust(vec4 c) {
  // Brightens the dark tones and darkens the light ones, each by a curve that keeps black and white,
  // weighed so the middle is left alone; colours keep their hue and get some saturation back.
  float l = luma(c.rgb);
  float lift = pow(l, 1.0 / (1.0 + 1.5 * u_shadows / 100.0));
  float fall = 1.0 - pow(1.0 - l, 1.0 / (1.0 + 1.5 * u_highlights / 100.0));
  float n = mix(l, lift, 1.0 - smoothstep(0.0, 0.65, l));
  n = mix(n, fall, smoothstep(0.35, 1.0, l));
  if (l < 1e-4) return vec4(vec3(n), c.a);
  vec3 v = c.rgb * (n / l);
  v = mix(vec3(n), v, 1.0 + u_colour / 100.0 * min(1.0, abs(n - l) * 4.0));
  return vec4(v, c.a);
}`,
  }),
  def({
    id: "gradientMap",
    name: "Gradient map",
    icon: "rainbow",
    lut: true,
    params: [
      { key: "gradient", label: "Gradient", min: 0, max: GRADIENTS.length - 1, default: 0, options: GRADIENTS.map(([label], value) => ({ value, label })) },
      { key: "reverse", label: "Reverse", min: 0, max: 1, default: 0, check: true },
    ],
    lutFrom: (p, colours) => {
      const g = GRADIENTS[Math.round(p.gradient)]?.[1];
      let stops: [number, Rgb][] = g
        ? g.map(([at, h]) => [at, hex(h)])
        : [
            [0, colours.primary],
            [1, colours.secondary],
          ];
      if (p.reverse > 0.5) stops = stops.map(([at, c]) => [1 - at, c] as [number, Rgb]).reverse();
      return gradientLut(stops);
    },
    body: `vec4 adjust(vec4 c) { return vec4(lutRow(luma(c.rgb)), c.a); }`,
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
  if (d.lut) return !lut || (!d.lutFrom && isIdentityLut(lut));
  if (!d.neutralAtDefaults) return false;
  return d.params.every((s) => (p[s.key] ?? s.default) === s.default);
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
// The table's colour at a value, for maps from one value to a colour.
vec3 lutRow(float v) {
  float x = clamp(v, 0.0, 1.0) * 255.0;
  int i = min(int(x), 254);
  return mix(texelFetch(u_lut, ivec2(i, 0), 0).rgb, texelFetch(u_lut, ivec2(i + 1, 0), 0).rgb, x - float(i));
}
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
  // On its own unit from the start: making the texture binds it, and unit 0 holds the source tile.
  gl.activeTexture(gl.TEXTURE2);
  if (!lutTex) {
    lutTex = createTexture(gl, 256, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  }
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
  readonly cost: number;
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
    this.cost = d.cost ?? 1;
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
