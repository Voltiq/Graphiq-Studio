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
import { compose, invertAffine, type Affine } from "./xform";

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

/** Any affine transform: each output pixel reads where it comes from in a gathered area, with the filter at its own size. */
const AFFINE_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_src;
uniform int u_kind;
uniform float u_radius;
uniform mat3 u_inv;       // output pixel -> source position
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
  vec2 c = (u_inv * vec3(d, 1.0)).xy - 0.5 - u_srcOff;
  vec4 sum;
  if (u_kind == 0) {
    sum = at(ivec2(floor(c + 0.5)));
  } else {
    int r = int(ceil(u_radius));
    ivec2 b = ivec2(floor(c));
    float wsum = 0.0;
    sum = vec4(0.0);
    for (int j = -r + 1; j <= r; j++) {
      float wy = K(u_kind, float(b.y + j) - c.y);
      if (wy == 0.0) continue;
      for (int i = -r + 1; i <= r; i++) {
        float w = wy * K(u_kind, float(b.x + i) - c.x);
        sum += w * at(b + ivec2(i, j));
        wsum += w;
      }
    }
    sum /= max(wsum, 1e-6);
  }
  sum.a = clamp(sum.a, 0.0, 1.0);
  sum.rgb = clamp(sum.rgb, vec3(0.0), vec3(sum.a));
  o = sum;
}`;

let progs: { gather: Program; pass: Program; affine: Program } | null = null;
let floatOk: boolean | null = null;

function programs() {
  const { gl } = getGpu();
  if (floatOk === null) floatOk = !!gl.getExtension("EXT_color_buffer_float");
  progs ??= { gather: createProgram(gl, VS, GATHER_FS), pass: createProgram(gl, VS, PASS_FS), affine: createProgram(gl, VS, AFFINE_FS) };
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
  const cols = Math.ceil(dstW / T);
  const rows = Math.ceil(dstH / T);
  programs();
  const { gl } = getGpu();
  // How much the transform shrinks along the source's own axes: shrink that much first.
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  const kind = resolve(method, Math.min(sx, sy));
  let grid = source;
  let w = srcW;
  let h = srcH;
  let pre: (Tile | null)[] | null = null;
  if ((sx < 0.95 || sy < 0.95) && kind !== "nearest") {
    w = Math.max(1, Math.round(srcW * Math.min(1, sx)));
    h = Math.max(1, Math.round(srcH * Math.min(1, sy)));
    pre = resizeGrid(source, srcW, srcH, w, h, kind === "bilinear" ? "bilinear" : "lanczos", false);
    grid = gridOf(pre, w, h);
  }
  // The transform from the (shrunk) source.
  const mm = compose(m, [srcW / w, 0, 0, srcH / h, 0, 0]);
  const inv = invertAffine(mm);
  const r = Math.ceil(RADIUS[kind]) + 1;
  const p = programs().affine;
  const out: (Tile | null)[] = new Array(cols * rows).fill(null);
  const corner = (x: number, y: number) => [inv[0] * x + inv[2] * y + inv[4], inv[1] * x + inv[3] * y + inv[5]];
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      // The source area this tile reads, in pieces small enough to gather.
      let tex: WebGLTexture | null = null;
      const parts = (x0: number, y0: number, size: number) => {
        const pts = [corner(x0, y0), corner(x0 + size, y0), corner(x0, y0 + size), corner(x0 + size, y0 + size)];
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
        gl.uniformMatrix3fv(p.u.u_inv, false, [inv[0], inv[1], 0, inv[2], inv[3], 0, inv[4], inv[5], 1]);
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
