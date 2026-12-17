/*
 * Live layers: layers drawn from a description they keep (text, shapes), edited on the canvas. A
 * session holds the layer as it was, redraws it on every change (without history, so typing and
 * dragging are quick), and on commit puts the whole edit in the history as one step: a new layer, or
 * the layer's old look and new look. Cancelling puts the layer back.
 *
 * One session runs at a time; anything else that changes the document commits it first (settle).
 */

import { addLayerStep, commit as commitStep, newLayer, type Doc, type Layer, type Place } from "../engine/document";
import type { Step } from "../engine/history";
import type { ShapeSpec } from "../engine/shapes";
import type { TextSpec } from "../engine/text";
import type { Tile } from "../engine/tile";
import { bump } from "./app";
import { invalidate } from "./viewport";

export type Tiles = (Tile | null)[];

export const retainAll = (tiles: Tiles) => tiles.map((x) => x?.retain() ?? null);
export const releaseAll = (tiles: Tiles) => tiles.forEach((x) => x?.release());

/** Which description a live layer keeps. */
export type LiveKey = "text" | "shape";
type SpecFor<K extends LiveKey> = K extends "text" ? TextSpec : ShapeSpec;

function setSpec<K extends LiveKey>(layer: Layer, key: K, spec: SpecFor<K> | undefined) {
  if (key === "text") layer.text = spec as TextSpec | undefined;
  else layer.shape = spec as ShapeSpec | undefined;
}

