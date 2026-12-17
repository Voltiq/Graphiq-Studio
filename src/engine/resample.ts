/*
 * Resampling on the GPU: resizing a grid of tiles, or putting it through any
 * affine transform, with a choice of filter (nearest, bilinear, bicubic,
 * Lanczos).
 *
 * A resize runs in two passes, across then down, each reading a strip
 * gathered from the tiles it needs. When shrinking, the filter widens to
 * cover every source pixel (so nothing aliases). Below a quarter, the image
 * is halved first, as often as needed, so a pass never reads more than a few
 * tiles. Between passes the pixels are kept in half floats, so Lanczos and
 * bicubic keep their sharpening lobes until the end.
 *
 * Any other transform first shrinks the source along its own axes as much
 * as the transform will shrink it (the same resize). Then each output tile
 * reads the area its pixels come from, with the filter at its own size.
 *
 * Pixels are premultiplied throughout, so colours don't bleed from
 * transparent pixels.
 */

import { getGpu, T, takeTileTexture } from "./context";
import { bindTarget, createProgram, deleteTexture, type GL, type Program } from "./gl";
import { Tile } from "./tile";
import { invertAffine, type Affine } from "./xform";

export type Resample = "auto" | "nearest" | "bilinear" | "bicubic" | "lanczos";

export const RESAMPLE_NAMES: Record<Resample, string> = {
  auto: "Best quality",
  bicubic: "Bicubic",
  lanczos: "Lanczos",
  bilinear: "Bilinear",
  nearest: "Nearest neighbour",
};

/** The filter "Best quality" means: Lanczos when shrinking (sharpest without aliasing), bicubic when enlarging (no ringing). */
export function resolve(method: Resample, scale: number): Exclude<Resample, "auto"> {
  if (method !== "auto") return method;
  return scale < 1 ? "lanczos" : "bicubic";
}

const KIND: Record<Exclude<Resample, "auto">, number> = { nearest: 0, bilinear: 1, bicubic: 2, lanczos: 3 };
const RADIUS: Record<Exclude<Resample, "auto">, number> = { nearest: 0.5, bilinear: 1, bicubic: 2, lanczos: 3 };

/** The filters' weights, as the shaders work them out (for tests). */
export function kernel(kind: Exclude<Resample, "auto">, x: number): number {
  const a = Math.abs(x);
  switch (kind) {
    case "nearest":
      return a < 0.5 ? 1 : 0;
    case "bilinear":
      return Math.max(0, 1 - a);
    case "bicubic":
      return a < 1 ? 1.5 * a ** 3 - 2.5 * a ** 2 + 1 : a < 2 ? -0.5 * a ** 3 + 2.5 * a ** 2 - 4 * a + 2 : 0;
    case "lanczos": {
      if (a < 1e-6) return 1;
      if (a >= 3) return 0;
      const p = Math.PI * a;
      return (3 * Math.sin(p) * Math.sin(p / 3)) / (p * p);
    }
  }
}

const VS = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

const KERNEL_GLSL = `
const float PI = 3.14159265358979;
float K(int kind, float x) {
  float a = abs(x);
  if (kind == 1) return max(0.0, 1.0 - a);
  if (kind == 2) return a < 1.0 ? (1.5 * a - 2.5) * a * a + 1.0 : a < 2.0 ? ((-0.5 * a + 2.5) * a - 4.0) * a + 2.0 : 0.0;
  if (a < 1e-5) return 1.0;
  if (a >= 3.0) return 0.0;
  float p = PI * a;
  return 3.0 * sin(p) * sin(p / 3.0) / (p * p);
}`;

