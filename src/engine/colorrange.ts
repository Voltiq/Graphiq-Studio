/*
 * Select colour range: every pixel close to a colour, with a soft falloff
 * (fuzziness), made on the GPU straight from the layer or the image, so it is
 * quick enough to preview live while the fuzziness changes.
 */

import { getGpu, T, takeMaskTexture } from "./context";
import type { Doc } from "./document";
import { bindTarget, createProgram, type Program } from "./gl";
import { QUAD_VS } from "./shaders";
import { Selection, type MaskTile } from "./selection";

const RANGE_FS = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec3 u_color;
uniform float u_fuzz;
out vec4 o;
void main() {
  vec4 px = texelFetch(u_src, ivec2(gl_FragCoord.xy), 0);
  vec3 c = px.a > 0.0 ? px.rgb / px.a : vec3(0.0);
  // Distance in RGB, 0 (same) to 1 (black to white).
  float d = length(c - u_color) / sqrt(3.0);
  float v = u_fuzz <= 0.0 ? step(d, 0.002) : clamp(1.0 - d / u_fuzz, 0.0, 1.0);
  o = vec4(v * px.a, 0.0, 0.0, 1.0);
}`;

let program: Program | null = null;

/**
 * The pixels within `fuzziness` (0–1) of `color` (straight RGB, 0–1), each
 * selected as much as it is close; transparent pixels are left out. `source`
 * gives a tile's texture (a layer's, or the composite's). Null when nothing matches anywhere.
 */
export function colorRange(doc: Doc, source: (idx: number) => WebGLTexture | null, color: [number, number, number], fuzziness: number): Selection | null {
  const g = getGpu();
  const { gl } = g;
  program ??= createProgram(gl, QUAD_VS, RANGE_FS);
  const p = program;
  gl.useProgram(p.program);
  gl.bindVertexArray(g.quad);
  gl.disable(gl.BLEND);
  gl.uniform4f(p.u.u_rect, 0, 0, T, T);
  gl.uniform4f(p.u.u_uv, 0, 0, 1, 1);
  gl.uniform2f(p.u.u_target, T, T);
  gl.uniform1f(p.u.u_flip, 1);
  gl.uniform1i(p.u.u_src, 0);
  gl.uniform3f(p.u.u_color, ...color);
  gl.uniform1f(p.u.u_fuzz, fuzziness);
  const tiles: MaskTile[] = new Array(doc.tileCount).fill(null);
  let any = false;
  for (let idx = 0; idx < doc.tileCount; idx++) {
    const src = source(idx);
    if (!src) continue;
    const tex = takeMaskTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    bindTarget(gl, tex, T, T);
    gl.bindTexture(gl.TEXTURE_2D, src);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    tiles[idx] = tex;
    any = true;
  }
  gl.bindTexture(gl.TEXTURE_2D, null);
  return any ? new Selection(tiles, { x: 0, y: 0, w: doc.width, h: doc.height }) : null;
}
