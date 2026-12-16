/*
 * The GLSL programs. Colours are premultiplied by alpha everywhere in
 * textures; blend formulas work on straight colour and premultiply again at
 * the end, following the W3C compositing spec (which is Photoshop's maths for
 * the separable modes):
 *
 *   co = as·(1−ab)·Cs + as·ab·B(Cb, Cs) + (1−as)·ab·Cb      αo = as + ab·(1−as)
 */

/** Draws the unit quad scaled to `u_rect` (target pixels), with texture coordinates from `u_uv`. */
export const QUAD_VS = `#version 300 es
in vec2 a_pos;
uniform vec4 u_rect;
uniform vec4 u_uv;
uniform vec2 u_target;
uniform float u_flip;
out vec2 v_uv;
out vec2 v_px;
void main() {
  vec2 p = u_rect.xy + a_pos * u_rect.zw;
  v_px = p;
  v_uv = u_uv.xy + a_pos * u_uv.zw;
  vec2 clip = p / u_target * 2.0 - 1.0;
  gl_Position = vec4(clip.x, clip.y * u_flip, 0.0, 1.0);
}`;

const BLEND_GLSL = `
float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
vec3 clipColor(vec3 c) {
  float l = lum(c);
  float n = min(c.r, min(c.g, c.b));
  float x = max(c.r, max(c.g, c.b));
  if (n < 0.0) c = l + (c - l) * l / max(l - n, 1e-6);
  if (x > 1.0) c = l + (c - l) * (1.0 - l) / max(x - l, 1e-6);
  return c;
}
vec3 setLum(vec3 c, float l) { return clipColor(c + (l - lum(c))); }
float sat(vec3 c) { return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)); }
vec3 setSat(vec3 c, float s) {
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float range = mx - mn;
  if (range <= 1e-6) return vec3(0.0);
  return (c - mn) * s / range;
}
float burn(float b, float s) { return b >= 1.0 ? 1.0 : (s <= 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b) / s)); }
float dodge(float b, float s) { return b <= 0.0 ? 0.0 : (s >= 1.0 ? 1.0 : min(1.0, b / (1.0 - s))); }
float softLight(float b, float s) {
  if (s <= 0.5) return b - (1.0 - 2.0 * s) * b * (1.0 - b);
  float d = b <= 0.25 ? ((16.0 * b - 12.0) * b + 4.0) * b : sqrt(b);
  return b + (2.0 * s - 1.0) * (d - b);
}
float hardLight(float b, float s) { return s <= 0.5 ? b * 2.0 * s : 1.0 - (1.0 - b) * (1.0 - (2.0 * s - 1.0)); }
float vivid(float b, float s) { return s <= 0.5 ? burn(b, 2.0 * s) : dodge(b, 2.0 * (s - 0.5)); }
float pinLight(float b, float s) { return s <= 0.5 ? min(b, 2.0 * s) : max(b, 2.0 * s - 1.0); }

vec3 blendColor(int m, vec3 b, vec3 s) {
  switch (m) {
    case 2: return min(b, s);
    case 3: return b * s;
    case 4: return vec3(burn(b.r, s.r), burn(b.g, s.g), burn(b.b, s.b));
    case 5: return max(b + s - 1.0, 0.0);
    case 6: return (s.r + s.g + s.b) < (b.r + b.g + b.b) ? s : b;
    case 7: return max(b, s);
    case 8: return b + s - b * s;
    case 9: return vec3(dodge(b.r, s.r), dodge(b.g, s.g), dodge(b.b, s.b));
    case 10: return min(b + s, 1.0);
    case 11: return (s.r + s.g + s.b) > (b.r + b.g + b.b) ? s : b;
    case 12: return vec3(hardLight(s.r, b.r), hardLight(s.g, b.g), hardLight(s.b, b.b));
    case 13: return vec3(softLight(b.r, s.r), softLight(b.g, s.g), softLight(b.b, s.b));
    case 14: return vec3(hardLight(b.r, s.r), hardLight(b.g, s.g), hardLight(b.b, s.b));
    case 15: return vec3(vivid(b.r, s.r), vivid(b.g, s.g), vivid(b.b, s.b));
    case 16: return clamp(b + 2.0 * s - 1.0, 0.0, 1.0);
    case 17: return vec3(pinLight(b.r, s.r), pinLight(b.g, s.g), pinLight(b.b, s.b));
    case 18: return step(1.0, b + s);
    case 19: return abs(b - s);
    case 20: return b + s - 2.0 * b * s;
    case 21: return max(b - s, 0.0);
    case 22: return vec3(s.r <= 0.0 ? (b.r > 0.0 ? 1.0 : 0.0) : min(b.r / s.r, 1.0),
                         s.g <= 0.0 ? (b.g > 0.0 ? 1.0 : 0.0) : min(b.g / s.g, 1.0),
                         s.b <= 0.0 ? (b.b > 0.0 ? 1.0 : 0.0) : min(b.b / s.b, 1.0));
    case 23: return setLum(setSat(s, sat(b)), lum(b));
    case 24: return setLum(setSat(b, sat(s)), lum(b));
    case 25: return setLum(s, lum(b));
    case 26: return setLum(b, lum(s));
    default: return s;
  }
}

float hash(vec2 p) {
  p = fract(p * vec2(443.897, 441.423));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
}

/** Source (premultiplied) blended onto backdrop (premultiplied) with mode m. */
vec4 composite(vec4 back, vec4 src, int m, vec2 px) {
  if (m == 1) {
    // Dissolve: each pixel is either fully the source or not there at all.
    src = hash(px) < src.a ? vec4(src.rgb / max(src.a, 1e-6), 1.0) : vec4(0.0);
  }
  float as = src.a;
  float ab = back.a;
  if (as <= 0.0) return back;
  vec3 cs = src.rgb / as;
  if (m <= 1 || ab <= 0.0) return src + back * (1.0 - as);
  vec3 cb = back.rgb / ab;
  vec3 mixed = blendColor(m, cb, cs);
  vec3 co = as * (1.0 - ab) * cs + as * ab * mixed + (1.0 - as) * ab * cb;
  return vec4(co, as + ab * (1.0 - as));
}

/**
 * A layer pixel with the stroke in progress applied: painted over it (mode 1), erased from it (2), or
 * moved towards the tool's own version of the pixel, the target (3: clone, heal, dodge and the like).
 */
vec4 applyStroke(vec4 layer, float coverage, int strokeMode, vec4 color, float opacity, vec4 target) {
  float a = clamp(coverage, 0.0, 1.0) * opacity;
  if (strokeMode == 2) return layer * (1.0 - a);
  if (strokeMode == 3) return layer + (target - layer) * a;
  float ca = a * color.a;
  return vec4(color.rgb * ca, ca) + layer * (1.0 - ca);
}
`;

