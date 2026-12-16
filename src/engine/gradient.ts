/*
 * The gradient tool's picture: colour stops along a line dragged on the canvas, laid out in one of six
 * shapes, over the layer (or fading the layer, in transparency mode). It runs as a filter, so it previews
 * on the canvas while the line is dragged and becomes one undo step.
 */

import type { ParamSpec } from "./adjust";
import type { FilterDef, Plan } from "./filter";
import { RANDOM } from "./filters/noise";

export type GradientKind = "linear" | "radial" | "angle" | "reflected" | "diamond" | "conical";
export const GRADIENT_KINDS: GradientKind[] = ["linear", "radial", "angle", "reflected", "diamond", "conical"];

/** A stop's colour: the primary or secondary colour as it is when the gradient is drawn, or a fixed one. */
export type StopColor = "primary" | "secondary" | [number, number, number];

export interface GradientStop {
  /** 0–1 along the line. */
  at: number;
  color: StopColor;
  /** 0–1. */
  alpha: number;
}

export const MAX_STOPS = 8;

/** Straight RGB (0–255) and alpha (0–1). */
export type Rgba4 = [number, number, number, number];

export function stopRgb(s: GradientStop, primary: [number, number, number], secondary: [number, number, number]): [number, number, number] {
  return s.color === "primary" ? primary : s.color === "secondary" ? secondary : s.color;
}

/** The stops in order along the line, at most MAX_STOPS, with colours worked out. */
export function resolveStops(stops: GradientStop[], primary: [number, number, number], secondary: [number, number, number]): { at: number; c: Rgba4 }[] {
  const out = [...stops]
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_STOPS)
    .map((s) => ({ at: Math.min(1, Math.max(0, s.at)), c: [...stopRgb(s, primary, secondary), s.alpha] as Rgba4 }));
  if (!out.length) out.push({ at: 0, c: [...primary, 1] }, { at: 1, c: [...secondary, 1] });
  return out;
}

/**
 * The colour at `t` (0–1): between the stops either side, mixed premultiplied, so a stop fading to
 * transparent doesn't darken on the way. Matches the shader; used for the strip in the editor.
 */
export function colorAt(stops: { at: number; c: Rgba4 }[], t: number): Rgba4 {
  if (t <= stops[0].at) return stops[0].c;
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i].at) {
      const a = stops[i - 1];
      const b = stops[i];
      const k = b.at > a.at ? (t - a.at) / (b.at - a.at) : 1;
      const alpha = a.c[3] + (b.c[3] - a.c[3]) * k;
      const mix = (j: number) => (alpha > 0 ? (a.c[j] * a.c[3] * (1 - k) + b.c[j] * b.c[3] * k) / alpha : a.c[j] + (b.c[j] - a.c[j]) * k);
      return [mix(0), mix(1), mix(2), alpha];
    }
  }
  return stops[stops.length - 1].c;
}

/** Ready-made gradients for the editor. */
export const GRADIENT_PRESETS: { label: string; stops: GradientStop[] }[] = [
  { label: "Primary to secondary", stops: [{ at: 0, color: "primary", alpha: 1 }, { at: 1, color: "secondary", alpha: 1 }] },
  { label: "Primary to transparent", stops: [{ at: 0, color: "primary", alpha: 1 }, { at: 1, color: "primary", alpha: 0 }] },
  { label: "Black to white", stops: [{ at: 0, color: [0, 0, 0], alpha: 1 }, { at: 1, color: [255, 255, 255], alpha: 1 }] },
  {
    label: "Spectrum",
    stops: [
      { at: 0, color: [255, 0, 0], alpha: 1 },
      { at: 0.17, color: [255, 255, 0], alpha: 1 },
      { at: 0.33, color: [0, 255, 0], alpha: 1 },
      { at: 0.5, color: [0, 255, 255], alpha: 1 },
      { at: 0.67, color: [0, 0, 255], alpha: 1 },
      { at: 0.83, color: [255, 0, 255], alpha: 1 },
      { at: 1, color: [255, 0, 0], alpha: 1 },
    ],
  },
  {
    label: "Sunset",
    stops: [
      { at: 0, color: [41, 22, 84], alpha: 1 },
      { at: 0.45, color: [214, 61, 96], alpha: 1 },
      { at: 0.75, color: [247, 146, 76], alpha: 1 },
      { at: 1, color: [255, 222, 140], alpha: 1 },
    ],
  },
];

