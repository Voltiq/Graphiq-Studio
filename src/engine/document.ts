/*
 * A document: its size, its layers (bottom first), the tiles of its composite,
 * its undo history and the view of it. Pixels are tiles (see tile.ts); a layer
 * holds a tile only where it has pixels, so an empty layer costs nothing.
 *
 * Every change that can be undone goes through a history step built here, so
 * the interface only ever calls these functions.
 */

import type { TextSpec } from "./text";
import type { ShapeSpec } from "./shapes";
import { transformPath, type VectorPath } from "./paths";
import type { Affine } from "./xform";
import type { BlendMode } from "./blend";
import { T } from "./context";
import { History, type Step } from "./history";
import { Tile } from "./tile";
import type { Selection } from "./selection";

export interface Layer {
  id: number;
  name: string;
  visible: boolean;
  /** 0–1. */
  opacity: number;
  blend: BlendMode;
  /** One per grid cell, null where the layer is fully transparent. */
  tiles: (Tile | null)[];
  /** Bumps whenever its pixels change (thumbnails watch it). */
  rev: number;
  /** A text layer: what it says and how, drawn into its tiles. Other pixel changes drop it. */
  text?: TextSpec;
  /** A shape layer: its shape, drawn into its tiles. Other pixel changes drop it. */
  shape?: ShapeSpec;
}

export interface View {
  /** Screen pixels per image pixel. */
  zoom: number;
  /** Where the image's top-left corner is, in device pixels from the viewport's top-left. */
  x: number;
  y: number;
}

/** The stroke being painted: coverage tiles, shown live over its layer until it's baked in. */
export interface Stroke {
  layerId: number;
  /** 1 paints, 2 erases, 3 moves the layer towards `target`, 4 paints dabs of their own colours. */
  mode: 1 | 2 | 3 | 4;
  /** Straight RGBA, 0–1. */
  color: [number, number, number, number];
  opacity: number;
  tiles: Map<number, WebGLTexture>;
  /** Quick mask: the stroke paints the selection, not a layer (1 adds, 2 takes away). */
  mask?: boolean;
  /** Mode 3: the tool's version of tile `idx` (premultiplied), made before it's drawn with; null where it has none. */
  target?: (idx: number) => WebGLTexture | null;
  /** Mode 4: the tiles are RGBA (premultiplied paint), not one-channel coverage. */
  rgba?: boolean;
  /** Wet edges: the paint pools at the edge of the stroke. */
  wet?: boolean;
}

/** Pixels being moved (see floating.ts): drawn over their layer until they're put down. */
export interface FloatingView {
  /** The layer they float over; -1 when only the selection moves. */
  readonly layerId: number;
  /** Where they are: [a, b, c, d, e, f], from where they were lifted. */
  readonly m: [number, number, number, number, number, number];
  tile(idx: number): WebGLTexture | null;
  /** Rechecks whether they can be drawn straight onto the screen. */
  syncDirect(): void;
  drawOnScreen(width: number, height: number): void;
  dispose(): void;
}

/** An adjustment being previewed (see adjust.ts): it stands in for its layer's tiles in the composite. */
export interface AdjustView {
  readonly layerId: number;
  /** It changes empty tiles too, so they count as having pixels. */
  readonly touchesEmpty: boolean;
  /** GPU work per tile, in compositing passes, for the frame budget. */
  readonly cost: number;
  /** Tile `idx` adjusted, or undefined to use the layer's own. */
  render(idx: number): WebGLTexture | undefined;
}

let nextLayerId = 1;
let nextDocId = 1;

/** Wakes the canvas's frame loop, which sleeps while nothing changes. The canvas sets `wake`. */
export const frames = { wake: () => {} };

class DirtySet extends Set<number> {
  add(value: number) {
    frames.wake();
    return super.add(value);
  }
}

export class Doc {
  readonly id = nextDocId++;
  name: string;
  /** Where it was opened from or last saved to. */
  path: string | null = null;
  width: number;
  height: number;
  cols: number;
  rows: number;
  layers: Layer[] = [];
  activeId = 0;
  history = new History();
  /** History position at the last save, or -1 when it has never been saved as it is. */
  savedAt = 0;
  /** Bumps on any change the interface shows. */
  rev = 0;

  /** The flattened image, one mipmapped texture per tile, made as needed. */
  comp: (WebGLTexture | null)[];
  /** Composite tiles that are out of date; adding one wakes the frame loop. */
  dirty: Set<number> = new DirtySet();

