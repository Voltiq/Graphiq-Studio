/*
 * The retouch tools: clone stamp, healing brush, spot healing brush, patch, red-eye, and the tone brushes
 * (recolour, dodge, burn, sponge, blur and sharpen). Each is a brush stroke in mode 3, moving the layer
 * towards a target: the picture read from elsewhere (clone), that picture corrected to blend in
 * (healing), or the layer's own pixels changed in place (red-eye and the tone brushes). Every stroke is
 * one undo step.
 */

import { StrokeSession, type DabSettings } from "../engine/brush";
import { getGpu, giveTileTexture, T, takeMaskTexture } from "../engine/context";
import type { Doc } from "../engine/document";
import { bindTarget } from "../engine/gl";
import { findSource, heal, pushPull } from "../engine/heal";
import { grow, readMask, readRect, ShiftTarget, Snapshot, tileWithRect } from "../engine/retouch";
import { FULL, tightBounds, type Rect } from "../engine/selection";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { app, type RetouchSettings, type ToolId } from "./app";
import { afterEdit, changed, settle } from "./editor";

/** Where the clone stamp and healing brush copy from, per document: the point Ctrl+clicked, and the offset once a stroke fixed it. */
const sources = new WeakMap<Doc, { x: number; y: number; offset: [number, number] | null }>();

export function setSource(doc: Doc, x: number, y: number) {
  sources.set(doc, { x: Math.round(x), y: Math.round(y), offset: null });
}

/** Where the source is for a brush at (x, y), to mark it on the canvas; null without a source. */
export function sourceMark(doc: Doc, x: number, y: number, s: RetouchSettings): [number, number] | null {
  const src = sources.get(doc);
  if (!src) return null;
  if (src.offset && s.aligned) return [x + src.offset[0], y + src.offset[1]];
  return [src.x, src.y];
}

const LABELS: Partial<Record<ToolId, [string, string]>> = {
  clone: ["Clone stamp", "stamp"],
  heal: ["Healing brush", "heart-pulse"],
  "spot-heal": ["Spot healing", "bandage"],
  "red-eye": ["Red-eye", "scan-eye"],
  patch: ["Patch", "square-dashed-bottom"],
  recolor: ["Recolour", "replace"],
  dodge: ["Dodge", "lollipop"],
  burn: ["Burn", "flame"],
  sponge: ["Sponge", "cuboid"],
  "blur-brush": ["Blur brush", "droplet"],
  "sharpen-brush": ["Sharpen brush", "triangle"],
};

/** Tools that change the layer's own pixels where they paint, rather than copy from elsewhere. */
const IN_PLACE = new Set<ToolId>(["red-eye", "recolor", "dodge", "burn", "sponge", "blur-brush", "sharpen-brush"]);

// How much each tone range is weighed at luminance l (u_v.x: 0 shadows, 1 midtones, 2 highlights).
const TONE = `float luma(vec3 s) { return dot(s, vec3(0.2126, 0.7152, 0.0722)); }
float toneWeight(float l) {
  if (u_v.x < 0.5) return 1.0 - smoothstep(0.0, 0.6, l);
  if (u_v.x > 1.5) return smoothstep(0.4, 1.0, l);
  return 1.0 - pow(abs(2.0 * l - 1.0), 2.0);
}`;

/** Lightens, by the tone range: towards white along a screen curve. */
const DODGE = `${TONE}
vec4 effect(vec4 c, ivec2 g) {
  if (c.a <= 0.0) return c;
  vec3 s = c.rgb / c.a;
  vec3 r = s + (1.0 - s) * 0.5 * toneWeight(luma(s));
  return vec4(r * c.a, c.a);
}`;

/** Darkens, by the tone range: towards black along a multiply curve. */
const BURN = `${TONE}
vec4 effect(vec4 c, ivec2 g) {
  if (c.a <= 0.0) return c;
  vec3 s = c.rgb / c.a;
  vec3 r = s * (1.0 - 0.5 * toneWeight(luma(s)));
  return vec4(r * c.a, c.a);
}`;

