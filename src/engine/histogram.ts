/*
 * Histograms of a layer inside the selection. The GPU samples each tile
 * (every pixel of a small image, every 2nd, 4th… of a big one, to about four
 * million samples) into cells of one atlas texture, unpremultiplied and with
 * unselected and empty pixels cleared; one read back and a count on the CPU
 * give the bins. An 8000 × 6000 layer takes a few tens of milliseconds.
 */

import { getGpu, T } from "./context";
import type { Doc, Layer } from "./document";
import { bindTarget, createProgram, createTexture, deleteTexture, type Program } from "./gl";
import { FULL } from "./selection";
import { emptyHistogram, type Histogram } from "./tone";

const ATLAS = 2048;
const TARGET_SAMPLES = 4_000_000;

const VS = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform sampler2D u_mask;
uniform bool u_hasMask;
uniform ivec2 u_cell;
uniform int u_step;
uniform ivec2 u_size;
out vec4 o;
void main() {
  ivec2 p = (ivec2(gl_FragCoord.xy) - u_cell) * u_step;
  o = vec4(0.0);
  if (p.x >= u_size.x || p.y >= u_size.y) return;
  vec4 s = texelFetch(u_src, p, 0);
  float m = u_hasMask ? texelFetch(u_mask, p, 0).r : 1.0;
  if (s.a <= 0.0 || m < 0.5) return;
  o = vec4(s.rgb / s.a, 1.0);
}`;

let prog: Program | null = null;

/** Counts the pixels of `layer` (inside the document's selection when there is one). */
export const layerHistogram = (doc: Doc, layer: Layer): Histogram => histogramOf(doc, (idx) => layer.tiles[idx]?.tex() ?? null);

/** Counts the pixels of the picture as shown, all layers together (inside the selection). Call when nothing is dirty. */
export const compositeHistogram = (doc: Doc): Histogram => histogramOf(doc, (idx) => doc.comp[idx]);

/** Counts the pixels of the tiles `source` gives (null where empty), inside the selection. */
export function histogramOf(doc: Doc, source: (idx: number) => WebGLTexture | null): Histogram {
  const h = emptyHistogram();
  const g = getGpu();
  const { gl } = g;
  prog ??= createProgram(gl, VS, FS);
  const sel = doc.selection;
  const tiles: number[] = [];
  for (let idx = 0; idx < doc.tileCount; idx++) if ((!sel || sel.tiles[idx]) && source(idx)) tiles.push(idx);
  if (!tiles.length) return h;

  let step = 1;
  while ((doc.width * doc.height) / (step * step) > TARGET_SAMPLES && step < 16) step *= 2;
  const cell = T / step;
  h.scale = step * step;
  const perRow = ATLAS / cell;
  const perBatch = perRow * perRow;
  const atlas = createTexture(gl, ATLAS, ATLAS);
  const u = prog.u;
  const buf = new Uint8Array(ATLAS * Math.min(ATLAS, Math.ceil(Math.min(tiles.length, perBatch) / perRow) * cell) * 4);

  for (let start = 0; start < tiles.length; start += perBatch) {
    const batch = tiles.slice(start, start + perBatch);
    bindTarget(gl, atlas, ATLAS, ATLAS);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog.program);
    gl.bindVertexArray(g.quad);
    gl.uniform1i(u.u_src, 0);
    gl.uniform1i(u.u_mask, 1);
    gl.uniform1i(u.u_step, step);
    batch.forEach((idx, i) => {
      const r = doc.tileRect(idx);
      const mask = sel ? sel.tiles[idx] : FULL;
      const cx = (i % perRow) * cell;
      const cy = Math.floor(i / perRow) * cell;
      gl.viewport(cx, cy, cell, cell);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, mask && mask !== FULL ? mask : null);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, source(idx));
      gl.uniform1i(u.u_hasMask, mask && mask !== FULL ? 1 : 0);
      gl.uniform2i(u.u_cell, cx, cy);
      gl.uniform2i(u.u_size, r.w, r.h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    });
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    const rows = Math.ceil(batch.length / perRow) * cell;
    gl.readPixels(0, 0, ATLAS, rows, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const { r: hr, g: hg, b: hb, luma } = h;
    const end = ATLAS * rows * 4;
    let total = 0;
    for (let i = 0; i < end; i += 4) {
      if (!buf[i + 3]) continue;
      const r = buf[i];
      const gg = buf[i + 1];
      const b = buf[i + 2];
      hr[r]++;
      hg[gg]++;
      hb[b]++;
      luma[(r * 299 + gg * 587 + b * 114 + 500) / 1000 | 0]++;
      total++;
    }
    h.total += total;
  }
  deleteTexture(gl, atlas);
  return h;
}
