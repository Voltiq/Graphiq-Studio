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
import type { AdjustId, ColourContext, Params } from "./adjust";
import type { FilterId } from "./filter";
import type { Lut } from "./tone";
import type { FillSpec } from "./fills";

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
  /** A group: its layers, bottom first. A group has no pixels of its own (its tiles stay empty). */
  children?: Layer[];
  /** A group whose layers blend straight into what's below it, as if it weren't there (Photoshop's Pass through). */
  passThrough?: boolean;
  /** A group folded shut in the Layers panel. */
  collapsed?: boolean;
  lock?: LayerLock;
  /** A colour to find it by in the Layers panel. */
  label?: LabelColor;
  /** A layer mask: shades of grey that show (white) or hide (black) the layer. */
  mask?: LayerMask;
  /** A vector mask: the layer shows inside one of the document's paths. */
  vmask?: VectorMask;
  /** Clipped to the layer below (a clipping mask): shows only where that layer has pixels. */
  clip?: boolean;
  /** An adjustment layer: no pixels of its own, it adjusts what's below it. Replaced, never changed in place. */
  adjust?: LayerAdjust;
  /** A fill layer: a colour, gradient or pattern over the whole canvas, drawn from these settings. Replaced, never changed in place. */
  fill?: FillSpec;
  /** Live filters, applied in order to the layer's pixels each time they change. Replaced, never changed in place. */
  filters?: LiveFilter[];
  /** Where the live filters show (white) or not (black). */
  filterMask?: LayerMask;
  /** Layer effects (a drop shadow, a stroke…) and the fill opacity. Replaced, never changed in place. */
  style?: LayerStyle;
}

export type EffectKind = "dropShadow" | "innerShadow" | "outerGlow" | "innerGlow" | "stroke" | "bevel" | "colourOverlay" | "gradientOverlay";

/**
 * One layer effect. Every kind has every setting; each uses the ones it needs (a stroke has no
 * angle). Colours are 0–255.
 */
export interface LayerEffect {
  kind: EffectKind;
  enabled: boolean;
  blend: BlendMode;
  /** 0–1. */
  opacity: number;
  colour: [number, number, number];
  /** Degrees, 0 pointing right, counter-clockwise: where the light comes from (shadows, bevel). */
  angle: number;
  /** Pixels (shadows). */
  distance: number;
  /** 0–1: how much of the size grows the shape solid (spread) or shrinks it (choke), the rest fading. */
  spread: number;
  /** Pixels. */
  size: number;
  /** A stroke's place on the edge. */
  position: "outside" | "inside" | "centre";
  /** An inner glow from the edges, or from the middle out. */
  source: "edge" | "centre";
  /** A bevel's kind. */
  style: "inner" | "outer" | "emboss" | "pillow";
  /** A bevel's height, 1–10 (100 %–1000 %). */
  depth: number;
  /** A bevel raised (true) or sunk. */
  up: boolean;
  /** Pixels a bevel's shading is softened by. */
  soften: number;
  /** Degrees above the horizon the bevel's light is. */
  altitude: number;
  /** A bevel's shadow (its highlight is `colour`, `blend`, `opacity`). */
  shadowColour: [number, number, number];
  shadowBlend: BlendMode;
  shadowOpacity: number;
  /** A gradient overlay's gradient. */
  gradient?: FillSpec;
}

export interface LayerStyle {
  /** In the order they're listed (each kind at most once). */
  effects: LayerEffect[];
  /** 0–1: the layer's own pixels fade, its effects don't (Photoshop's Fill). */
  fill: number;
  /** Every effect hidden at once (the eye on the layer's Effects row). */
  hidden?: boolean;
}

/** Whether the layer shows with effects or a fill opacity. */
export const styled = (layer: Layer) => !!layer.style && !layer.style.hidden && (layer.style.fill < 1 || layer.style.effects.some((e) => e.enabled));

/** A filter kept on a layer, editable at any time. */
export interface LiveFilter {
  id: FilterId;
  params: Params;
  /** The primary and secondary colours when it was made (some filters use them). */
  colours: ColourContext;
  enabled: boolean;
  /** How it blends with what it filtered. */
  opacity: number;
  blend: BlendMode;
}

