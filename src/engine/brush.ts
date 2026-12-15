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

  constructor(
    private doc: Doc,
    layerId: number,
    mode: 1 | 2,
    color: [number, number, number, number],
    opacity: number,
    private settings: DabSettings,
    /** Quick mask: paint the selection instead of the layer. */
    mask = false,
  ) {
    this.stroke = { layerId: mask ? -1 : layerId, mode, color, opacity, tiles: new Map(), mask };
    doc.stroke = this.stroke;
    this.path = new DabPath(settings);
  }

  add(x: number, y: number, pressure: number) {
    this.lastPoint = { x, y, p: pressure };
    const dabs = this.path.add(x, y, pressure);
    if (dabs.length) drawDabs(this.doc, this.stroke, new Float32Array(dabs), this.settings.hardness, this.settings.aliased);
  }

  /** Bakes the stroke into its layer as one undo step. */
  end(label: string, icon: string) {
    const dabs = this.path.finish(this.lastPoint.x, this.lastPoint.y, this.lastPoint.p);
    if (dabs.length) drawDabs(this.doc, this.stroke, new Float32Array(dabs), this.settings.hardness, this.settings.aliased);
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