/** Takes colour away (towards grey of the same luminance), or with u_v.y adds it. */
const SPONGE = `float luma(vec3 s) { return dot(s, vec3(0.2126, 0.7152, 0.0722)); }
vec4 effect(vec4 c, ivec2 g) {
  if (c.a <= 0.0) return c;
  vec3 s = c.rgb / c.a;
  float l = luma(s);
  vec3 r = clamp(mix(vec3(l), s, u_v.y > 0.5 ? 1.8 : 0.15), 0.0, 1.0);
  return vec4(r * c.a, c.a);
}`;

/**
 * Recolour: colours near the reference (u_w.rgb, within u_v.w) shift by the difference to the new colour
 * (u_v.rgb), keeping their shading.
 */
const RECOLOR = `vec4 effect(vec4 c, ivec2 g) {
  if (c.a <= 0.0) return c;
  vec3 s = c.rgb / c.a;
  float d = length(s - u_w.rgb) / sqrt(3.0);
  float tol = max(u_v.w, 0.001);
  float k = 1.0 - smoothstep(tol * 0.6, tol, d);
  vec3 r = clamp(s + (u_v.rgb - u_w.rgb) * k, 0.0, 1.0);
  return vec4(r * c.a, c.a);
}`;

// A wide, soft blur of the snapshot round g: 9 × 9 taps two pixels apart, weighed like a Gaussian.
const BLURRED = `vec4 blurred(ivec2 g) {
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  for (int y = -4; y <= 4; y++)
    for (int x = -4; x <= 4; x++) {
      float w = exp(-float(x * x + y * y) / 8.0);
      acc += fetchAt(g + u_shift + ivec2(x, y) * 2) * w;
      wsum += w;
    }
  return acc / wsum;
}`;

const BLUR = `${BLURRED}
vec4 effect(vec4 c, ivec2 g) { return blurred(g); }`;

/** Sharpens: an unsharp mask on a small radius, kept within the colour's alpha. */
const SHARPEN = `vec4 effect(vec4 c, ivec2 g) {
  vec4 b = vec4(0.0);
  float wsum = 0.0;
  for (int y = -2; y <= 2; y++)
    for (int x = -2; x <= 2; x++) {
      float w = exp(-float(x * x + y * y) / 2.0);
      b += fetchAt(g + u_shift + ivec2(x, y)) * w;
      wsum += w;
    }
  b /= wsum;
  vec4 r = c + (c - b) * 1.2;
  r.a = clamp(r.a, 0.0, 1.0);
  return vec4(clamp(r.rgb, 0.0, r.a), r.a);
}`;

/** The effect and its values for an in-place tool. */
function inPlace(doc: Doc, tool: ToolId, s: RetouchSettings, read: Snapshot, x: number, y: number): [string, number[]] {
  switch (tool) {
    case "red-eye":
      return [RED_EYE, [s.darken]];
    case "dodge":
    case "burn": {
      const range = s.range === "shadows" ? 0 : s.range === "highlights" ? 2 : 1;
      return [tool === "dodge" ? DODGE : BURN, [range]];
    }
    case "sponge":
      return [SPONGE, [0, s.saturate ? 1 : 0]];
    case "blur-brush":
      return [BLUR, []];
    case "sharpen-brush":
      return [SHARPEN, []];
    default: {
      // Recolour: the secondary colour, or the one under the first dab, becomes the primary.
      const p = app.primary;
      let ref = [app.secondary.r / 255, app.secondary.g / 255, app.secondary.b / 255];
      if (s.sampleOnce) {
        const px = readRect(doc, (idx) => read.tile(idx), { x: Math.max(0, Math.min(doc.width - 1, Math.floor(x))), y: Math.max(0, Math.min(doc.height - 1, Math.floor(y))), w: 1, h: 1 });
        if (px[3]) ref = [px[0] / px[3], px[1] / px[3], px[2] / px[3]];
      }
      return [RECOLOR, [p.r / 255, p.g / 255, p.b / 255, s.tolerance, ref[0], ref[1], ref[2], 0]];
    }
  }
}

