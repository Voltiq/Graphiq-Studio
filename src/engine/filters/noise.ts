/*
 * Noise: adding grain, and taking it out (reduce noise, median, dust and scratches).
 */

import { blur, straight, type FilterDef, type Plan, type TilePass } from "../filter";

/** A repeatable random number per pixel (PCG hash), so every tile and every preview agree. */
export const RANDOM = `
uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
// 0–1 for pixel q, stream k and seed.
float rnd(ivec2 q, uint k, float seed) {
  return float(pcg(uint(q.x) ^ pcg(uint(q.y) ^ pcg(k + uint(seed) * 7919u)))) / 4294967296.0;
}`;

/**
 * Smooth noise (gradient noise, 0–1 round 0.5) and its sum over octaves (fractal noise), repeatable from a
 * stream `k` and seed: for clouds, fractal noise and displacing. Needs RANDOM.
 */
export const FBM = `
float gnoise(vec2 p, uint k, float seed) {
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  ivec2 q = ivec2(i);
  float r = 0.0;
  for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++) {
    float a = rnd(q + ivec2(x, y), k, seed) * 6.2831853;
    vec2 d = f - vec2(x, y);
    float v = dot(vec2(cos(a), sin(a)), d);
    r += v * (x == 0 ? 1.0 - u.x : u.x) * (y == 0 ? 1.0 - u.y : u.y);
  }
  return 0.5 + r * 0.9;
}
// Octaves of noise, each twice as fine and \`rough\` times as strong as the one before.
float fbm(vec2 p, uint k, float seed, float octaves, float rough) {
  float sum = 0.0, amp = 1.0, norm = 0.0;
  for (int o = 0; o < 10; o++) {
    if (float(o) >= octaves) break;
    sum += amp * gnoise(p, k + uint(o) * 7919u, seed);
    norm += amp;
    amp *= rough;
    p = p * 2.0 + vec2(13.7, 7.3);
  }
  return sum / norm;
}`;

/** Radii up to this read every pixel of the disc. */
const K = 5;
/** Wider discs read an even grid of this many samples either side of the centre. */
const WIDE = 3;

/**
 * One step of finding each channel's value at percentile `u_q` (0–1) among the pixels of a disc of
 * radius `u_r` samples, `u_s` pixels apart: from the level found so far (`prev`, or 0 at first), count
 * the pixels below each of seven levels `u_step` apart and move up past those that still hold too few.
 * Three steps (32, 4, 1 levels) settle all 8 bits, reading each pixel once a step and sorting nothing.
 */
const J = [1, 2, 3, 4, 5, 6, 7];
const PERCENTILE_STEP = `
uniform float u_q;
uniform float u_r;
uniform float u_s;
uniform float u_step;
uniform float u_first;
vec4 run() {
  vec4 lo = u_first > 0.5 ? vec4(0.0) : floor(prev(P) * 255.0 + 0.5);
  // Seven counts in named variables, not an array, which some GPUs keep in slow memory.
  ${J.map((j) => `vec4 c${j} = vec4(0.0); vec4 t${j} = lo + ${j}.0 * u_step - 0.5;`).join("\n  ")}
  float n = 0.0;
  int k = int(u_r);
  int s = int(u_s);
  float rr = u_r * u_r + u_r;
  for (int y = -k; y <= k; y++) for (int x = -k; x <= k; x++) {
    if (float(x * x + y * y) > rr) continue;
    vec4 v = floor(px(P + ivec2(x, y) * s) * 255.0 + 0.5);
    n += 1.0;
    ${J.map((j) => `c${j} += step(v, t${j});`).join(" ")}
  }
  vec4 w = vec4(floor(u_q * (n - 1.0) + 0.5) + 0.5);
  return (lo + u_step * (${J.map((j) => `step(c${j}, w)`).join(" + ")})) / 255.0;
}`;

/** How many pixels a disc of radius `r` samples (the test in PERCENTILE_STEP). */
function discTaps(r: number): number {
  let n = 0;
  const k = Math.floor(r);
  for (let y = -k; y <= k; y++) for (let x = -k; x <= k; x++) if (x * x + y * y <= r * r + r) n++;
  return n;
}

/**
 * Passes that make the value at percentile `q` (0–100; 50 is the median) of each channel over a disc of
 * radius `r`: every pixel up to a radius of 5, then an even grid of 7 × 7 (one tile of a full 11 × 11
 * grid took most of 100 ms, too long for a frame).
 */
function percentilePasses(r: number, q: number): { tile: TilePass[]; cost: number } {
  const s = r <= K ? 1 : Math.ceil(r / WIDE);
  const rr = r / s;
  const tile = [32, 4, 1].map(
    (st, i): TilePass => ({ key: "percentile", glsl: PERCENTILE_STEP, uniforms: { u_q: q / 100, u_r: rr, u_s: s, u_step: st, u_first: i === 0 ? 1 : 0 } }),
  );
  return { tile, cost: Math.max(4, Math.round(discTaps(rr) * 2.2)) };
}