/** Which mask of a layer: its own, or its live filters'. */
export type MaskKind = "mask" | "filters";

/** Mask views' ids: -id for a layer's mask, -(id + FILTER_MASK) for its filters' mask. */
const FILTER_MASK = 2 ** 30;

export interface LayerAdjust {
  id: AdjustId;
  params: Params;
  /** The lookup table it maps through (Levels, Curves, Gradient map and the like), made from its values. */
  lut: Lut | null;
  /** What its own dialog edits, for those that aren't values (Levels, Curves). */
  state?: unknown;
}

/**
 * The layer `list[i]` is clipped to, or undefined when it isn't clipped (or
 * has nothing below to clip to): the first unclipped layer under it.
 */
export function clipBase(list: Layer[], i: number): Layer | undefined {
  if (!list[i]?.clip) return undefined;
  for (let j = i - 1; j >= 0; j--) if (!list[j].clip) return list[j];
  return undefined;
}

export interface LayerMask {
  /**
   * Its pixels, premultiplied RGBA like a layer's, read as if laid over a background of `fill`: the
   * brightness of the result is how much of the layer shows. Where it has no pixels, `fill` decides.
   */
  tiles: (Tile | null)[];
  /** 1: shows the layer where nothing is painted (Reveal all); 0: hides it (Hide all). */
  fill: 0 | 1;
  enabled: boolean;
  /** Moves with the layer. */
  linked: boolean;
  rev: number;
}

export interface VectorMask {
  /** The path (in `doc.paths`) the layer shows inside; editing the path reshapes the mask. */
  pathId: number;
  enabled: boolean;
}

export interface LayerLock {
  /** Its pixels can't be painted, filled, adjusted or erased. */
  pixels?: boolean;
  /** It can't be moved or flipped. */
  position?: boolean;
  /** Nothing about it changes: pixels, position, opacity, blend mode, deleting. */
  all?: boolean;
}

export const LABEL_COLORS = ["red", "orange", "yellow", "green", "blue", "violet", "grey"] as const;
export type LabelColor = (typeof LABEL_COLORS)[number];

/** Where a layer goes: which list (the document's or a group's) and at what index. */
export interface Place {
  list: Layer[];
  index: number;
}

export const isGroup = (l: Layer | undefined | null): boolean => !!l?.children;

const maskViews = { mask: new WeakMap<Layer, Layer>(), filters: new WeakMap<Layer, Layer>() };

/** A layer's mask of this kind. */
export const maskOf = (layer: Layer, kind: MaskKind): LayerMask | undefined => (kind === "mask" ? layer.mask : layer.filterMask);

/** The id of a layer's mask view. */
export const maskViewId = (layer: Layer, kind: MaskKind): number => (kind === "mask" ? -layer.id : -(layer.id + FILTER_MASK));

/** What a view's id stands for: the layer it belongs to and which of its masks. */
export function viewOf(id: number): { layerId: number; kind: MaskKind } | null {
  if (id >= 0) return null;
  return -id >= FILTER_MASK ? { layerId: -id - FILTER_MASK, kind: "filters" } : { layerId: -id, kind: "mask" };
}

/**
 * A layer's mask (or its live filters' mask) as a layer of its own, for the tools: its tiles are
 * the mask's, its id says whose mask it is (so `doc.layer` finds it again), and painting on it bumps
 * the layer's `rev`.
 */
export function maskLayer(layer: Layer, kind: MaskKind = "mask"): Layer {
  let view = maskViews[kind].get(layer);
  if (view) return view;
  const m = () => maskOf(layer, kind);
  view = Object.defineProperties({ blend: "normal", opacity: 1 } as Layer, {
    id: { get: () => maskViewId(layer, kind), enumerable: true },
    name: { get: () => (kind === "mask" ? `${layer.name} mask` : `${layer.name} filter mask`), enumerable: true },
    visible: { get: () => layer.visible, enumerable: true },
    tiles: {
      get: () => m()?.tiles ?? [],
      set: (v) => {
        const mask = m();
        if (mask) mask.tiles = v;
      },
      enumerable: true,
    },
    rev: {
      get: () => m()?.rev ?? 0,
      set: (v) => {
        const mask = m();
        if (mask) mask.rev = v;
        layer.rev++;
      },
      enumerable: true,
    },
  });
  maskViews[kind].set(layer, view);
  return view;
}

