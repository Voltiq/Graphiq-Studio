/* Liquify (Effects ▸ Liquify…): opens the dialog, and makes the history step when it's applied. */

import { commit, tilesStep } from "../engine/document";
import { Liquify } from "../engine/liquify";
import { Tile } from "../engine/tile";
import { t } from "../lib/i18n";
import { activeDoc } from "./app";
import { openDialog } from "./dialogs";
import { afterEdit, canChange, changed, settle } from "./editor";

export function openLiquify() {
  const doc = activeDoc();
  if (!doc?.target) return;
  settle(doc);
  if (!canChange(doc, doc.target, "pixels")) return;
  openDialog({ kind: "liquify", docId: doc.id });
}

/** Puts what the brush did on the layer as one step, and ends the session. */
export function applyLiquify(l: Liquify) {
  const doc = l.doc;
  const layer = doc.layer(l.layerId);
  const result = l.result();
  l.dispose();
  if (layer && result.size) {
    const changes = new Map<number, Tile | null>();
    for (const [idx, tex] of result) changes.set(idx, new Tile(tex));
    commit(doc, tilesStep(doc, layer, changes, t("Liquify"), "waves"));
  }
  afterEdit();
  changed();
}