/** Copies a tile into a bigger texture: the fragment at p reads p - u_off. */
const GATHER_FS = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform ivec2 u_off;
uniform int u_skip;
out vec4 o;
void main() { o = texelFetch(u_src, ivec2(gl_FragCoord.xy) - u_off + u_skip, 0); }`;

/** One pass of a resize, along x (u_axis 0) or y (1), reading a strip gathered along that axis. */
const PASS_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_src;
uniform int u_axis;
uniform int u_kind;
uniform float u_radius;
uniform float u_scale;    // output size / source size, along the axis
uniform float u_origin;   // the output coordinate of this tile's first pixel, along the axis
uniform float u_srcOff;   // the source coordinate of the strip's first texel, along the axis
uniform ivec2 u_valid;    // the strip's texels that are in the source, along the axis
uniform bool u_clamp;     // past the source's edge: its edge pixel (true) or nothing
uniform bool u_final;
uniform float u_len;      // the output's length along the axis: nothing past it
out vec4 o;
${KERNEL_GLSL}
vec4 at(int i, int across) {
  if (i < u_valid.x || i > u_valid.y) {
    if (!u_clamp) return vec4(0.0);
    i = clamp(i, u_valid.x, u_valid.y);
  }
  return texelFetch(u_src, u_axis == 0 ? ivec2(i, across) : ivec2(across, i), 0);
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int along = u_axis == 0 ? p.x : p.y;
  int across = u_axis == 0 ? p.y : p.x;
  float d = float(along) + u_origin + 0.5;
  if (d > u_len) { o = vec4(0.0); return; }
  vec4 sum;
  if (u_kind == 0) {
    sum = at(int(floor(d / u_scale)) - int(u_srcOff), across);
  } else {
    float c = d / u_scale - 0.5 - u_srcOff;
    float f = min(1.0, u_scale);
    float r = u_radius / f;
    int a = int(floor(c - r)) + 1;
    int b = int(floor(c + r));
    float wsum = 0.0;
    sum = vec4(0.0);
    for (int i = a; i <= b; i++) {
      float w = K(u_kind, (float(i) - c) * f);
      sum += w * at(i, across);
      wsum += w;
    }
    sum /= max(wsum, 1e-6);
  }
  if (u_final) {
    sum.a = clamp(sum.a, 0.0, 1.0);
    sum.rgb = clamp(sum.rgb, vec3(0.0), vec3(sum.a));
  }
  o = sum;
}`;

/**
 * Any projective transform (affine ones included): each output pixel reads where it comes from in a
 * gathered area. The filter stretches along the source's axes by how many source pixels one output
 * pixel covers there (up to u_maxScale), so parts that shrink don't alias.
 */
