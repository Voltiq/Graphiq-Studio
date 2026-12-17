/*
 * Selection commands: the shapes the selection tools make, select all,
 * deselect, invert and reselect, filling and erasing what's selected, and
 * cropping to it. Every change is one undo step.
 */

import { commit, mapPixels, reshape, selectionStep, tilesStep, type Doc } from "../engine/document";
import { fillSelection, flushImage, transformTiles } from "../engine/renderer";
import {
  combine,
  ellipseMask,
  invert,
  magicWand,
  polygonMask,
  rectMask,
  selectAll,
  tightBounds,
  type MaskTile,
  type Rect,
  type SelectMode,
  type Selection,
} from "../engine/selection";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { activeDoc, app, type Rgba } from "./app";
import { afterEdit, canChange, changed, maskInk } from "./editor";
import { fit, setView, viewport } from "./viewport";
import { fitView } from "../engine/view";

/** The selection each document had before it was last deselected, for Reselect. */
const previous = new WeakMap<Doc, Selection>();

function remember(doc: Doc) {
  const sel = doc.selection;
  if (!sel) return;
  previous.get(doc)?.release();
  previous.set(doc, sel.retain());
}

function done() {
  afterEdit();
  changed();
}

/** Applies a shape to the active document's selection. */
export function applyShape(doc: Doc, tiles: MaskTile[], bounds: Rect, mode: SelectMode, label: string, icon: string) {
  if (mode === "replace") remember(doc);
  const next = combine(doc, doc.selection, tiles, bounds, mode);
  selectionStep(doc, next, label, icon);
  done();
}

export function selectRect(doc: Doc, r: Rect, mode: SelectMode) {
  applyShape(doc, rectMask(doc, r), r, mode, t("Rectangle select"), "square-dashed");
}

export function selectEllipse(doc: Doc, r: Rect, mode: SelectMode) {
  applyShape(doc, ellipseMask(doc, r, !app.select.antialias), r, mode, t("Ellipse select"), "circle-dashed");
}

export function selectLasso(doc: Doc, points: [number, number][], mode: SelectMode) {
  if (points.length < 3) return;
  const { tiles, bounds } = polygonMask(doc, points, !app.select.antialias);
  applyShape(doc, tiles, bounds, mode, t("Lasso select"), "lasso");
}

export function selectWand(doc: Doc, x: number, y: number, mode: SelectMode, global: boolean) {
  const layer = doc.active;
  let source: (idx: number) => WebGLTexture | null;
  if (app.wand.sampleImage || !layer) {
    flushImage(doc);
    source = (idx) => doc.comp[idx];
  } else {
    source = (idx) => layer.tiles[idx]?.tex() ?? null;
  }
  const hit = magicWand(doc, source, x, y, app.wand.tolerance, global);
  if (!hit) return;
  applyShape(doc, hit.tiles, hit.bounds, mode, t("Magic wand"), "wand-sparkles");
}

function withDoc(fn: (doc: Doc) => void) {
  const doc = activeDoc();
  if (doc) fn(doc);
}

export const selectCommands = {
  all: () =>
    withDoc((doc) => {
      if (doc.selection?.isAll) return;
      selectionStep(doc, selectAll(doc), t("Select all"));
      done();
    }),
  none: () =>
    withDoc((doc) => {
      if (!doc.selection) return;
      remember(doc);
      selectionStep(doc, null, t("Deselect"), "square-x");
      done();
    }),
  invert: () =>
    withDoc((doc) => {
      selectionStep(doc, invert(doc, doc.selection), t("Invert selection"), "square-dashed");
      done();
    }),
  reselect: () =>
    withDoc((doc) => {
      const sel = previous.get(doc);
      if (!sel || sel === doc.selection || sel.tiles.length !== doc.tileCount) return;
      selectionStep(doc, sel, t("Reselect"));
      done();
    }),
  canReselect: () => {
    const doc = activeDoc();
    const sel = doc && previous.get(doc);
    return !!sel && sel !== doc!.selection && sel.tiles.length === doc!.tileCount;
  },
  erase: () =>
    withDoc((doc) => {
      const layer = doc.target;
      if (!canChange(doc, layer, "pixels")) return;
      const changes = fillSelection(doc, layer, 2, [0, 0, 0, 0]);
      if (changes.size) commit(doc, tilesStep(doc, layer, changes, t("Erase selection"), "eraser"));
      done();
    }),
  fill: (which: "primary" | "secondary") =>
    withDoc((doc) => {
      const layer = doc.target;
      if (!canChange(doc, layer, "pixels")) return;
      const c: Rgba = maskInk(layer, app[which]);
      const changes = fillSelection(doc, layer, 1, [c.r / 255, c.g / 255, c.b / 255, c.a]);
      if (changes.size) commit(doc, tilesStep(doc, layer, changes, t("Fill selection"), "paint-bucket"));
      done();
    }),
  crop: () =>
    withDoc((doc) => {
      const sel = doc.selection;
      if (!sel) return;
      const b = tightBounds(doc, sel);
      if (!b) {
        toast({ kind: "info", title: t("Nothing is selected") });
        return;
      }
      const cols = Math.ceil(b.w / 512);
      const rows = Math.ceil(b.h / 512);
      const m: [number, number, number, number, number, number] = [1, 0, 0, 1, -b.x, -b.y];
      const layers = doc.layers.map((l) => mapPixels(l, (k) => transformTiles(doc, k, m, cols, rows)));
      remember(doc);
      reshape(doc, b.w, b.h, layers, t("Crop to selection"), "crop", null, m);
      fit(doc, true);
      done();
    }),
  zoomTo: () =>
    withDoc((doc) => {
      const sel = doc.selection;
      const b = sel && tightBounds(doc, sel);
      if (!b) return fit(doc);
      // Fit a document-sized box around the selection, then move it into place.
      const v = fitView({ width: b.w, height: b.h } as Doc, viewport.width, viewport.height, 48 * viewport.dpr, true);
      setView(doc, { zoom: v.zoom, x: v.x - b.x * v.zoom, y: v.y - b.y * v.zoom });
    }),
};

/** Lets go of the selection remembered for Reselect when a document closes. */
export function forgetSelection(doc: Doc) {
  previous.get(doc)?.release();
  previous.delete(doc);
}
