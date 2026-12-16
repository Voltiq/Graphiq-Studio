/*
 * Stylise: relief and edges (emboss, find edges, outline), paint and pattern looks (oil paint, pixelate,
 * crystallise, halftone) and glow.
 */

import { afterBlur, blur, straight, type FilterDef, type Plan } from "../filter";
import { RANDOM } from "./noise";

const rgb = (c: [number, number, number]) => c.map((v) => v / 255);

/** Samples either side of the centre a neighbourhood reads at most; wider ones read an even grid. */
const GRID = 5;
const grid = (r: number) => {
  const s = r <= GRID ? 1 : Math.ceil(r / GRID);
  return { u_k: Math.floor(r / s), u_s: s, u_r: r / s };
};

export const STYLISE_FILTERS: FilterDef[] = [
  {
    id: "emboss",
    name: "Emboss",
    icon: "mountain",
    params: [
      { key: "angle", label: "Light from", min: -180, max: 180, default: 135, unit: "°" },
      { key: "height", label: "Height", min: 1, max: 20, default: 3, unit: "px" },
      { key: "amount", label: "Amount", min: 1, max: 500, default: 100, unit: "%" },
      { key: "colour", label: "Keep colour", min: 0, max: 1, default: 0, check: true },
    ],
    plan: (p): Plan => ({
      tile: [
        {
          key: "emboss",
          glsl: `${straight}
vec4 run() {
  vec4 s = px(P);
  if (s.a <= 0.0) return s;
  vec3 c = s.rgb / s.a;
  float a = radians(u_angle);
  // Towards the light; image y runs down.
  vec2 d = vec2(cos(a), -sin(a)) * u_height * 0.5;
  float lit = luma(unpremul(pxl(img + d), c)) - luma(unpremul(pxl(img - d), c));
  float k = lit * u_amount / 100.0 * 2.0;
  vec3 o = u_colour > 0.5 ? c + k : vec3(0.5 + k);
  return vec4(clamp(o, 0.0, 1.0) * s.a, s.a);
}`,
        },
      ],
      reach: p.height,
      cost: 1,
    }),
  },
  {
    id: "findEdges",
    name: "Find edges",
    icon: "scan",
    params: [
      { key: "strength", label: "Strength", min: 1, max: 500, default: 100, unit: "%" },
      { key: "glow", label: "Light edges on black", min: 0, max: 1, default: 0, check: true },
    ],
    plan: (): Plan => ({
      tile: [
        {
          key: "edges",
          glsl: `${straight}
vec4 run() {
  vec4 s = px(P);
  if (s.a <= 0.0) return s;
  vec3 c = s.rgb / s.a;
  vec3 n[9];
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) n[(y + 1) * 3 + x + 1] = unpremul(px(P + ivec2(x, y)), c);
  // Sobel, per channel.
  vec3 gx = (n[2] + 2.0 * n[5] + n[8]) - (n[0] + 2.0 * n[3] + n[6]);
  vec3 gy = (n[6] + 2.0 * n[7] + n[8]) - (n[0] + 2.0 * n[1] + n[2]);
  vec3 e = clamp(sqrt(gx * gx + gy * gy) * 0.25 * u_strength / 100.0, 0.0, 1.0);
  vec3 o = u_glow > 0.5 ? e : 1.0 - e;
  return vec4(o * s.a, s.a);
}`,
        },
      ],
      reach: 1,
      cost: 1,
    }),
  },
  {
    id: "outline",
    name: "Outline",
    icon: "pen-line",
    params: [
      { key: "thickness", label: "Thickness", min: 1, max: 50, default: 4, unit: "px" },
      { key: "intensity", label: "Intensity", min: 0, max: 100, default: 100, unit: "%" },
      { key: "contrast", label: "Edges from", min: 1, max: 100, default: 15, unit: "%" },
    ],
    plan: (p, ctx): Plan => ({
      // Where the colours within the thickness spread widely (an edge, or the rim of a cut-out), a line in
      // the primary colour: drawn over the picture and round the outside of cut-outs too.
      tile: [
        {
          key: "outline",
          uniforms: { ...grid(p.thickness), u_ink: rgb(ctx.colours.primary) },
          glsl: `
uniform float u_k;
uniform float u_s;
uniform float u_r;
uniform vec3 u_ink;
vec4 run() {
  vec4 s = px(P);
  vec4 lo = s, hi = s;
  int k = int(u_k);
  int st = int(u_s);
  float rr = u_r * u_r + u_r;
  for (int y = -k; y <= k; y++) for (int x = -k; x <= k; x++) {
    if (float(x * x + y * y) > rr) continue;
    vec4 q = px(P + ivec2(x, y) * st);
    lo = min(lo, q);
    hi = max(hi, q);
  }
  vec4 d = hi - lo;
  float spread = max(max(d.r, d.g), max(d.b, d.a));
  float line = smoothstep(u_contrast / 100.0 * 0.5, u_contrast / 100.0, spread) * u_intensity / 100.0;
  return mix(s, vec4(u_ink, 1.0), line);
}`,
        },
      ],
      reach: p.thickness,
      cost: Math.max(1, Math.round(Math.min(p.thickness, GRID) ** 2)),
    }),
  },
  {
    id: "oilPaint",
    name: "Oil paint",
    icon: "paintbrush-vertical",
    params: [
      { key: "radius", label: "Brush size", min: 1, max: 20, default: 4, unit: "px" },
      { key: "sharpness", label: "Sharpness", min: 1, max: 100, default: 60, unit: "%" },
    ],
    plan: (p): Plan => ({
      // Kuwahara: the average of whichever quarter round the pixel is most even, weighed towards the
      // evenest (sharper strokes the higher the sharpness).
      tile: [
        {
          key: "kuwahara",
          uniforms: grid(p.radius),
          glsl: `
uniform float u_k;
uniform float u_s;
uniform float u_r;
vec4 run() {
  int k = int(u_k);
  int st = int(u_s);
  vec4 m[4];
  float v[4];
  for (int q = 0; q < 4; q++) {
    ivec2 dir = ivec2(q == 1 || q == 3 ? 1 : -1, q >= 2 ? 1 : -1);
    vec4 sum = vec4(0.0);
    float l = 0.0, l2 = 0.0, n = 0.0;
    for (int y = 0; y <= k; y++) for (int x = 0; x <= k; x++) {
      // Past a radius of 5, each sample stands for the square round it, averaged (so edges don't repeat).
      vec4 c = st > 1 ? lod(img + vec2(ivec2(x, y) * dir) * u_s, u_s) : px(P + ivec2(x, y) * dir);
      float lu = c.a > 0.0 ? luma(c.rgb / c.a) : 0.0;
      sum += c;
      l += lu;
      l2 += lu * lu;
      n += 1.0;
    }
    m[q] = sum / n;
    l /= n;
    v[q] = max(l2 / n - l * l, 0.0);
  }
  float power = 1.0 + u_sharpness / 100.0 * 7.0;
  vec4 acc = vec4(0.0);
  float ws = 0.0;
  for (int q = 0; q < 4; q++) {
    float w = 1.0 / pow(1e-4 + v[q] * 64.0, power);
    acc += m[q] * w;
    ws += w;
  }
  return acc / ws;
}`,
        },
      ],
      reach: p.radius,
      cost: Math.max(1, Math.round((Math.min(p.radius, GRID) + 1) ** 2 * 0.6)),
      pyramid: p.radius > GRID,
    }),
  },
  {
    id: "pixelate",
    name: "Pixelate",
    icon: "grid-3x3",
    params: [{ key: "size", label: "Cell size", min: 2, max: 200, default: 12, unit: "px" }],
    plan: (p): Plan => {
      const n = Math.round(p.size);
      return {
        // A texel per cell, the average of its part of the canvas from up to 4 × 4 samples of the mipmapped
        // picture (reading every pixel took most of a frame on each step of the slider); every pixel takes
        // its cell's.
        low: [
          {
            key: "cells",
            scale: n,
            uniforms: { u_n: n, u_k: Math.min(4, n) },
            glsl: `
uniform float u_n;
uniform float u_k;
vec4 run() {
  vec2 at = vec2(P) * u_n;
  vec2 size = min(at + u_n, u_canvas) - at;
  int k = int(u_k);
  vec2 step = size / u_k;
  float level = max(0.0, log2(max(step.x, step.y) / u_pyrSize.z));
  vec4 sum = vec4(0.0);
  for (int y = 0; y < k; y++) for (int x = 0; x < k; x++) sum += pyr(at + (vec2(x, y) + 0.5) * step, level);
  return sum / (u_k * u_k);
}`,
          },
        ],
        tile: [{ key: "cellRead", uniforms: { u_n: n }, glsl: `uniform float u_n;\nvec4 run() { return lowTexel(P / int(u_n)); }` }],
        reach: n,
        cost: 1,
        pyramid: true,
      };
    },
  },
  {
    id: "crystallise",
    name: "Crystallise",
    icon: "gem",
    params: [
      { key: "size", label: "Cell size", min: 3, max: 300, default: 24, unit: "px" },
      { key: "seed", label: "Pattern", min: 1, max: 100, default: 1 },
    ],
    plan: (p): Plan => ({
      // Cells round points scattered one to a square of the grid; each takes the colour round its point.
      tile: [
        {
          key: "crystal",
          glsl: `${RANDOM}
vec2 seedAt(ivec2 c) { return (vec2(c) + 0.1 + 0.8 * vec2(rnd(c, 0u, u_seed), rnd(c, 1u, u_seed))) * u_size; }
vec4 run() {
  ivec2 c = ivec2(floor(img / u_size));
  vec2 best = vec2(0.0);
  float bd = 1e20;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 s = seedAt(c + ivec2(x, y));
    vec2 d = s - img;
    float dd = dot(d, d);
    if (dd < bd) { bd = dd; best = s; }
  }
  return lod(clamp(best, vec2(0.5), u_canvas - 0.5), u_size * 0.35);
}`,
        },
      ],
      reach: p.size * 2,
      cost: 2,
      pyramid: true,
    }),
  },
  {
    id: "halftone",
    name: "Halftone",
    icon: "circle-dot",
    params: [
      { key: "size", label: "Dot size", min: 3, max: 100, default: 8, unit: "px" },
      {
        key: "mode",
        label: "Inks",
        min: 0,
        max: 1,
        default: 0,
        options: [
          { value: 0, label: "Colour" },
          { value: 1, label: "Black and white" },
        ],
      },
      { key: "angle", label: "Angle", min: 0, max: 90, default: 45, unit: "°" },
    ],
    plan: (): Plan => ({
      // Printers' dots: on a turned grid for each ink, each dot as large as the ink its cell needs.
      tile: [
        {
          key: "halftone",
          glsl: `${straight}
// How much of the pixel a dot of ink 'ch' covers (0 cyan, 1 magenta, 2 yellow, 3 black) on a grid at 'deg'.
float dot1(float deg, int ch) {
  float a = radians(deg);
  mat2 r = mat2(cos(a), sin(a), -sin(a), cos(a));
  vec2 g = (r * img) / u_size;
  vec2 cell = floor(g) + 0.5;
  vec2 centre = transpose(r) * (cell * u_size);
  vec3 c = unpremul(lod(clamp(centre, vec2(0.5), u_canvas - 0.5), u_size * 0.7), vec3(1.0));
  float ink;
  if (ch == 4) ink = 1.0 - luma(c);
  else {
    float k = 1.0 - max(c.r, max(c.g, c.b));
    if (ch == 3) ink = k;
    else ink = k < 1.0 ? (1.0 - c[ch] - k) / (1.0 - k) : 0.0;
  }
  // A dot covering 'ink' of its cell.
  // Round dots touch at about 79% ink; past that, the gaps between them close.
  float rad = sqrt(clamp(ink, 0.0, 1.0) / 3.14159265) * u_size;
  if (ink > 0.785) rad = mix(0.5, 0.7072, (ink - 0.785) / 0.215) * u_size;
  float d = length(g - cell) * u_size;
  return clamp(rad - d + 0.5, 0.0, 1.0);
}
vec4 run() {
  vec4 s = px(P);
  if (s.a <= 0.0) return s;
  vec3 o;
  if (u_mode > 0.5) o = vec3(1.0 - dot1(u_angle, 4));
  else {
    float k = dot1(u_angle, 3);
    o = (1.0 - vec3(dot1(u_angle - 30.0, 0), dot1(u_angle + 30.0, 1), dot1(u_angle - 45.0, 2))) * (1.0 - k);
  }
  return vec4(o * s.a, s.a);
}`,
        },
      ],
      reach: 0,
      cost: 2,
      pyramid: true,
    }),
  },
  {
    id: "glow",
    name: "Glow",
    icon: "sun",
    params: [
      { key: "radius", label: "Radius", min: 1, max: 250, default: 20, unit: "px" },
      { key: "amount", label: "Amount", min: 0, max: 200, default: 60, unit: "%" },
      { key: "threshold", label: "From brightness", min: 0, max: 255, default: 128, unit: "levels" },
    ],
    plan: (p) =>
      p.amount <= 0
        ? null
        : afterBlur(
            blur(p.radius),
            "glow",
            `${straight}
vec4 run() {
  vec4 s = px(P);
  vec4 b = BLURRED;
  vec3 bc = unpremul(b, vec3(0.0));
  // The light round bright parts, added the way light adds (screen).
  float t = u_threshold / 255.0;
  vec3 g = bc * smoothstep(t, min(1.0, t + 0.25), luma(bc)) * b.a * u_amount / 100.0;
  vec3 c = unpremul(s, vec3(0.0));
  float a = max(s.a, clamp(luma(g), 0.0, 1.0));
  vec3 o = 1.0 - (1.0 - c * s.a / max(a, 1e-4)) * (1.0 - clamp(g / max(a, 1e-4), 0.0, 1.0));
  return vec4(clamp(o, 0.0, 1.0) * a, a);
}`,
          ),
  },
];