const WARP_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_src;
uniform int u_kind;
uniform float u_radius;
uniform vec3 u_r0;        // output pixel -> source position: rows of the 3 × 3 matrix
uniform vec3 u_r1;
uniform vec3 u_r2;
uniform float u_maxScale;
uniform vec2 u_origin;    // this tile's first output pixel
uniform vec2 u_srcOff;    // the source position of the gathered area's first texel
uniform ivec4 u_valid;    // the gathered texels that are in the source: x0, y0, x1, y1
uniform vec2 u_size;      // the output's size: nothing past it
out vec4 o;
${KERNEL_GLSL}
vec4 at(ivec2 i) {
  if (i.x < u_valid.x || i.y < u_valid.y || i.x > u_valid.z || i.y > u_valid.w) return vec4(0.0);
  return texelFetch(u_src, i, 0);
}
void main() {
  vec2 d = floor(gl_FragCoord.xy) + u_origin + 0.5;
  if (d.x > u_size.x || d.y > u_size.y) { o = vec4(0.0); return; }
  vec3 q = vec3(d, 1.0);
  float X = dot(u_r0, q);
  float Y = dot(u_r1, q);
  float W = dot(u_r2, q);
  if (W <= 1e-8) { o = vec4(0.0); return; }
  vec2 p = vec2(X, Y) / W;
  // How far the source moves for a step of one output pixel, along each of its axes.
  vec2 dpx = vec2(u_r0.x - p.x * u_r2.x, u_r0.y - p.x * u_r2.y) / W;
  vec2 dpy = vec2(u_r1.x - p.y * u_r2.x, u_r1.y - p.y * u_r2.y) / W;
  vec2 s = clamp(vec2(length(dpx), length(dpy)), vec2(1.0), vec2(u_maxScale));
  vec2 c = p - 0.5 - u_srcOff;
  vec4 sum;
  if (u_kind == 0) {
    sum = at(ivec2(floor(c + 0.5)));
  } else {
    vec2 rr = u_radius * s;
    ivec2 lo = ivec2(floor(c - rr)) + 1;
    ivec2 hi = ivec2(floor(c + rr));
    float wsum = 0.0;
    sum = vec4(0.0);
    for (int j = lo.y; j <= hi.y; j++) {
      float wy = K(u_kind, (float(j) - c.y) / s.y);
      if (wy == 0.0) continue;
      for (int i = lo.x; i <= hi.x; i++) {
        float w = wy * K(u_kind, (float(i) - c.x) / s.x);
        sum += w * at(ivec2(i, j));
        wsum += w;
      }
    }
    sum /= max(wsum, 1e-6);
  }
  sum.a = clamp(sum.a, 0.0, 1.0);
  sum.rgb = clamp(sum.rgb, vec3(0.0), vec3(sum.a));
  o = sum;
}`;

let progs: { gather: Program; pass: Program; warp: Program } | null = null;
let floatOk: boolean | null = null;

function programs() {
  const { gl } = getGpu();
  if (floatOk === null) floatOk = !!gl.getExtension("EXT_color_buffer_float");
  progs ??= { gather: createProgram(gl, VS, GATHER_FS), pass: createProgram(gl, VS, PASS_FS), warp: createProgram(gl, VS, WARP_FS) };
  return progs;
}

function makeTexture(gl: GL, w: number, h: number, half: boolean): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, half && floatOk ? gl.RGBA16F : gl.RGBA8, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

/** A grid of tiles: `cols` across, and the source of tile (c, r), whose pixels start `skip` texels in (an apron). */
export interface Grid {
  cols: number;
  rows: number;
  at(c: number, r: number): WebGLTexture | null;
  skip?: number;
}

const gridOf = (tiles: (Tile | null)[], w: number, h: number): Grid => {
  const cols = Math.ceil(w / T);
  return { cols, rows: Math.ceil(h / T), at: (c, r) => tiles[r * cols + c]?.tex() ?? null };
};

/**
 * Gathers the rectangle (x, y, w, h) of a grid into a texture of its own (nothing where the grid has no
 * tile). Null when no tile falls in it.
 */
function gather(gl: GL, grid: Grid, x: number, y: number, w: number, h: number, half: boolean): WebGLTexture | null {
  const c0 = Math.max(0, Math.floor(x / T));
  const c1 = Math.min(grid.cols - 1, Math.floor((x + w - 1) / T));
  const r0 = Math.max(0, Math.floor(y / T));
  const r1 = Math.min(grid.rows - 1, Math.floor((y + h - 1) / T));
  const found: [number, number, WebGLTexture][] = [];
  for (let r = r0; r <= r1; r++)
    for (let c = c0; c <= c1; c++) {
      const t = grid.at(c, r);
      if (t) found.push([c, r, t]);
    }
  if (!found.length) return null;
  const p = programs().gather;
  const tex = makeTexture(gl, w, h, half);
  bindTarget(gl, tex, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.useProgram(p.program);
  gl.bindVertexArray(getGpu().quad);
  gl.disable(gl.BLEND);
  gl.uniform1i(p.u.u_src, 0);
  gl.activeTexture(gl.TEXTURE0);
  for (const [c, r, t] of found) {
    const ox = c * T - x;
    const oy = r * T - y;
    const vx = Math.max(0, ox);
    const vy = Math.max(0, oy);
    const vw = Math.min(w, ox + T) - vx;
    const vh = Math.min(h, oy + T) - vy;
    if (vw <= 0 || vh <= 0) continue;
    gl.viewport(vx, vy, vw, vh);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.uniform2i(p.u.u_off, ox, oy);
    gl.uniform1i(p.u.u_skip, grid.skip ?? 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}

/** One pass along `axis`: a grid `size` big becomes one `out` long along the axis (the other way stays). */
function pass(grid: Grid, size: [number, number], out: number, axis: 0 | 1, kind: Exclude<Resample, "auto">, clampEdges: boolean, final: boolean): Grid {
  const { gl } = getGpu();
  const p = programs().pass;
  const srcLen = size[axis];
  const scale = out / srcLen;
  const reach = kind === "nearest" ? 1 : RADIUS[kind] / Math.min(1, scale) + 1;
  const outTiles = Math.ceil(out / T);
  const cols = axis === 0 ? outTiles : grid.cols;
  const rows = axis === 0 ? grid.rows : outTiles;
  const result = new Map<number, WebGLTexture>();
  for (let k = 0; k < outTiles; k++) {
    // The source span the k-th output tile along the axis reads.
    const lo = Math.max(0, Math.floor((k * T) / scale - reach));
    const hi = Math.min(srcLen, Math.ceil(((k + 1) * T) / scale + reach));
    if (hi <= lo) continue;
    const across = axis === 0 ? grid.rows : grid.cols;
    for (let a = 0; a < across; a++) {
      const strip = axis === 0 ? gather(gl, grid, lo, a * T, hi - lo, T, true) : gather(gl, grid, a * T, lo, T, hi - lo, true);
      if (!strip) continue;
      const tex = final ? takeTileTexture() : makeTexture(gl, T, T, true);
      bindTarget(gl, tex, T, T);
      gl.useProgram(p.program);
      gl.bindVertexArray(getGpu().quad);
      gl.disable(gl.BLEND);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, strip);
      gl.uniform1i(p.u.u_src, 0);
      gl.uniform1i(p.u.u_axis, axis);
      gl.uniform1i(p.u.u_kind, KIND[kind]);
      gl.uniform1f(p.u.u_radius, RADIUS[kind]);
      gl.uniform1f(p.u.u_scale, scale);
      gl.uniform1f(p.u.u_origin, k * T);
      gl.uniform1f(p.u.u_srcOff, lo);
      gl.uniform2i(p.u.u_valid, 0, hi - lo - 1);
      gl.uniform1i(p.u.u_clamp, clampEdges ? 1 : 0);
      gl.uniform1i(p.u.u_final, final ? 1 : 0);
      gl.uniform1f(p.u.u_len, out);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindTexture(gl.TEXTURE_2D, null);
      deleteTexture(gl, strip);
      result.set(axis === 0 ? a * cols + k : k * cols + a, tex);
    }
  }
  return { cols, rows, at: (c, r) => result.get(r * cols + c) ?? null };
}

/** Frees a pass's textures. */
function freeGrid(grid: Grid) {
  const { gl } = getGpu();
  for (let r = 0; r < grid.rows; r++) for (let c = 0; c < grid.cols; c++) {
    const t = grid.at(c, r);
    if (t) deleteTexture(gl, t);
  }
}

/** Halves (or less) each way until no pass shrinks below a quarter: steps on the way to `w` × `h`. */
export function resizeSteps(srcW: number, srcH: number, w: number, h: number): [number, number][] {
  const steps: [number, number][] = [];
  let cw = srcW;
  let ch = srcH;
  while (w / cw < 0.25 || h / ch < 0.25) {
    cw = w / cw < 0.25 ? Math.max(w, Math.ceil(cw / 2)) : cw;
    ch = h / ch < 0.25 ? Math.max(h, Math.ceil(ch / 2)) : ch;
    steps.push([cw, ch]);
  }
  steps.push([w, h]);
  return steps;
}

/**
 * The tiles of an image `srcW` × `srcH` resized to `w` × `h` (a grid of their own). `clampEdges`: past
 * the edge the filter reads the edge pixels (a whole image) rather than nothing (a layer that ends).
 */
export function resizeTiles(tiles: (Tile | null)[], srcW: number, srcH: number, w: number, h: number, method: Resample, clampEdges = true): (Tile | null)[] {
  return resizeGrid(gridOf(tiles, srcW, srcH), srcW, srcH, w, h, method, clampEdges);
}

function resizeGrid(source: Grid, srcW: number, srcH: number, w: number, h: number, method: Resample, clampEdges: boolean): (Tile | null)[] {
  programs();
  const kind = resolve(method, Math.min(w / srcW, h / srcH));
  let grid = source;
  let size: [number, number] = [srcW, srcH];
  let own = false;
  for (const [sw, sh] of resizeSteps(srcW, srcH, w, h)) {
    const last = sw === w && sh === h;
    // Halving steps blend with the bilinear filter widened: a box-like average, as mipmaps do.
    const k = last ? kind : kind === "nearest" ? "nearest" : "bilinear";
    const across = pass(grid, size, sw, 0, k, clampEdges, false);
    if (own) freeGrid(grid);
    const down = pass(across, [sw, size[1]], sh, 1, k, clampEdges, last);
    freeGrid(across);
    grid = down;
    size = [sw, sh];
    own = true;
    if (last) {
      const cols = Math.ceil(w / T);
      const out: (Tile | null)[] = new Array(cols * Math.ceil(h / T)).fill(null);
      for (let r = 0; r < grid.rows; r++)
        for (let c = 0; c < grid.cols; c++) {
          const t = grid.at(c, r);
          if (t) out[r * cols + c] = new Tile(t).retain();
        }
      return out;
    }
  }
  return [];
}

/**
 * The tiles of an image `srcW` × `srcH` put through `m` into an image `dstW` × `dstH` (a grid of its
 * own), nothing past the source's edges.
 */
export function affineTiles(tiles: (Tile | null)[], srcW: number, srcH: number, m: Affine, dstW: number, dstH: number, method: Resample): (Tile | null)[] {
  return affineGrid(gridOf(tiles, srcW, srcH), srcW, srcH, m, dstW, dstH, method);
}

/** The same from any grid of tiles (such as floating pixels, which carry an apron). */
export function affineGrid(source: Grid, srcW: number, srcH: number, m: Affine, dstW: number, dstH: number, method: Resample): (Tile | null)[] {
  const i = invertAffine(m);
  return warpGrid(source, srcW, srcH, [i[0], i[2], i[4], i[1], i[3], i[5], 0, 0, 1], dstW, dstH, method);
}

/** A 3 × 3 matrix, by rows: (x, y, 1) -> (X, Y, W), the point being (X / W, Y / W). */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export function project(m: Mat3, x: number, y: number): [number, number] {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

export function mulMat3(a: Mat3, b: Mat3): Mat3 {
  const o = new Array(9).fill(0) as Mat3;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
}

export function invertMat3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C || 1e-12;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

/** The transform taking the unit square's corners (0,0), (1,0), (1,1), (0,1) to `quad`'s, in that order. */
export function squareToQuad(quad: [number, number][]): Mat3 {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = quad;
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  let g = 0;
  let h = 0;
  if (Math.abs(sx) > 1e-9 || Math.abs(sy) > 1e-9) {
    const den = dx1 * dy2 - dx2 * dy1 || 1e-12;
    g = (sx * dy2 - dx2 * sy) / den;
    h = (dx1 * sy - sx * dy1) / den;
  }
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

/** How many source pixels one output pixel covers along the source's x and y, at output point (x, y). */
function footprint(inv: Mat3, x: number, y: number): [number, number] {
  const W = inv[6] * x + inv[7] * y + inv[8];
  const [px, py] = project(inv, x, y);
  return [Math.hypot(inv[0] - px * inv[6], inv[1] - px * inv[7]) / Math.abs(W), Math.hypot(inv[3] - py * inv[6], inv[4] - py * inv[7]) / Math.abs(W)];
}

/**
 * The tiles of an image `srcW` × `srcH` drawn into an image `dstW` × `dstH` (a grid of its own) where
 * output pixel (x, y) comes from source point `inv`(x, y): any projective transform. Nothing past the
 * source's edges.
 */
export function warpTiles(tiles: (Tile | null)[], srcW: number, srcH: number, inv: Mat3, dstW: number, dstH: number, method: Resample): (Tile | null)[] {
  return warpGrid(gridOf(tiles, srcW, srcH), srcW, srcH, inv, dstW, dstH, method);
}

function warpGrid(source: Grid, srcW: number, srcH: number, inv0: Mat3, dstW: number, dstH: number, method: Resample): (Tile | null)[] {
  const cols = Math.ceil(dstW / T);
  const rows = Math.ceil(dstH / T);
  programs();
  const { gl } = getGpu();
  // How much it shrinks along the source's own axes, where it shrinks least: shrink that much first.
  const corners: [number, number][] = [[0.5, 0.5], [dstW - 0.5, 0.5], [0.5, dstH - 0.5], [dstW - 0.5, dstH - 0.5], [dstW / 2, dstH / 2]];
  const feet = corners.map(([x, y]) => footprint(inv0, x, y));
  const leastX = Math.min(...feet.map((f) => f[0]));
  const leastY = Math.min(...feet.map((f) => f[1]));
  const kind = resolve(method, 1 / Math.max(leastX, leastY));
  let grid = source;
  let w = srcW;
  let h = srcH;
  let pre: (Tile | null)[] | null = null;
  if ((leastX > 1.05 || leastY > 1.05) && kind !== "nearest") {
    w = Math.max(1, Math.round(srcW / Math.max(1, leastX)));
    h = Math.max(1, Math.round(srcH / Math.max(1, leastY)));
    pre = resizeGrid(source, srcW, srcH, w, h, kind === "bilinear" ? "bilinear" : "lanczos", false);
    grid = gridOf(pre, w, h);
  }
  // From output pixels to the (shrunk) source.
  const inv = mulMat3([w / srcW, 0, 0, 0, h / srcH, 0, 0, 0, 1], inv0);
  // What's left to shrink, where it shrinks most: the filter widens that far (at most four times).
  const most = Math.min(4, Math.max(1, ...corners.map(([x, y]) => Math.max(...footprint(inv, x, y)))));
  const r = Math.ceil(RADIUS[kind] * most) + 1;
  const p = programs().warp;
  const out: (Tile | null)[] = new Array(cols * rows).fill(null);
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      // The source area this tile reads, in pieces small enough to gather.
      let tex: WebGLTexture | null = null;
      const parts = (x0: number, y0: number, size: number) => {
        const pts = [project(inv, x0, y0), project(inv, x0 + size, y0), project(inv, x0, y0 + size), project(inv, x0 + size, y0 + size)];
        if (pts.some((q) => !Number.isFinite(q[0]) || !Number.isFinite(q[1]))) return;
        const gx0 = Math.floor(Math.min(...pts.map((q) => q[0]))) - r;
        const gy0 = Math.floor(Math.min(...pts.map((q) => q[1]))) - r;
        const gx1 = Math.ceil(Math.max(...pts.map((q) => q[0]))) + r;
        const gy1 = Math.ceil(Math.max(...pts.map((q) => q[1]))) + r;
        // Clip to the source: past it there's nothing.
        const ax0 = Math.max(0, gx0);
        const ay0 = Math.max(0, gy0);
        const ax1 = Math.min(w, gx1);
        const ay1 = Math.min(h, gy1);
        if (ax1 <= ax0 || ay1 <= ay0) return;
        if ((ax1 - ax0 > 4096 || ay1 - ay0 > 4096) && size > 16) {
          const half = size / 2;
          for (const [dx, dy] of [[0, 0], [half, 0], [0, half], [half, half]]) parts(x0 + dx, y0 + dy, half);
          return;
        }
        const area = gather(gl, grid, ax0, ay0, ax1 - ax0, ay1 - ay0, false);
        if (!area) return;
        if (!tex) {
          tex = takeTileTexture();
          bindTarget(gl, tex, T, T);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
        bindTarget(gl, tex, T, T);
        gl.viewport(x0 - col * T, y0 - row * T, size, size);
        gl.useProgram(p.program);
        gl.bindVertexArray(getGpu().quad);
        gl.disable(gl.BLEND);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, area);
        gl.uniform1i(p.u.u_src, 0);
        gl.uniform1i(p.u.u_kind, KIND[kind]);
        gl.uniform1f(p.u.u_radius, RADIUS[kind]);
        gl.uniform3f(p.u.u_r0, inv[0], inv[1], inv[2]);
        gl.uniform3f(p.u.u_r1, inv[3], inv[4], inv[5]);
        gl.uniform3f(p.u.u_r2, inv[6], inv[7], inv[8]);
        gl.uniform1f(p.u.u_maxScale, most);
        gl.uniform2f(p.u.u_origin, col * T, row * T);
        gl.uniform2f(p.u.u_srcOff, ax0, ay0);
        gl.uniform4i(p.u.u_valid, 0, 0, ax1 - ax0 - 1, ay1 - ay0 - 1);
        gl.uniform2f(p.u.u_size, dstW, dstH);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindTexture(gl.TEXTURE_2D, null);
        deleteTexture(gl, area);
      };
      parts(col * T, row * T, T);
      if (tex) out[row * cols + col] = new Tile(tex).retain();
    }
  pre?.forEach((t) => t?.release());
  return out;
}