/** Puts a live layer's tiles and description in place. */
function show<K extends LiveKey>(doc: Doc, layer: Layer, key: K, tiles: Tiles, spec: SpecFor<K> | undefined) {
  doc.markLayerDirty(layer);
  layer.tiles = tiles;
  setSpec(layer, key, spec);
  layer.rev++;
  doc.markLayerDirty(layer);
  doc.touch();
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export abstract class LiveSession<K extends LiveKey> {
  /** Bumps on every change, for what's drawn over the canvas. */
  rev = 0;
  private readonly before: Tiles;
  private readonly beforeSpec: SpecFor<K> | undefined;
  private readonly beforeName: string;
  private readonly at: Place;
  private readonly prevActive: number;

  protected constructor(
    readonly doc: Doc,
    readonly layer: Layer,
    readonly isNew: boolean,
    readonly key: K,
  ) {
    this.prevActive = doc.activeId;
    if (isNew) {
      this.at = doc.placeNew();
      this.at.list.splice(this.at.index, 0, layer);
      this.before = layer.tiles;
    } else {
      const list = doc.siblingsOf(layer);
      this.at = { list, index: list.indexOf(layer) };
      // The session keeps the layer's old tiles; the layer gets a reference of its own.
      this.before = layer.tiles;
      layer.tiles = retainAll(layer.tiles);
    }
    this.beforeSpec = layer[key] as SpecFor<K> | undefined;
    this.beforeName = layer.name;
    doc.activeId = layer.id;
  }

  /** A new layer for a session to start with, numbered among its kind ("Star 1", "Star 2"). */
  protected static blank(doc: Doc, base: string): Layer {
    const names = new Set(doc.allLayers.map((l) => l.name));
    let n = 1;
    while (names.has(`${base} ${n}`)) n++;
    return newLayer(doc, `${base} ${n}`);
  }

  get spec(): SpecFor<K> {
    return this.layer[this.key] as SpecFor<K>;
  }

  /** Draws the layer; `scale` under 1 asks for a quick draft at that resolution (while dragging). */
  protected abstract render(spec: SpecFor<K>, scale: number): Tiles;
  /** Whether there's nothing to keep (empty text, a shape with no size). */
  protected abstract isEmpty(): boolean;
  protected abstract labels(): { add: string; edit: string; icon: string };
  /** After a change: a name to follow it, say. */
  protected changed(_patch: Partial<SpecFor<K>>) {}

  /** Changes the description, and redraws the layer. */
  update(patch: Partial<SpecFor<K>>) {
    this.apply(patch, 1);
  }

  private apply(patch: Partial<SpecFor<K>>, scale: number) {
    const spec = { ...this.spec, ...patch } as SpecFor<K>;
    // The old tiles go back first, so the new ones are drawn into the same textures (nothing reads
    // them in between: the layer gets its new tiles straight away).
    releaseAll(this.layer.tiles);
    show(this.doc, this.layer, this.key, this.render(spec, scale), spec);
    this.drafted = scale < 1;
    this.changed(patch);
    this.rev++;
    invalidate();
    bump();
  }

  private pending: Partial<SpecFor<K>> | null = null;
  private frame = 0;
  private drafted = false;

  /**
   * A change while dragging: drawn once a frame at most, as a draft at the screen's resolution when
   * that's well under the image's. `finish` draws it properly.
   */
  drag(patch: Partial<SpecFor<K>>) {
    this.pending = { ...this.pending, ...patch };
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const p = this.pending;
      this.pending = null;
      const zoom = this.doc.view?.zoom ?? 1;
      if (p) this.apply(p, zoom < 0.75 ? Math.max(0.05, zoom) : 1);
    });
  }

  /** The drag is over: the last change, at full resolution. */
  finish() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    const p = this.pending;
    this.pending = null;
    if (p || this.drafted) this.apply(p ?? {}, 1);
  }

  /** Puts the edit in the history (or, when there's nothing to keep, puts the layer back). */
  commit() {
    if (current !== this) return;
    this.finish();
    current = null;
    const { doc, layer } = this;
    if (this.isEmpty()) return this.revert();
    const { add, edit, icon } = this.labels();
    if (this.isNew) {
      this.at.list.splice(this.at.list.indexOf(layer), 1);
      doc.activeId = this.prevActive;
      const step = addLayerStep(doc, layer, this.at, add);
      step.icon = icon;
      commitStep(doc, step);
    } else if (!same(this.beforeSpec, this.spec) || this.beforeName !== layer.name) {
      commitStep(doc, this.step(edit, icon));
    } else {
      releaseAll(this.before);
    }
    invalidate();
    bump();
  }

  /** Puts the layer back as it was. */
  cancel() {
    if (current !== this) return;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.pending = null;
    current = null;
    this.revert();
  }

  private revert() {
    const { doc, layer } = this;
    if (this.isNew) {
      doc.markLayerDirty(layer);
      this.at.list.splice(this.at.list.indexOf(layer), 1);
      releaseAll(layer.tiles);
      layer.tiles = layer.tiles.map(() => null);
      doc.activeId = this.prevActive;
      doc.touch();
    } else {
      const old = layer.tiles;
      layer.name = this.beforeName;
      show(doc, layer, this.key, this.before, this.beforeSpec);
      releaseAll(old);
    }
    invalidate();
    bump();
  }

  /** The step from the old look to the new. It holds its own reference to both sets of tiles. */
  private step(label: string, icon: string): Step {
    const { doc, layer, key, before, beforeSpec, beforeName } = this;
    const after = retainAll(layer.tiles);
    const afterSpec = this.spec;
    const afterName = layer.name;
    const put = (tiles: Tiles, spec: SpecFor<K> | undefined, name: string) => {
      const l = doc.layer(layer.id) ?? layer;
      const old = l.tiles;
      l.name = name;
      show(doc, l, key, retainAll(tiles), spec);
      releaseAll(old);
    };
    return {
      label,
      icon,
      undo: () => put(before, beforeSpec, beforeName),
      redo: () => put(after, afterSpec, afterName),
      dispose: () => {
        releaseAll(before);
        releaseAll(after);
      },
    };
  }
}

let current: LiveSession<LiveKey> | null = null;

export function liveSession(): LiveSession<LiveKey> | null {
  return current;
}

/** Starts a session (committing the one running). */
export function beginLive<S extends LiveSession<LiveKey>>(s: S | null): S | null {
  current?.commit();
  current = s;
  bump();
  return s;
}

/** Commits (or cancels) the session running, if any. */
export function settleLive(cancel = false) {
  if (cancel) current?.cancel();
  else current?.commit();
}