const PARAMS: ParamSpec[] = ["x0", "y0", "x1", "y1"].map((key) => ({ key, label: key, min: -1e9, max: 1e9, default: 0 }));
PARAMS.push(
  { key: "kind", label: "Kind", min: 0, max: 5, default: 0 },
  { key: "transparency", label: "Transparency mode", min: 0, max: 1, default: 0 },
  { key: "opacity", label: "Opacity", min: 0, max: 100, default: 100 },
  { key: "reverse", label: "Reverse", min: 0, max: 1, default: 0 },
);

const C = Array.from({ length: MAX_STOPS }, (_, i) => i);

const GLSL = `${RANDOM}
${C.map((i) => `uniform vec4 u_c${i};`).join("\n")}
uniform vec4 u_pa;
uniform vec4 u_pb;
uniform float u_n;
// The gradient at t, premultiplied.
vec4 stopsAt(float t) {
  vec4 c[${MAX_STOPS}] = vec4[${MAX_STOPS}](${C.map((i) => `u_c${i}`).join(", ")});
  float p[${MAX_STOPS}] = float[${MAX_STOPS}](u_pa.x, u_pa.y, u_pa.z, u_pa.w, u_pb.x, u_pb.y, u_pb.z, u_pb.w);
  int n = int(u_n);
  vec4 prev = vec4(c[0].rgb * c[0].a, c[0].a);
  if (t <= p[0]) return prev;
  for (int i = 1; i < ${MAX_STOPS}; i++) {
    if (i >= n) break;
    vec4 next = vec4(c[i].rgb * c[i].a, c[i].a);
    if (t <= p[i]) return mix(prev, next, (t - p[i - 1]) / max(p[i] - p[i - 1], 1e-6));
    prev = next;
  }
  return prev;
}
vec4 run() {
  vec2 a = vec2(u_x0, u_y0);
  vec2 d = vec2(u_x1, u_y1) - a;
  float len = max(length(d), 1e-3);
  vec2 u = d / len;
  vec2 r = img - a;
  float along = dot(r, u) / len;
  float across = (u.x * r.y - u.y * r.x) / len;
  float t;
  int k = int(u_kind + 0.5);
  if (k == 0) t = along;
  else if (k == 1) t = length(r) / len;
  else if (k == 2) t = fract(atan(across, along) / 6.2831853 + 1.0);
  else if (k == 3) t = abs(along);
  else if (k == 4) t = abs(along) + abs(across);
  else t = abs(atan(across, along)) / 3.14159265;
  t = clamp(t, 0.0, 1.0);
  if (u_reverse > 0.5) t = 1.0 - t;
  vec4 s = px(P);
  float o = u_opacity / 100.0;
  if (u_transparency > 0.5) return s * (1.0 - t * o);
  vec4 g = stopsAt(t);
  // A touch of noise below a level breaks up banding in long, gentle gradients.
  g.rgb += (rnd(P, 9u, 1.0) - 0.5) / 255.0 * g.a;
  g *= o;
  return g + s * (1.0 - g.a);
}`;

/** The gradient with these stops (colours worked out) as a filter: its values are the line and the options. */
export function gradientDef(stops: { at: number; c: Rgba4 }[]): FilterDef {
  const uniforms: Record<string, number[] | number> = { u_n: stops.length };
  for (const i of C) {
    const s = stops[Math.min(i, stops.length - 1)];
    uniforms[`u_c${i}`] = [s.c[0] / 255, s.c[1] / 255, s.c[2] / 255, s.c[3]];
  }
  const at = C.map((i) => stops[Math.min(i, stops.length - 1)].at);
  uniforms.u_pa = at.slice(0, 4);
  uniforms.u_pb = at.slice(4, 8);
  return {
    id: "gradient",
    name: "Gradient",
    icon: "blend",
    touchesEmpty: true,
    params: PARAMS,
    plan: (p): Plan | null => (p.opacity <= 0 ? null : { tile: [{ key: "gradient", glsl: GLSL, uniforms }], reach: Infinity, cost: 2 }),
  };
}
