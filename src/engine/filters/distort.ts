/*
 * Distort: each pixel takes the colour from somewhere else (twirl, pinch / bulge, spherise, ripple, wave,
 * polar coordinates, displace). Where a part of the picture is squeezed, it's read from the mipmapped
 * copy, averaged over what lands in the pixel, so it doesn't sparkle.
 */

import type { ParamSpec } from "../adjust";
import type { FilterDef, Plan } from "../filter";
import { FBM, RANDOM } from "./noise";

/** What shows where a pixel's source falls off the canvas. */
const EDGES: ParamSpec = {
  key: "edges",
  label: "Past the edges",
  min: 0,
  max: 2,
  default: 0,
  options: [
    { value: 0, label: "Repeat the edge" },
    { value: 1, label: "Transparent" },
    { value: 2, label: "Wrap round" },
  ],
};

const CENTRE: ParamSpec[] = [
  { key: "centerX", label: "Centre across", min: 0, max: 100, step: 0.1, default: 50, unit: "%" },
  { key: "centerY", label: "Centre down", min: 0, max: 100, step: 0.1, default: 50, unit: "%" },
];

const RADIUS: ParamSpec = { key: "radius", label: "Radius", min: 1, max: 200, default: 60, unit: "%" };

/**
 * GLSL for a distortion: `vec2 from()` gives the image position the pixel's colour comes from, and run()
 * reads it there. `centre` (the point's values, or the middle of the canvas), `rel` (the pixel from the
 * centre) and, with a radius value, `radius` (in pixels: percent of half the shorter side) are set up first.
 */
const warp = (body: string, { point = true, radius = true } = {}) => `
vec2 centre;
float radius;
vec2 rel;
${body}
vec4 run() {
  centre = ${point ? "vec2(u_centerX, u_centerY) / 100.0 * u_canvas" : "u_canvas * 0.5"};
  radius = ${radius ? "max(1.0, u_radius / 100.0 * 0.5 * min(u_canvas.x, u_canvas.y))" : "0.5 * min(u_canvas.x, u_canvas.y)"};
  rel = img - centre;
  vec2 p = from();
  // How many image pixels land in this one: more than one or two, and they're averaged.
  float size = max(length(dFdx(p)), length(dFdy(p)));
  if (u_edges > 1.5) p = mod(p, u_canvas);
  else if (u_edges > 0.5 && (p.x < 0.0 || p.y < 0.0 || p.x > u_canvas.x || p.y > u_canvas.y)) return vec4(0.0);
  return size > 1.5 ? lod(p, size) : pxl(p);
}`;

/** Reading scattered places costs more than reading in order: a cost of 6 keeps a slider's frames even. */
const plan = (key: string, glsl: string, reach = Infinity, cost = 6): Plan => ({
  tile: [{ key, glsl }],
  reach,
  cost,
  pyramid: true,
});

