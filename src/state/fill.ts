/*
 * The paint bucket and the gradient tool: each makes one undo step on the active layer, inside the
 * selection when there is one.
 */

import { commit, tilesStep, type Doc, type Stroke } from "../engine/document";
import { getGpu, T, takeMaskTexture } from "../engine/context";
import { FilterPreview, filterTiles, type FilterSession } from "../engine/filter";
import { bindTarget } from "../engine/gl";
import { GRADIENT_KINDS, gradientDef, resolveStops } from "../engine/gradient";
import { bakeStroke, flushImage, releaseStroke } from "../engine/renderer";
import { FULL, magicWand } from "../engine/selection";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { app, type Rgba } from "./app";
import { afterEdit, changed, settle } from "./editor";
import { startSession } from "./filter";

const rgb = (c: Rgba): [number, number, number] => [c.r, c.g, c.b];

/** Whether the active layer can take paint; says why not when it can't. */
export function paintable(doc: Doc): boolean {
  if (!doc.target) return false;
  if (app.quickMask) {
    toast({ kind: "info", title: t("Quick mask is on"), description: t("Press Q to leave quick mask, then fill.") });
    return false;
  }
  if (!doc.target.visible) {
    toast({ kind: "warning", title: t("The layer is hidden"), description: t("Show it to paint on it.") });
    return false;
  }
  return true;
}

/** Fills the area round (x, y) whose colour is within the tolerance of the one there. */
export function bucketFill(doc: Doc, x: number, y: number, color: Rgba, opts: { global: boolean; sampleImage: boolean }) {
  const layer = doc.target;
  if (!layer || !paintable(doc)) return;
  settle(doc);
  let source: (idx: number) => WebGLTexture | null;
  if (opts.sampleImage) {
    flushImage(doc);
    source = (idx) => doc.comp[idx];
  } else {
    source = (idx) => layer.tiles[idx]?.tex() ?? null;
  }
  const hit = magicWand(doc, source, x, y, app.bucket.tolerance, opts.global);
  if (!hit) return;
  const { gl } = getGpu();
  const stroke: Stroke = { layerId: layer.id, mode: 1, color: [color.r / 255, color.g / 255, color.b / 255, color.a], opacity: app.bucket.opacity, tiles: new Map() };
  hit.tiles.forEach((m, idx) => {
    if (!m) return;
    let tex = m;
    if (m === FULL) {
      tex = takeMaskTexture();
      bindTarget(gl, tex, T, T);
      gl.clearColor(1, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    stroke.tiles.set(idx, tex as WebGLTexture);
  });
  const changes = bakeStroke(doc, stroke);
  for (const idx of stroke.tiles.keys()) doc.dirty.add(idx);
  releaseStroke(stroke);
  if (changes.size) commit(doc, tilesStep(doc, layer, changes, t("Paint bucket"), "paint-bucket"));
  afterEdit();
  changed();
}

/** A gradient being dragged out: previews on the canvas, and becomes one undo step when it ends. */
export class GradientDrag {
  private params: Record<string, number>;
  private shown = false;

  private constructor(
    private readonly session: FilterSession,
    private readonly preview: FilterPreview,
    readonly x0: number,
    readonly y0: number,
    reverse: boolean,
  ) {
    const g = app.gradient;
    this.params = {
      x0,
      y0,
      x1: x0,
      y1: y0,
      kind: GRADIENT_KINDS.indexOf(g.kind),
      transparency: g.transparency ? 1 : 0,
      // Nothing shows until the line has a length.
      opacity: 0,
      reverse: reverse ? 1 : 0,
    };
  }

  /** Starts at (x, y); the right button (`secondary`) reverses the gradient. Null when the layer can't take it. */
  static start(doc: Doc, x: number, y: number, secondary: boolean): GradientDrag | null {
    const layer = doc.target;
    if (!layer || !paintable(doc)) return null;
    settle(doc);
    const g = app.gradient;
    const def = gradientDef(resolveStops(g.stops, rgb(app.primary), rgb(app.secondary)));
    const s = startSession(doc, layer, def, { x0: x, y0: y, x1: x, y1: y, kind: 0, transparency: 0, opacity: 0, reverse: 0 });
    if (!s) return null;
    return new GradientDrag(s, new FilterPreview(s), x, y, g.reverse !== secondary);
  }

  /** The line's end; Shift keeps it to steps of 15°. */
  moveTo(x: number, y: number, snap: boolean, minLength: number): [number, number] {
    let dx = x - this.x0;
    let dy = y - this.y0;
    if (snap) {
      const step = Math.PI / 12;
      const a = Math.round(Math.atan2(dy, dx) / step) * step;
      const len = Math.hypot(dx, dy);
      dx = Math.cos(a) * len;
      dy = Math.sin(a) * len;
    }
    this.shown = Math.hypot(dx, dy) >= minLength;
    this.params = { ...this.params, x1: this.x0 + dx, y1: this.y0 + dy, opacity: this.shown ? app.gradient.opacity * 100 : 0 };
    this.preview.set(this.params);
    changed();
    return [this.x0 + dx, this.y0 + dy];
  }

  /** Puts the gradient into the layer (or drops it, `cancel`). */
  end(cancel = false) {
    this.preview.dispose();
    try {
      if (!cancel && this.shown && this.session.active) {
        const layer = this.session.doc.layer(this.session.layerId);
        const changes = filterTiles(this.session);
        if (layer && changes.size) commit(this.session.doc, tilesStep(this.session.doc, layer, changes, t("Gradient"), "blend"));
      }
    } finally {
      this.session.dispose();
    }
    afterEdit();
    changed();
  }
}