/** The red-eye effect: red that stands out from green and blue loses it, and the pupil darkens. */
const RED_EYE = `vec4 effect(vec4 c, ivec2 g) {
  if (c.a <= 0.0) return c;
  vec3 s = c.rgb / c.a;
  float other = max(s.g, s.b);
  float red = smoothstep(0.08, 0.3, s.r - other) * smoothstep(0.15, 0.35, s.r);
  vec3 fixedRgb = vec3(min(s.r, (s.g + s.b) * 0.5), s.g, s.b) * (1.0 - u_v.x * 0.8);
  return vec4(mix(s, fixedRgb, red) * c.a, c.a);
}`;

function dabs(s: RetouchSettings): DabSettings {
  return {
    size: s.size,
    hardness: s.hardness,
    flow: s.flow,
    spacing: s.spacing,
    smoothing: s.smoothing,
    pressureSize: s.pressureSize,
    pressureFlow: s.pressureFlow,
    aliased: false,
  };
}

/** Whether (x, y) is inside the selection (more than half selected). */
export function insideSelection(doc: Doc, x: number, y: number): boolean {
  const sel = doc.selection;
  if (!sel || x < 0 || y < 0 || x >= doc.width || y >= doc.height) return false;
  return readMask(doc, (idx) => sel.tiles[idx] ?? null, { x: Math.floor(x), y: Math.floor(y), w: 1, h: 1 })[0] >= 128;
}

/** A retouch stroke being painted. */
export class RetouchStroke {
  private constructor(
    readonly tool: ToolId,
    readonly doc: Doc,
    readonly session: StrokeSession,
    private readonly target: ShiftTarget | null,
    private readonly own: Snapshot,
    private readonly read: Snapshot,
    private readonly s: RetouchSettings,
  ) {}

  /** The source is `shift` away from the brush (clone and healing); null when the stroke has none. */
  get shift(): [number, number] | null {
    return this.target && !IN_PLACE.has(this.tool) ? this.target.shift : null;
  }

  /**
   * Starts a stroke with `tool` at (x, y); null (with a message) when it can't start: the layer is
   * hidden, or the clone stamp has no source yet.
   */
  static start(doc: Doc, tool: ToolId, x: number, y: number, s: RetouchSettings): RetouchStroke | null {
    const layer = doc.target;
    if (!layer) return null;
    if (app.quickMask) {
      toast({ kind: "info", title: t("Quick mask is on"), description: t("Press Q to leave quick mask first.") });
      return null;
    }
    if (!layer.visible) {
      toast({ kind: "warning", title: t("The layer is hidden"), description: t("Show it to paint on it.") });
      return null;
    }
    let shift: [number, number] = [0, 0];
    if (tool === "clone" || tool === "heal") {
      const src = sources.get(doc);
      if (!src) {
        toast({ kind: "info", title: t("Pick a source first"), description: t("Ctrl+click where to copy from, then paint.") });
        return null;
      }
      if (!src.offset || !s.aligned) src.offset = [src.x - Math.round(x), src.y - Math.round(y)];
      shift = src.offset;
    }
    settle(doc);
    const own = new Snapshot(doc, layer, false);
    const read = s.sampleAll && !IN_PLACE.has(tool) ? new Snapshot(doc, layer, true) : own;
    let target: ShiftTarget | null = null;
    let session: StrokeSession;
    if (tool === "spot-heal") {
      // Shown as a dark wash while painting; healed when the stroke ends.
      session = new StrokeSession(doc, layer.id, 1, [0.12, 0.1, 0.16, 0.55], 1, dabs(s));
    } else {
      const [effect, values] = IN_PLACE.has(tool) ? inPlace(doc, tool, s, read, x, y) : [undefined, []];
      target = new ShiftTarget(read, effect);
      target.shift = shift;
      target.values = values;
      session = new StrokeSession(doc, layer.id, 3, [0, 0, 0, 1], s.opacity, dabs(s), false, target.tile);
    }
    const stroke = new RetouchStroke(tool, doc, session, target, own, read, s);
    session.add(x, y, 1);
    return stroke;
  }

