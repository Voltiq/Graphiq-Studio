/*
 * The one WebGL2 context every document draws with, its programs, and a pool
 * of tile-sized textures. The canvas lives as long as the app; the viewport
 * component moves it into place.
 */

import { createProgram, createQuad, createTexture, deleteTexture, type GL, type Program } from "./gl";
import { CHECKER_FS, COMPOSITE_FS, COPY_FS, DAB_FS, DAB_VS, MERGE_STROKE_FS, QUAD_VS, XFORM_VS } from "./shaders";

/** Tile edge in pixels. Layers, strokes and the composite all use the same grid. */
export const T = 512;
export const TILE_BYTES = T * T * 4;

export interface Gpu {
  gl: GL;
  canvas: HTMLCanvasElement;
  quad: WebGLVertexArrayObject;
  dabVao: WebGLVertexArrayObject;
  dabBuffer: WebGLBuffer;
  composite: Program;
  merge: Program;
  dab: Program;
  copy: Program;
  checker: Program;
  xform: Program;
  maxTexture: number;
  renderer: string;
}

let gpu: Gpu | null = null;

/** Free textures, kept for reuse: creating and deleting textures stalls the driver. */
const freeRgba: WebGLTexture[] = [];
const freeR8: WebGLTexture[] = [];
const FREE_KEEP = 96;

export const memory = { tiles: 0, peak: 0 };

let frame: { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number } | null = null;

/**
 * Binds where a frame is drawn: a texture the size of the canvas. The canvas itself is drawn to only by
 * presentFrame, in one copy: drawn straight onto it, a frame (which starts by clearing) could be seen
 * half done, and painting flickered.
 */
export function bindFrame(gl: WebGL2RenderingContext, w: number, h: number) {
  if (!frame || frame.w !== w || frame.h !== h) {
    if (frame) {
      gl.deleteFramebuffer(frame.fbo);
      gl.deleteTexture(frame.tex);
    }
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    gl.bindTexture(gl.TEXTURE_2D, null);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    frame = { tex, fbo, w, h };
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame.fbo);
  gl.viewport(0, 0, w, h);
}

/** Copies the frame bindFrame was drawn into onto the canvas. */
export function presentFrame(gl: WebGL2RenderingContext) {
  if (!frame) return;
  gl.disable(gl.SCISSOR_TEST);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, frame.fbo);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
  gl.blitFramebuffer(0, 0, frame.w, frame.h, 0, 0, frame.w, frame.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

export function getGpu(): Gpu {
  if (gpu) return gpu;
  const canvas = document.createElement("canvas");
  canvas.className = "gl-canvas";
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: "high-performance",
    // Not desynchronized (low latency): in WebView2 that canvas is sometimes shown on a path that ignores
    // its transparency, so the pasteboard around the picture went black (just after a new image, or with
    // the picture empty) and showed an old frame.
  });
  if (!gl) throw new Error("This PC's graphics don't support WebGL 2, which Graphiq Studio needs.");
  const quad = createQuad(gl);

  // Dabs: the unit quad plus three vec4s per instance.
  const dabVao = gl.createVertexArray()!;
  gl.bindVertexArray(dabVao);
  const qbuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, qbuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const dabBuffer = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, dabBuffer);
  // Per dab: place and size, shape, colour (DAB_STRIDE floats).
  for (let i = 0; i < 3; i++) {
    gl.enableVertexAttribArray(1 + i);
    gl.vertexAttribPointer(1 + i, 4, gl.FLOAT, false, 48, i * 16);
    gl.vertexAttribDivisor(1 + i, 1);
  }
  gl.bindVertexArray(null);

  const dab = (() => {
    const p = gl.createProgram()!;
    const vs = gl.createShader(gl.VERTEX_SHADER)!;
    gl.shaderSource(vs, DAB_VS);
    gl.compileShader(vs);
    const fs = gl.createShader(gl.FRAGMENT_SHADER)!;
    gl.shaderSource(fs, DAB_FS);
    gl.compileShader(fs);
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.bindAttribLocation(p, 0, "a_pos");
    gl.bindAttribLocation(p, 1, "a_dab");
    gl.bindAttribLocation(p, 2, "a_shape");
    gl.bindAttribLocation(p, 3, "a_color");
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`Brush program: ${gl.getProgramInfoLog(p)} ${gl.getShaderInfoLog(vs)} ${gl.getShaderInfoLog(fs)}`);
    const u: Record<string, WebGLUniformLocation> = {};
    for (const name of ["u_offset", "u_target", "u_hardness", "u_aliased", "u_reach", "u_tip", "u_tipTex", "u_grain", "u_grainScale", "u_dual", "u_rgba"]) {
      const loc = gl.getUniformLocation(p, name);
      if (loc) u[name] = loc;
    }
    return { program: p, u };
  })();

  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  gpu = {
    gl,
    canvas,
    quad,
    dabVao,
    dabBuffer,
    composite: createProgram(gl, QUAD_VS, COMPOSITE_FS),
    merge: createProgram(gl, QUAD_VS, MERGE_STROKE_FS),
    dab,
    copy: createProgram(gl, QUAD_VS, COPY_FS),
    checker: createProgram(gl, QUAD_VS, CHECKER_FS),
    xform: createProgram(gl, XFORM_VS, COPY_FS),
    maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    renderer: debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : "WebGL 2",
  };
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  return gpu;
}

/** A tile-sized RGBA texture from the pool; its contents are undefined. */
export function takeTileTexture(): WebGLTexture {
  const { gl } = getGpu();
  memory.tiles++;
  memory.peak = Math.max(memory.peak, memory.tiles);
  const tex = freeRgba.pop();
  if (tex) return tex;
  const t = createTexture(gl, T, T);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  return t;
}

/**
 * Returns a tile texture to the pool. The pool grows as far as it needs to while something is
 * replacing many tiles frame after frame (a big shape being dragged), and is trimmed back once that
 * has been quiet for a moment.
 */
export function giveTileTexture(tex: WebGLTexture) {
  memory.tiles--;
  freeRgba.push(tex);
  if (freeRgba.length > FREE_KEEP && !trimTimer) trimTimer = window.setTimeout(trimPool, 1500);
}

let trimTimer = 0;
function trimPool() {
  trimTimer = 0;
  const { gl } = getGpu();
  while (freeRgba.length > FREE_KEEP) deleteTexture(gl, freeRgba.pop()!);
}

/** A tile-sized one-channel texture for stroke coverage. */
export function takeMaskTexture(): WebGLTexture {
  const tex = freeR8.pop();
  if (tex) return tex;
  const { gl } = getGpu();
  const t = createTexture(gl, T, T, { format: "r8" });
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  return t;
}

export function giveMaskTexture(tex: WebGLTexture) {
  if (freeR8.length < FREE_KEEP) freeR8.push(tex);
  else deleteTexture(getGpu().gl, tex);
}
