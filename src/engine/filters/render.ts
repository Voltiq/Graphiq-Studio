/*
 * Render: pictures made from nothing (clouds, fractal noise, lens flare), laid over or in place of the
 * layer, and the vignette.
 */

import type { ParamSpec } from "../adjust";
import type { FilterDef, Plan } from "../filter";
import { FBM, RANDOM } from "./noise";

const rgb = (c: [number, number, number]) => c.map((v) => v / 255);

/** How a rendered picture meets the layer. */
const BLEND: ParamSpec = {
  key: "blend",
  label: "Blend",
  min: 0,
  max: 4,
  default: 0,
  options: [
    { value: 0, label: "Replace" },
    { value: 1, label: "Multiply" },
    { value: 2, label: "Screen" },
    { value: 3, label: "Overlay" },
    { value: 4, label: "Difference" },
  ],
};

/** `vec4 put(vec3 n)`: the rendered colour `n` meeting the layer as BLEND says, at the strength u_opacity. */
const PUT = `
vec4 put(vec3 n) {
  vec4 s = px(P);
  float k = u_opacity / 100.0;
  if (u_blend < 0.5) return mix(s, vec4(n, 1.0), k);
  if (s.a <= 0.0) return s;
  vec3 c = s.rgb / s.a;
  vec3 o;
  if (u_blend < 1.5) o = c * n;
  else if (u_blend < 2.5) o = 1.0 - (1.0 - c) * (1.0 - n);
  else if (u_blend < 3.5) o = mix(2.0 * c * n, 1.0 - 2.0 * (1.0 - c) * (1.0 - n), step(0.5, c));
  else o = abs(c - n);
  return vec4(mix(c, o, k) * s.a, s.a);
}`;

const OPACITY: ParamSpec = { key: "opacity", label: "Opacity", min: 0, max: 100, default: 100, unit: "%" };
const SEED: ParamSpec = { key: "seed", label: "Pattern", min: 1, max: 100, default: 1 };

const CENTRE: ParamSpec[] = [
  { key: "centerX", label: "Centre across", min: 0, max: 100, step: 0.1, default: 50, unit: "%" },
  { key: "centerY", label: "Centre down", min: 0, max: 100, step: 0.1, default: 50, unit: "%" },
];

const plan = (key: string, glsl: string, cost: number, uniforms?: Record<string, number | number[]>): Plan => ({
  tile: [{ key, glsl, uniforms }],
  reach: Infinity,
  cost,
});