  view: View | null = null;
  stroke: Stroke | null = null;
  /** What's selected; null means nothing is, and tools work on the whole layer. */
  selection: Selection | null = null;
  /** The pen tool's paths, and which one is shown and drawn into (null: none). */
  paths: VectorPath[] = [];
  pathId: number | null = null;
  /** Bumps whenever the selection changes, for the outline on screen. */
  selectionRev = 0;
  /** What the move tools are moving, if anything. */
  floating: FloatingView | null = null;
  /** An adjustment dialog's live preview. */
  adjusting: AdjustView | null = null;
  /** Counts composite rebuilds, so a view of the picture (the histogram) knows when to look again. */
  compVersion = 0;

  constructor(width: number, height: number, name: string) {
    this.width = width;
    this.height = height;
    this.name = name;
    this.cols = Math.ceil(width / T);
    this.rows = Math.ceil(height / T);
    this.comp = new Array(this.cols * this.rows).fill(null);
  }

  get tileCount() {
    return this.cols * this.rows;
  }

  /** The part of the image a tile covers, clipped to the image. */
  tileRect(idx: number) {
    const x = (idx % this.cols) * T;
    const y = Math.floor(idx / this.cols) * T;
    return { x, y, w: Math.min(T, this.width - x), h: Math.min(T, this.height - y) };
  }

  /** Tiles a rectangle touches. */
  tilesIn(x0: number, y0: number, x1: number, y1: number): number[] {
    const c0 = Math.max(0, Math.floor(x0 / T));
    const r0 = Math.max(0, Math.floor(y0 / T));
    const c1 = Math.min(this.cols - 1, Math.floor((x1 - 1) / T));
    const r1 = Math.min(this.rows - 1, Math.floor((y1 - 1) / T));
    const out: number[] = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push(r * this.cols + c);
    return out;
  }

  get active(): Layer | undefined {
    return this.layers.find((l) => l.id === this.activeId) ?? this.layers[this.layers.length - 1];
  }

  layer(id: number): Layer | undefined {
    return this.layers.find((l) => l.id === id);
  }

  get modified(): boolean {
    return this.savedAt !== this.history.index;
  }

  markAllDirty() {
    for (let i = 0; i < this.tileCount; i++) this.dirty.add(i);
  }

  /** Marks the tiles where a layer has pixels (all a change to its opacity or mode can affect). */
  markLayerDirty(layer: Layer) {
    layer.tiles.forEach((t, i) => t && this.dirty.add(i));
  }

  touch() {
    this.rev++;
  }

  /** Every tile any layer holds. */
  tilesInUse(into = new Set<Tile>()): Set<Tile> {
    for (const l of this.layers) for (const t of l.tiles) if (t) into.add(t);
    return into;
  }

  /** Frees everything: the document is being closed. */
  dispose(freeTexture: (t: WebGLTexture) => void) {
    this.floating?.dispose();
    this.floating = null;
    this.history.clear();
    this.selection?.release();
    this.selection = null;
    for (const l of this.layers) releaseLayer(l);
    this.layers = [];
    for (const c of this.comp) if (c) freeTexture(c);
    this.comp = [];
  }
}

export function newLayer(doc: Doc, name: string): Layer {
  return { id: nextLayerId++, name, visible: true, opacity: 1, blend: "normal", tiles: new Array(doc.tileCount).fill(null), rev: 0 };
}

function releaseLayer(layer: Layer) {
  for (const t of layer.tiles) t?.release();
  layer.tiles = layer.tiles.map(() => null);
}

/** A copy that shares the same (unchanging) tiles. */
export function cloneLayer(layer: Layer, name: string): Layer {
  return { ...layer, id: nextLayerId++, name, tiles: layer.tiles.map((t) => t?.retain() ?? null), rev: 0 };
}

