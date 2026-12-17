/*
 * Fill layers: a solid colour, a gradient or a pattern that covers the whole
 * canvas. Like adjustment layers they keep no pixels: the compositor draws a
 * fill layer's tile from its settings each time it needs one, so changing the
 * colour, the gradient or the pattern costs one redraw and no memory.
 */

import { getGpu, T } from "./context";
import type { Doc } from "./document";
import { bindTarget, createProgram, type Program } from "./gl";
import { GRADIENT_KINDS, MAX_STOPS, type GradientKind, type Rgba4 } from "./gradient";

export type Rgb = [number, number, number];

export const PATTERNS = ["checker", "stripes", "dots", "grid", "diamonds", "waves"] as const;
export type PatternKind = (typeof PATTERNS)[number];

export const PATTERN_NAMES: Record<PatternKind, string> = {
  checker: "Checkerboard",
  stripes: "Stripes",
  dots: "Dots",
  grid: "Grid",
  diamonds: "Diamonds",
  waves: "Waves",
};

export type FillSpec =
  | { kind: "solid"; color: Rgb }
  | {
      kind: "gradient";
      /** Colours worked out (0–255, alpha 0–1), in order along the gradient. */
      stops: { at: number; c: Rgba4 }[];
      shape: GradientKind;
      /** Degrees, 0 pointing right, counter-clockwise. */
      angle: number;
      /** Percent of the length that crosses the canvas. */
      scale: number;
      reverse: boolean;
    }
  | {
      kind: "pattern";
      pattern: PatternKind;
      /** The colour drawn (`fg`) on the one behind (`bg`). */
      fg: Rgb;
      bg: Rgb;
      /** The size of one repeat, in pixels. */
      size: number;
      /** Degrees. */
      angle: number;
    };

export const FILL_KINDS = ["solid", "gradient", "pattern"] as const;
export type FillKind = FillSpec["kind"];

const VS = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
uniform vec2 u_origin;
uniform vec2 u_canvas;
uniform int u_kind;
uniform vec3 u_color;
uniform vec3 u_color2;
uniform vec4 u_c[${MAX_STOPS}];
uniform float u_p[${MAX_STOPS}];
uniform int u_n;
uniform vec2 u_a;
uniform vec2 u_b;
uniform int u_shape;
uniform bool u_reverse;
uniform int u_pattern;
uniform float u_size;
uniform float u_angle;
out vec4 o;

vec4 stopsAt(float t) {
  vec4 prev = vec4(u_c[0].rgb * u_c[0].a, u_c[0].a);
  if (t <= u_p[0]) return prev;
  for (int i = 1; i < ${MAX_STOPS}; i++) {
    if (i >= u_n) break;
    vec4 next = vec4(u_c[i].rgb * u_c[i].a, u_c[i].a);
    if (t <= u_p[i]) return mix(prev, next, (t - u_p[i - 1]) / max(u_p[i] - u_p[i - 1], 1e-6));
    prev = next;
  }
  return prev;
}

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

// How much of the foreground covers this pixel, smoothed over about a pixel.
float pattern(vec2 img) {
  float s = max(u_size, 2.0);
  float c = cos(u_angle), sn = sin(u_angle);
  vec2 q = mat2(c, -sn, sn, c) * img / s;
  float aa = 1.0 / s;
  if (u_pattern == 0) {
    vec2 f = fract(q) - 0.5;
    float e = min(abs(f.x), abs(f.y));
    float inside = sign(f.x) * sign(f.y) * 0.5 + 0.5;
    return mix(0.5, inside, smoothstep(0.0, aa, e));
  }
  if (u_pattern == 1) {
    float d = abs(fract(q.x) - 0.5);
    return smoothstep(0.25 + aa, 0.25 - aa, d);
  }
  if (u_pattern == 2) {
    float d = length(fract(q) - 0.5);
    return smoothstep(0.3 + aa, 0.3 - aa, d);
  }
  if (u_pattern == 3) {
    vec2 f = abs(fract(q) - 0.5);
    float d = 0.5 - max(f.x, f.y);
    return smoothstep(0.06 + aa, 0.06 - aa, d);
  }
  if (u_pattern == 4) {
    vec2 f = abs(fract(q) - 0.5);
    return smoothstep(0.25 + aa, 0.25 - aa, f.x + f.y - 0.25);
  }
  float w = sin(q.x * 6.2831853) * 0.15;
  float d = abs(fract(q.y + w) - 0.5);
  return smoothstep(0.25 + aa, 0.25 - aa, d);
}

