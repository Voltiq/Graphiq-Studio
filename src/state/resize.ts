/*
 * Image size, canvas size, rotating the image by any angle, and rotating or
 * zooming a layer.
 */

import { commit, mapPixels, reshape, setActive, spliceLayers, tilesStep, type Doc, type Layer } from "../engine/document";
import { T } from "../engine/context";
import { Floating } from "../engine/floating";
import { fillMask, transformTiles } from "../engine/renderer";
import { affineTiles, resizeTiles, type Resample } from "../engine/resample";
import { invert, rectMask, Selection } from "../engine/selection";
import { compose, type Affine } from "../engine/xform";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { activeDoc, app } from "./app";
import { openDialog } from "./dialogs";
import { afterEdit, canChange, changed, settle } from "./editor";
import { fit } from "./viewport";

/** The biggest image side (the GPU's texture limit leaves room; 32 000 is Photoshop's limit for most files). */
export const MAX_SIDE = 32000;

function done(doc: Doc, refit: boolean) {
  if (refit) fit(doc, true);
  afterEdit();
  changed();
}

/** Resizes the whole image (every layer and mask; paths scale with it). */
export function resizeImage(doc: Doc, width: number, height: number, method: Resample) {
  settle(doc);
  if (width === doc.width && height === doc.height) return;
  const W = doc.width;
  const H = doc.height;
  const layers = doc.layers.map((l) => mapPixels(l, (k) => resizeTiles(k.tiles, W, H, width, height, method, true)));
  reshape(doc, width, height, layers, t("Image size"), "scaling", null, [width / W, 0, 0, height / H, 0, 0]);
  done(doc, true);
}

export type NewArea = "secondary" | "primary" | "transparent";

/**
 * Makes the canvas `width` × `height`, the image placed by `anchor` (0 to 1 each way: 0 keeps the left /
 * top edge). The new area on the bottom layer is filled as `fill` says (Paint.NET's way); other layers get
 * nothing there.
 */
export function canvasSize(doc: Doc, width: number, height: number, anchor: [number, number], fill: NewArea) {
  settle(doc);
  if (width === doc.width && height === doc.height) return;
  const dx = Math.round((width - doc.width) * anchor[0]);
  const dy = Math.round((height - doc.height) * anchor[1]);
  const m: Affine = [1, 0, 0, 1, dx, dy];
  const cols = Math.ceil(width / T);
  const rows = Math.ceil(height / T);
  const old = { x: dx, y: dy, w: doc.width, h: doc.height };
  const layers = doc.layers.map((l) => mapPixels(l, (k) => transformTiles(doc, k, m, cols, rows)));
  reshape(doc, width, height, layers, t("Canvas size"), "frame", null, m);
  const bottom = doc.layers[0];
  const grows = width > old.w || height > old.h;
  if (fill !== "transparent" && grows && bottom && !bottom.children && !bottom.adjust && !bottom.fill && !bottom.text && !bottom.shape) {
    const c = fill === "primary" ? app.primary : app.secondary;
    const inside = new Selection(rectMask(doc, old), old);
    const outside = invert(doc, inside);
    inside.release();
    if (outside) {
      // fillMask takes the mask's textures (and gives them back).
      const changes = fillMask(doc, bottom, outside.tiles, [c.r / 255, c.g / 255, c.b / 255, c.a]);
      commit(doc, tilesStep(doc, bottom, changes, t("Canvas size"), "frame"));
      doc.history.joinLast(2, t("Canvas size"), "frame");
    }
  }
  done(doc, true);
}

/** The size the image takes turned by `deg` degrees. */
export function rotatedSize(w: number, h: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  const c = Math.abs(Math.cos(a));
  const s = Math.abs(Math.sin(a));
  return [Math.max(1, Math.round(w * c + h * s - 1e-6)), Math.max(1, Math.round(w * s + h * c - 1e-6))];
}

/** Turns the whole image by `deg` degrees clockwise about its centre; with `grow`, the canvas grows so nothing is cut off. */
export function rotateImage(doc: Doc, deg: number, grow: boolean, method: Resample) {
  settle(doc);
  const W = doc.width;
  const H = doc.height;
  const [w, h] = grow ? rotatedSize(W, H, deg) : [W, H];
  const a = (deg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  // About the old centre, onto the new one.
  const m: Affine = [cos, sin, -sin, cos, w / 2 - (cos * W) / 2 + (sin * H) / 2, h / 2 - (sin * W) / 2 - (cos * H) / 2];
  const layers = doc.layers.map((l) => mapPixels(l, (k) => affineTiles(k.tiles, W, H, m, w, h, method)));
  reshape(doc, w, h, layers, t("Rotate image"), "rotate-cw", null, m);
  done(doc, w !== W || h !== H);
}

/** Layer rotate / zoom: the transform for an angle (degrees, clockwise), a zoom and a pan, about `centre`. */
export function rotateZoomMatrix(centre: [number, number], deg: number, zoom: number, pan: [number, number]): Affine {
  const a = (deg * Math.PI) / 180;
  const [cx, cy] = centre;
  const r: Affine = [Math.cos(a) * zoom, Math.sin(a) * zoom, -Math.sin(a) * zoom, Math.cos(a) * zoom, 0, 0];
  return compose([1, 0, 0, 1, cx + pan[0], cy + pan[1]], compose(r, [1, 0, 0, 1, -cx, -cy]));
}

/**
 * Starts rotating / zooming the active layer (or what's selected on it): its pixels float, and
 * `preview` moves them. Null when there's nothing to turn.
 */
export function startRotateZoom(doc: Doc): Floating | null {
  settle(doc);
  const layer = doc.active;
  if (!canChange(doc, layer, "pixels")) return null;
  if (layer.text || layer.shape || layer.fill || layer.adjust) {
    toast({ kind: "info", title: t("Rasterize the layer first"), description: t("Rotate / zoom works on a layer's pixels.") });
    return null;
  }
  const f = Floating.lift(doc, true, doc.selection ? {} : { box: { x: 0, y: 0, w: doc.width, h: doc.height } });
  if (!f) return null;
  f.label = t("Rotate / zoom layer");
  doc.floating = f;
  doc.touch();
  changed();
  return f;
}

/** Transforms the whole of a layer (and its linked mask) by `m`, resampled. */
export function transformLayerPixels(doc: Doc, layer: Layer, m: Affine, method: Resample, label: string, icon: string) {
  const moved = mapPixels(layer, (l) => affineTiles(l.tiles, doc.width, doc.height, m, doc.width, doc.height, method), "linked");
  const list = doc.siblingsOf(layer);
  spliceLayers(doc, list, list.indexOf(layer), 1, [moved], doc.activeId === layer.id ? moved.id : doc.activeId, label, icon);
  if (doc.activeId !== moved.id && doc.activeId === layer.id) setActive(doc, moved.id);
}

export const resizeCommands = {
  imageSize: () => {
    const doc = activeDoc();
    if (doc) openDialog({ kind: "image-size", docId: doc.id });
  },
  canvasSize: () => {
    const doc = activeDoc();
    if (doc) openDialog({ kind: "canvas-size", docId: doc.id });
  },
  rotate: () => {
    const doc = activeDoc();
    if (doc) openDialog({ kind: "rotate-image", docId: doc.id });
  },
  rotateZoom: () => {
    const doc = activeDoc();
    if (doc?.active) openDialog({ kind: "rotate-zoom", docId: doc.id });
  },
};
