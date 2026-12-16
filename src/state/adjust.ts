/*
 * Adjustment commands: the ones with values open their dialog (which
 * previews on the canvas); the others apply to the active layer at once,
 * inside the selection when there is one.
 */

import { ADJUSTMENTS, adjustTiles, defaults, isIdentity, type AdjustDef, type AdjustId, type Params } from "../engine/adjust";
import { commit, tilesStep } from "../engine/document";
import type { Lut } from "../engine/tone";
import { t } from "../lib/i18n";
import { activeDoc } from "./app";
import { openDialog } from "./dialogs";
import { afterEdit, changed, settle } from "./editor";

/** The values each dialog was last confirmed with, to start from next time. */
export const lastParams: Partial<Record<AdjustId, Params>> = {};

/** Adjusts the active layer of the active document as one history step. */
export function applyAdjustment(d: AdjustDef, params: Params = defaults(d), lut?: Lut | null) {
  const doc = activeDoc();
  const layer = doc?.active;
  // Values that change nothing make no history step.
  if (!doc || !layer || isIdentity(d, params, lut)) return;
  const changes = adjustTiles(doc, layer, d, params, lut);
  if (changes.size) commit(doc, tilesStep(doc, layer, changes, t(d.name), d.icon));
  afterEdit();
  changed();
}

export function runAdjustment(d: AdjustDef) {
  const doc = activeDoc();
  if (!doc?.active) return;
  settle(doc);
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
  "blackWhite",
  "sepia",
  "invert",
  "invertAlpha",
  "-",
  "posterize",
  "threshold",
];

export { ADJUSTMENTS };