/** Whether a layer is a mask's view (see maskLayer). */
export const isMaskView = (l: Layer | undefined | null): boolean => !!l && l.id < 0;

/** The mask with its tiles held again, for a copy. */
function copyMask(m: LayerMask | undefined): LayerMask | undefined {
  return m && { ...m, tiles: m.tiles.map((t) => t?.retain() ?? null) };
}

export function releaseMask(m: LayerMask | undefined) {
  m?.tiles.forEach((t) => t?.release());
}

/** Every layer in `list` and its groups, in drawing order: a group's layers, then the group. */
export function flatLayers(list: Layer[], out: Layer[] = []): Layer[] {
  for (const l of list) {
    if (l.children) flatLayers(l.children, out);
    out.push(l);
  }
  return out;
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
  /** The same, or with perspective (nine numbers, by rows). */
  readonly xf: number[];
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
  /** Other layers picked along with the active one in the Layers panel (Ctrl+click, Shift+click). */
  picked = new Set<number>();
  /** A dialog is changing a layer's settings live (an adjustment layer's): redraws come in small steps, oldest first. */
  previewing = false;
  /** The layer whose live filters a dialog is changing: they're made for each frame, not kept, until it closes. */
  filterPreview: Layer | null = null;
  /** The layer whose mask is being edited or shown: it holds only while that layer stays active. */
  private maskEditFor: number | null = null;
  private maskViewFor: number | null = null;
  /** The tools paint, fill, adjust and filter the active layer's mask rather than its pixels. */
  get maskEditing(): boolean {
    return this.maskEditFor !== null && this.maskEditFor === this.activeId;
  }
  set maskEditing(on: boolean) {
    this.maskEditFor = on ? this.activeId : null;
    if (!on) this.maskKind = "mask";
  }
  /** Which of the active layer's masks the tools paint while `maskEditing`. */
  maskKind: MaskKind = "mask";
  /** The canvas shows the active layer's mask in grey instead of the image (Alt+click its thumbnail). */
  get viewMask(): boolean {
    return this.maskViewFor !== null && this.maskViewFor === this.activeId;
  }
  set viewMask(on: boolean) {
    this.maskViewFor = on ? this.activeId : null;
  }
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
    return this.layer(this.activeId) ?? this.layers[this.layers.length - 1];
  }

  /** What the tools change: the active layer, or its mask while the mask is being edited. */
  get target(): Layer | undefined {
    const a = this.active;
    return a && this.maskEditing && maskOf(a, this.maskKind) ? maskLayer(a, this.maskKind) : a;
  }

  /** A layer by id; a negative id is that layer's mask (see maskLayer). */
  layer(id: number): Layer | undefined {
    const v = viewOf(id);
    if (v) {
      const owner = find(this.layers, (l) => l.id === v.layerId);
      return owner && maskOf(owner, v.kind) ? maskLayer(owner, v.kind) : undefined;
    }
    return find(this.layers, (l) => l.id === id);
  }

  /** The layer a mask's view belongs to (or the layer itself). */
  owner(layer: Layer): Layer {
    const v = viewOf(layer.id);
    return v ? (find(this.layers, (l) => l.id === v.layerId) ?? layer) : layer;
  }

  /** Every layer, groups and those in them included, in drawing order. */
  get allLayers(): Layer[] {
    return flatLayers(this.layers);
  }

  /** The Edit stack's solo view: one layer alone, as it looks after its step `step`. */
  solo: { layerId: number; step: number } | null = null;
  /** What the solo view draws in place of the document's layers (made by the Edit stack). */
  soloView: Layer[] | null = null;

  /** Every layer that's drawn: the document's, and the solo view's. */
  get renderLayers(): Layer[] {
    return this.soloView ? [...new Set([...this.allLayers, ...flatLayers(this.soloView)])] : this.allLayers;
  }

  /** The group a layer is in, or null at the top of the stack. */
  parentOf(layer: Layer): Layer | null {
    return find(this.layers, (l) => !!l.children?.includes(layer)) ?? null;
  }

  /** The list a layer is in: the document's, or its group's. */
  siblingsOf(layer: Layer): Layer[] {
    return this.parentOf(layer)?.children ?? this.layers;
  }

  /** Whether a layer and every group it's in are shown. */
  shows(layer: Layer): boolean {
    for (let l: Layer | null = this.owner(layer); l; l = this.parentOf(l)) if (!l.visible) return false;
    return true;
  }

  /** Whether a lock on the layer or a group it's in stops this kind of change. A mask can be painted on unless all is locked. */
  locked(layer: Layer, what: "pixels" | "position" | "all"): boolean {
    if (layer.id < 0) {
      layer = this.owner(layer);
      if (what === "pixels") what = "all";
    }
    for (let l: Layer | null = layer; l; l = this.parentOf(l)) {
      const k = l.lock;
      if (k && (k.all || (what !== "all" && k[what]))) return true;
    }
    return false;
  }

  /** The layers the Layers panel shows, top first, with how deep in groups each is (a folded group's are left out). */
  panelRows(): { layer: Layer; depth: number }[] {
    const out: { layer: Layer; depth: number }[] = [];
    const walk = (list: Layer[], depth: number) => {
      for (let i = list.length - 1; i >= 0; i--) {
        out.push({ layer: list[i], depth });
        if (list[i].children && !list[i].collapsed) walk(list[i].children!, depth + 1);
      }
    };
    walk(this.layers, 0);
    return out;
  }

  /** The active layer and the others picked with it that are in the same list, bottom first. */
  pickedLayers(): Layer[] {
    const a = this.active;
    if (!a) return [];
    const list = this.siblingsOf(a);
    return list.filter((l) => l === a || this.picked.has(l.id));
  }

  /** Where a new layer goes: above the selected one, or at the top of the selected group. */
  placeNew(): Place {
    const a = this.active;
    if (!a) return { list: this.layers, index: this.layers.length };
    if (a.children) return { list: a.children, index: a.children.length };
    const list = this.siblingsOf(a);
    return { list, index: list.indexOf(a) + 1 };
  }

  get modified(): boolean {
    return this.savedAt !== this.history.index;
  }

  markAllDirty() {
    for (let i = 0; i < this.tileCount; i++) this.dirty.add(i);
  }

  /** Marks the tiles where a layer (or a group's layers) has pixels: all a change to its opacity or mode can affect. */
  markLayerDirty(layer: Layer) {
    const mark = (l: Layer) => {
      // An adjustment layer changes everything below it, and a fill layer covers everything.
      // Live filters reach past the layer's pixels (a blur spreads).
      if (l.adjust || l.fill || l.filters?.length || l.style) return this.markAllDirty();
      l.tiles.forEach((t, i) => t && this.dirty.add(i));
      l.children?.forEach(mark);
    };
    mark(layer);
    if (layer.id < 0) return;
    // Layers clipped to it show where it has pixels: when it goes, comes or changes order, they change too.
    const list = this.siblingsOf(layer);
    const at = list.indexOf(layer);
    if (at < 0) {
      if (this.allLayers.some((l) => l.clip)) this.markAllDirty();
      return;
    }
    for (let i = at + 1; list[i]?.clip; i++) mark(list[i]);
  }

  touch() {
    this.rev++;
  }

  /** Every tile any layer holds. */
  tilesInUse(into = new Set<Tile>()): Set<Tile> {
    for (const l of this.allLayers) {
      for (const t of l.tiles) if (t) into.add(t);
      if (l.mask) for (const t of l.mask.tiles) if (t) into.add(t);
      if (l.filterMask) for (const t of l.filterMask.tiles) if (t) into.add(t);
    }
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

/** The first layer in `list` or its groups that `test` accepts. */
function find(list: Layer[], test: (l: Layer) => boolean): Layer | undefined {
  for (const l of list) {
    if (test(l)) return l;
    const inner = l.children && find(l.children, test);
    if (inner) return inner;
  }
  return undefined;
}

export function newLayer(doc: Doc, name: string): Layer {
  return { id: nextLayerId++, name, visible: true, opacity: 1, blend: "normal", tiles: new Array(doc.tileCount).fill(null), rev: 0 };
}

export function newGroup(doc: Doc, name: string, children: Layer[] = []): Layer {
  return { ...newLayer(doc, name), children, passThrough: true };
}

function releaseLayer(layer: Layer) {
  for (const t of layer.tiles) t?.release();
  layer.tiles = layer.tiles.map(() => null);
  releaseMask(layer.mask);
  if (layer.mask) layer.mask.tiles = layer.mask.tiles.map(() => null);
  releaseMask(layer.filterMask);
  if (layer.filterMask) layer.filterMask.tiles = layer.filterMask.tiles.map(() => null);
  layer.children?.forEach(releaseLayer);
}

/** A copy that shares the same (unchanging) tiles; a group's layers are copied too. */
export function cloneLayer(layer: Layer, name: string): Layer {
  const copy: Layer = { ...layer, id: nextLayerId++, name, tiles: layer.tiles.map((t) => t?.retain() ?? null), rev: 0 };
  if (layer.children) copy.children = layer.children.map((c) => cloneLayer(c, c.name));
  if (layer.lock) copy.lock = { ...layer.lock };
  copy.mask = copyMask(layer.mask);
  copy.filterMask = copyMask(layer.filterMask);
  if (layer.vmask) copy.vmask = { ...layer.vmask };
  return copy;
}

/**
 * The layer with its pixels (and a group's layers' pixels) replaced by `fn`'s, as new layer objects.
 * Masks go along when `masks` is "all" (the whole image changes) or "linked" (the layer moves).
 */
export function mapPixels(layer: Layer, fn: (l: Layer) => (Tile | null)[], masks: "all" | "linked" = "all"): Layer {
  const mask = layer.mask && (masks === "all" || layer.mask.linked) ? { ...layer.mask, tiles: fn(maskLayer(layer)), rev: layer.mask.rev + 1 } : copyMask(layer.mask);
  // The filters' mask always goes with the pixels.
  const filterMask = layer.filterMask && { ...layer.filterMask, tiles: fn(maskLayer(layer, "filters")), rev: layer.filterMask.rev + 1 };
  if (layer.children) return { ...layer, mask, children: layer.children.map((c) => mapPixels(c, fn, masks)), rev: layer.rev + 1 };
  return { ...layer, mask, filterMask, text: undefined, shape: undefined, tiles: fn(layer), rev: layer.rev + 1 };
}

/** The next free "Layer N" name. */
export function nextLayerName(doc: Doc, base = "Layer"): string {
  const all = doc.allLayers;
  let n = all.filter((l) => !l.children).length + 1;
  const names = new Set(all.map((l) => l.name));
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

export function addLayer(doc: Doc, layer: Layer, at: Place = doc.placeNew(), label = "New layer") {
  commit(doc, addLayerStep(doc, layer, at, label));
}

/** Adds a layer now and returns the step that does it, for a caller that puts it in the history with others. */
export function addLayerStep(doc: Doc, layer: Layer, at: Place = doc.placeNew(), label = "New layer"): Step {
  const prevActive = doc.activeId;
  const { list, index } = at;
  const apply = () => {
    list.splice(index, 0, layer);
    doc.activeId = layer.id;
    doc.markLayerDirty(layer);
  };
  apply();
  return {
    label,
    icon: "layers-plus",
    undo: () => {
      doc.markLayerDirty(layer);
      list.splice(list.indexOf(layer), 1);
      doc.activeId = prevActive;
    },
    redo: apply,
    dispose: (applied) => !applied && releaseLayer(layer),
  };
}

/** Deletes a layer now and returns the step that does it. */
export function removeStep(doc: Doc, layer: Layer, label: string): Step {
  const list = doc.siblingsOf(layer);
  const parent = doc.parentOf(layer);
  const index = list.indexOf(layer);
  const wasActive = doc.activeId;
  const apply = () => {
    doc.markLayerDirty(layer);
    list.splice(list.indexOf(layer), 1);
    if (!doc.layer(doc.activeId)) doc.activeId = list[Math.max(0, index - 1)]?.id ?? parent?.id ?? doc.layers[doc.layers.length - 1]?.id ?? 0;
  };
  apply();
  return {
    label,
    icon: "trash-2",
    undo: () => {
      list.splice(index, 0, layer);
      doc.activeId = wasActive;
      doc.markLayerDirty(layer);
    },
    redo: apply,
    dispose: (applied) => applied && releaseLayer(layer),
  };
}

/** Deletes a layer (a group with everything in it). The image keeps at least one layer. */
export function deleteLayer(doc: Doc, layer: Layer, label = "Delete layer") {
  if (doc.layers.length <= 1 && doc.layers[0] === layer) return false;
  commit(doc, removeStep(doc, layer, label));
  return true;
}

export function duplicateLayer(doc: Doc, layer: Layer) {
  const list = doc.siblingsOf(layer);
  addLayer(doc, cloneLayer(layer, `${layer.name} copy`), { list, index: list.indexOf(layer) + 1 }, "Duplicate layer");
}

/** Whether `inner` is `outer` or inside it. */
export function contains(outer: Layer, inner: Layer): boolean {
  return outer === inner || !!outer.children?.some((c) => contains(c, inner));
}

/** Moves a layer to another place in the stack (into or out of groups too), as one step. */
export function moveLayerTo(doc: Doc, layer: Layer, to: Place, label = "Move layer") {
  if (find([layer], (l) => l.children === to.list)) return; // not into itself
  const from: Place = { list: doc.siblingsOf(layer), index: doc.siblingsOf(layer).indexOf(layer) };
  if (from.index < 0) return;
  // The index counts with the layer still in place.
  let index = Math.max(0, Math.min(to.list.length, to.index));
  if (to.list === from.list && index > from.index) index--;
  if (to.list === from.list && index === from.index) return;
  const place = (a: Place, b: Place) => {
    a.list.splice(a.list.indexOf(layer), 1);
    b.list.splice(b.index, 0, layer);
    doc.markAllDirty();
  };
  const dest = { list: to.list, index };
  place(from, dest);
  commit(doc, { label, icon: "arrow-up-down", undo: () => place(dest, from), redo: () => place(from, dest), dispose: () => {} });
}

/** Puts layers (all in one list) into a new group where the topmost of them was, as one step. */
export function groupLayers(doc: Doc, layers: Layer[], group: Layer, label = "Group layers") {
  const list = doc.siblingsOf(layers[0]);
  const at = layers.map((l) => list.indexOf(l)).sort((a, b) => a - b);
  const ordered = at.map((i) => list[i]);
  const index = at[at.length - 1] - (at.length - 1);
  const beforeActive = doc.activeId;
  group.children = ordered;
  const apply = () => {
    for (let k = at.length - 1; k >= 0; k--) list.splice(at[k], 1);
    list.splice(index, 0, group);
    doc.activeId = group.id;
    doc.picked.clear();
    doc.markLayerDirty(group);
  };
  apply();
  commit(doc, {
    label,
    icon: "folder",
    undo: () => {
      doc.markLayerDirty(group);
      list.splice(list.indexOf(group), 1);
      at.forEach((i, k) => list.splice(i, 0, ordered[k]));
      doc.activeId = beforeActive;
    },
    redo: apply,
    dispose: () => {},
  });
}

/** Takes a group's layers out where the group was, and the group away, as one step. */
export function ungroupLayers(doc: Doc, group: Layer) {
  const list = doc.siblingsOf(group);
  const index = list.indexOf(group);
  const kids = [...group.children!];
  const beforeActive = doc.activeId;
  const apply = () => {
    doc.markLayerDirty(group);
    list.splice(index, 1, ...kids);
    // Emptied in place: earlier steps hold this very array.
    group.children!.splice(0);
    doc.activeId = kids[kids.length - 1]?.id ?? list[Math.max(0, index - 1)]?.id ?? 0;
  };
  apply();
  commit(doc, {
    label: "Ungroup layers",
    icon: "folder-open",
    undo: () => {
      list.splice(index, kids.length, group);
      group.children!.push(...kids);
      doc.activeId = beforeActive;
      doc.markLayerDirty(group);
    },
    redo: apply,
    dispose: () => {},
  });
}

/** Moves a layer to index `to` among its siblings. */
export function moveLayer(doc: Doc, layer: Layer, to: number) {
  const list = doc.siblingsOf(layer);
  const from = list.indexOf(layer);
  to = Math.max(0, Math.min(list.length - 1, to));
  if (from === to || from < 0) return;
  moveLayerTo(doc, layer, { list, index: to > from ? to + 1 : to });
}

/**
 * Replaces `count` layers at `index` in `list` with `layers`, as one step (merging, grouping,
 * transforming a layer). The ones taken out are freed when the step is gone for good, unless
 * they're among the new ones (grouping moves layers into the group).
 */
export function spliceLayers(doc: Doc, list: Layer[], index: number, count: number, layers: Layer[], activeId: number, label: string, icon: string) {
  const removed = list.slice(index, index + count);
  const beforeActive = doc.activeId;
  const put = (out: Layer[], into: Layer[], a: number) => {
    out.forEach((l) => doc.markLayerDirty(l));
    list.splice(index, out.length, ...into);
    into.forEach((l) => doc.markLayerDirty(l));
    doc.activeId = a;
  };
  put(removed, layers, activeId);
  // A layer in both (grouping moves layers into a new group) is never freed.
  const free = (l: Layer, keep: Layer[]) => {
    if (keep.some((o) => contains(o, l))) return;
    for (const t of l.tiles) t?.release();
    l.tiles = l.tiles.map(() => null);
    releaseMask(l.mask);
    l.children?.forEach((c) => free(c, keep));
  };
  commit(doc, {
    label,
    icon,
    undo: () => put(layers, removed, beforeActive),
    redo: () => put(removed, layers, activeId),
    dispose: (applied) => (applied ? removed.forEach((l) => free(l, layers)) : layers.forEach((l) => free(l, removed))),
  });
}

export type LayerProps = Partial<Pick<Layer, "name" | "visible" | "opacity" | "blend" | "passThrough" | "lock" | "label" | "clip">>;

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
  if (doc.activeId !== id) {
    doc.maskEditing = false;
    if (doc.viewMask) {
      doc.viewMask = false;
      doc.markAllDirty();
    }
  }
  doc.activeId = id;
  doc.touch();
}

/**
 * Gives a layer a new mask (or none), as one step; the step holds the old one's tiles. The
 * new mask's tiles must already be held once for the layer.
 */
export function maskStep(doc: Doc, layer: Layer, after: LayerMask | undefined, label: string, icon = "square-dashed") {
  commit(doc, maskChange(doc, layer, after, label, icon));
}

/** maskStep's change, made now and returned as a step for a caller that combines it with others. */
export function maskChange(doc: Doc, layer: Layer, after: LayerMask | undefined, label: string, icon = "square-dashed"): Step {
  const before = layer.mask;
  const put = (m: LayerMask | undefined) => {
    doc.markLayerDirty(layer);
    // Hidden where the mask has no pixels: tiles the layer is empty in are unaffected, the rest change.
    layer.mask = m;
    if (!m && doc.activeId === layer.id) doc.maskEditing = false;
    if (!m && doc.viewMask && doc.activeId === layer.id) doc.viewMask = false;
    layer.rev++;
    doc.markAllDirty();
  };
  put(after);
  // The step keeps both masks' tiles; whichever isn't in use when it goes is freed.
  const b = copyMask(before);
  releaseMask(before);
  return {
    label,
    icon,
    undo: () => put(b),
    redo: () => put(after),
    dispose: (applied) => releaseMask(applied ? b : after),
  };
}

/**
 * Gives a layer new live filters (none takes them away), as one step. The first brings a filter
 * mask that shows them everywhere; the last one gone takes the mask with it.
 */
export function filtersStep(doc: Doc, layer: Layer, filters: LiveFilter[] | undefined, label: string, icon = "sparkles", mask?: LayerMask) {
  const f0 = layer.filters;
  const m0 = layer.filterMask;
  const f1 = filters?.length ? filters : undefined;
  // A new mask (`mask`, else one that shows everything) comes with the first filter.
  const m1 = f1 ? (m0 ?? mask ?? { tiles: new Array<Tile | null>(doc.tileCount).fill(null), fill: 1 as const, enabled: true, linked: true, rev: 0 }) : undefined;
  const put = (f: LiveFilter[] | undefined, m: LayerMask | undefined) => {
    layer.filters = f;
    layer.filterMask = m;
    if (!m && doc.activeId === layer.id && doc.maskKind === "filters") doc.maskEditing = false;
    layer.rev++;
    doc.markAllDirty();
  };
  put(f1, m1);
  commit(doc, {
    label,
    icon,
    undo: () => put(f0, m0),
    redo: () => put(f1, m1),
    // The mask that's no longer anywhere is freed.
    dispose: (applied) => m0 !== m1 && releaseMask(applied ? m0 : m1),
  });
}

/** Gives a layer new effects (or none), as one step. */
export function styleStep(doc: Doc, layer: Layer, style: LayerStyle | undefined, label: string, icon = "sparkles") {
  const before = layer.style;
  const after = style && (style.effects.length || style.fill < 1) ? style : undefined;
  const put = (s: LayerStyle | undefined) => {
    layer.style = s;
    layer.rev++;
    doc.markAllDirty();
  };
  put(after);
  commit(doc, { label, icon, undo: () => put(before), redo: () => put(after), dispose: () => {} });
}

/** Gives an adjustment layer new settings, as one step. */
export function setAdjustStep(doc: Doc, layer: Layer, after: LayerAdjust, label: string, icon = "sliders-horizontal") {
  const before = layer.adjust;
  const put = (a: LayerAdjust | undefined) => {
    layer.adjust = a;
    layer.rev++;
    doc.markAllDirty();
  };
  put(after);
  commit(doc, { label, icon, undo: () => put(before), redo: () => put(after), dispose: () => {} });
}

/** Gives a fill layer new settings, as one step. */
export function setFillStep(doc: Doc, layer: Layer, after: FillSpec, label: string, icon = "paint-bucket") {
  const before = layer.fill;
  const put = (f: FillSpec | undefined) => {
    layer.fill = f;
    layer.rev++;
    doc.markAllDirty();
  };
  put(after);
  commit(doc, { label, icon, undo: () => put(before), redo: () => put(after), dispose: () => {} });
}

/** Turns a mask on or off, or links or unlinks it, as one step. */
export function setMaskProps(doc: Doc, layer: Layer, props: Partial<Pick<LayerMask, "enabled" | "linked">> & { vector?: boolean }, label: string) {
  if (!layer.mask && !layer.vmask) return;
  const read = () => ({ enabled: layer.mask?.enabled, linked: layer.mask?.linked, vector: layer.vmask?.enabled });
  const before = read();
  const set = (p: { enabled?: boolean; linked?: boolean; vector?: boolean }) => {
    if (layer.mask) {
      if (p.enabled !== undefined) layer.mask.enabled = p.enabled;
      if (p.linked !== undefined) layer.mask.linked = p.linked;
    }
    if (layer.vmask && p.vector !== undefined) layer.vmask.enabled = p.vector;
    layer.rev++;
    doc.markAllDirty();
  };
  set(props);
  const after = read();
  commit(doc, { label, icon: "square-dashed", undo: () => set(before), redo: () => set(after), dispose: () => {} });
}

/** Gives a layer a vector mask (or takes it away), as one step. */
export function vectorMaskStep(doc: Doc, layer: Layer, after: VectorMask | undefined, label: string) {
  const before = layer.vmask;
  const put = (v: VectorMask | undefined) => {
    layer.vmask = v && { ...v };
    layer.rev++;
    doc.markAllDirty();
  };
  put(after);
  commit(doc, { label, icon: "pen-tool", undo: () => put(before), redo: () => put(after), dispose: () => {} });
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
export function reshape(
  doc: Doc,
  width: number,
  height: number,
  layers: Layer[],
  label: string,
  icon: string,
  selection: Selection | null = null,
  m: Affine | ((x: number, y: number) => [number, number]) | null = null,
) {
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