/** The selection in this tile, for clipping strokes: kind 0 none (all paintable), 1 full, 2 the mask texture, 3 nothing selected here. */
const SEL_GLSL = `
uniform sampler2D u_sel;
uniform int u_selKind;
float selAt(ivec2 p) { return u_selKind == 2 ? texelFetch(u_sel, p, 0).r : (u_selKind == 3 ? 0.0 : 1.0); }
`;

/**
 * Composites one layer's tile onto the tile built so far. Backdrop, source and
 * stroke all cover exactly the target tile, so they're read texel for texel.
 */
export const COMPOSITE_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_backdrop;
uniform bool u_hasBackdrop;
uniform sampler2D u_src;
uniform bool u_hasSrc;
uniform sampler2D u_stroke;
uniform int u_strokeMode;
uniform vec4 u_strokeColor;
uniform float u_strokeOpacity;
uniform sampler2D u_strokeTarget;
uniform float u_opacity;
uniform int u_mode;
uniform vec2 u_origin;
uniform sampler2D u_float;
uniform bool u_hasFloat;
in vec2 v_uv;
in vec2 v_px;
out vec4 o;
${BLEND_GLSL}
${SEL_GLSL}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 back = u_hasBackdrop ? texelFetch(u_backdrop, p, 0) : vec4(0.0);
  vec4 src = u_hasSrc ? texelFetch(u_src, p, 0) : vec4(0.0);
  // Pixels being moved sit on top of their layer.
  if (u_hasFloat) {
    vec4 f = texelFetch(u_float, p, 0);
    src = f + src * (1.0 - f.a);
  }
  if (u_strokeMode > 0) src = applyStroke(src, texelFetch(u_stroke, p, 0).r * selAt(p), u_strokeMode, u_strokeColor, u_strokeOpacity, u_strokeMode == 3 ? texelFetch(u_strokeTarget, p, 0) : src);
  o = composite(back, src * u_opacity, u_mode, u_origin + v_px);
}`;

/** Bakes a finished stroke into a layer tile. */
export const MERGE_STROKE_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_src;
uniform bool u_hasSrc;
uniform sampler2D u_stroke;
uniform int u_strokeMode;
uniform vec4 u_strokeColor;
uniform float u_strokeOpacity;
uniform sampler2D u_strokeTarget;
in vec2 v_uv;
out vec4 o;
${BLEND_GLSL}
${SEL_GLSL}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 src = u_hasSrc ? texelFetch(u_src, p, 0) : vec4(0.0);
  o = applyStroke(src, texelFetch(u_stroke, p, 0).r * selAt(p), u_strokeMode, u_strokeColor, u_strokeOpacity, u_strokeMode == 3 ? texelFetch(u_strokeTarget, p, 0) : src);
}`;

