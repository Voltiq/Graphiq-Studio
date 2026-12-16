/*
 * Detail: sharpening, high pass, and shadows / highlights (which works out tones from the
 * neighbourhood).
 */

import { DISC, PX_TAP, afterBlur, blur, straight, type FilterDef } from "../filter";

export const DETAIL_FILTERS: FilterDef[] = [
  {
    id: "unsharpMask",
    name: "Unsharp mask",
    icon: "focus",
    params: [
      { key: "amount", label: "Amount", min: 1, max: 500, default: 100, unit: "%" },
      { key: "radius", label: "Radius", min: 0.1, max: 250, step: 0.1, default: 2, unit: "px" },
      { key: "threshold", label: "Threshold", min: 0, max: 255, default: 0, unit: "levels" },
    ],
    plan: (p) =>
      afterBlur(
        blur(p.radius),
        "usm",
        `${straight}
vec4 run() {
  vec4 s = px(P);
  if (s.a <= 0.0) return s;
  vec3 c = s.rgb / s.a;
  vec3 d = c - unpremul(BLURRED, c);
  // Differences under the threshold are left alone, so flat areas and grain stay as they are.
  vec3 k = u_threshold > 0.0 ? step(u_threshold / 255.0, abs(d)) : vec3(1.0);
  return vec4(clamp(c + d * k * u_amount / 100.0, 0.0, 1.0) * s.a, s.a);
}`,
      ),
  },
  {
    id: "smartSharpen",
    name: "Smart sharpen",
    icon: "sparkles",
    params: [
      { key: "amount", label: "Amount", min: 1, max: 500, default: 150, unit: "%" },
      { key: "radius", label: "Radius", min: 0.1, max: 64, step: 0.1, default: 1.5, unit: "px" },
      { key: "noise", label: "Reduce noise", min: 0, max: 100, default: 10, unit: "%" },
      {
        key: "remove",
        label: "Remove",
        min: 0,
        max: 1,
        default: 0,
        options: [
          { value: 0, label: "Gaussian blur" },
          { value: 1, label: "Lens blur" },
        ],
      },
      { key: "fadeShadows", label: "Fade in shadows", min: 0, max: 100, default: 0, unit: "%" },
      { key: "fadeHighlights", label: "Fade in highlights", min: 0, max: 100, default: 0, unit: "%" },
    ],
    plan: (p) => {
      // Sharpens the lightness only (no colour fringes), leaves differences at the level of noise alone,
      // and keeps each result near the range of its neighbours, so edges get no bright or dark halo.
      const body = `
vec4 run() {
  vec4 s = px(P);
  if (s.a <= 0.0) return s;
  vec3 c = s.rgb / s.a;
  float l = luma(c);
  float d = l - luma(unpremul(BLURRED, c));
  float t = u_noise / 100.0 * 0.05;
  float k = t > 0.0 ? smoothstep(t * 0.5, t * 1.5, abs(d)) : 1.0;
  k *= 1.0 - u_fadeShadows / 100.0 * (1.0 - smoothstep(0.0, 0.35, l));
  k *= 1.0 - u_fadeHighlights / 100.0 * smoothstep(0.65, 1.0, l);
  float lo = 1.0, hi = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    float v = luma(unpremul(px(P + ivec2(x, y)), c));
    lo = min(lo, v);
    hi = max(hi, v);
  }
  float span = hi - lo;
  float n = clamp(l + d * k * u_amount / 100.0, lo - span * 0.25, hi + span * 0.25);
  return vec4(clamp(c + (n - l), 0.0, 1.0) * s.a, s.a);
}`;
      if (p.remove > 0.5) {
        // A lens blur takes out an even disc rather than a bell, for a crisper result on lens softness.
        const n = Math.min(64, Math.max(12, Math.round(3 * p.radius * p.radius)));
        return {
          tile: [{ key: "smart-lens", glsl: straight + PX_TAP + DISC + body.split("BLURRED").join("disc(img, max(u_radius, 0.5), 0.0, 0.0)"), uniforms: { u_n: n } }],
          reach: p.radius + 1,
          cost: Math.max(2, Math.round(n / 3)),
        };
      }
      return afterBlur(blur(p.radius), "smart", straight + body, 2);
    },
  },
  {
    id: "highPass",
    name: "High pass",
    icon: "activity",
    params: [{ key: "radius", label: "Radius", min: 0.1, max: 250, step: 0.1, default: 10, unit: "px" }],
    plan: (p) =>
      afterBlur(
        blur(p.radius),
        "highPass",
        `${straight}
vec4 run() {
  vec4 s = px(P);
  if (s.a <= 0.0) return s;
  vec3 c = s.rgb / s.a;
  return vec4(clamp(c - unpremul(BLURRED, c) + 0.5, 0.0, 1.0) * s.a, s.a);
}`,
      ),
  },
  {
    id: "shadowsHighlights",
    name: "Shadows / highlights",
    icon: "sun-moon",
    params: [
      { key: "shadows", label: "Shadows", min: 0, max: 100, default: 35, unit: "%" },
      { key: "highlights", label: "Highlights", min: 0, max: 100, default: 0, unit: "%" },
      { key: "radius", label: "Radius", min: 0, max: 250, step: 1, default: 30, unit: "px" },
      { key: "colour", label: "Colour", min: -100, max: 100, default: 20, bipolar: true },
    ],
    plan: (p) => {
      if (p.shadows <= 0 && p.highlights <= 0) return null;
      // The tones are worked out from the neighbourhood (a blur `radius` wide) and the change applied to
      // each pixel, so detail keeps its contrast; with no radius, pixel by pixel.
      const glsl = `${straight}
vec4 run() {
  vec4 s = px(P);
  if (s.a <= 0.0) return s;
  vec3 c = s.rgb / s.a;
  float l = luma(c);
  float m = luma(unpremul(BLURRED, c));
  float lift = pow(m, 1.0 / (1.0 + 1.5 * u_shadows / 100.0));
  float fall = 1.0 - pow(1.0 - m, 1.0 / (1.0 + 1.5 * u_highlights / 100.0));
  float n = mix(m, lift, 1.0 - smoothstep(0.0, 0.65, m));
  n = mix(n, fall, smoothstep(0.35, 1.0, m));
  // Lifted shadows scale towards black and darkened highlights towards white, so black and white
  // stay put and a dark pixel by a bright edge isn't lifted into a halo.
  float t = n >= m ? l * min(8.0, n / max(m, 1e-4)) : 1.0 - (1.0 - l) * min(8.0, (1.0 - n) / max(1.0 - m, 1e-4));
  t = clamp(t, 0.0, 1.0);
  if (l < 1e-4) return vec4(vec3(t) * s.a, s.a);
  vec3 v = c * (t / l);
  v = mix(vec3(t), v, 1.0 + u_colour / 100.0 * min(1.0, abs(t - l) * 4.0));
  return vec4(clamp(v, 0.0, 1.0) * s.a, s.a);
}`;
      if (p.radius < 0.5) return { tile: [{ key: "sh-pixel", glsl: glsl.split("BLURRED").join("s") }], reach: 0, cost: 2 };
      return afterBlur(blur(p.radius / 2), "sh", glsl, 2);
    },
  },
];
