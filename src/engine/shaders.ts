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

export const BLEND_GLSL = `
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
 * A layer pixel with the stroke in progress applied: painted over it (mode 1), erased from it (2),
 * moved towards the tool's own version of the pixel, the target (3: clone, heal, dodge and the like), or
 * painted with the dabs' own colours (4: colour jitter).
 */
vec4 applyStroke(vec4 layer, vec4 st, float sel, int strokeMode, vec4 color, float opacity, bool wet, vec4 target) {
  // Wet edges: the paint pools where the coverage falls away, and is thinner where it's full.
  float wetK = 1.0;
  if (wet) {
    float c = clamp(strokeMode == 4 ? st.a : st.r, 0.0, 1.0);
    wetK = c > 0.0 ? 0.45 + 0.55 * 4.0 * c * (1.0 - c) : 1.0;
  }
  if (strokeMode == 4) {
    // Dabs of their own colours: the tile holds the paint, premultiplied.
    vec4 paint = st * (sel * opacity * wetK);
    return paint + layer * (1.0 - paint.a);
  }
  float a = clamp(st.r, 0.0, 1.0) * sel * opacity * wetK;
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
uniform bool u_strokeWet;
uniform float u_opacity;
uniform int u_mode;
uniform bool u_lerp;
uniform bool u_clip;
uniform vec2 u_origin;
uniform sampler2D u_float;
uniform bool u_hasFloat;
// The layer mask: 0 none, 1 no pixels here (its fill decides), 2 a tile.
uniform int u_maskKind;
uniform sampler2D u_mask;
uniform float u_maskFill;
// The stroke being painted goes on the mask, not the layer.
uniform bool u_strokeOnMask;
// The vector mask: 0 none, 1 all inside, 2 a coverage tile, 3 all outside.
uniform int u_vmaskKind;
uniform sampler2D u_vmask;
// Shows the mask in grey instead of the layer.
uniform bool u_showMask;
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
  vec4 stroke = u_strokeMode > 0 ? texelFetch(u_stroke, p, 0) : vec4(0.0);
  if (u_strokeMode > 0 && !u_strokeOnMask) src = applyStroke(src, stroke, selAt(p), u_strokeMode, u_strokeColor, u_strokeOpacity, u_strokeWet, u_strokeMode == 3 ? texelFetch(u_strokeTarget, p, 0) : src);
  float m = 1.0;
  if (u_maskKind > 0) {
    vec4 mt = u_maskKind == 2 ? texelFetch(u_mask, p, 0) : vec4(0.0);
    if (u_strokeOnMask && u_strokeMode > 0) mt = applyStroke(mt, stroke, selAt(p), u_strokeMode, u_strokeColor, u_strokeOpacity, u_strokeWet, u_strokeMode == 3 ? texelFetch(u_strokeTarget, p, 0) : mt);
    // Its brightness over its fill.
    m = clamp(dot(mt.rgb, vec3(0.2126, 0.7152, 0.0722)) + (1.0 - mt.a) * u_maskFill, 0.0, 1.0);
  }
  if (u_vmaskKind == 2) m *= texelFetch(u_vmask, p, 0).r;
  else if (u_vmaskKind == 3) m = 0.0;
  if (u_showMask) {
    o = vec4(vec3(m), 1.0);
    return;
  }
  // A pass-through group's opacity: its layers already blended into the backdrop.
  if (u_lerp) o = mix(back, src, u_opacity * m);
  else if (u_clip) {
    // Clipped: blended over the base as if it were opaque, then cut to the base's own coverage.
    float ab = back.a;
    vec4 opaque = ab > 0.0 ? vec4(back.rgb / ab, 1.0) : vec4(0.0);
    o = composite(opaque, src * (u_opacity * m), u_mode, u_origin + v_px) * ab;
  } else o = composite(back, src * (u_opacity * m), u_mode, u_origin + v_px);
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
uniform bool u_strokeWet;
in vec2 v_uv;
out vec4 o;
${BLEND_GLSL}
${SEL_GLSL}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 src = u_hasSrc ? texelFetch(u_src, p, 0) : vec4(0.0);
  o = applyStroke(src, texelFetch(u_stroke, p, 0), selAt(p), u_strokeMode, u_strokeColor, u_strokeOpacity, u_strokeWet, u_strokeMode == 3 ? texelFetch(u_strokeTarget, p, 0) : src);
}`;

/**
 * Brush dabs, instanced: each instance is one dab (centre x, y, radius, flow in image pixels; angle and
 * roundness; colour). Coverage builds up in a one-channel stroke tile with dst = src + dst·(1 − src), so
 * overlapping dabs approach full coverage; a stroke whose dabs have colours of their own builds up
 * premultiplied colour in an RGBA tile the same way.
 */
