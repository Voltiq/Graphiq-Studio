/*
 * Adjustment commands: the ones with values open their dialog (which
 * previews on the canvas); the others apply to the active layer at once,
 * inside the selection when there is one.
 */

import { ADJUST, ADJUSTMENTS, AdjustPreview, adjustTiles, defaults, isIdentity, type AdjustDef, type AdjustId, type ColourContext, type Params } from "../engine/adjust";
import { layerHistogram } from "../engine/histogram";
import { autoColour, autoContrast, autoLevels, levelsLut, neutralLevels, type Histogram, type Levels } from "../engine/tone";
import { commit, setAdjustStep, tilesStep, type Doc, type Layer, type LayerAdjust } from "../engine/document";
import type { Lut } from "../engine/tone";
import { t } from "../lib/i18n";
import { activeDoc, app } from "./app";
import { openDialog } from "./dialogs";
import { afterEdit, canChange, changed, settle } from "./editor";

/** The values each dialog was last confirmed with, to start from next time. */
export const lastParams: Partial<Record<AdjustId, Params>> = {};

/** The active layer when it's an adjustment layer of this kind (and its pixels, not its mask, are being edited). */
export function adjustLayer(doc: Doc, d: AdjustDef): Layer | undefined {
  const l = doc.active;
  return !doc.maskEditing && l?.adjust?.id === d.id ? l : undefined;
}

/** What an adjustment dialog shows on the canvas as its values change. */
export interface LivePreview {
  set(params: Params, on?: boolean, lut?: Lut | null): void;
  dispose(): void;
}

/** An adjustment layer's settings changing while its dialog is open. */
class LayerPreview implements LivePreview {
  private readonly before: LayerAdjust;
  constructor(
    private doc: Doc,
    private layer: Layer,
  ) {
    this.before = layer.adjust!;
    doc.previewing = true;
  }
  private done = false;
  set(params: Params, on = true, lut: Lut | null = this.before.lut) {
    if (this.done) return;
    this.layer.adjust = on ? { ...this.before, params: { ...params }, lut } : this.before;
    this.doc.markAllDirty();
  }
  /** Puts the settings back as they were; only once (OK makes its step after this, and a later call mustn't undo it). */
  dispose() {
    if (this.done) return;
    this.done = true;
    this.doc.previewing = false;
    this.layer.adjust = this.before;
    this.doc.markAllDirty();
  }
}

/** Starts the canvas preview for an adjustment dialog: on the active layer's pixels, or an adjustment layer's settings. */
export function previewAdjust(doc: Doc, d: AdjustDef, params: Params, lut: Lut | null): LivePreview | null {
  const own = adjustLayer(doc, d);
  if (own) {
    const p = new LayerPreview(doc, own);
    p.set(params, true, lut);
    return p;
  }
  const layer = doc.target;
  return layer ? new AdjustPreview(doc, layer, d, params, lut) : null;
}

/** The dialog's OK: new settings for an adjustment layer, or the adjustment made on the active layer. */
export function finishAdjust(d: AdjustDef, params: Params, lut: Lut | null, state?: unknown) {
  const doc = activeDoc();
  const own = doc && adjustLayer(doc, d);
  if (!doc || !own) return applyAdjustment(d, params, lut);
  setAdjustStep(doc, own, { id: d.id, params: { ...params }, lut, state }, t(d.name), d.icon);
  changed();
}

/** What an adjustment layer's dialog was last left at (Levels and Curves), to open on. */
export function adjustState<S>(doc: Doc, d: AdjustDef): S | undefined {
  return adjustLayer(doc, d)?.adjust?.state as S | undefined;
}

/** Adjusts the active layer of the active document as one history step. */
export function applyAdjustment(d: AdjustDef, params: Params = defaults(d), lut?: Lut | null, name = d.name, icon = d.icon) {
  const doc = activeDoc();
  const layer = doc?.target;
  // Values that change nothing make no history step.
  if (!doc || !layer || isIdentity(d, params, lut)) return;
  const changes = adjustTiles(doc, layer, d, params, lut);
  if (changes.size) commit(doc, tilesStep(doc, layer, changes, t(name), icon));
  afterEdit();
  changed();
}

export function runAdjustment(d: AdjustDef) {
  const doc = activeDoc();
  if (!doc?.target) return;
  settle(doc);
  // On an adjustment layer of this kind: change its settings.
  if (adjustLayer(doc, d)) {
    if (d.params.length || d.dialog) openDialog({ kind: "adjust", docId: doc.id, id: d.id });
    return;
  }
  if (!canChange(doc, doc.target, "pixels")) return;
  if (d.params.length || d.dialog) openDialog({ kind: "adjust", docId: doc.id, id: d.id });
  else applyAdjustment(d);
}

/** The Adjustments menu, "-" between groups. */
export const ADJUST_MENU: (AdjustId | "-")[] = [
  "levels",
  "curves",
  "brightnessContrast",
  "hueSaturation",
  "exposure",
  "vibrance",
  "whiteBalance",
  "colorBalance",
  "channelMixer",
  "photoFilter",
  "selectiveColor",
  "-",
  "gradientMap",
  "-",
  "blackWhite",
  "sepia",
  "invert",
  "invertAlpha",
  "-",
  "posterize",
  "threshold",
];

/** The colours adjustments may use: the primary and secondary colours. */
export function colourContext(): ColourContext {
  const c = (x: { r: number; g: number; b: number }): [number, number, number] => [x.r, x.g, x.b];
  return { primary: c(app.primary), secondary: c(app.secondary) };
}

export type AutoId = "autoLevel" | "autoContrast" | "autoColor";

export const AUTO: { id: AutoId; name: string; icon: string; keys: string[]; levels: (h: Histogram) => Levels }[] = [
  { id: "autoLevel", name: "Auto level", icon: "wand-sparkles", keys: ["Ctrl+Shift+L"], levels: (h) => autoLevels(h, neutralLevels()) },
  { id: "autoContrast", name: "Auto contrast", icon: "contrast", keys: ["Ctrl+Alt+Shift+L"], levels: autoContrast },
  { id: "autoColor", name: "Auto colour", icon: "palette", keys: ["Ctrl+Alt+Shift+B"], levels: autoColour },
];

/** Stretches the active layer's tones (inside the selection) from its histogram, as one history step. */
export function runAuto(id: AutoId) {
  const doc = activeDoc();
  const layer = doc?.target;
  const a = AUTO.find((x) => x.id === id);
  if (!doc || !layer || !a) return;
  settle(doc);
  if (!canChange(doc, layer, "pixels")) return;
  const h = layerHistogram(doc, layer);
  if (!h.total) return;
  applyAdjustment(ADJUST.levels, {}, levelsLut(a.levels(h)), a.name, a.icon);
}

export { ADJUSTMENTS };