export const DISTORT_FILTERS: FilterDef[] = [
  {
    id: "twirl",
    name: "Twirl",
    icon: "rotate-cw",
    point: { x: "centerX", y: "centerY" },
    params: [{ key: "angle", label: "Angle", min: -720, max: 720, default: 120, unit: "°" }, RADIUS, ...CENTRE, EDGES],
    plan: (p) =>
      p.angle === 0
        ? null
        : plan(
            "twirl",
            warp(`
vec2 from() {
  float t = length(rel) / radius;
  if (t >= 1.0) return img;
  // Most at the centre, easing to none at the radius.
  float a = -radians(u_angle) * (1.0 - t) * (1.0 - t);
  return centre + mat2(cos(a), sin(a), -sin(a), cos(a)) * rel;
}`),
          ),
  },
  {
    id: "pinch",
    name: "Pinch / bulge",
    icon: "circle-dashed",
    point: { x: "centerX", y: "centerY" },
    params: [{ key: "amount", label: "Amount", min: -100, max: 100, default: 50, unit: "%", bipolar: true }, RADIUS, ...CENTRE, EDGES],
    plan: (p) =>
      p.amount === 0
        ? null
        : plan(
            "pinch",
            warp(`
vec2 from() {
  float t = length(rel) / radius;
  if (t >= 1.0 || t <= 0.0) return img;
  // Bulging reads from nearer the centre (it grows), pinching from further out.
  float k = u_amount / 100.0;
  float e = k > 0.0 ? 1.0 + k * 1.5 : 1.0 / (1.0 - k * 1.5);
  return centre + rel / t * pow(t, e);
}`),
          ),
  },
  {
    id: "spherise",
    name: "Spherise",
    icon: "globe",
    point: { x: "centerX", y: "centerY" },
    params: [{ key: "amount", label: "Amount", min: -100, max: 100, default: 100, unit: "%", bipolar: true }, RADIUS, ...CENTRE, EDGES],
    plan: (p) =>
      p.amount === 0
        ? null
        : plan(
            "spherise",
            warp(`
vec2 from() {
  float t = length(rel) / radius;
  if (t >= 1.0 || t <= 0.0) return img;
  // As if wrapped round a ball seen head-on (or, below 0, the other way out).
  float s = u_amount > 0.0 ? asin(t) / 1.5707963 : sin(t * 1.5707963);
  return centre + rel / t * mix(t, s, abs(u_amount) / 100.0);
}`),
          ),
  },
  {
    id: "ripple",
    name: "Ripple",
    icon: "radio",
    point: { x: "centerX", y: "centerY" },
    params: [
      { key: "amplitude", label: "Height", min: 0, max: 100, default: 8, unit: "px" },
      { key: "wavelength", label: "Wavelength", min: 2, max: 500, default: 40, unit: "px" },
      { key: "phase", label: "Phase", min: 0, max: 360, default: 0, unit: "°" },
      ...CENTRE,
      EDGES,
    ],
    plan: (p) =>
      p.amplitude <= 0
        ? null
        : plan(
            "ripple",
            warp(`
vec2 from() {
  // Rings spreading from the centre, as on water.
  float d = length(rel);
  if (d <= 0.0) return img;
  return img + rel / d * u_amplitude * sin(6.2831853 * d / u_wavelength + radians(u_phase));
}`, { radius: false }),
            p.amplitude,
          ),
  },
  {
    id: "wave",
    name: "Wave",
    icon: "audio-waveform",
    params: [
      { key: "amplitude", label: "Height", min: 0, max: 200, default: 12, unit: "px" },
      { key: "wavelength", label: "Wavelength", min: 2, max: 1000, default: 120, unit: "px" },
      { key: "angle", label: "Direction", min: -180, max: 180, default: 0, unit: "°" },
      {
        key: "shape",
        label: "Shape",
        min: 0,
        max: 2,
        default: 0,
        options: [
          { value: 0, label: "Sine" },
          { value: 1, label: "Triangle" },
          { value: 2, label: "Square" },
        ],
      },
      EDGES,
    ],
    plan: (p) =>
      p.amplitude <= 0
        ? null
        : plan(
            "wave",
            warp(`
vec2 from() {
  // Waves travelling in the direction, each pixel moved across it.
  float a = radians(u_angle);
  vec2 dir = vec2(cos(a), -sin(a));
  float x = fract(dot(img, dir) / u_wavelength);
  float w;
  if (u_shape < 0.5) w = sin(6.2831853 * x);
  else if (u_shape < 1.5) w = 4.0 * abs(fract(x - 0.25) - 0.5) - 1.0;
  else w = smoothstep(0.0, 0.04, x) - 2.0 * smoothstep(0.48, 0.52, x) + smoothstep(0.96, 1.0, x);
  return img + vec2(-dir.y, dir.x) * u_amplitude * w;
}`, { point: false, radius: false }),
            p.amplitude,
          ),
  },
  {
    id: "polar",
    name: "Polar coordinates",
    icon: "orbit",
    params: [
      {
        key: "way",
        label: "Turn",
        min: 0,
        max: 1,
        default: 0,
        options: [
          { value: 0, label: "Straight to round" },
          { value: 1, label: "Round to straight" },
        ],
      },
      EDGES,
    ],
    plan: () =>
      plan(
        "polar",
        warp(`
vec2 from() {
  vec2 half_ = u_canvas * 0.5;
  if (u_way < 0.5) {
    // The top edge gathers at the centre, the bottom wraps round the rim, left to right going clockwise
    // from the top.
    vec2 n = rel / half_;
    float a = atan(n.x, -n.y);
    return vec2(fract(a / 6.2831853) * u_canvas.x, length(n) * u_canvas.y);
  }
  float a = img.x / u_canvas.x * 6.2831853;
  float r = img.y / u_canvas.y;
  return half_ + vec2(sin(a), -cos(a)) * r * half_;
}`, { point: false, radius: false }),
      ),
  },
  {
    id: "displace",
    name: "Displace",
    icon: "move-diagonal",
    params: [
      {
        key: "map",
        label: "Moved by",
        min: 0,
        max: 1,
        default: 0,
        options: [
          { value: 0, label: "Smooth noise" },
          { value: 1, label: "The picture's lightness (glass)" },
        ],
      },
      { key: "amount", label: "Amount", min: 0, max: 200, default: 20, unit: "px" },
      { key: "scale", label: "Scale", min: 2, max: 1000, default: 120, unit: "px" },
      { key: "seed", label: "Pattern", min: 1, max: 100, default: 1 },
      EDGES,
    ],
    plan: (p) =>
      p.amount <= 0
        ? null
        : plan(
            "displace",
            `${RANDOM}${FBM}${warp(`
vec2 from() {
  if (u_map < 0.5) {
    vec2 q = img / u_scale;
    return img + (vec2(fbm(q, 0u, u_seed, 4.0, 0.5), fbm(q, 1u, u_seed, 4.0, 0.5)) - 0.5) * 2.0 * u_amount;
  }
  // Light and dark as hills and hollows seen through glass: moved down the slope.
  float e = max(1.0, u_scale / 8.0);
  vec2 g = vec2(luma(lod(img + vec2(e, 0.0), u_scale / 4.0).rgb) - luma(lod(img - vec2(e, 0.0), u_scale / 4.0).rgb),
                luma(lod(img + vec2(0.0, e), u_scale / 4.0).rgb) - luma(lod(img - vec2(0.0, e), u_scale / 4.0).rgb));
  return img - g * u_amount * 4.0;
}`, { point: false, radius: false })}`,
            p.amount,
            p.map < 0.5 ? 14 : 8,
          ),
  },
];
