/*
 * Filter commands: each opens its dialog (which previews on the canvas and at
 * full size in the dialog); Repeat (Ctrl+F) applies the last one again with
 * the same values, as Paint.NET does.
 */

import type { Params } from "../engine/adjust";
import { commit, filtersStep, newLayer, tilesStep, type Doc, type Layer, type LayerMask, type LiveFilter } from "../engine/document";
import type { BlendMode } from "../engine/blend";
import { fillMask } from "../engine/renderer";
import { FilterSession, filterTiles, type FilterDef, type FilterId } from "../engine/filter";
import { FILTER } from "../engine/filters";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { colourContext } from "./adjust";
import { activeDoc, bump } from "./app";
import { openDialog } from "./dialogs";
import { afterEdit, canChange, changed, settle } from "./editor";

/** The values each filter was last confirmed with, to start from next time. */
export const lastFilterParams: Partial<Record<FilterId, Params>> = {};

/** The filter Repeat applies, with its values, and whether it was added live. */
export let lastFilter: { id: FilterId; params: Params; live: boolean } | null = null;

/** Whether filter dialogs add live filters (the last choice). */
export const filterPrefs = { live: false };

/** A session on the active layer, or null (with a message) when the filter can't run here. */
export function startSession(doc: Doc, layer: Layer, d: FilterDef, params: Params): FilterSession | null {
  try {
    return new FilterSession(doc, layer, d, params, colourContext());
  } catch (e) {
    toast({ kind: "error", title: t("{0} couldn't run", t(d.name)), description: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

/** Applies the session's filter to its layer as one history step, and remembers it for Repeat. */
export function applyFilter(s: FilterSession, params: Params) {
  const layer = s.doc.layer(s.layerId);
  lastFilterParams[s.def.id] = { ...params };
  lastFilter = { id: s.def.id, params: { ...params }, live: false };
  bump();
  if (!layer || !s.active) return;
  const changes = filterTiles(s);
  if (changes.size) commit(s.doc, tilesStep(s.doc, layer, changes, t(s.def.name), s.def.icon));
  afterEdit();
  changed();
}

export function runFilter(d: FilterDef) {
  const doc = activeDoc();
  if (!doc?.target) return;
  settle(doc);
  if (!canChange(doc, doc.target, "pixels")) return;
  openDialog({ kind: "filter", docId: doc.id, id: d.id });
}

/** Applies the last filter again with the same values. */
export function repeatFilter() {
  const doc = activeDoc();
  const layer = doc?.target;
  if (!doc || !layer || !lastFilter) return;
  settle(doc);
  if (!canChange(doc, layer, "pixels")) return;
  const d = FILTER[lastFilter.id];
  if (lastFilter.live && liveTarget(doc)) {
    addLiveFilter(doc, liveTarget(doc)!, { id: d.id, params: { ...lastFilter.params }, colours: colourContext(), enabled: true, opacity: 1, blend: "normal" });
    afterEdit();
    changed();
    return;
  }
  const s = startSession(doc, layer, d, lastFilter.params);
  if (!s) return;
  try {
    applyFilter(s, lastFilter.params);
  } finally {
    s.dispose();
  }
}

// ----- Live filters -----

/** The layer a live filter would go on: the active one, when it's a layer of pixels (not a mask, group, adjustment or fill). */
export function liveTarget(doc: Doc): Layer | null {
  const l = doc.target;
  if (!l || l.id < 0 || l.children || l.adjust || l.fill) return null;
  return l;
}

/** Adds a live filter on top of the layer's, as one step. A selection becomes the filters' mask when the layer has none yet. */
export function addLiveFilter(doc: Doc, layer: Layer, f: LiveFilter) {
  lastFilterParams[f.id] = { ...f.params };
  lastFilter = { id: f.id, params: { ...f.params }, live: true };
  bump();
  let mask: LayerMask | undefined;
  if (!layer.filterMask && doc.selection) {
    const blank: Layer = { ...newLayer(doc, ""), tiles: new Array(doc.tileCount).fill(null) };
    const changes = fillMask(doc, blank, doc.selection.tiles, [1, 1, 1, 1]);
    mask = { tiles: blank.tiles.map((_, i) => changes.get(i)?.retain() ?? null), fill: 0, enabled: true, linked: true, rev: 0 };
  }
  filtersStep(doc, layer, [...(layer.filters ?? []), f], t("Live {0}", t(FILTER[f.id].name).toLowerCase()), FILTER[f.id].icon, mask);
}

/** Changes a layer's live filter `index` (its values, blending or whether it's on), as one step. */
export function changeLiveFilter(doc: Doc, layer: Layer, index: number, change: Partial<LiveFilter>, label: string) {
  const list = layer.filters;
  if (!list?.[index]) return;
  filtersStep(doc, layer, list.map((f, i) => (i === index ? { ...f, ...change } : f)), label, FILTER[list[index].id].icon);
  afterEdit();
  changed();
}

export const liveFilterCommands = {
  /** Opens filter `index`'s dialog to change its values. */
  edit: (doc: Doc, layer: Layer, index: number) => {
    const f = layer.filters?.[index];
    if (!f) return;
    settle(doc);
    if (doc.activeId !== layer.id) doc.activeId = layer.id;
    doc.maskEditing = false;
    openDialog({ kind: "filter", docId: doc.id, id: f.id, live: { layerId: layer.id, index } });
  },
  toggle: (doc: Doc, layer: Layer, index: number) => {
    const f = layer.filters?.[index];
    if (f) changeLiveFilter(doc, layer, index, { enabled: !f.enabled }, f.enabled ? t("Hide live filter") : t("Show live filter"));
  },
  blend: (doc: Doc, layer: Layer, index: number, blend: BlendMode) => changeLiveFilter(doc, layer, index, { blend }, t("Live filter blending")),
  remove: (doc: Doc, layer: Layer, index: number) => {
    if (!layer.filters?.[index]) return;
    filtersStep(doc, layer, layer.filters.filter((_, i) => i !== index), t("Delete live filter"), "trash-2");
    afterEdit();
    changed();
  },
  /** Takes all of the layer's live filters away. */
  clear: (doc: Doc, layer: Layer) => {
    if (!layer.filters?.length) return;
    filtersStep(doc, layer, undefined, t("Delete live filters"), "trash-2");
    afterEdit();
    changed();
  },
  /** Moves filter `index` one up (later, `dir` 1) or down in the order they run. */
  move: (doc: Doc, layer: Layer, index: number, dir: 1 | -1) => {
    const list = layer.filters?.slice();
    const to = index + dir;
    if (!list || to < 0 || to >= list.length) return;
    [list[index], list[to]] = [list[to], list[index]];
    filtersStep(doc, layer, list, t("Reorder live filters"), "arrow-up-down");
    afterEdit();
    changed();
  },
  /** Paint on the filters' mask (true) or the layer (false). */
  editMask: (doc: Doc, layer: Layer, on: boolean) => {
    if (doc.activeId !== layer.id) doc.activeId = layer.id;
    doc.maskEditing = on && !!layer.filterMask;
    if (doc.maskEditing) doc.maskKind = "filters";
    doc.touch();
    changed();
  },
  /** Turns the filters' mask off or on. */
  toggleMask: (doc: Doc, layer: Layer) => {
    const m = layer.filterMask;
    if (!m) return;
    const before = m.enabled;
    const put = (on: boolean) => {
      m.enabled = on;
      layer.rev++;
      doc.markAllDirty();
    };
    put(!before);
    commit(doc, { label: before ? t("Turn filter mask off") : t("Turn filter mask on"), icon: "square-dashed", undo: () => put(before), redo: () => put(!before), dispose: () => {} });
    changed();
  },
};

/** The Effects menu: a submenu per kind. */
export const EFFECTS_MENU: { label: string; icon: string; items: FilterId[] }[] = [
  { label: "Blur", icon: "droplet", items: ["gaussianBlur", "boxBlur", "motionBlur", "radialBlur", "surfaceBlur", "lensBlur", "tiltShift"] },
  { label: "Sharpen", icon: "focus", items: ["unsharpMask", "smartSharpen", "highPass"] },
  { label: "Noise", icon: "chart-scatter", items: ["addNoise", "reduceNoise", "median", "dustScratches"] },
  { label: "Stylise", icon: "palette", items: ["emboss", "findEdges", "outline", "oilPaint", "pixelate", "crystallise", "halftone", "glow"] },
  { label: "Distort", icon: "shapes", items: ["twirl", "pinch", "spherise", "ripple", "wave", "polar", "displace"] },
  { label: "Render", icon: "cloud-sun", items: ["clouds", "fractalNoise", "vignette", "lensFlare"] },
];
