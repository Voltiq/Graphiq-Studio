/*
 * Refining a selection on the GPU: feather, smooth, expand, contract and
 * border.
 *
 * Each mask tile is worked on with an apron around it: the tile and the
 * neighbouring tiles' edges are drawn into one texture (past the canvas edge
 * the edge pixels repeat, so nothing fades or shrinks from the canvas edge),
 * the operation runs on that, and the middle becomes the new tile. Tiles whose
 * neighbourhood is all selected or all empty are answered without drawing.
 *
 * Feather and smooth are a Gaussian blur, done at a lower resolution for big
 * radii (each halving keeps the grid aligned across tiles, so there are no
 * seams). Expand, contract and border need the distance to the edge: a jump
 * flood finds every pixel's nearest selected (or unselected) pixel in
 * log₂(radius) passes, so a 400 px expand costs little more than a 4 px one.
 */

import { getGpu, T, takeMaskTexture } from "./context";
import type { Doc } from "./document";
import { bindTarget, createProgram, deleteTexture, type Program } from "./gl";
import { QUAD_VS } from "./shaders";
import { FULL, kindOf, Selection, clipRect, type MaskTile } from "./selection";

export type RefineOp = "feather" | "smooth" | "expand" | "contract" | "border";

/** Largest radius each operation takes, in pixels (the apron must stay within one tile). */
export const MAX_RADIUS: Record<RefineOp, number> = { feather: 300, smooth: 100, expand: 500, contract: 500, border: 500 };

const ASSEMBLE_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_tex;
uniform int u_kind;
uniform ivec2 u_apron;
uniform ivec2 u_tile;
uniform ivec2 u_size;
out vec4 o;
void main() {
  ivec2 p = clamp(u_apron + ivec2(gl_FragCoord.xy), ivec2(0), u_size - 1);
  float v = u_kind == 2 ? texelFetch(u_tex, p - u_tile, 0).r : float(u_kind);
  o = vec4(v, 0.0, 0.0, 1.0);
}`;

/** Halves the size: one linear fetch on the corner of each 2 × 2 block averages it. */
const DOWN_FS = `#version 300 es
precision highp float;
uniform sampler2D u_src;
out vec4 o;
void main() {
  vec2 size = vec2(textureSize(u_src, 0));
  o = vec4(texture(u_src, floor(gl_FragCoord.xy) * 2.0 / size + 1.0 / size).r, 0.0, 0.0, 1.0);
}`;

const BLUR_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_src;
uniform ivec2 u_dir;
uniform float u_sigma;
uniform int u_radius;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(u_src, 0);
  float sum = 0.0;
  float wsum = 0.0;
  float k = -0.5 / (u_sigma * u_sigma);
  for (int i = -u_radius; i <= u_radius; i++) {
    float w = exp(float(i * i) * k);
    sum += texelFetch(u_src, clamp(p + u_dir * i, ivec2(0), size - 1), 0).r * w;
    wsum += w;
  }
  o = vec4(sum / wsum, 0.0, 0.0, 1.0);
}`;

/** The middle of a blurred apron, scaled back up; smooth then sharpens it into an edge again. */
const BLUR_OUT_FS = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform float u_apron;
uniform float u_pad;
uniform float u_sharp;
out vec4 o;
void main() {
  float v = texture(u_src, (gl_FragCoord.xy + u_pad) / u_apron).r;
  if (u_sharp > 0.0) v = clamp((v - 0.5) * u_sharp + 0.5, 0.0, 1.0);
  o = vec4(v, 0.0, 0.0, 1.0);
}`;

/** Seeds for the jump flood: each pixel that is (or isn't) selected points at itself, +1 so 0 means none. */
const SEED_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_mask;
uniform int u_inside;
out uvec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float v = texelFetch(u_mask, p, 0).r;
  bool seed = u_inside == 1 ? v >= 0.5 : v < 0.5;
  o = seed ? uvec4(uvec2(p) + 1u, 0u, 0u) : uvec4(0u);
}`;

