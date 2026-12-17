/*
 * Adjustment commands: the ones with values open their dialog (which
 * previews on the canvas); the others apply to the active layer at once,
 * inside the selection when there is one.
 */

import { ADJUST, ADJUSTMENTS, adjustTiles, defaults, isIdentity, type AdjustDef, type AdjustId, type ColourContext, type Params } from "../engine/adjust";
import { layerHistogram } from "../engine/histogram";
import { autoColour, autoContrast, autoLevels, levelsLut, neutralLevels, type Histogram, type Levels } from "../engine/tone";
import { commit, tilesStep } from "../engine/document";
import type { Lut } from "../engine/tone";
import { t } from "../lib/i18n";
import { activeDoc, app } from "./app";
import { openDialog } from "./dialogs";
import { afterEdit, canChange, changed, settle } from "./editor";

/** The values each dialog was last confirmed with, to start from next time. */
export const lastParams: Partial<Record<AdjustId, Params>> = {};

/** Adjusts the active layer of the active document as one history step. */
export function applyAdjustment(d: AdjustDef, params: Params = defaults(d), lut?: Lut | null, name = d.name, icon = d.icon) {
  const doc = activeDoc();
  const layer = doc?.active;
  // Values that change nothing make no history step.
  if (!doc || !layer || isIdentity(d, params, lut)) return;
  const changes = adjustTiles(doc, layer, d, params, lut);
  if (changes.size) commit(doc, tilesStep(doc, layer, changes, t(name), icon));
  afterEdit();
  changed();
}

export function runAdjustment(d: AdjustDef) {
  const doc = activeDoc();
  if (!doc?.active) return;
  settle(doc);
  if (!canChange(doc, doc.active, "pixels")) return;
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
  const layer = doc?.active;
  const a = AUTO.find((x) => x.id === id);
  if (!doc || !layer || !a) return;
  settle(doc);
  if (!canChange(doc, layer, "pixels")) return;
  const h = layerHistogram(doc, layer);
  if (!h.total) return;
  applyAdjustment(ADJUST.levels, {}, levelsLut(a.levels(h)), a.name, a.icon);
}

export { ADJUSTMENTS };