void main() {
  vec2 img = u_origin + gl_FragCoord.xy;
  if (img.x > u_canvas.x || img.y > u_canvas.y) { o = vec4(0.0); return; }
  if (u_kind == 0) { o = vec4(u_color, 1.0); return; }
  if (u_kind == 2) { o = vec4(mix(u_color2, u_color, pattern(img)), 1.0); return; }
  vec2 d = u_b - u_a;
  float len = max(length(d), 1e-3);
  vec2 u = d / len;
  vec2 r = img - u_a;
  float along = dot(r, u) / len;
  float across = (u.x * r.y - u.y * r.x) / len;
  float t;
  if (u_shape == 0) t = along;
  else if (u_shape == 1) t = length(r) / len;
  else if (u_shape == 2) t = fract(atan(across, along) / 6.2831853 + 1.0);
  else if (u_shape == 3) t = abs(along);
  else if (u_shape == 4) t = abs(along) + abs(across);
  else t = abs(atan(across, along)) / 3.14159265;
  t = clamp(t, 0.0, 1.0);
  if (u_reverse) t = 1.0 - t;
  vec4 g = stopsAt(t);
  // A touch of noise breaks up banding in long, gentle gradients.
  g.rgb += (hash(img) - 0.5) / 255.0 * g.a;
  o = g;
}`;

let prog: Program | null = null;

/** Where a gradient fill's line runs: through the canvas's middle at its angle, as long as the canvas is across it. */
export function gradientLine(doc: { width: number; height: number }, angle: number, scale: number, shape: GradientKind): { a: [number, number]; b: [number, number] } {
  const rad = (angle * Math.PI) / 180;
  // Image y points down: counter-clockwise on screen is negative y.
  const u: [number, number] = [Math.cos(rad), -Math.sin(rad)];
  const across = (Math.abs(doc.width * u[0]) + Math.abs(doc.height * u[1])) * (scale / 100);
  const c: [number, number] = [doc.width / 2, doc.height / 2];
  if (shape === "linear") {
    return { a: [c[0] - (u[0] * across) / 2, c[1] - (u[1] * across) / 2], b: [c[0] + (u[0] * across) / 2, c[1] + (u[1] * across) / 2] };
  }
  return { a: c, b: [c[0] + (u[0] * across) / 2, c[1] + (u[1] * across) / 2] };
}

/** Tile `idx` of a fill layer into `target` (premultiplied). Leaves its own program in use. */
export function renderFill(doc: Doc, spec: FillSpec, idx: number, target: WebGLTexture) {
  const g = getGpu();
  const { gl } = g;
  prog ??= createProgram(gl, VS, FS);
  const u = prog.u;
  const r = doc.tileRect(idx);
  gl.useProgram(prog.program);
  gl.bindVertexArray(g.quad);
  gl.disable(gl.BLEND);
  bindTarget(gl, target, T, T);
  gl.uniform2f(u.u_origin, r.x, r.y);
  gl.uniform2f(u.u_canvas, doc.width, doc.height);
  const rgb = (c: Rgb): [number, number, number] => [c[0] / 255, c[1] / 255, c[2] / 255];
  if (spec.kind === "solid") {
    gl.uniform1i(u.u_kind, 0);
    gl.uniform3f(u.u_color, ...rgb(spec.color));
  } else if (spec.kind === "pattern") {
    gl.uniform1i(u.u_kind, 2);
    gl.uniform3f(u.u_color, ...rgb(spec.fg));
    gl.uniform3f(u.u_color2, ...rgb(spec.bg));
    gl.uniform1i(u.u_pattern, PATTERNS.indexOf(spec.pattern));
    gl.uniform1f(u.u_size, spec.size);
    gl.uniform1f(u.u_angle, (spec.angle * Math.PI) / 180);
  } else {
    gl.uniform1i(u.u_kind, 1);
    const n = Math.min(spec.stops.length, MAX_STOPS);
    const cs = new Float32Array(MAX_STOPS * 4);
    const ps = new Float32Array(MAX_STOPS);
    for (let i = 0; i < MAX_STOPS; i++) {
      const s = spec.stops[Math.min(i, n - 1)];
      cs.set([s.c[0] / 255, s.c[1] / 255, s.c[2] / 255, s.c[3]], i * 4);
      ps[i] = s.at;
    }
    gl.uniform4fv(u.u_c, cs);
    gl.uniform1fv(u.u_p, ps);
    gl.uniform1i(u.u_n, n);
    const line = gradientLine(doc, spec.angle, spec.scale, spec.shape);
    gl.uniform2f(u.u_a, ...line.a);
    gl.uniform2f(u.u_b, ...line.b);
    gl.uniform1i(u.u_shape, GRADIENT_KINDS.indexOf(spec.shape));
    gl.uniform1i(u.u_reverse, spec.reverse ? 1 : 0);
  }
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}
