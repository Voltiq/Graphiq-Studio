/*
 * Blurs: even (Gaussian, box), along a line or round a point (motion, radial), keeping edges
 * (surface), through a lens (lens, tilt-shift).
 */

import { DISC, PYR_TAP, blur, blurOnly, highlights, line, straight, type FilterDef } from "../filter";

export const BLUR_FILTERS: FilterDef[] = [
  {
    id: "gaussianBlur",
    name: "Gaussian blur",
    icon: "droplet",
    params: [{ key: "radius", label: "Radius", min: 0, max: 250, step: 0.1, default: 4, unit: "px" }],
    plan: (p) => (p.radius < 0.2 ? null : blurOnly(blur(p.radius))),
  },
  {
    id: "boxBlur",
    name: "Box blur",
    icon: "square-dashed",
    params: [{ key: "radius", label: "Radius", min: 0, max: 250, step: 1, default: 5, unit: "px" }],
    plan: (p) => (p.radius < 0.5 ? null : blurOnly(blur(p.radius, true))),
  },
  {
    id: "motionBlur",
    name: "Motion blur",
    icon: "wind",
    params: [
      { key: "angle", label: "Angle", min: -180, max: 180, default: 0, unit: "°", bipolar: true },
      { key: "distance", label: "Distance", min: 0, max: 500, default: 20, unit: "px" },
    ],
    plan: (p) => {
      const length = p.distance;
      if (length < 1) return null;
      // A line `length` long, made in two passes: `a` taps a fraction of a pixel apart, then `b` taps the
      // first pass's length apart. Together they are an even line `a × b` taps long for `a + b` reads.
      const a = Math.ceil(Math.sqrt(length));
      const b = Math.ceil(length / a);
      const step = length / (a * b);
      const rad = (p.angle * Math.PI) / 180;
      const dir = [Math.cos(rad), -Math.sin(rad)];
      const margin: [number, number] = [Math.ceil((Math.abs(dir[0]) * length) / 2) + 2, Math.ceil((Math.abs(dir[1]) * length) / 2) + 2];
      return {
        tile: [
          { key: "motion1", glsl: line("pxl"), uniforms: { u_dir: dir, u_n: a, u_step: step }, margin },
          { key: "motion2", glsl: line("prevl"), uniforms: { u_dir: dir, u_n: b, u_step: a * step } },
        ],
        reach: length / 2 + 2,
        cost: Math.max(2, Math.round(((a + b) * 4 * 1.5) / 8)),
      };
    },
  },
  {
    id: "radialBlur",
    name: "Radial blur",
    icon: "loader-pinwheel",
    point: { x: "centerX", y: "centerY" },
    params: [
      {
        key: "kind",
        label: "Kind",
        min: 0,
        max: 1,
        default: 0,
        options: [
          { value: 0, label: "Spin" },
          { value: 1, label: "Zoom" },
        ],
      },
      { key: "amount", label: "Amount", min: 0, max: 100, default: 10 },
      { key: "centerX", label: "Centre across", min: 0, max: 100, step: 0.1, default: 50, unit: "%" },
      { key: "centerY", label: "Centre down", min: 0, max: 100, step: 0.1, default: 50, unit: "%" },
    ],
    plan: (p, ctx) => {
      if (p.amount <= 0) return null;
      const n = 64;
      return {
        tile: [
          {
            key: "radial",
            uniforms: { u_c: [(p.centerX / 100) * ctx.width, (p.centerY / 100) * ctx.height], u_n: n },
            // Samples along the arc (spin) or the line to the centre (zoom), each averaged over the gap to
            // the next, so long sweeps stay smooth without hundreds of samples.
            glsl: `
uniform vec2 u_c;
uniform float u_n;
vec4 run() {
  vec2 d = img - u_c;
  float r = length(d);
  int n = int(u_n);
  vec4 sum = vec4(0.0);
  if (u_kind < 0.5) {
    float sweep = radians(u_amount * 0.6);
    float gap = r * sweep / u_n;
    for (int i = 0; i < n; i++) {
      float a = ((float(i) + 0.5) / u_n - 0.5) * sweep;
      float cs = cos(a), sn = sin(a);
      sum += lod(u_c + vec2(d.x * cs - d.y * sn, d.x * sn + d.y * cs), gap);
    }
  } else {
    float k = u_amount / 100.0 * 0.6;
    float gap = r * k / u_n;
    for (int i = 0; i < n; i++) sum += lod(u_c + d * (1.0 - (float(i) + 0.5) / u_n * k), gap);
  }
  return sum / u_n;
}`,
          },
        ],
        reach: Infinity,
        cost: 24,
        pyramid: true,
      };
    },
  },
  {
    id: "surfaceBlur",
    name: "Surface blur",
    icon: "waves",
    params: [
      { key: "radius", label: "Radius", min: 1, max: 100, default: 5, unit: "px" },
      { key: "threshold", label: "Threshold", min: 2, max: 255, default: 15, unit: "levels" },
    ],
    plan: (p) => {
      // Blurs only among pixels whose colour is close to the one being made (in two directions, one after
      // the other), so edges stay sharp while flat areas smooth out. Wide ones skip pixels evenly.
      const r = Math.round(p.radius);
      const stride = Math.max(1, Math.ceil(r / 24));
      const k = Math.ceil(r / stride);
      const surface = (read: string) => `${straight}
uniform vec2 u_axis;
uniform float u_k;
uniform float u_stride;
vec4 run() {
  vec3 c0 = unpremul(px(P), vec3(0.0));
  float span = u_threshold / 255.0 * 2.5;
  int k = int(u_k);
  vec4 sum = vec4(0.0);
  float ws = 0.0;
  for (int i = -k; i <= k; i++) {
    vec4 q = ${read};
    vec3 c = unpremul(q, c0);
    vec3 dc = abs(c - c0);
    float w = max(0.0, 1.0 - max(dc.r, max(dc.g, dc.b)) / span);
    sum += w * q;
    ws += w;
  }
  return ws > 0.0 ? sum / ws : px(P);
}`;
      const uniforms = { u_k: k, u_stride: stride };
      return {
        tile: [
          { key: "surfaceH", glsl: surface("px(P + ivec2(i * int(u_stride), 0))"), uniforms, margin: [0, k * stride] },
          { key: "surfaceV", glsl: surface("prev(P + ivec2(0, i * int(u_stride)))"), uniforms },
        ],
        reach: r,
        cost: Math.max(2, Math.round(((2 * k + 1) * 2.4) / 8)),
      };
    },
  },
  {
    id: "lensBlur",
    name: "Lens blur",
    icon: "aperture",
    params: [
      { key: "radius", label: "Radius", min: 0, max: 100, default: 10, unit: "px" },
      {
        key: "blades",
        label: "Iris",
        min: 0,
        max: 8,
        default: 6,
        options: [
          { value: 0, label: "Circle" },
          { value: 5, label: "Pentagon" },
          { value: 6, label: "Hexagon" },
          { value: 8, label: "Octagon" },
        ],
      },
      { key: "rotation", label: "Iris rotation", min: 0, max: 180, default: 0, unit: "°" },
      { key: "brightness", label: "Highlight brightness", min: 0, max: 100, default: 0, unit: "%" },
      { key: "threshold", label: "Highlight threshold", min: 0, max: 255, default: 230, unit: "levels" },
    ],
    plan: (p) => {
      if (p.radius < 0.5) return null;
      const n = Math.min(128, Math.max(24, Math.round(2.5 * p.radius * p.radius)));
      return {
        tile: [{ key: "lens", glsl: `${straight}${PYR_TAP}${DISC}\nvec4 run() { return disc(img, u_radius, u_blades, radians(u_rotation)); }`, uniforms: { u_n: n } }],
        source: highlights((p.brightness / 100) * 30, p.threshold / 255),
        reach: p.radius,
        cost: Math.max(2, Math.round(n / 3)),
      };
    },
  },
  {
    id: "tiltShift",
    name: "Tilt-shift",
    icon: "rows-3",
    point: { x: "centerX", y: "centerY" },
    params: [
      { key: "blur", label: "Blur", min: 0, max: 100, default: 20, unit: "px" },
      { key: "focus", label: "Sharp band", min: 0, max: 100, default: 20, unit: "%" },
      { key: "transition", label: "Transition", min: 1, max: 100, default: 25, unit: "%" },
      { key: "angle", label: "Angle", min: -90, max: 90, default: 0, unit: "°", bipolar: true },
      { key: "centerX", label: "Centre across", min: 0, max: 100, step: 0.1, default: 50, unit: "%" },
      { key: "centerY", label: "Centre down", min: 0, max: 100, step: 0.1, default: 50, unit: "%" },
      { key: "brightness", label: "Highlight brightness", min: 0, max: 100, default: 0, unit: "%" },
    ],
    plan: (p, ctx) => {
      if (p.blur < 0.5) return null;
      const rad = (p.angle * Math.PI) / 180;
      const n = 48;
      return {
        tile: [
          {
            key: "tilt",
            // The blur grows from nothing at the edge of the sharp band to its full size past the transition.
            glsl: `${straight}${PYR_TAP}${DISC}
uniform vec2 u_c;
uniform vec2 u_normal;
uniform float u_h;
vec4 run() {
  float dist = abs(dot(img - u_c, u_normal));
  float band = u_focus / 200.0 * u_h;
  float r = u_blur * smoothstep(band, band + u_transition / 100.0 * u_h, dist);
  if (r < 0.5) return px(P);
  return disc(img, r, 0.0, 0.0);
}`,
            uniforms: { u_c: [(p.centerX / 100) * ctx.width, (p.centerY / 100) * ctx.height], u_normal: [-Math.sin(-rad), Math.cos(-rad)], u_h: ctx.height, u_n: n },
          },
        ],
        source: highlights((p.brightness / 100) * 30, 0.9),
        reach: p.blur,
        cost: 8,
      };
    },
  },
];