export const NOISE_FILTERS: FilterDef[] = [
  {
    id: "addNoise",
    name: "Add noise",
    icon: "chart-scatter",
    params: [
      { key: "amount", label: "Amount", min: 0, max: 100, default: 12, unit: "%" },
      {
        key: "distribution",
        label: "Distribution",
        min: 0,
        max: 1,
        default: 1,
        options: [
          { value: 0, label: "Uniform" },
          { value: 1, label: "Gaussian" },
        ],
      },
      { key: "mono", label: "Monochrome", min: 0, max: 1, default: 0, check: true },
      { key: "seed", label: "Pattern", min: 1, max: 100, default: 1 },
    ],
    plan: (p) =>
      p.amount <= 0
        ? null
        : {
            tile: [
              {
                key: "addNoise",
                glsl: `${RANDOM}
vec4 run() {
  vec4 s = px(P);
  if (s.a <= 0.0) return s;
  vec3 c = s.rgb / s.a;
  float a = u_amount / 100.0;
  vec3 u = vec3(rnd(P, 0u, u_seed), rnd(P, 1u, u_seed), rnd(P, 2u, u_seed));
  vec3 n;
  if (u_distribution < 0.5) n = (u - 0.5) * a;
  else {
    // Box–Muller: two even numbers make one from a bell curve.
    vec3 v = vec3(rnd(P, 3u, u_seed), rnd(P, 4u, u_seed), rnd(P, 5u, u_seed));
    n = sqrt(-2.0 * log(max(u, 1e-7))) * cos(6.2831853 * v) * a * 0.3;
  }
  if (u_mono > 0.5) n = vec3(n.r);
  return vec4(clamp(c + n, 0.0, 1.0) * s.a, s.a);
}`,
              },
            ],
            reach: 0,
            cost: 2,
          },
  },
  {
    id: "reduceNoise",
    name: "Reduce noise",
    icon: "brush-cleaning",
    params: [
      { key: "strength", label: "Strength", min: 0, max: 100, default: 50, unit: "%" },
      { key: "detail", label: "Preserve details", min: 0, max: 100, default: 40, unit: "%" },
      { key: "colour", label: "Reduce colour noise", min: 0, max: 100, default: 45, unit: "%" },
    ],
    plan: (p) => {
      if (p.strength <= 0 && p.colour <= 0) return null;
      // Lightness: each pixel averaged with neighbours of a similar lightness (a bilateral filter), so
      // grain goes and edges stay; some of the original comes back to keep fine detail. Colour: taken
      // from a blur, since colour noise is blotchy and the eye forgives soft colour.
      const b = p.colour > 0 ? blur(1 + (p.colour / 100) * 5) : null;
      const at = b ? b.at : "px(P)";
      const glsl = `${straight}
vec4 run() {
  vec4 s = px(P);
  if (s.a <= 0.0) return s;
  vec3 c = s.rgb / s.a;
  float l = luma(c);
  float sr = max(1e-3, u_strength / 100.0 * 0.12);
  float sum = 0.0, ws = 0.0;
  for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) {
    float lq = luma(unpremul(px(P + ivec2(x, y)), c));
    float dl = lq - l;
    float w = exp(-float(x * x + y * y) / 8.0 - dl * dl / (2.0 * sr * sr));
    sum += w * lq;
    ws += w;
  }
  float nl = mix(sum / ws, l, u_detail / 100.0 * 0.6);
  vec3 bc = unpremul(${at}, c);
  vec3 chroma = mix(c - l, bc - luma(bc), u_colour / 100.0);
  return vec4(clamp(nl + chroma, 0.0, 1.0) * s.a, s.a);
}`;
      const tile: TilePass = { key: `reduceNoise-${b ? b.way : "none"}`, glsl };
      return b
        ? { low: b.low, tile: [...b.tile, tile], reach: b.reach, cost: b.cost + 10, pyramid: b.pyramid }
        : { tile: [tile], reach: 3, cost: 10 };
    },
  },
  {
    id: "median",
    name: "Median",
    icon: "funnel",
    params: [
      { key: "radius", label: "Radius", min: 1, max: 100, default: 2, unit: "px" },
      { key: "percentile", label: "Percentile", min: 0, max: 100, default: 50, unit: "%" },
    ],
    plan: (p): Plan => {
      const m = percentilePasses(Math.round(p.radius), p.percentile);
      return { tile: m.tile, reach: p.radius, cost: m.cost };
    },
  },
  {
    id: "dustScratches",
    name: "Dust and scratches",
    icon: "scan-line",
    params: [
      { key: "radius", label: "Radius", min: 1, max: 50, default: 2, unit: "px" },
      { key: "threshold", label: "Threshold", min: 0, max: 255, default: 10, unit: "levels" },
    ],
    plan: (p): Plan => {
      // Pixels that differ from their neighbourhood's median by more than the threshold (specks,
      // scratches) take the median; the rest stay as they are.
      const m = percentilePasses(Math.round(p.radius), 50);
      const tile: TilePass[] = [
        ...m.tile,
        {
          key: "dust",
          glsl: `
vec4 run() {
  vec4 s = px(P);
  vec4 md = prev(P);
  vec4 d = abs(s - md);
  return max(max(d.r, d.g), max(d.b, d.a)) * 255.0 > u_threshold ? md : s;
}`,
        },
      ];
      return { tile, reach: p.radius, cost: m.cost + 1 };
    },
  },
];
