/*
 * Moving and transforming. The move tools lift what's selected off the active
 * layer (Move selected pixels) or take just the selection's outline (Move
 * selection) and float it with a transform until it is put down.
 *
 * Lifted pixels are kept as tiles on the image grid, each with a one-pixel
 * apron copied from its neighbours, so smooth (bilinear) sampling across tile
 * edges has no seams. While floating, the layer shows the hole they left, and
 * the compositor draws the transformed pixels over the layer one tile at a
 * time, made when a tile is needed: dragging redraws only what is on screen,
 * and every frame samples the original pixels, so moving many times loses
 * nothing. Putting them down bakes them in as one history step with the hole
 * and the moved selection.
 */

import { bindFrame, getGpu, giveMaskTexture, giveTileTexture, T, takeMaskTexture, takeTileTexture } from "./context";
import { combine, commit, maskChange, maskLayer, putSelection, tilesStep, type Doc, type FloatingView, type Layer } from "./document";
import { bindTarget, createProgram, createTexture, deleteTexture, type Program } from "./gl";
import type { Step } from "./history";
import { clipRect, FULL, intersectRect, kindOf, knowTightBounds, rectMask, Selection, tightBounds, type MaskTile, type Rect } from "./selection";
import { flushImage, transformTiles, unpremultiply } from "./renderer";
import { warpGrid, type Resample } from "./resample";
import { patchBounds, type Net } from "./warp";
import { Tile } from "./tile";
import { applyXf, composeXf, glMat3, IDENTITY, invertXf, isAffine, isExact, sameXf, toMat3, type Affine, type Mat3, type Xf } from "./xform";

export { applyAffine, compose, IDENTITY, invertAffine, isExact, type Affine } from "./xform";

/** Moves whole pixels onto whole pixels: no resampling. */
const exactXf = (x: Xf) => isAffine(x) && isExact(x);

// ----- Programs -----

/** One source tile drawn through `u_m` into a target tile. */
const XF_VS = `#version 300 es
in vec2 a_pos;
uniform vec2 u_origin;   // the source tile's corner, in image pixels
uniform float u_size;    // its size
uniform mat3 u_m;        // image to image (perspective too)
uniform vec2 u_offset;   // the target tile's corner
uniform vec2 u_target;
uniform vec4 u_uv;       // where the tile sits in its texture (offset, scale)
uniform float u_flip;    // -1 for the screen (y down)
out vec2 v_uv;
void main() {
  vec3 q = u_m * vec3(u_origin + a_pos * u_size, 1.0);
  vec2 p = q.xy / q.z - u_offset;
  v_uv = u_uv.xy + a_pos * u_uv.zw;
  vec2 clip = p / u_target * 2.0 - 1.0;
  // w carried through, so the texture is interpolated along the perspective.
  gl_Position = vec4(clip.x * q.z, clip.y * u_flip * q.z, 0.0, q.z);
}`;

const XF_FS = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
in vec2 v_uv;
out vec4 o;
void main() { o = texture(u_tex, v_uv); }`;

const XF_MASK_FS = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform bool u_full;
in vec2 v_uv;
out vec4 o;
void main() { o = vec4(u_full ? 1.0 : texture(u_tex, v_uv).r); }`;