export const RENDER_FILTERS: FilterDef[] = [
  {
    id: "clouds",
    name: "Clouds",
    icon: "cloud",
    touchesEmpty: true,
    params: [
      { key: "scale", label: "Size", min: 10, max: 3000, default: 400, unit: "px" },
      { key: "rough", label: "Roughness", min: 0, max: 100, default: 50, unit: "%" },
      SEED,
      BLEND,
      OPACITY,
    ],
    // Soft noise from the primary colour to the secondary.
    plan: (p, ctx) =>
      p.opacity <= 0
        ? null
        : plan(
            "clouds",
            `${RANDOM}${FBM}${PUT}
uniform vec3 u_c1;
uniform vec3 u_c2;
vec4 run() {
  float v = fbm(img / u_scale, 0u, u_seed, 8.0, 0.3 + u_rough / 100.0 * 0.45);
  v = clamp((v - 0.5) * 1.8 + 0.5, 0.0, 1.0);
  return put(mix(u_c1, u_c2, v));
}`,
            8,
            { u_c1: rgb(ctx.colours.primary), u_c2: rgb(ctx.colours.secondary) },
          ),
  },
  {
    id: "fractalNoise",
    name: "Fractal noise",
    icon: "waves",
    touchesEmpty: true,
    params: [
      {
        key: "kind",
        label: "Kind",
        min: 0,
        max: 2,
        default: 0,
        options: [
          { value: 0, label: "Smooth" },
          { value: 1, label: "Turbulent" },
          { value: 2, label: "Ridged" },
        ],
      },
      { key: "scale", label: "Size", min: 2, max: 3000, default: 200, unit: "px" },
      { key: "octaves", label: "Detail", min: 1, max: 10, default: 6 },
      { key: "rough", label: "Roughness", min: 0, max: 100, default: 50, unit: "%" },
      { key: "contrast", label: "Contrast", min: -100, max: 100, default: 0, unit: "%", bipolar: true },
      SEED,
      BLEND,
      OPACITY,
    ],
    plan: (p) =>
      p.opacity <= 0
        ? null
        : plan(
            "fractal",
            `${RANDOM}${FBM}${PUT}
vec4 run() {
  vec2 q = img / u_scale;
  float rough = 0.25 + u_rough / 100.0 * 0.6;
  float v;
  if (u_kind < 0.5) v = fbm(q, 0u, u_seed, u_octaves, rough);
  else {
    // Folded noise: turbulence has creases at its dark lows, ridged noise sharp crests at its highs.
    float sum = 0.0, amp = 1.0, norm = 0.0;
    for (int o = 0; o < 10; o++) {
      if (float(o) >= u_octaves) break;
      float n = abs(gnoise(q, uint(o) * 7919u, u_seed) - 0.5) * 2.0;
      sum += amp * (u_kind < 1.5 ? n : (1.0 - n) * (1.0 - n));
      norm += amp;
      amp *= rough;
      q = q * 2.0 + vec2(13.7, 7.3);
    }
    v = sum / norm;
  }
  float k = u_contrast >= 0.0 ? 1.0 + u_contrast / 100.0 * 4.0 : 1.0 + u_contrast / 100.0;
  v = clamp((v - 0.5) * k * 1.6 + 0.5, 0.0, 1.0);
  return put(vec3(v));
}`,
            Math.max(2, Math.round(p.octaves * 1.5)),
          ),
  },
  {
    id: "vignette",
    name: "Vignette",
    icon: "aperture",
    point: { x: "centerX", y: "centerY" },
    params: [
      { key: "amount", label: "Amount", min: -100, max: 100, default: -50, unit: "%", bipolar: true },
      { key: "size", label: "Clear middle", min: 0, max: 100, default: 55, unit: "%" },
      { key: "feather", label: "Softness", min: 0, max: 100, default: 60, unit: "%" },
      { key: "roundness", label: "Roundness", min: 0, max: 100, default: 30, unit: "%" },
      ...CENTRE,
    ],
    plan: (p) =>
      p.amount === 0
        ? null
        : plan(
            "vignette",
            `
vec4 run() {
  vec4 s = px(P);
  if (s.a <= 0.0) return s;
  vec3 c = s.rgb / s.a;
  vec2 half_ = u_canvas * 0.5;
  vec2 rel = img - vec2(u_centerX, u_centerY) / 100.0 * u_canvas;
  // 0 follows the shape of the picture, 100 is a circle.
  vec2 q = mix(rel / half_, rel / min(half_.x, half_.y), u_roundness / 100.0);
  float d = length(q) / 1.41421356;
  float inner = u_size / 100.0;
  float v = smoothstep(inner, inner + 0.02 + u_feather / 100.0 * 0.9, d);
  // Darkened (or lightened) in linear light, as a lens does.
  vec3 lin = toLinear(c);
  float k = v * abs(u_amount) / 100.0;
  lin = u_amount < 0.0 ? lin * (1.0 - k) : 1.0 - (1.0 - lin) * (1.0 - k);
  return vec4(toSrgb(clamp(lin, 0.0, 1.0)) * s.a, s.a);
}`,
            1,
          ),
  },
  {
    id: "lensFlare",
    name: "Lens flare",
    icon: "sun-medium",
    touchesEmpty: true,
    point: { x: "centerX", y: "centerY" },
    params: [
      {
        key: "lens",
        label: "Lens",
        min: 0,
        max: 2,
        default: 0,
        options: [
          { value: 0, label: "Zoom" },
          { value: 1, label: "Prime" },
          { value: 2, label: "Anamorphic" },
        ],
      },
      { key: "brightness", label: "Brightness", min: 10, max: 300, default: 100, unit: "%" },
      { key: "centerX", label: "Light across", min: 0, max: 100, step: 0.1, default: 30, unit: "%" },
      { key: "centerY", label: "Light down", min: 0, max: 100, step: 0.1, default: 30, unit: "%" },
    ],
    plan: () =>
      plan(
        "flare",
        `
vec3 disc(vec2 p, vec2 at, float r, float soft) { return vec3(1.0 - smoothstep(r * (1.0 - soft), r, length(p - at))); }
vec4 run() {
  float D = length(u_canvas);
  vec2 src = vec2(u_centerX, u_centerY) / 100.0 * u_canvas;
  vec2 rel = img - src;
  float d = length(rel) / D;
  float b = u_brightness / 100.0;
  // The light itself, its glow and a star of rays.
  vec3 f = vec3(1.0, 0.96, 0.88) * (exp(-d * d / 0.00008) + 0.35 * exp(-d / 0.05));
  float a = atan(rel.y, rel.x);
  float rays = u_lens < 0.5 ? 6.0 : u_lens < 1.5 ? 8.0 : 0.0;
  if (rays > 0.0) f += vec3(1.0, 0.9, 0.8) * pow(abs(cos(a * rays * 0.5)), 80.0) * exp(-d / 0.12) * 0.5;
  else f += vec3(0.55, 0.7, 1.0) * exp(-abs(rel.y) / (0.004 * D)) * exp(-abs(rel.x) / (0.35 * D)) * 0.8;
  // A faint ring of colour round it.
  float ring = exp(-pow((d - 0.16) / 0.012, 2.0));
  f += ring * 0.12 * (0.5 + 0.5 * cos(6.2831853 * (d * 12.0 + vec3(0.0, 0.33, 0.67))));
  // Ghosts: reflections inside the lens, along the line from the light through the middle of the picture.
  vec2 axis = u_canvas * 0.5 - src;
  int n = u_lens < 0.5 ? 7 : u_lens < 1.5 ? 4 : 5;
  for (int i = 0; i < 7; i++) {
    if (i >= n) break;
    float fi = float(i);
    float t = 0.35 + fi * 0.32 + 0.1 * sin(fi * 2.3);
    float r = D * (0.012 + 0.03 * fract(fi * 0.618 + 0.2));
    vec3 tint = 0.5 + 0.5 * cos(6.2831853 * (fi * 0.27 + vec3(0.0, 0.33, 0.67)));
    f += tint * disc(img, src + axis * t, r, 0.35) * (0.12 + 0.1 * fract(fi * 0.37));
  }
  f *= b;
  vec4 s = px(P);
  vec3 c = s.a > 0.0 ? s.rgb / s.a : vec3(0.0);
  // Light adds (screen); on transparency, the flare itself shows.
  float al = max(s.a, clamp(max(f.r, max(f.g, f.b)), 0.0, 1.0));
  vec3 o = 1.0 - (1.0 - c * s.a / max(al, 1e-4)) * (1.0 - clamp(f / max(al, 1e-4), 0.0, 1.0));
  return vec4(clamp(o, 0.0, 1.0) * al, al);
}`,
        3,
      ),
  },
];