export const DAB_VS = `#version 300 es
in vec2 a_pos;
in vec4 a_dab;
in vec4 a_shape;
in vec4 a_color;
uniform vec2 u_offset;
uniform vec2 u_target;
uniform float u_reach;
out vec2 v_px;
flat out vec4 v_dab;
flat out vec4 v_shape;
flat out vec4 v_color;
void main() {
  float r = a_dab.z * u_reach + 1.5;
  vec2 c = a_dab.xy - u_offset;
  vec2 p = c - vec2(r) + a_pos * 2.0 * r;
  v_px = p;
  v_dab = vec4(c, a_dab.zw);
  v_shape = a_shape;
  v_color = a_color;
  gl_Position = vec4(p / u_target * 2.0 - 1.0, 0.0, 1.0);
}`;

export const DAB_FS = `#version 300 es
precision highp float;
uniform float u_hardness;
uniform bool u_aliased;
// 0 round, 1 square, 2 image
uniform int u_tip;
uniform sampler2D u_tipTex;
uniform float u_grain;
uniform float u_grainScale;
uniform float u_dual;
uniform bool u_rgba;
uniform vec2 u_offset;
in vec2 v_px;
flat in vec4 v_dab;
flat in vec4 v_shape;
flat in vec4 v_color;
out vec4 o;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash(i), b = hash(i + vec2(1.0, 0.0)), c = hash(i + vec2(0.0, 1.0)), d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// The hardness falloff, by distance d from the centre of a tip of radius r.
float falloff(float d, float r) {
  float rr = max(r, 0.6);
  float area = (r * r) / (rr * rr);
  float edge = clamp(rr - d + 0.5, 0.0, 1.0);
  float inner = rr * u_hardness;
  float soft = u_hardness >= 0.995 ? 1.0 : 1.0 - smoothstep(inner, rr + 0.5, d);
  return edge * soft * area;
}

void main() {
  vec2 d = v_px - v_dab.xy;
  float r = v_dab.z;
  float cov;
  if (u_aliased) {
    cov = length(d) <= max(r, 0.5) ? 1.0 : 0.0;
  } else {
    // Into the tip's own frame: turned by its angle (y is down in the image), squashed by its roundness.
    float ca = cos(v_shape.x), sa = sin(v_shape.x);
    vec2 q = vec2(d.x * ca - d.y * sa, d.x * sa + d.y * ca);
    float round_ = max(v_shape.y, 0.05);
    vec2 qs = vec2(q.x, q.y / round_);
    if (u_tip == 0) {
      cov = falloff(length(qs), r);
    } else if (u_tip == 1) {
      cov = falloff(max(abs(qs.x), abs(qs.y)), r);
    } else {
      vec2 uv = qs / (2.0 * max(r, 0.5)) + 0.5;
      cov = (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) ? 0.0 : texture(u_tipTex, uv).r;
    }
    vec2 img = v_px + u_offset;
    if (u_grain > 0.0) {
      vec2 g = img / max(u_grainScale, 1.0);
      float n = vnoise(g) * 0.55 + vnoise(g * 2.7 + 13.1) * 0.3 + vnoise(g * 7.3 + 5.7) * 0.15;
      cov *= mix(1.0, smoothstep(0.25, 0.75, n), u_grain);
    }
    if (u_dual > 0.0) {
      // A second tip's dots, scattered on a grid of cells its size: the paint shows only where they fall.
      vec2 cell = floor(img / u_dual);
      float m = 0.0;
      for (int y = -1; y <= 1; y++)
        for (int x = -1; x <= 1; x++) {
          vec2 c = cell + vec2(x, y);
          vec2 centre = (c + vec2(hash(c), hash(c + 17.0))) * u_dual;
          float rad = u_dual * (0.3 + 0.35 * hash(c + 31.0));
          m = max(m, 1.0 - smoothstep(rad - 1.0, rad, length(img - centre)));
        }
      cov *= m;
    }
  }
  float a = cov * v_dab.w;
  o = u_rgba ? vec4(v_color.rgb, 1.0) * a : vec4(a);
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

/** A transform: source tile drawn through a 3×3 matrix (image pixels → image pixels, perspective too) into a target tile. */
export const XFORM_VS = `#version 300 es
in vec2 a_pos;
uniform vec4 u_src;      // source tile rect in image pixels
uniform mat3 u_m;        // source image → target image
uniform vec2 u_offset;   // target tile origin
uniform vec2 u_target;
out vec2 v_uv;
void main() {
  vec3 q = u_m * vec3(u_src.xy + a_pos * u_src.zw, 1.0);
  vec2 p = q.xy / q.z - u_offset;
  v_uv = a_pos;
  // w carried through, so the texture is interpolated along the perspective.
  gl_Position = vec4((p / u_target * 2.0 - 1.0) * q.z, 0.0, q.z);
}`;
