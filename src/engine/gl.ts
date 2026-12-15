/*
 * Small WebGL2 helpers: programs with their uniform locations looked up once,
 * one shared unit quad, and render targets.
 *
 * Coordinates: every texture and render target is addressed with y = 0 at the
 * top of the image. Rendering into a framebuffer keeps that orientation (row 0
 * of the target is the image's top row), so pixels never flip between passes;
 * only drawing to the screen flips (see `u_flip`).
 */

export type GL = WebGL2RenderingContext;

export interface Program {
  program: WebGLProgram;
  u: Record<string, WebGLUniformLocation>;
}

function compile(gl: GL, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader failed to compile: ${log}`);
  }
  return shader;
}

export function createProgram(gl: GL, vs: string, fs: string): Program {
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(program, 0, "a_pos");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`Program failed to link: ${gl.getProgramInfoLog(program)}`);
  }
  const u: Record<string, WebGLUniformLocation> = {};
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(program, i);
    if (!info) continue;
    const name = info.name.replace(/\[0\]$/, "");
    const loc = gl.getUniformLocation(program, info.name);
    if (loc) u[name] = loc;
  }
  return { program, u };
}

/** RGBA8 texture of the given size, uninitialised unless `clear`. */
export function createTexture(gl: GL, width: number, height: number, opts: { mipmaps?: boolean; format?: "rgba8" | "r8" } = {}): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  const levels = opts.mipmaps ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1;
  gl.texStorage2D(gl.TEXTURE_2D, levels, opts.format === "r8" ? gl.R8 : gl.RGBA8, width, height);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, opts.mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

/**
 * Framebuffers are cached per texture: binding a texture as a target is then
 * one call. The cache is weak, so a deleted texture's framebuffer goes with it
 * once `releaseTarget` is called.
 */
const fbos = new WeakMap<WebGLTexture, WebGLFramebuffer>();

export function bindTarget(gl: GL, tex: WebGLTexture, width: number, height: number) {
  let fbo = fbos.get(tex);
  if (!fbo) {
    fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    fbos.set(tex, fbo);
  } else {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  }
  gl.viewport(0, 0, width, height);
}

export function releaseTarget(gl: GL, tex: WebGLTexture) {
  const fbo = fbos.get(tex);
  if (fbo) {
    gl.deleteFramebuffer(fbo);
    fbos.delete(tex);
  }
}

export function deleteTexture(gl: GL, tex: WebGLTexture) {
  releaseTarget(gl, tex);
  gl.deleteTexture(tex);
}

/** The unit quad (0,0)–(1,1) as a triangle strip, in attribute 0. */
export function createQuad(gl: GL): WebGLVertexArrayObject {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  return vao;
}