/**
 * Brush dabs, instanced: each instance is one dab (centre x, y, radius, flow) in
 * tile pixels. Coverage builds up in a one-channel stroke tile with
 * dst = src + dst·(1 − src), so overlapping dabs approach full coverage.
 */
export const DAB_VS = `#version 300 es
in vec2 a_pos;
in vec4 a_dab;
uniform vec2 u_offset;
uniform vec2 u_target;
out vec2 v_px;
flat out vec4 v_dab;
void main() {
  float r = a_dab.z + 1.5;
  vec2 c = a_dab.xy - u_offset;
  vec2 p = c - vec2(r) + a_pos * 2.0 * r;
  v_px = p;
  v_dab = vec4(c, a_dab.zw);
  gl_Position = vec4(p / u_target * 2.0 - 1.0, 0.0, 1.0);
}`;

export const DAB_FS = `#version 300 es
precision highp float;
uniform float u_hardness;
uniform bool u_aliased;
in vec2 v_px;
flat in vec4 v_dab;
out vec4 o;
void main() {
  float d = length(v_px - v_dab.xy);
  float r = v_dab.z;
  float cov;
  if (u_aliased) {
    cov = d <= max(r, 0.5) ? 1.0 : 0.0;
  } else {
    float rr = max(r, 0.6);
    float area = (r * r) / (rr * rr);
    float edge = clamp(rr - d + 0.5, 0.0, 1.0);
    float inner = rr * u_hardness;
    float soft = u_hardness >= 0.995 ? 1.0 : 1.0 - smoothstep(inner, rr + 0.5, d);
    cov = edge * soft * area;
  }
  o = vec4(cov * v_dab.w);
}`;

/** Copies a texture (premultiplied), sampled with whatever filter it has. */
export const COPY_FS = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform float u_alpha;
in vec2 v_uv;
out vec4 o;
void main() { o = texture(u_tex, v_uv) * u_alpha; }`;

/** The transparency checkerboard, anchored to the image's top-left corner. */
export const CHECKER_FS = `#version 300 es
precision highp float;
uniform vec2 u_anchor;
uniform float u_size;
uniform vec3 u_light;
uniform vec3 u_dark;
uniform float u_screenH;
out vec4 o;
void main() {
  vec2 p = vec2(gl_FragCoord.x, u_screenH - gl_FragCoord.y) - u_anchor;
  vec2 c = floor(p / u_size);
  float k = mod(c.x + c.y, 2.0);
  o = vec4(mix(u_light, u_dark, k), 1.0);
}`;

/** A transform: source tile drawn through a 2×3 matrix (image pixels → image pixels) into a target tile. */
export const XFORM_VS = `#version 300 es
in vec2 a_pos;
uniform vec4 u_src;      // source tile rect in image pixels
uniform mat3 u_m;        // source image → target image
uniform vec2 u_offset;   // target tile origin
uniform vec2 u_target;
out vec2 v_uv;
void main() {
  vec2 p = (u_m * vec3(u_src.xy + a_pos * u_src.zw, 1.0)).xy - u_offset;
  v_uv = a_pos;
  gl_Position = vec4(p / u_target * 2.0 - 1.0, 0.0, 1.0);
}`;