/** The next free "Layer N" name. */
export function nextLayerName(doc: Doc, base = "Layer"): string {
  let n = doc.layers.length + 1;
  const names = new Set(doc.layers.map((l) => l.name));
  while (names.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

// ----- Steps -----

function combine(label: string, icon: string, steps: Step[]): Step {
  return {
    label,
    icon,
    undo: () => [...steps].reverse().forEach((s) => s.undo()),
    redo: () => steps.forEach((s) => s.redo()),
    dispose: (applied) => steps.forEach((s) => s.dispose(applied)),
  };
}

/** Puts new tiles into a layer, as one undoable step. `changes` maps a tile index to its new tile (null clears it). */
export function tilesStep(doc: Doc, layer: Layer, changes: Map<number, Tile | null>, label: string, icon: string): Step {
  // New pixels make a text or shape layer an ordinary one (and undoing makes it text again).
  const text = layer.text;
  const shape = layer.shape;
  layer.text = undefined;
  layer.shape = undefined;
  const swaps: [number, Tile | null, Tile | null][] = [];
  for (const [idx, after] of changes) {
    const before = layer.tiles[idx];
    if (before === after) continue;
    // The layer's reference to `before` passes to the step; the layer and the step each hold `after`.
    after?.retain();
    after?.retain();
    layer.tiles[idx] = after;
    swaps.push([idx, before, after]);
  }
  const put = (which: 1 | 2) => {
    const l = doc.layer(layer.id) ?? layer;
    for (const s of swaps) {
      const next = s[which];
      const prev = l.tiles[s[0]];
      next?.retain();
      prev?.release();
      l.tiles[s[0]] = next;
      doc.dirty.add(s[0]);
    }
    l.text = which === 1 ? text : undefined;
    l.shape = which === 1 ? shape : undefined;
    l.rev++;
  };
  layer.rev++;
  for (const s of swaps) doc.dirty.add(s[0]);
  return {
    label,
    icon,
    undo: () => put(1),
    redo: () => put(2),
    dispose: () => swaps.forEach(([, b, a]) => (b?.release(), a?.release())),
  };
}

export function commit(doc: Doc, step: Step) {
  doc.history.push(step);
  doc.touch();
}

export function addLayer(doc: Doc, layer: Layer, index = doc.layers.indexOf(doc.active!) + 1, label = "New layer") {
  commit(doc, addLayerStep(doc, layer, index, label));
}

/** Adds a layer now and returns the step that does it, for a caller that puts it in the history with others. */
export function addLayerStep(doc: Doc, layer: Layer, index = doc.layers.indexOf(doc.active!) + 1, label = "New layer"): Step {
  const prevActive = doc.activeId;
  const apply = () => {
    doc.layers.splice(index, 0, layer);
    doc.activeId = layer.id;
    doc.markLayerDirty(layer);
  };
  apply();
  return {
    label,
    icon: "layers-plus",
    undo: () => {
      doc.markLayerDirty(layer);
      doc.layers.splice(doc.layers.indexOf(layer), 1);
      doc.activeId = prevActive;
    },
    redo: apply,
    dispose: (applied) => !applied && releaseLayer(layer),
  };
}

function removeStep(doc: Doc, layer: Layer, label: string): Step {
  const index = doc.layers.indexOf(layer);
  const apply = () => {
    doc.markLayerDirty(layer);
    doc.layers.splice(doc.layers.indexOf(layer), 1);
    if (doc.activeId === layer.id) doc.activeId = doc.layers[Math.max(0, index - 1)]?.id ?? 0;
  };
  apply();
  return {
    label,
    icon: "trash-2",
    undo: () => {
      doc.layers.splice(index, 0, layer);
      doc.activeId = layer.id;
      doc.markLayerDirty(layer);
    },
    redo: apply,
    dispose: (applied) => applied && releaseLayer(layer),
  };
}

export function deleteLayer(doc: Doc, layer: Layer) {
  if (doc.layers.length <= 1) return false;
  commit(doc, removeStep(doc, layer, "Delete layer"));
  return true;
}

export function duplicateLayer(doc: Doc, layer: Layer) {
  addLayer(doc, cloneLayer(layer, `${layer.name} copy`), doc.layers.indexOf(layer) + 1, "Duplicate layer");
}

export function moveLayer(doc: Doc, layer: Layer, to: number) {
  const from = doc.layers.indexOf(layer);
  to = Math.max(0, Math.min(doc.layers.length - 1, to));
  if (from === to || from < 0) return;
  const place = (a: number, b: number) => {
    doc.layers.splice(a, 1);
    doc.layers.splice(b, 0, layer);
    doc.markAllDirty();
  };
  place(from, to);
  commit(doc, { label: "Move layer", icon: "arrow-up-down", undo: () => place(to, from), redo: () => place(from, to), dispose: () => {} });
}

export type LayerProps = Partial<Pick<Layer, "name" | "visible" | "opacity" | "blend">>;

/**
 * Changes a layer's properties. With `merge`, the change joins the previous
 * step if that was the same kind of change to the same layer (dragging an
 * opacity slider makes one step, not hundreds).
 */
export function setLayerProps(doc: Doc, layer: Layer, props: LayerProps, label = "Layer properties", merge = false) {
  const before: LayerProps = {};
  for (const k of Object.keys(props) as (keyof LayerProps)[]) (before as Record<string, unknown>)[k] = layer[k];
  const set = (p: LayerProps) => {
    Object.assign(layer, p);
    doc.markLayerDirty(layer);
  };
  set(props);
  const last = doc.history.steps[doc.history.index - 1] as (Step & { mergeKey?: string; after?: LayerProps }) | undefined;
  const key = `${layer.id}:${Object.keys(props).sort().join()}`;
  if (merge && last && last.mergeKey === key && !doc.history.canRedo) {
    Object.assign(last.after!, props);
    doc.touch();
    return;
  }
  const after = { ...props };
  const step: Step & { mergeKey: string; after: LayerProps } = {
    label,
    icon: "sliders-horizontal",
    undo: () => set(before),
    redo: () => set(after),
    dispose: () => {},
    mergeKey: key,
    after,
  };
  commit(doc, step);
}

/** Ends a run of merged property changes, so the next drag starts a new step. */
export function sealLastStep(doc: Doc) {
  const last = doc.history.steps[doc.history.index - 1] as (Step & { mergeKey?: string }) | undefined;
  if (last) last.mergeKey = undefined;
}

export function setActive(doc: Doc, id: number) {
  doc.activeId = id;
  doc.touch();
}

/** Replaces the whole layer stack (merge down, flatten, image transforms) as one step. */
export function replaceLayers(doc: Doc, layers: Layer[], activeId: number, label: string, icon: string) {
  const before = doc.layers;
  const beforeActive = doc.activeId;
  const put = (ls: Layer[], a: number) => {
    doc.layers = ls;
    doc.activeId = a;
    doc.markAllDirty();
  };
  put(layers, activeId);
  const gone = (from: Layer[], to: Layer[]) => from.filter((l) => !to.includes(l));
  commit(doc, {
    label,
    icon,
    undo: () => put(before, beforeActive),
    redo: () => put(layers, activeId),
    // Applied: the old layers that aren't kept are gone for good. Not applied: the new ones are.
    dispose: (applied) => (applied ? gone(before, layers) : gone(layers, before)).forEach(releaseLayer),
  });
}

/** Makes `sel` the document's selection; the document holds its own reference. */
export function putSelection(doc: Doc, sel: Selection | null) {
  if (doc.selection === sel) return;
  sel?.retain();
  doc.selection?.release();
  doc.selection = sel;
  doc.selectionRev++;
  frames.wake();
}

/** Changes the selection as one undo step (Photoshop keeps selections in the history too). */
export function selectionStep(doc: Doc, after: Selection | null, label: string, icon = "square-dashed") {
  const before = doc.selection;
  if (before === after) return;
  before?.retain();
  after?.retain();
  putSelection(doc, after);
  commit(doc, {
    label,
    icon,
    undo: () => putSelection(doc, before),
    redo: () => putSelection(doc, after),
    dispose: () => {
      before?.release();
      after?.release();
    },
  });
}

/**
 * Resizes the canvas (keeping the grid) with every layer replaced, as one step: rotate, crop, canvas size.
 * The selection becomes `selection` (by default none: its pixels no longer line up).
 */
export function reshape(doc: Doc, width: number, height: number, layers: Layer[], label: string, icon: string, selection: Selection | null = null, m: Affine | null = null) {
  const before = { w: doc.width, h: doc.height, layers: doc.layers, active: doc.activeId, sel: doc.selection, paths: doc.paths };
  // The paths go where the pixels go.
  const after = { w: width, h: height, layers, active: doc.activeId, sel: selection, paths: m ? doc.paths.map((p) => transformPath(p, m)) : doc.paths };
  before.sel?.retain();
  after.sel?.retain();
  const put = (s: typeof before) => {
    doc.width = s.w;
    doc.height = s.h;
    doc.cols = Math.ceil(s.w / T);
    doc.rows = Math.ceil(s.h / T);
    doc.layers = s.layers;
    doc.activeId = s.active;
    doc.paths = s.paths;
    putSelection(doc, s.sel);
    resizeComposite(doc);
  };
  put(after);
  commit(doc, {
    label,
    icon,
    undo: () => put(before),
    redo: () => put(after),
    dispose: (applied) => {
      (applied ? before.layers : after.layers).forEach(releaseLayer);
      before.sel?.release();
      after.sel?.release();
    },
  });
}

export interface PathsState {
  paths: VectorPath[];
  id: number | null;
}

export const pathsState = (doc: Doc): PathsState => ({ paths: doc.paths, id: doc.pathId });

/** A change to the paths, from `before` to what the document has now, as one step. */
export function pathsStep(doc: Doc, before: PathsState, label: string, icon = "pen-tool") {
  const after = pathsState(doc);
  if (before.paths === after.paths && before.id === after.id) return;
  const put = (s: PathsState) => {
    doc.paths = s.paths;
    doc.pathId = s.id;
    doc.touch();
  };
  put(after);
  commit(doc, { label, icon, undo: () => put(before), redo: () => put(after), dispose: () => {} });
}

/** Composite textures for the current grid; old ones are freed by the renderer. */
let freeComposite: (t: WebGLTexture) => void = () => {};
export function onFreeComposite(fn: (t: WebGLTexture) => void) {
  freeComposite = fn;
}
function resizeComposite(doc: Doc) {
  for (const c of doc.comp) if (c) freeComposite(c);
  doc.comp = new Array(doc.cols * doc.rows).fill(null);
  doc.dirty.clear();
  doc.markAllDirty();
}

export { combine };