  add(x: number, y: number, pressure: number) {
    this.session.add(x, y, pressure);
  }

  /** Ends the stroke as one undo step (or drops it, `cancel`). */
  end(cancel = false) {
    try {
      if (cancel) {
        this.session.cancel();
        return;
      }
      this.session.finish();
      if (this.tool === "heal") this.healInto(this.target!, this.target!.shift);
      else if (this.tool === "spot-heal") this.spotHeal();
      const [label, icon] = LABELS[this.tool]!;
      this.session.end(t(label), icon);
    } finally {
      this.target?.release();
      this.spotTarget?.release();
      if (this.read !== this.own) this.read.release();
      this.own.release();
      afterEdit();
      changed();
    }
  }

  /** The box to heal: the stroke's, with room round it for the edge to match. */
  private healRect(): Rect | null {
    const b = this.session.bounds();
    return b ? grow(this.doc, b, Math.max(4, this.s.size * 0.2)) : null;
  }

  /**
   * Writes the healed pixels into the target, for the stroke's coverage to blend in. With all layers
   * sampled, the destination is the merged picture too, so healing onto an empty layer works.
   */
  private healInto(target: ShiftTarget, shift: [number, number]) {
    const rect = this.healRect();
    if (!rect || !rect.w || !rect.h) return;
    const stroke = this.session.stroke;
    const mask = readMask(this.doc, (idx) => stroke.tiles.get(idx) ?? null, rect);
    const dst = readRect(this.doc, (idx) => this.read.tile(idx), rect);
    const src = readRect(this.doc, (idx) => this.read.tile(idx), { ...rect, x: rect.x + shift[0], y: rect.y + shift[1] });
    writeTargets(this.doc, target, this.own, stroke.tiles.keys(), heal(dst, src, mask, rect.w, rect.h), rect);
  }

  /** Spot healing: finds a source round the stroke whose surroundings match, then heals from it. */
  private spotHeal() {
    const b = this.session.bounds();
    if (!b) return;
    const stroke = this.session.stroke;
    const size = Math.max(b.w, b.h);
    const search = grow(this.doc, b, size * 2.4 + 8);
    const img = readRect(this.doc, (idx) => this.read.tile(idx), search);
    const mask = readMask(this.doc, (idx) => stroke.tiles.get(idx) ?? null, search);
    const target = new ShiftTarget(this.own);
    const rect = this.healRect()!;
    const off = findSource(img, mask, search.w, search.h);
    let healed: Uint8ClampedArray;
    const dst = readRect(this.doc, (idx) => this.read.tile(idx), rect);
    const inner = readMask(this.doc, (idx) => stroke.tiles.get(idx) ?? null, rect);
    if (off) {
      const src = readRect(this.doc, (idx) => this.read.tile(idx), { ...rect, x: rect.x + off[0], y: rect.y + off[1] });
      healed = heal(dst, src, inner, rect.w, rect.h);
    } else {
      // Nowhere to copy from (a small canvas, say): fill smoothly from round the area.
      const n = rect.w * rect.h;
      const v = new Float32Array(n * 4);
      const wt = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        if (inner[i]) continue;
        wt[i] = 1;
        for (let c = 0; c < 4; c++) v[i * 4 + c] = dst[i * 4 + c];
      }
      const f = pushPull(v, wt, rect.w, rect.h, 4);
      healed = new Uint8ClampedArray(n * 4);
      for (let i = 0; i < n * 4; i++) healed[i] = f[i];
    }
    writeTargets(this.doc, target, this.own, stroke.tiles.keys(), healed, rect);
    // From here the stroke blends the healed pixels in, at full strength.
    stroke.mode = 3;
    stroke.opacity = this.s.opacity;
    stroke.target = target.tile;
    this.spotTarget = target;
  }

  private spotTarget: ShiftTarget | null = null;
}

