/*
 * The Edit stack: every non-destructive step that makes a layer look as it
 * does, in the order they apply. Its pixels (or text, shape, fill) first,
 * then its live filters and their mask, its masks, its effects, and the
 * layers clipped to it.
 *
 * Any step can be shown on its own (solo): the layer alone on the canvas, as
 * it looks after that step, the steps after it left out. The view is a copy
 * of the layer with those steps taken off, made again whenever the layer
 * changes; nothing about the layer itself changes.
 */

import { clipBase, styled, type Doc, type EffectKind, type Layer } from "./document";

export type StackStep =
  | { kind: "content" }
  | { kind: "filter"; index: number }
  | { kind: "filterMask" }
  | { kind: "mask" }
  | { kind: "vmask" }
  | { kind: "effect"; effect: EffectKind }
  | { kind: "clipped"; layer: Layer };

/** The layers clipped to `layer`, bottom first. */
export function clippedTo(doc: Doc, layer: Layer): Layer[] {
  if (layer.clip || layer.id < 0) return [];
  const list = doc.siblingsOf(layer);
  const out: Layer[] = [];
  for (let i = list.indexOf(layer) + 1; i < list.length && clipBase(list, i) === layer; i++) out.push(list[i]);
  return out;
}

/** The layer's steps, in the order they apply. */
export function stackOf(doc: Doc, layer: Layer): StackStep[] {
  const steps: StackStep[] = [];
  if (!layer.adjust && !layer.children) steps.push({ kind: "content" });
  layer.filters?.forEach((_, index) => steps.push({ kind: "filter", index }));
  if (layer.filters?.length && layer.filterMask) steps.push({ kind: "filterMask" });
  if (layer.mask) steps.push({ kind: "mask" });
  if (layer.vmask) steps.push({ kind: "vmask" });
  layer.style?.effects.forEach((e) => steps.push({ kind: "effect", effect: e.kind }));
  for (const l of clippedTo(doc, layer)) steps.push({ kind: "clipped", layer: l });
  return steps;
}

/** Whether a step is switched on. */
export function stepOn(layer: Layer, s: StackStep): boolean {
  switch (s.kind) {
    case "content":
      return layer.visible;
    case "filter":
      return !!layer.filters?.[s.index]?.enabled;
    case "filterMask":
      return !!layer.filterMask?.enabled;
    case "mask":
      return !!layer.mask?.enabled;
    case "vmask":
      return !!layer.vmask?.enabled;
    case "effect":
      return !layer.style?.hidden && !!layer.style?.effects.find((e) => e.kind === s.effect)?.enabled;
    case "clipped":
      return s.layer.visible;
  }
}

/** The layer as it looks after step `k` of `steps`: a copy without the steps after it, and the layers clipped to it so far. */
export function soloLayers(layer: Layer, steps: StackStep[], k: number): Layer[] {
  const upTo = steps.slice(0, k + 1);
  let lastFilter = -1;
  for (const s of upTo) if (s.kind === "filter") lastFilter = s.index;
  const has = (kind: StackStep["kind"]) => upTo.some((s) => s.kind === kind);
  const effects = new Set(upTo.flatMap((s) => (s.kind === "effect" ? [s.effect] : [])));
  const style = layer.style && effects.size ? { ...layer.style, effects: layer.style.effects.filter((e) => effects.has(e.kind)) } : undefined;
  const view: Layer = {
    ...layer,
    visible: true,
    opacity: 1,
    blend: "normal",
    clip: false,
    filters: lastFilter >= 0 ? layer.filters!.slice(0, lastFilter + 1) : undefined,
    filterMask: has("filterMask") ? layer.filterMask : undefined,
    mask: has("mask") ? layer.mask : undefined,
    vmask: has("vmask") ? layer.vmask : undefined,
    style: style && styled({ ...layer, style }) ? style : undefined,
  };
  return [view, ...upTo.flatMap((s) => (s.kind === "clipped" ? [s.layer] : []))];
}

/** What the solo view was made from: when any of it changes, it's made again. */
const soloKeys = new WeakMap<Doc, unknown[]>();

/**
 * Brings the solo view up to date: made again when its layer changes, gone when that layer isn't
 * the active one any more (or its step is gone). Marks the canvas to redraw when it changes.
 */
export function syncSolo(doc: Doc) {
  const solo = doc.solo;
  const layer = solo ? doc.layer(solo.layerId) : undefined;
  if (solo && (!layer || doc.activeId !== solo.layerId)) doc.solo = null;
  if (!doc.solo || !layer) {
    if (doc.soloView) {
      doc.soloView = null;
      soloKeys.delete(doc);
      doc.markAllDirty();
    }
    return;
  }
  const steps = stackOf(doc, layer);
  if (doc.solo.step >= steps.length) doc.solo = { ...doc.solo, step: steps.length - 1 };
  const clipped = steps.flatMap((s) => (s.kind === "clipped" ? [s.layer, s.layer.rev, s.layer.visible, s.layer.tiles, s.layer.adjust, s.layer.fill, s.layer.opacity, s.layer.blend] : []));
  const key = [layer, doc.solo.step, layer.rev, layer.tiles, layer.filters, layer.filterMask, layer.mask, layer.mask?.enabled, layer.vmask, layer.vmask?.enabled, layer.style, layer.fill, ...clipped];
  const was = soloKeys.get(doc);
  if (was && was.length === key.length && was.every((v, i) => v === key[i])) return;
  soloKeys.set(doc, key);
  doc.soloView = soloLayers(layer, steps, doc.solo.step);
  doc.markAllDirty();
}
