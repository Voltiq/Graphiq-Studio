/*
 * Turns pointer input into brush dabs. Points come in image pixels with a
 * pressure; dabs are laid along the path at a fixed spacing (a share of the
 * diameter), with size and flow following the pressure, and optional
 * smoothing that lets the brush trail the pointer on a short string.
 *
 * As in Photoshop, flow is how much each dab adds and opacity caps the whole
 * stroke: coverage builds up in the stroke's own tiles and the stroke is shown
 * over its layer at the stroke opacity until it ends, when it's baked in.
 */

import type { Doc, Stroke } from "./document";
import { tilesStep, commit, selectionStep } from "./document";
import { bakeStroke, drawDabs, releaseStroke } from "./renderer";
import { bakeMaskStroke } from "./selection";

export interface DabSettings {
  size: number;
  hardness: number;
  flow: number;
  spacing: number;
  smoothing: number;
  pressureSize: boolean;
  pressureFlow: boolean;
  /** Hard pixels, no anti-aliasing (the pencil). */
  aliased: boolean;
}

interface Point {
  x: number;
  y: number;
  p: number;
}

/** Lays dabs along a path; pure, so it can be tested without a GPU. */
export class DabPath {
  private last: Point | null = null;
  /** Distance travelled since the last dab. */
  private carry = 0;
  private smooth: Point | null = null;

  constructor(private s: DabSettings) {}

  private radius(p: number) {
    const size = this.s.pressureSize ? this.s.size * Math.max(0.04, p) : this.s.size;
    return this.s.aliased ? Math.max(0.5, Math.round(size) / 2) : size / 2;
  }

  private flow(p: number) {
    return this.s.pressureFlow ? this.s.flow * p : this.s.flow;
  }

  private snap(v: number) {
    return this.s.aliased ? Math.floor(v) + 0.5 : v;
  }

  /** Adds a point; returns the dabs it produces (x, y, radius, flow). */
  add(x: number, y: number, p: number, out: number[] = []): number[] {
    let pt: Point = { x, y, p };
    if (this.s.smoothing > 0) {
      if (!this.smooth) this.smooth = pt;
      else {
        const k = 1 - Math.min(0.95, this.s.smoothing * 0.9);
        this.smooth = { x: this.smooth.x + (x - this.smooth.x) * k, y: this.smooth.y + (y - this.smooth.y) * k, p: this.smooth.p + (p - this.smooth.p) * k };
      }
      pt = this.smooth;
    }
    this.lineTo(pt, out);
    return out;
  }

  /** The end of the stroke: with smoothing, the brush catches up with the pointer. */
  finish(x: number, y: number, p: number, out: number[] = []): number[] {
    if (this.s.smoothing > 0 && this.smooth) this.lineTo({ x, y, p }, out);
    return out;
  }

  private lineTo(pt: Point, out: number[]) {
    if (!this.last) {
      this.last = pt;
      out.push(this.snap(pt.x), this.snap(pt.y), this.radius(pt.p), this.flow(pt.p));
      return;
    }
    const a = this.last;
    const dx = pt.x - a.x;
    const dy = pt.y - a.y;
    const dist = Math.hypot(dx, dy);
    if (dist === 0) return;
    let travelled = 0;
    while (true) {
      const r = this.radius(a.p + (pt.p - a.p) * (travelled / dist));
      const step = this.s.aliased ? 0.5 : Math.max(0.35, 2 * r * this.s.spacing);
      const need = step - this.carry;
      if (travelled + need > dist) {
        this.carry += dist - travelled;
        break;
      }
      travelled += need;
      this.carry = 0;
      const t = travelled / dist;
      const p = a.p + (pt.p - a.p) * t;
      out.push(this.snap(a.x + dx * t), this.snap(a.y + dy * t), this.radius(p), this.flow(p));
    }
    this.last = pt;
  }
}

/** A stroke being painted into a document. */
export class StrokeSession {
  readonly stroke: Stroke;
  private path: DabPath;
  private lastPoint = { x: 0, y: 0, p: 1 };
  /** The box the dabs so far cover, in image pixels. */
  private box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };

  constructor(
    private doc: Doc,
    layerId: number,
    mode: 1 | 2 | 3,
    color: [number, number, number, number],
    opacity: number,
    private settings: DabSettings,
    /** Quick mask: paint the selection instead of the layer. */
    mask = false,
    /** Mode 3: what the stroke moves the layer towards. */
    target?: (idx: number) => WebGLTexture | null,
  ) {
    this.stroke = { layerId: mask ? -1 : layerId, mode, color, opacity, tiles: new Map(), mask, target };
    doc.stroke = this.stroke;
    this.path = new DabPath(settings);
  }

  add(x: number, y: number, pressure: number) {
    this.lastPoint = { x, y, p: pressure };
    this.draw(this.path.add(x, y, pressure));
  }

  private draw(dabs: number[]) {
    if (!dabs.length) return;
    for (let i = 0; i < dabs.length; i += 4) {
      const r = dabs[i + 2] + 1;
      this.box.x0 = Math.min(this.box.x0, dabs[i] - r);
      this.box.y0 = Math.min(this.box.y0, dabs[i + 1] - r);
      this.box.x1 = Math.max(this.box.x1, dabs[i] + r);
      this.box.y1 = Math.max(this.box.y1, dabs[i + 1] + r);
    }
    drawDabs(this.doc, this.stroke, new Float32Array(dabs), this.settings.hardness, this.settings.aliased);
  }

  /** Lays the last dabs (smoothing catches up with the pointer); `end` does this too. */
  finish() {
    this.draw(this.path.finish(this.lastPoint.x, this.lastPoint.y, this.lastPoint.p));
  }

  /** The box the stroke covers, in image pixels; null before the first dab. */
  bounds(): { x: number; y: number; w: number; h: number } | null {
    const b = this.box;
    return b.x1 < b.x0 ? null : { x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 };
  }

  /** Bakes the stroke into its layer as one undo step. */
  end(label: string, icon: string) {
    this.finish();
    if (this.stroke.mask) {
      const next = this.stroke.tiles.size ? bakeMaskStroke(this.doc, this.doc.selection, this.stroke) : this.doc.selection;
      releaseStroke(this.stroke);
      this.doc.stroke = null;
      selectionStep(this.doc, next, label, icon);
      return;
    }
    const layer = this.doc.layer(this.stroke.layerId);
    const changes = bakeStroke(this.doc, this.stroke);
    for (const idx of this.stroke.tiles.keys()) this.doc.dirty.add(idx);
    releaseStroke(this.stroke);
    this.doc.stroke = null;
    if (layer && changes.size) commit(this.doc, tilesStep(this.doc, layer, changes, label, icon));
  }

  cancel() {
    for (const idx of this.stroke.tiles.keys()) this.doc.dirty.add(idx);
    releaseStroke(this.stroke);
    this.doc.stroke = null;
  }
}