const JUMP_FS = `#version 300 es
precision highp float;
precision highp int;
uniform highp usampler2D u_seeds;
uniform int u_step;
out uvec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(u_seeds, 0);
  uvec2 best = uvec2(0u);
  float bd = 1e20;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 q = p + ivec2(dx, dy) * u_step;
      if (q.x < 0 || q.y < 0 || q.x >= size.x || q.y >= size.y) continue;
      uvec2 s = texelFetch(u_seeds, q, 0).xy;
      if (s.x == 0u) continue;
      vec2 d = vec2(ivec2(s) - 1 - p);
      float dd = dot(d, d);
      if (dd < bd) {
        bd = dd;
        best = s;
      }
    }
  }
  o = uvec4(best, 0u, 0u);
}`;

/** Expand (0), contract (1) or border (2) from the distances to the nearest selected / unselected pixel. */
const DIST_OUT_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_mask;
uniform highp usampler2D u_in;
uniform highp usampler2D u_out;
uniform float u_r;
uniform int u_pad;
uniform int u_op;
out vec4 o;
float dist(highp usampler2D s, ivec2 p) {
  uvec2 q = texelFetch(s, p, 0).xy;
  return q.x == 0u ? 1e9 : length(vec2(ivec2(q) - 1 - p));
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) + ivec2(u_pad);
  float m = texelFetch(u_mask, p, 0).r;
  float v;
  if (u_op == 0) {
    v = max(m, clamp(u_r + 1.0 - dist(u_in, p), 0.0, 1.0));
  } else if (u_op == 1) {
    v = min(m, clamp(dist(u_out, p) - u_r, 0.0, 1.0));
  } else {
    float grown = max(m, clamp(u_r + 1.0 - dist(u_in, p), 0.0, 1.0));
    float core = min(m, clamp(dist(u_out, p) - u_r, 0.0, 1.0));
    v = grown * (1.0 - core);
  }
  o = vec4(v, 0.0, 0.0, 1.0);
}`;

let programs: Record<"assemble" | "down" | "blur" | "blurOut" | "seed" | "jump" | "distOut", Program> | null = null;
function progs() {
  if (!programs) {
    const { gl } = getGpu();
    programs = {
      assemble: createProgram(gl, QUAD_VS, ASSEMBLE_FS),
      down: createProgram(gl, QUAD_VS, DOWN_FS),
      blur: createProgram(gl, QUAD_VS, BLUR_FS),
      blurOut: createProgram(gl, QUAD_VS, BLUR_OUT_FS),
      seed: createProgram(gl, QUAD_VS, SEED_FS),
      jump: createProgram(gl, QUAD_VS, JUMP_FS),
      distOut: createProgram(gl, QUAD_VS, DIST_OUT_FS),
    };
  }
  return programs;
}

/** Draws program `p` over `rect` of a `w` × `h` target. */
function draw(p: Program, rect: [number, number, number, number], w: number, h: number) {
  const { gl } = getGpu();
  gl.uniform4f(p.u.u_rect, ...rect);
  gl.uniform4f(p.u.u_uv, 0, 0, 1, 1);
  gl.uniform2f(p.u.u_target, w, h);
  gl.uniform1f(p.u.u_flip, 1);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

function r8(w: number, h: number): WebGLTexture {
  const { gl } = getGpu();
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function rg16ui(w: number, h: number): WebGLTexture {
  const { gl } = getGpu();
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG16UI, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return tex;
}

function bind(unit: number, tex: WebGLTexture | null) {
  const { gl } = getGpu();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
}

/** How far the result can reach past the selection's bounds. */
function growth(op: RefineOp, radius: number): number {
  return op === "expand" || op === "border" ? Math.ceil(radius) + 1 : op === "feather" ? Math.ceil(radius * 1.5) + 1 : 0;
}

/**
 * The selection refined by `op` with `radius` pixels (clamped to MAX_RADIUS).
 * Null when nothing is left selected.
 */
export function refine(doc: Doc, sel: Selection, op: RefineOp, radius: number): Selection | null {
  radius = Math.max(0, Math.min(MAX_RADIUS[op], radius));
  if (radius === 0) return op === "border" ? null : sel;
  // A border's value is its whole width, half on each side of the edge.
  if (op === "border") radius /= 2;
  const g = getGpu();
  const { gl } = g;
  const P = progs();
  const blurOp = op === "feather" || op === "smooth";
  // Feather's radius is about where the fade ends (two sigmas); smooth rounds corners by about its radius.
  const sigma = Math.max(0.5, op === "smooth" ? radius : radius / 2);
  // Blur at 1/2^k size, so the kernel stays within a few texels.
  let k = 0;
  while (blurOp && sigma / 2 ** k > 4 && k < 6) k++;
  const step = 2 ** k;
  const pad = blurOp ? Math.ceil((Math.ceil(sigma * 3) + 2) / step) * step : Math.ceil(radius) + 2;
  const A = T + 2 * pad;

  const grow = growth(op, radius);
  const b = sel.bounds;
  const area = clipRect(doc, { x: b.x - grow, y: b.y - grow, w: b.w + 2 * grow, h: b.h + 2 * grow });
  const out: MaskTile[] = new Array(doc.tileCount).fill(null);
  if (!area.w || !area.h) return null;

  // Working textures, made once and reused for every tile.
  const apron = r8(A, A);
  const levels: WebGLTexture[] = [];
  const blurTmp: WebGLTexture[] = [];
  let seedIn: [WebGLTexture, WebGLTexture] | null = null;
  let seedOut: [WebGLTexture, WebGLTexture] | null = null;
  if (blurOp) {
    for (let i = 1; i <= k; i++) levels.push(r8(A >> i, A >> i));
    blurTmp.push(r8(A >> k, A >> k), r8(A >> k, A >> k));
  } else {
    if (op !== "contract") seedIn = [rg16ui(A, A), rg16ui(A, A)];
    if (op !== "expand") seedOut = [rg16ui(A, A), rg16ui(A, A)];
  }

  gl.bindVertexArray(g.quad);
  gl.disable(gl.BLEND);
  const cols = doc.cols;
  const rows = doc.rows;
  const kindAt = (c: number, r: number) => kindOf(sel.tiles[Math.min(rows - 1, Math.max(0, r)) * cols + Math.min(cols - 1, Math.max(0, c))]);

  /** Jump flood from the seeds in `pair[0]`; returns the texture holding the result. */
  const flood = (pair: [WebGLTexture, WebGLTexture], inside: boolean): WebGLTexture => {
    gl.useProgram(P.seed.program);
    gl.uniform1i(P.seed.u.u_mask, 0);
    gl.uniform1i(P.seed.u.u_inside, inside ? 1 : 0);
    bind(0, apron);
    bindTarget(gl, pair[0], A, A);
    draw(P.seed, [0, 0, A, A], A, A);
    gl.useProgram(P.jump.program);
    gl.uniform1i(P.jump.u.u_seeds, 0);
    let src = 0;
    let s = 1;
    while (s <= radius + 1) s *= 2;
    const steps: number[] = [];
    for (; s >= 1; s = Math.floor(s / 2)) steps.push(s);
    steps.push(1);
    for (const st of steps) {
      bind(0, null);
      bindTarget(gl, pair[1 - src], A, A);
      bind(0, pair[src]);
      gl.uniform1i(P.jump.u.u_step, st);
      draw(P.jump, [0, 0, A, A], A, A);
      src = 1 - src;
    }
    return pair[src];
  };

  const c0 = Math.floor(area.x / T);
  const r0 = Math.floor(area.y / T);
  const c1 = Math.floor((area.x + area.w - 1) / T);
  const r1 = Math.floor((area.y + area.h - 1) / T);
  for (let row = r0; row <= r1; row++) {
    for (let col = c0; col <= c1; col++) {
      const idx = row * cols + col;
      const centre = kindAt(col, row);
      let all0 = true;
      let all1 = true;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const kk = kindAt(col + dx, row + dy);
          if (kk !== 0) all0 = false;
          if (kk !== 1) all1 = false;
        }
      if (all0) continue;
      if (all1) {
        out[idx] = op === "border" ? null : FULL;
        continue;
      }
      if (op === "expand" && centre === 1) {
        out[idx] = FULL;
        continue;
      }
      if (op === "contract" && centre === 0) continue;

      // The tile and its neighbours' edges, into the apron.
      gl.useProgram(P.assemble.program);
      gl.uniform1i(P.assemble.u.u_tex, 0);
      gl.uniform2i(P.assemble.u.u_size, doc.width, doc.height);
      const ox = col * T - pad;
      const oy = row * T - pad;
      gl.uniform2i(P.assemble.u.u_apron, ox, oy);
      bindTarget(gl, apron, A, A);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const x0 = Math.max(0, pad + dx * T);
          const x1 = Math.min(A, pad + (dx + 1) * T);
          const y0 = Math.max(0, pad + dy * T);
          const y1 = Math.min(A, pad + (dy + 1) * T);
          if (x1 <= x0 || y1 <= y0) continue;
          const nc = Math.min(cols - 1, Math.max(0, col + dx));
          const nr = Math.min(rows - 1, Math.max(0, row + dy));
          const t = sel.tiles[nr * cols + nc];
          gl.uniform1i(P.assemble.u.u_kind, kindOf(t));
          gl.uniform2i(P.assemble.u.u_tile, nc * T, nr * T);
          bind(0, t && t !== FULL ? t : null);
          draw(P.assemble, [x0, y0, x1 - x0, y1 - y0], A, A);
        }
      }

      const tile = takeMaskTexture();
      if (blurOp) {
        // Down to the blur's level, blur across and down, then back up into the tile.
        let src = apron;
        gl.useProgram(P.down.program);
        gl.uniform1i(P.down.u.u_src, 0);
        levels.forEach((dst, i) => {
          const s = A >> (i + 1);
          bind(0, null);
          bindTarget(gl, dst, s, s);
          bind(0, src);
          draw(P.down, [0, 0, s, s], s, s);
          src = dst;
        });
        const s = A >> k;
        const sg = sigma / step;
        gl.useProgram(P.blur.program);
        gl.uniform1i(P.blur.u.u_src, 0);
        gl.uniform1f(P.blur.u.u_sigma, sg);
        gl.uniform1i(P.blur.u.u_radius, Math.ceil(sg * 3));
        bind(0, null);
        bindTarget(gl, blurTmp[0], s, s);
        bind(0, src);
        gl.uniform2i(P.blur.u.u_dir, 1, 0);
        draw(P.blur, [0, 0, s, s], s, s);
        bind(0, null);
        bindTarget(gl, blurTmp[1], s, s);
        bind(0, blurTmp[0]);
        gl.uniform2i(P.blur.u.u_dir, 0, 1);
        draw(P.blur, [0, 0, s, s], s, s);
        gl.useProgram(P.blurOut.program);
        gl.uniform1i(P.blurOut.u.u_src, 0);
        gl.uniform1f(P.blurOut.u.u_apron, A);
        gl.uniform1f(P.blurOut.u.u_pad, pad);
        gl.uniform1f(P.blurOut.u.u_sharp, op === "smooth" ? Math.max(2, sigma * 2) : 0);
        bindTarget(gl, tile, T, T);
        bind(0, blurTmp[1]);
        draw(P.blurOut, [0, 0, T, T], T, T);
      } else {
        const fin = seedIn ? flood(seedIn, true) : null;
        const fout = seedOut ? flood(seedOut, false) : null;
        gl.useProgram(P.distOut.program);
        gl.uniform1i(P.distOut.u.u_mask, 0);
        gl.uniform1i(P.distOut.u.u_in, 1);
        gl.uniform1i(P.distOut.u.u_out, 2);
        gl.uniform1f(P.distOut.u.u_r, radius);
        gl.uniform1i(P.distOut.u.u_pad, pad);
        gl.uniform1i(P.distOut.u.u_op, op === "expand" ? 0 : op === "contract" ? 1 : 2);
        bindTarget(gl, tile, T, T);
        bind(0, apron);
        // Integer samplers need an integer texture bound even when unused.
        bind(1, fin ?? fout);
        bind(2, fout ?? fin);
        draw(P.distOut, [0, 0, T, T], T, T);
        bind(1, null);
        bind(2, null);
      }
      bind(0, null);
      gl.activeTexture(gl.TEXTURE0);
      out[idx] = tile;
    }
  }

  for (const t of [apron, ...levels, ...blurTmp, ...(seedIn ?? []), ...(seedOut ?? [])]) deleteTexture(gl, t);
  if (!out.some((t) => t)) return null;
  return new Selection(out, area);
}
