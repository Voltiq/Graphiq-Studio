/*
 * The Edit stack's commands: switching a step on or off, moving it, opening
 * its settings, and showing it on its own (solo).
 */

import { ADJUST } from "../engine/adjust";
import { moveLayer, setActive, setLayerProps, type Doc, type Layer } from "../engine/document";
import { clippedTo, stackOf, type StackStep } from "../engine/stack";
import { t } from "../lib/i18n";
import { runAdjustment } from "./adjust";
import { openDialog } from "./dialogs";
import { afterEdit, changed, maskCommands, settle } from "./editor";
import { liveFilterCommands } from "./filter";
import { styleCommands } from "./style";

function done() {
  afterEdit();
  changed();
}

/** Whether a step can be moved one place (`dir` 1 later, -1 earlier). */
export function canMove(doc: Doc, layer: Layer, s: StackStep, dir: 1 | -1): boolean {
  if (s.kind === "filter") {
    const to = s.index + dir;
    return to >= 0 && to < (layer.filters?.length ?? 0);
  }
  if (s.kind === "clipped") {
    const list = clippedTo(doc, layer);
    const to = list.indexOf(s.layer) + dir;
    return to >= 0 && to < list.length;
  }
  return false;
}

export const stackCommands = {
  toggle: (doc: Doc, layer: Layer, s: StackStep) => {
    settle(doc);
    switch (s.kind) {
      case "content":
        setLayerProps(doc, layer, { visible: !layer.visible }, layer.visible ? t("Hide layer") : t("Show layer"));
        return done();
      case "filter":
        return liveFilterCommands.toggle(doc, layer, s.index);
      case "filterMask":
        return liveFilterCommands.toggleMask(doc, layer);
      case "mask":
        return maskCommands.toggle();
      case "vmask":
        return maskCommands.toggleVector();
      case "effect":
        return styleCommands.toggle(s.effect, layer);
      case "clipped":
        setLayerProps(doc, s.layer, { visible: !s.layer.visible }, s.layer.visible ? t("Hide layer") : t("Show layer"));
        return done();
    }
  },
  move: (doc: Doc, layer: Layer, s: StackStep, dir: 1 | -1) => {
    if (!canMove(doc, layer, s, dir)) return;
    settle(doc);
    if (s.kind === "filter") return liveFilterCommands.move(doc, layer, s.index, dir);
    if (s.kind === "clipped") {
      const list = doc.siblingsOf(s.layer);
      moveLayer(doc, s.layer, list.indexOf(s.layer) + dir);
      // It moved within the layers clipped to the same base: the active layer stays.
      if (doc.activeId !== layer.id) setActive(doc, layer.id);
      doc.markAllDirty();
      done();
    }
  },
  /** Opens the step's settings, where it has any. */
  edit: (doc: Doc, layer: Layer, s: StackStep) => {
    settle(doc);
    if (s.kind === "filter") return liveFilterCommands.edit(doc, layer, s.index);
    if (s.kind === "effect") return styleCommands.open(s.effect, layer);
    if (s.kind === "content" && layer.fill) return openDialog({ kind: "fill", docId: doc.id, layerId: layer.id });
    if (s.kind === "clipped") {
      const l = s.layer;
      if (l.fill) return openDialog({ kind: "fill", docId: doc.id, layerId: l.id });
      if (l.adjust) {
        setActive(doc, l.id);
        doc.maskEditing = false;
        changed();
        return runAdjustment(ADJUST[l.adjust.id]);
      }
    }
  },
  /** Shows step `k` on its own, or the whole image again when it already is. */
  solo: (doc: Doc, layer: Layer, k: number) => {
    const on = doc.solo?.layerId === layer.id && doc.solo.step === k;
    doc.solo = on ? null : { layerId: layer.id, step: Math.min(k, stackOf(doc, layer).length - 1) };
    doc.markAllDirty();
    changed();
  },
  endSolo: (doc: Doc) => {
    if (!doc.solo) return;
    doc.solo = null;
    doc.markAllDirty();
    changed();
  },
};