/** Puts `pixels` (covering `rect`) into the target's tiles for the stroke, over the layer as it was. */
function writeTargets(doc: Doc, target: ShiftTarget, own: Snapshot, tiles: Iterable<number>, pixels: Uint8ClampedArray, rect: Rect) {
  for (const idx of tiles) {
    const old = target.override.get(idx);
    target.override.set(idx, tileWithRect(doc, own.tile(idx), idx, pixels, rect));
    if (old) giveTileTexture(old);
  }
}

/**
 * The patch tool: the selected area, dragged to where its replacement comes from. While the drag goes on
 * the area shows the pixels from there; letting go heals them in.
 */
export class PatchDrag {
  private constructor(
    readonly doc: Doc,
    private readonly session: StrokeSession,
    private readonly target: ShiftTarget,
    private readonly own: Snapshot,
    private readonly read: Snapshot,
    readonly box: Rect,
    private readonly start: [number, number],
  ) {}

  static begin(doc: Doc, x: number, y: number, sampleAll: boolean): PatchDrag | null {
    const layer = doc.target;
    const sel = doc.selection;
    if (!layer || !sel) return null;
    if (!layer.visible) {
      toast({ kind: "warning", title: t("The layer is hidden"), description: t("Show it to patch it.") });
      return null;
    }
    const box = tightBounds(doc, sel);
    if (!box) return null;
    settle(doc);
    const own = new Snapshot(doc, layer, false);
    const read = sampleAll ? new Snapshot(doc, layer, true) : own;
    const target = new ShiftTarget(read);
    const session = new StrokeSession(doc, layer.id, 3, [0, 0, 0, 1], 1, dabs(app.clone), false, target.tile);
    // The stroke covers the selection: its tiles are copies of the selection's mask.
    const { gl } = getGpu();
    sel.tiles.forEach((m, idx) => {
      if (!m) return;
      const tex = takeMaskTexture();
      bindTarget(gl, tex, T, T);
      if (m === FULL) {
        gl.clearColor(1, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      } else {
        const fb = gl.createFramebuffer()!;
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, m, 0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, T, T);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.deleteFramebuffer(fb);
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
      session.stroke.tiles.set(idx, tex);
      doc.dirty.add(idx);
    });
    if (!session.stroke.tiles.size) {
      session.cancel();
      own.release();
      if (read !== own) read.release();
      return null;
    }
    return new PatchDrag(doc, session, target, own, read, box, [x, y]);
  }

  /** Where the replacement comes from, as an offset from the selection. */
  get shift(): [number, number] {
    return this.target.shift;
  }

  moveTo(x: number, y: number) {
    const shift: [number, number] = [Math.round(x - this.start[0]), Math.round(y - this.start[1])];
    if (shift[0] === this.target.shift[0] && shift[1] === this.target.shift[1]) return;
    this.target.shift = shift;
    this.target.reset();
    for (const idx of this.session.stroke.tiles.keys()) this.doc.dirty.add(idx);
    changed();
  }

  end(cancel = false) {
    try {
      if (cancel || (!this.target.shift[0] && !this.target.shift[1])) {
        this.session.cancel();
        return;
      }
      const stroke = this.session.stroke;
      const rect = grow(this.doc, this.box, 4);
      const sel = this.doc.selection;
      const mask = readMask(this.doc, (idx) => sel?.tiles[idx] ?? null, rect);
      const dst = readRect(this.doc, (idx) => this.read.tile(idx), rect);
      const shift = this.target.shift;
      const src = readRect(this.doc, (idx) => this.read.tile(idx), { ...rect, x: rect.x + shift[0], y: rect.y + shift[1] });
      writeTargets(this.doc, this.target, this.own, stroke.tiles.keys(), heal(dst, src, mask, rect.w, rect.h), rect);
      this.session.end(t("Patch"), "square-dashed-bottom");
    } finally {
      this.target.release();
      if (this.read !== this.own) this.read.release();
      this.own.release();
      afterEdit();
      changed();
    }
  }
}