/** A layer tile times the selection, nothing past the canvas edge. */
const LIFT_FS = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform sampler2D u_mask;
uniform int u_kind;
uniform vec2 u_origin;
uniform vec2 u_canvas;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec2 img = u_origin + gl_FragCoord.xy;
  float m = u_kind == 1 ? 1.0 : texelFetch(u_mask, p, 0).r;
  if (img.x > u_canvas.x || img.y > u_canvas.y) m = 0.0;
  o = texelFetch(u_src, p, 0) * m;
}`;

/** Pixels over a layer tile (premultiplied "normal"), for putting them down. */
const OVER_FS = `#version 300 es
precision highp float;
uniform sampler2D u_back;
uniform bool u_hasBack;
uniform sampler2D u_top;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 b = u_hasBack ? texelFetch(u_back, p, 0) : vec4(0.0);
  vec4 t = texelFetch(u_top, p, 0);
  o = t + b * (1.0 - t.a);
}`;

const FULL_VS = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

/** One source tile drawn through the warp's Bézier patch, as a fine mesh, into a target. */
const MESH_VS = `#version 300 es
in vec2 a_pos;
uniform vec2 u_origin;   // the source tile's corner, in image pixels
uniform float u_size;
uniform vec4 u_box;      // the box the patch spans
uniform vec2 u_net[16];  // its control points, in the target's pixels before u_offset
uniform vec2 u_offset;
uniform vec2 u_target;
uniform vec4 u_uv;
uniform float u_flip;
out vec2 v_uv;
vec4 bern(float t) { float s = 1.0 - t; return vec4(s * s * s, 3.0 * t * s * s, 3.0 * t * t * s, t * t * t); }
void main() {
  vec2 uv = (u_origin + a_pos * u_size - u_box.xy) / u_box.zw;
  vec4 bu = bern(uv.x);
  vec4 bv = bern(uv.y);
  vec2 p = vec2(0.0);
  for (int j = 0; j < 4; j++)
    for (int i = 0; i < 4; i++) p += bu[i] * bv[j] * u_net[j * 4 + i];
  p -= u_offset;
  v_uv = u_uv.xy + a_pos * u_uv.zw;
  vec2 clip = p / u_target * 2.0 - 1.0;
  gl_Position = vec4(clip.x, clip.y * u_flip, 0.0, 1.0);
}`;

/** Cells across (and down) each tile's mesh: 16 pixels apiece. */
const MESH_CELLS = 32;

let programs: { xf: Program; xfMask: Program; mesh: Program; meshMask: Program; lift: Program; over: Program; grid: WebGLVertexArrayObject } | null = null;

function progs() {
  if (!programs) {
    const { gl } = getGpu();
    programs = {
      xf: createProgram(gl, XF_VS, XF_FS),
      xfMask: createProgram(gl, XF_VS, XF_MASK_FS),
      mesh: createProgram(gl, MESH_VS, XF_FS),
      meshMask: createProgram(gl, MESH_VS, XF_MASK_FS),
      lift: createProgram(gl, FULL_VS, LIFT_FS),
      over: createProgram(gl, FULL_VS, OVER_FS),
      grid: createGrid(gl, MESH_CELLS),
    };
  }
  return programs;
}

/** A unit square cut into n × n cells, as triangles. */
function createGrid(gl: WebGL2RenderingContext, n: number): WebGLVertexArrayObject {
  const v = new Float32Array(n * n * 12);
  let k = 0;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x0 = i / n;
      const y0 = j / n;
      const x1 = (i + 1) / n;
      const y1 = (j + 1) / n;
      for (const c of [x0, y0, x1, y0, x0, y1, x1, y0, x1, y1, x0, y1]) v[k++] = c;
    }
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  return vao;
}

/** How the floating pixels are placed: a transform, or a warp of their box. */
export type Placement = { xf: Xf } | { net: Net; box: Rect };

/** The box a source tile at `r` lands in. */
function landing(pl: Placement, r: { x: number; y: number }): Rect {
  if ("net" in pl) {
    const b = pl.box;
    return patchBounds(pl.net, (r.x - b.x) / b.w, (r.y - b.y) / b.h, (r.x + T - b.x) / b.w, (r.y + T - b.y) / b.h, 2);
  }
  const m = pl.xf;
  const pts = [applyXf(m, r.x, r.y), applyXf(m, r.x + T, r.y), applyXf(m, r.x, r.y + T), applyXf(m, r.x + T, r.y + T)];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

/** Uses `pl`'s program (`mask` for selections) and sets what's common: the transform or patch, scaled by `z` and moved by (ox, oy). */
function usePlacement(pl: Placement, mask: boolean, z = 1, ox = 0, oy = 0): Program {
  const { gl, quad } = getGpu();
  const P = progs();
  const p = "net" in pl ? (mask ? P.meshMask : P.mesh) : mask ? P.xfMask : P.xf;
  gl.useProgram(p.program);
  gl.bindVertexArray("net" in pl ? P.grid : quad);
  if ("net" in pl) {
    gl.uniform2fv(p.u.u_net, new Float32Array(pl.net.flatMap(([x, y]) => [z * x + ox, z * y + oy])));
    gl.uniform4f(p.u.u_box, pl.box.x, pl.box.y, pl.box.w, pl.box.h);
  } else gl.uniformMatrix3fv(p.u.u_m, false, glMat3(pl.xf, z, ox, oy));
  return p;
}

/** Draws one source tile with the program `usePlacement` set up. */
function drawPiece(pl: Placement) {
  const { gl } = getGpu();
  if ("net" in pl) gl.drawArrays(gl.TRIANGLES, 0, MESH_CELLS * MESH_CELLS * 6);
  else gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

const A = T + 2;

/** Which target tiles each source tile (by key, with its corner in image pixels) lands on through `m`, as target → sources. */
function targetsOf(doc: Doc, sources: Iterable<[number, { x: number; y: number }]>, pl: Placement): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const [idx, r] of sources) {
    const l = landing(pl, r);
    // A pixel of slack: smooth sampling reaches half a pixel past the edge.
    const c0 = Math.max(0, Math.floor((l.x - 1) / T));
    const c1 = Math.min(doc.cols - 1, Math.floor((l.x + l.w + 1) / T));
    const r0 = Math.max(0, Math.floor((l.y - 1) / T));
    const r1 = Math.min(doc.rows - 1, Math.floor((l.y + l.h + 1) / T));
    for (let rr = r0; rr <= r1; rr++)
      for (let cc = c0; cc <= c1; cc++) {
        const d = rr * doc.cols + cc;
        let list = out.get(d);
        if (!list) out.set(d, (list = []));
        list.push(idx);
      }
  }
  return out;
}

function uniformsFor(u: Record<string, WebGLUniformLocation>) {
  const { gl } = getGpu();
  gl.uniform2f(u.u_target, T, T);
  gl.uniform1f(u.u_size, T);
  gl.uniform1i(u.u_tex, 0);
  gl.uniform1f(u.u_flip, 1);
}

/** The selection's mask moved through `m`. Null when none of it is left on the canvas. */
export function transformSelection(doc: Doc, sel: Selection, box: Rect, m: Xf, net: Net | null = null): Selection | null {
  if (!net && sameXf(m, IDENTITY)) return sel;
  const g = getGpu();
  const { gl } = g;
  const pl: Placement = net ? { net, box } : { xf: m };
  const p = usePlacement(pl, true);
  const exact = !net && exactXf(m);
  const sources: number[] = [];
  sel.tiles.forEach((t, i) => t && sources.push(i));
  const out: MaskTile[] = new Array(doc.tileCount).fill(null);
  gl.disable(gl.BLEND);
  uniformsFor(p.u);
  gl.uniform4f(p.u.u_uv, 0, 0, 1, 1);
  gl.activeTexture(gl.TEXTURE0);
  const filter = exact ? gl.NEAREST : gl.LINEAR;
  for (const [d, list] of targetsOf(doc, sources.map((i) => [i, doc.tileRect(i)] as [number, Rect]), pl)) {
    const tex = takeMaskTexture();
    bindTarget(gl, tex, T, T);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(p.u.u_offset, (d % doc.cols) * T, Math.floor(d / doc.cols) * T);
    for (const s of list) {
      const t = sel.tiles[s];
      const r = doc.tileRect(s);
      gl.uniform1i(p.u.u_full, t === FULL ? 1 : 0);
      gl.bindTexture(gl.TEXTURE_2D, t === FULL ? null : t);
      if (t !== FULL) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      }
      gl.uniform2f(p.u.u_origin, r.x, r.y);
      drawPiece(pl);
      if (t !== FULL) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      }
    }
    out[d] = tex;
  }
  gl.bindTexture(gl.TEXTURE_2D, null);
  const moved = net ? patchBounds(net, 0, 0, 1, 1, 1) : boundsOf(box, m);
  const inside = clipRect(doc, moved);
  if (inside.w <= 0 || inside.h <= 0) {
    for (const t of out) if (t && t !== FULL) giveMaskTexture(t);
    return null;
  }
  const result = new Selection(out, inside);
  // Its tight box, without reading it back: exact for whole-pixel moves, the box around the turned box otherwise.
  const tight = isAffine(m) && exact ? exactBox(box, m) : inside;
  gl.bindVertexArray(null);
  knowTightBounds(result, intersectRect(tight, { x: 0, y: 0, w: doc.width, h: doc.height }));
  return result;
}

/** Where a whole-pixel transform puts `r`. */
function exactBox(r: Rect, m: Affine): Rect {
  const a = applyXf(m, r.x, r.y);
  const b = applyXf(m, r.x + r.w, r.y + r.h);
  const x = Math.round(Math.min(a[0], b[0]));
  const y = Math.round(Math.min(a[1], b[1]));
  return { x, y, w: Math.round(Math.max(a[0], b[0])) - x, h: Math.round(Math.max(a[1], b[1])) - y };
}

/** The axis-aligned box around `r` moved through `m`, grown to whole pixels (plus one for smooth edges). */
export function boundsOf(r: Rect, m: Xf): Rect {
  const pts = [applyXf(m, r.x, r.y), applyXf(m, r.x + r.w, r.y), applyXf(m, r.x, r.y + r.h), applyXf(m, r.x + r.w, r.y + r.h)];
  const x0 = Math.floor(Math.min(...pts.map((q) => q[0]))) - 1;
  const y0 = Math.floor(Math.min(...pts.map((q) => q[1]))) - 1;
  const x1 = Math.ceil(Math.max(...pts.map((q) => q[0]))) + 1;
  const y1 = Math.ceil(Math.max(...pts.map((q) => q[1]))) + 1;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// ----- Floating -----

export class Floating implements FloatingView {
  /** The transform while it has no perspective in it (and the last such, while it has). */
  m: Affine = IDENTITY;
  /** The transform once distorted or put in perspective; null while `m` says it all. */
  h: Mat3 | null = null;

  /** Where the pixels are now, from where they were lifted: either kind. */
  get xf(): Xf {
    return this.h ?? this.m;
  }
  /** The warp of the box, when warped: it places the pixels instead of the transform. */
  warp: Net | null = null;

  private get placement(): Placement {
    return this.warp ? { net: this.warp, box: this.box } : { xf: this.xf };
  }

  /** Warps the pixels (and selection) by a Bézier net over the box; null goes back to the transform. */
  setWarp(net: Net | null) {
    for (const idx of this.targets.keys()) this.doc.dirty.add(idx);
    this.dropCache();
    this.warp = net;
    this.targets = targetsOf(this.doc, this.src, this.placement);
    for (const idx of this.targets.keys()) this.doc.dirty.add(idx);
    this.setFilter();
    this.doc.selectionRev++;
  }
  /** The lifted pixels, by tile, each (T+2)² with its apron, and where it sat; empty when only the selection moves. */
  private src = new Map<number, { tex: WebGLTexture; x: number; y: number }>();
  private targets = new Map<number, number[]>();
  private cache = new Map<number, WebGLTexture | null>();
  private filter = 0;

  private constructor(
    private doc: Doc,
    /** The layer the pixels came from; -1 when only the selection moves. */
    readonly layerId: number,
    /** The selection that moves with them (retained), or null when the whole layer floats. */
    readonly selection: Selection | null,
    /** What the handles go around, in image pixels before the transform. */
    readonly box: Rect,
    /** The selection before this began (retained), for the history step. */
    private selBefore: Selection | null,
  ) {}

  /** The step that cut the pixels out of the layer: applied, but not in the history until they are put down. */
  private hole: Step | null = null;
  /** A step taken first, such as the new layer for "Paste into new layer"; applied, put in the history with the rest. */
  private pre: Step | null = null;
  /** Pasted rather than lifted: putting them down changes the layer even where they never moved. */
  private pasted = false;
  /** The history step's name, when not the move tool's. */
  label: string | null = null;

  get pixels() {
    return this.layerId >= 0;
  }

  /**
   * Lifts what's selected off the active layer (`pixels`) or just the selection.
   * Null when there is nothing to move: no layer, or no selection for the outline.
   */
  static lift(doc: Doc, pixels: boolean, o: { copy?: boolean; box?: Rect } = {}): Floating | null {
    const sel = doc.selection;
    const layer = doc.active;
    if (!pixels) {
      if (!sel) return null;
      const box = o.box ?? tightBounds(doc, sel);
      if (!box) return null;
      return new Floating(doc, -1, sel.retain(), box, sel.retain());
    }
    if (!layer) return null;
    const box = o.box ?? (sel ? tightBounds(doc, sel) : { x: 0, y: 0, w: doc.width, h: doc.height });
    if (!box) return null;
    const f = new Floating(doc, layer.id, sel?.retain() ?? null, box, sel?.retain() ?? null);
    f.cut(layer, sel, !!o.copy);
    return f;
  }

  /**
   * Pixels from outside (straight RGBA, `width` × `height`) floating over
   * `layer` with their top-left corner at `at`, selected. `pre` is a step
   * already applied that belongs with the paste (the new layer it goes into).
   */
  static paste(doc: Doc, layerId: number, img: { data: Uint8Array; width: number; height: number }, at: { x: number; y: number }, pre: Step | null): Floating {
    const box = { x: at.x, y: at.y, w: img.width, h: img.height };
    const area = clipRect(doc, box);
    const sel = area.w > 0 && area.h > 0 ? new Selection(rectMask(doc, area), area) : null;
    if (sel) knowTightBounds(sel, area);
    const f = new Floating(doc, layerId, sel?.retain() ?? null, box, doc.selection?.retain() ?? null);
    f.pasted = true;
    f.pre = pre;
    const g = getGpu();
    const { gl } = g;
    const cols = Math.ceil(img.width / T);
    const rows = Math.ceil(img.height / T);
    const tiles = new Map<number, WebGLTexture>();
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, img.width);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const tex = takeTileTexture();
        bindTarget(gl, tex, T, T);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, c * T);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, r * T);
        const w = Math.min(T, img.width - c * T);
        const h = Math.min(T, img.height - r * T);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, img.data);
        tiles.set(r * cols + c, tex);
      }
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    f.addAprons(tiles, cols, rows, (c, r) => ({ x: at.x + c * T, y: at.y + r * T }));
    for (const t of tiles.values()) giveTileTexture(t);
    if (sel) putSelection(doc, sel);
    return f;
  }

  /**
   * Makes the floating tiles from a grid of plain ones (key = row × cols +
   * column): each gets a one-pixel apron from its neighbours (only a pixel of
   * each neighbour lands inside) and mipmaps, for drawing straight to the screen.
   */
  private addAprons(grid: Map<number, WebGLTexture>, cols: number, rows: number, origin: (c: number, r: number) => { x: number; y: number }) {
    const g = getGpu();
    const { gl } = g;
    gl.useProgram(g.copy.program);
    gl.bindVertexArray(g.quad);
    gl.disable(gl.BLEND);
    const u = g.copy.u;
    gl.uniform1i(u.u_tex, 0);
    gl.uniform1f(u.u_alpha, 1);
    gl.uniform4f(u.u_uv, 0, 0, 1, 1);
    gl.uniform2f(u.u_target, A, A);
    gl.uniform1f(u.u_flip, 1);
    gl.activeTexture(gl.TEXTURE0);
    for (const key of grid.keys()) {
      const tex = createTexture(gl, A, A, { mipmaps: true });
      bindTarget(gl, tex, A, A);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const c = key % cols;
      const r = Math.floor(key / cols);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const cc = c + dx;
          const rr = r + dy;
          if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
          const n = grid.get(rr * cols + cc);
          if (!n) continue;
          gl.bindTexture(gl.TEXTURE_2D, n);
          gl.uniform4f(u.u_rect, 1 + dx * T, 1 + dy * T, T, T);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.generateMipmap(gl.TEXTURE_2D);
      this.src.set(this.src.size, { tex, ...origin(c, r) });
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.targets = targetsOf(this.doc, this.src, this.placement);
    this.setFilter();
  }

  private cut(layer: Layer, sel: Selection | null, copy: boolean) {
    const g = getGpu();
    const { gl } = g;
    const doc = this.doc;
    const lift = progs().lift;
    const masked = new Map<number, WebGLTexture>();
    // Tiles wholly selected and inside the canvas are used as they are; only the others are masked into a copy.
    const borrowed = new Set<WebGLTexture>();
    gl.useProgram(lift.program);
    gl.bindVertexArray(g.quad);
    gl.disable(gl.BLEND);
    gl.uniform1i(lift.u.u_src, 0);
    gl.uniform1i(lift.u.u_mask, 1);
    gl.uniform2f(lift.u.u_canvas, doc.width, doc.height);
    for (let idx = 0; idx < doc.tileCount; idx++) {
      const tile = layer.tiles[idx];
      const m = sel ? sel.tiles[idx] : FULL;
      if (!tile || !m) continue;
      const r0 = doc.tileRect(idx);
      if (m === FULL && r0.w === T && r0.h === T) {
        const own = tile.tex();
        borrowed.add(own);
        masked.set(idx, own);
        continue;
      }
      const tex = takeTileTexture();
      bindTarget(gl, tex, T, T);
      const r = doc.tileRect(idx);
      gl.uniform2f(lift.u.u_origin, r.x, r.y);
      gl.uniform1i(lift.u.u_kind, m === FULL ? 1 : kindOf(m));
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, m === FULL ? null : m);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tile.tex());
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      masked.set(idx, tex);
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);

    this.addAprons(masked, doc.cols, doc.rows, (c, r) => ({ x: c * T, y: r * T }));
    for (const t of masked.values()) if (!borrowed.has(t)) giveTileTexture(t);
    if (copy) return;
    // The hole: the layer without what was lifted.
    const changes = new Map<number, Tile | null>();
    if (sel) {
      const erase = this.erased(layer, sel);
      for (const [idx, t] of erase) changes.set(idx, t);
    } else layer.tiles.forEach((t, idx) => t && changes.set(idx, null));
    this.hole = tilesStep(doc, layer, changes, "Move selected pixels", "move");
  }

  /** The layer's tiles with the selected part taken away (premultiplied: times one minus the mask). */
  private erased(layer: Layer, sel: Selection): Map<number, Tile | null> {
    const doc = this.doc;
    const out = new Map<number, Tile | null>();
    for (let idx = 0; idx < doc.tileCount; idx++) {
      const t = layer.tiles[idx];
      const m = sel.tiles[idx];
      if (!t || !m) continue;
      if (m === FULL) {
        out.set(idx, null);
        continue;
      }
      out.set(idx, new Tile(eraseTile(t.tex(), m)));
    }
    return out;
  }

  /** Whole-pixel transforms sample the nearest pixel (exact); others blend, and shrinking reads the mipmaps. */
  private setFilter() {
    const { gl } = getGpu();
    const f = !this.warp && exactXf(this.xf) ? gl.NEAREST : gl.LINEAR;
    if (f === this.filter) return;
    this.filter = f;
    for (const { tex } of this.src.values()) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /**
   * True while the pixels can be drawn straight onto the screen over the
   * finished image instead of into its tiles: their layer is the top one that
   * shows, at full opacity in Normal mode, so the result is the same.
   * Dragging then costs one quad per tile, not rebuilding every tile it covers.
   */
  direct = false;

  syncDirect() {
    const doc = this.doc;
    const layer = this.pixels ? doc.layer(this.layerId) : null;
    // Only for a layer at the top of the stack itself, not in a group (the group's opacity and mode would apply).
    let direct = !!layer && layer.visible && layer.opacity === 1 && layer.blend === "normal" && doc.layers.includes(layer);
    if (direct) for (const l of doc.layers.slice(doc.layers.indexOf(layer!) + 1)) if (l.visible && l.opacity > 0) direct = false;
    if (direct === this.direct) return;
    this.direct = direct;
    this.dropCache();
    for (const idx of this.targets.keys()) doc.dirty.add(idx);
  }

  /** Draws the pixels onto the screen (when `direct`), clipped to the canvas. */
  drawOnScreen(width: number, height: number) {
    const v = this.doc.view;
    if (!this.direct || !v || !this.src.size) return;
    const g = getGpu();
    const { gl } = g;
    const z = v.zoom;
    const ox = Math.round(v.x);
    const oy = Math.round(v.y);
    bindFrame(gl, width, height);
    const pl = this.placement;
    const p = usePlacement(pl, false, z, ox, oy);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.SCISSOR_TEST);
    const cw = this.doc.width * z;
    const ch = this.doc.height * z;
    gl.scissor(ox, height - Math.round(oy + ch), Math.round(cw), Math.round(ch));
    gl.uniform2f(p.u.u_target, width, height);
    gl.uniform2f(p.u.u_offset, 0, 0);
    gl.uniform1f(p.u.u_size, T);
    gl.uniform1f(p.u.u_flip, -1);
    gl.uniform1i(p.u.u_tex, 0);
    gl.uniform4f(p.u.u_uv, 1 / A, 1 / A, T / A, T / A);
    gl.activeTexture(gl.TEXTURE0);
    for (const { tex, x, y } of this.src.values()) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform2f(p.u.u_origin, x, y);
      drawPiece(pl);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindVertexArray(null);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
  }

  /** Moves the floating pixels (and selection) to `m`, from where they were lifted: affine or with perspective. */
  setTransform(m: Xf) {
    if (!this.warp && sameXf(m, this.xf)) return;
    this.warp = null;
    for (const idx of this.targets.keys()) this.doc.dirty.add(idx);
    this.dropCache();
    if (isAffine(m)) {
      this.m = m;
      this.h = null;
    } else this.h = m;
    this.targets = targetsOf(this.doc, this.src, this.placement);
    for (const idx of this.targets.keys()) this.doc.dirty.add(idx);
    this.setFilter();
    this.doc.selectionRev++;
  }

  private dropCache() {
    for (const t of this.cache.values()) if (t) giveTileTexture(t);
    this.cache.clear();
  }

  /** The transformed pixels in tile `idx` for the compositor (none while they're drawn straight to the screen). */
  tile(idx: number): WebGLTexture | null {
    return this.direct ? null : this.render(idx);
  }

  /** The transformed pixels in tile `idx`, made when first asked for. */
  private render(idx: number): WebGLTexture | null {
    const hit = this.cache.get(idx);
    if (hit !== undefined) return hit;
    const list = this.targets.get(idx);
    if (!list) {
      this.cache.set(idx, null);
      return null;
    }
    const g = getGpu();
    const { gl } = g;
    const tex = takeTileTexture();
    bindTarget(gl, tex, T, T);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const pl = this.placement;
    const p = usePlacement(pl, false);
    // Overlapping folds of a warp: the later piece on top, as drawn.
    gl.disable(gl.BLEND);
    uniformsFor(p.u);
    gl.uniform4f(p.u.u_uv, 1 / A, 1 / A, T / A, T / A);
    gl.uniform2f(p.u.u_offset, (idx % this.doc.cols) * T, Math.floor(idx / this.doc.cols) * T);
    gl.activeTexture(gl.TEXTURE0);
    for (const key of list) {
      const s = this.src.get(key)!;
      gl.bindTexture(gl.TEXTURE_2D, s.tex);
      gl.uniform2f(p.u.u_origin, s.x, s.y);
      drawPiece(pl);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindVertexArray(null);
    this.cache.set(idx, tex);
    return tex;
  }

  /** Puts the pixels down (or the selection), as one history step. */
  put(label: string, icon = "move") {
    const doc = this.doc;
    const m = this.xf;
    const net = this.warp;
    const unchanged = !net && sameXf(m, IDENTITY);
    const steps: Step[] = [];
    const layer = this.pixels ? doc.layer(this.layerId) : null;
    if (this.pixels && (!layer || (unchanged && !this.pasted))) {
      // Nowhere to put them, or they never moved: as it was.
      this.cancel();
      return;
    }
    if (this.pre) steps.push(this.pre);
    this.pre = null;
    if (layer) {
      if (this.hole) steps.push(this.hole);
      this.hole = null;
      const changes = new Map<number, Tile | null>();
      // Turned or scaled, they're resampled properly now (the screen showed a quick blend).
      // Warped, the mesh drew them from their mipmaps: that's what goes down.
      const fine = net || exactXf(m) ? null : this.resampled();
      for (const idx of this.targets.keys()) {
        const top = fine ? (fine[idx]?.tex() ?? null) : this.render(idx);
        if (!top) continue;
        changes.set(idx, new Tile(overTile(layer.tiles[idx]?.tex() ?? null, top)));
      }
      fine?.forEach((t) => t?.release());
      steps.push(tilesStep(doc, layer, changes, label, icon));
      // A whole layer takes its linked mask along (selected pixels leave it where it is).
      const mask = layer.mask;
      if (!this.selection && !this.pasted && mask?.linked) {
        const tiles = net ? this.warpedTiles(maskLayer(layer), net) : transformTiles(doc, maskLayer(layer), m, doc.cols, doc.rows);
        steps.push(maskChange(doc, layer, { ...mask, tiles, rev: mask.rev + 1 }, label, icon));
      }
    }
    const before = this.selBefore;
    const after = this.selection ? transformSelection(doc, this.selection, this.box, m, net) : null;
    if (before !== after) {
      before?.retain();
      after?.retain();
      putSelection(doc, after);
      steps.push({
        label,
        icon,
        undo: () => putSelection(doc, before),
        redo: () => putSelection(doc, after),
        dispose: () => {
          before?.release();
          after?.release();
        },
      });
    }
    this.finish();
    if (steps.length) commit(doc, steps.length === 1 ? { ...steps[0], label, icon } : combine(label, icon, steps));
  }

  /** A layer's own tiles (no apron) through the warp, such as its mask. */
  private warpedTiles(layer: Layer, net: Net): (Tile | null)[] {
    const doc = this.doc;
    const { gl } = getGpu();
    const pl: Placement = { net, box: this.box };
    const sources: [number, Rect][] = [];
    layer.tiles.forEach((t, i) => t && sources.push([i, doc.tileRect(i)]));
    const out: (Tile | null)[] = new Array(doc.tileCount).fill(null);
    const p = usePlacement(pl, false);
    gl.disable(gl.BLEND);
    uniformsFor(p.u);
    gl.uniform4f(p.u.u_uv, 0, 0, 1, 1);
    gl.activeTexture(gl.TEXTURE0);
    for (const [d, list] of targetsOf(doc, sources, pl)) {
      const tex = takeTileTexture();
      bindTarget(gl, tex, T, T);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(p.u.u_offset, (d % doc.cols) * T, Math.floor(d / doc.cols) * T);
      for (const s of list) {
        const r = doc.tileRect(s);
        gl.bindTexture(gl.TEXTURE_2D, layer.tiles[s]!.tex());
        gl.uniform2f(p.u.u_origin, r.x, r.y);
        drawPiece(pl);
      }
      out[d] = new Tile(tex).retain();
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindVertexArray(null);
    return out;
  }

  /** How the pixels are resampled when put down turned or scaled. */
  resample: Resample = "bicubic";

  /** The pixels put through the transform with the resampler, as the document's tiles. */
  private resampled(): (Tile | null)[] {
    const doc = this.doc;
    let ox = Infinity;
    let oy = Infinity;
    let ex = -Infinity;
    let ey = -Infinity;
    for (const s of this.src.values()) {
      ox = Math.min(ox, s.x);
      oy = Math.min(oy, s.y);
      ex = Math.max(ex, s.x + T);
      ey = Math.max(ey, s.y + T);
    }
    const cols = Math.round((ex - ox) / T);
    const byCell = new Map<number, WebGLTexture>();
    for (const s of this.src.values()) byCell.set(Math.round((s.y - oy) / T) * cols + Math.round((s.x - ox) / T), s.tex);
    const grid = { cols, rows: Math.round((ey - oy) / T), skip: 1, at: (c: number, r: number) => byCell.get(r * cols + c) ?? null };
    // From the document's pixels back to the grid's: undo the transform, then the grid's corner.
    const inv = toMat3(composeXf([1, 0, 0, 1, -ox, -oy], invertXf(this.xf)));
    return warpGrid(grid, ex - ox, ey - oy, inv, doc.width, doc.height, this.resample);
  }

  /** Back where they came from, with nothing in the history. */
  cancel() {
    if (this.hole) {
      this.hole.undo();
      this.hole.dispose(false);
      this.hole = null;
    }
    if (this.pre) {
      this.pre.undo();
      this.pre.dispose(false);
      this.pre = null;
    }
    putSelection(this.doc, this.selBefore);
    this.finish();
  }

  private finish() {
    for (const idx of this.targets.keys()) this.doc.dirty.add(idx);
    this.dropCache();
    const { gl } = getGpu();
    for (const { tex } of this.src.values()) deleteTexture(gl, tex);
    this.src.clear();
    this.selection?.release();
    this.selBefore?.release();
    this.selBefore = null;
    if (this.doc.floating === this) this.doc.floating = null;
    this.doc.selectionRev++;
    this.doc.touch();
  }

  /** The document is closing. */
  dispose() {
    this.hole?.dispose(true);
    this.hole = null;
    this.pre?.dispose(true);
    this.pre = null;
    this.finish();
  }
}

/** A layer tile with the masked part taken away. */
function eraseTile(src: WebGLTexture, mask: WebGLTexture): WebGLTexture {
  const g = getGpu();
  const { gl } = g;
  const p = erase();
  const tex = takeTileTexture();
  gl.useProgram(p.program);
  gl.bindVertexArray(g.quad);
  gl.disable(gl.BLEND);
  bindTarget(gl, tex, T, T);
  gl.uniform1i(p.u.u_src, 0);
  gl.uniform1i(p.u.u_mask, 1);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, mask);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, src);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.activeTexture(gl.TEXTURE0);
  return tex;
}

let eraseProgram: Program | null = null;
function erase(): Program {
  return (eraseProgram ??= createProgram(
    getGpu().gl,
    FULL_VS,
    `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform sampler2D u_mask;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  o = texelFetch(u_src, p, 0) * (1.0 - texelFetch(u_mask, p, 0).r);
}`,
  ));
}

/** `top` over `back` in a new tile. */
function overTile(back: WebGLTexture | null, top: WebGLTexture): WebGLTexture {
  const g = getGpu();
  const { gl } = g;
  const p = progs().over;
  const tex = takeTileTexture();
  gl.useProgram(p.program);
  gl.bindVertexArray(g.quad);
  gl.disable(gl.BLEND);
  bindTarget(gl, tex, T, T);
  gl.uniform1i(p.u.u_back, 0);
  gl.uniform1i(p.u.u_top, 1);
  gl.uniform1i(p.u.u_hasBack, back ? 1 : 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, top);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, back);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.activeTexture(gl.TEXTURE0);
  return tex;
}

/**
 * Straight RGBA of `rect` from `layer`, or from the finished image when it is
 * null, with what isn't selected transparent and the selection's soft edges
 * in the alpha: what Copy puts on the clipboard.
 */
export function readRegion(doc: Doc, layer: Layer | null, rect: Rect, sel: Selection | null, into?: Uint8Array): Uint8Array {
  if (!layer) flushImage(doc);
  const g = getGpu();
  const { gl } = g;
  const lift = progs().lift;
  // Into the caller's memory (a shared buffer) when given.
  const out = into ? into.subarray(0, rect.w * rect.h * 4) : new Uint8Array(rect.w * rect.h * 4);
  if (into) out.fill(0);
  const buf = new Uint8Array(T * T * 4);
  const temp = takeTileTexture();
  for (const idx of doc.tilesIn(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h)) {
    const src = layer ? layer.tiles[idx]?.tex() : doc.comp[idx];
    const mask = sel ? sel.tiles[idx] : FULL;
    if (!src || !mask) continue;
    const r = doc.tileRect(idx);
    let from = src;
    if (mask !== FULL) {
      gl.useProgram(lift.program);
      gl.bindVertexArray(g.quad);
      gl.disable(gl.BLEND);
      bindTarget(gl, temp, T, T);
      gl.uniform1i(lift.u.u_src, 0);
      gl.uniform1i(lift.u.u_mask, 1);
      gl.uniform2f(lift.u.u_canvas, doc.width, doc.height);
      gl.uniform2f(lift.u.u_origin, r.x, r.y);
      gl.uniform1i(lift.u.u_kind, 2);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, mask);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
      from = temp;
    }
    const part = intersectRect(r, rect);
    if (part.w <= 0 || part.h <= 0) continue;
    bindTarget(gl, from, T, T);
    gl.readPixels(part.x - r.x, part.y - r.y, part.w, part.h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    for (let row = 0; row < part.h; row++) {
      const s = row * part.w * 4;
      out.set(buf.subarray(s, s + part.w * 4), ((part.y - rect.y + row) * rect.w + (part.x - rect.x)) * 4);
    }
  }
  giveTileTexture(temp);
  unpremultiply(out);
  return out;
}
