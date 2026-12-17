/*
 * Filter commands: each opens its dialog (which previews on the canvas and at
 * full size in the dialog); Repeat (Ctrl+F) applies the last one again with
 * the same values, as Paint.NET does.
 */

import type { Params } from "../engine/adjust";
import { commit, tilesStep, type Doc, type Layer } from "../engine/document";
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

/** The filter Repeat applies, with its values. */
export let lastFilter: { id: FilterId; params: Params } | null = null;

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
  lastFilter = { id: s.def.id, params: { ...params } };
  bump();
  if (!layer || !s.active) return;
  const changes = filterTiles(s);
  if (changes.size) commit(s.doc, tilesStep(s.doc, layer, changes, t(s.def.name), s.def.icon));
  afterEdit();
  changed();
}

export function runFilter(d: FilterDef) {
  const doc = activeDoc();
  if (!doc?.active) return;
  settle(doc);
  if (!canChange(doc, doc.active, "pixels")) return;
  openDialog({ kind: "filter", docId: doc.id, id: d.id });
}

/** Applies the last filter again with the same values. */
export function repeatFilter() {
  const doc = activeDoc();
  const layer = doc?.active;
  if (!doc || !layer || !lastFilter) return;
  settle(doc);
  if (!canChange(doc, layer, "pixels")) return;
  const d = FILTER[lastFilter.id];
  const s = startSession(doc, layer, d, lastFilter.params);
  if (!s) return;
  try {
    applyFilter(s, lastFilter.params);
  } finally {
    s.dispose();
  }
}

/** The Effects menu: a submenu per kind. */
export const EFFECTS_MENU: { label: string; icon: string; items: FilterId[] }[] = [
  { label: "Blur", icon: "droplet", items: ["gaussianBlur", "boxBlur", "motionBlur", "radialBlur", "surfaceBlur", "lensBlur", "tiltShift"] },
  { label: "Sharpen", icon: "focus", items: ["unsharpMask", "smartSharpen", "highPass"] },
  { label: "Noise", icon: "chart-scatter", items: ["addNoise", "reduceNoise", "median", "dustScratches"] },
  { label: "Stylise", icon: "palette", items: ["emboss", "findEdges", "outline", "oilPaint", "pixelate", "crystallise", "halftone", "glow"] },
  { label: "Distort", icon: "shapes", items: ["twirl", "pinch", "spherise", "ripple", "wave", "polar", "displace"] },
  { label: "Render", icon: "cloud-sun", items: ["clouds", "fractalNoise", "vignette", "lensFlare"] },
];
