/*
 * Cut, copy and paste through the Windows clipboard. In the app the pixels go
 * to and from Rust as raw RGBA (no PNG round trip); in a browser, the
 * asynchronous clipboard with PNG.
 *
 * Paint.NET's keys: Ctrl+X cut, Ctrl+C copy, Ctrl+Shift+C copy merged,
 * Ctrl+V paste (floating, with the move tool), Ctrl+Shift+V paste into a new
 * layer, Ctrl+Alt+V paste into a new image.
 */

import { addLayerStep, Doc, newLayer, nextLayerName } from "../engine/document";
import { Floating, readRegion } from "../engine/floating";
import { tilesFromImage } from "../engine/renderer";
import { tightBounds } from "../engine/selection";
import { toImage } from "../engine/view";
import { IN_TAURI, errorText } from "../lib/api";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { activeDoc, app } from "./app";
import { addDoc, afterEdit, changed, settle } from "./editor";
import { selectCommands } from "./select";

interface Pixels {
  data: Uint8Array;
  width: number;
  height: number;
}

async function writeImage(px: Pixels) {
  if (IN_TAURI) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("clipboard_write_image", px.data, { headers: { width: String(px.width), height: String(px.height) } });
    return;
  }
  const canvas = new OffscreenCanvas(px.width, px.height);
  canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(px.data), px.width, px.height), 0, 0);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

/** The image on the clipboard, or null when there is none. */
async function readImage(): Promise<Pixels | null> {
  if (IN_TAURI) {
    const { invoke } = await import("@tauri-apps/api/core");
    try {
      const buf = new Uint8Array(await invoke<ArrayBuffer>("clipboard_read_image"));
      const view = new DataView(buf.buffer, buf.byteOffset, 8);
      return { width: view.getUint32(0, true), height: view.getUint32(4, true), data: buf.subarray(8) };
    } catch (e) {
      if (String(e) === "empty") return null;
      throw e;
    }
  }
  for (const item of await navigator.clipboard.read()) {
    const type = item.types.find((k) => k.startsWith("image/"));
    if (!type) continue;
    const bitmap = await createImageBitmap(await item.getType(type));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;
    return { data: new Uint8Array(data.buffer), width: bitmap.width, height: bitmap.height };
  }
  return null;
}

function failed(what: string, e: unknown) {
  toast({ kind: "error", title: what, description: errorText(e) });
}

/** What Copy takes: the selection's box (or the whole canvas), from the layer or the whole image. */
async function copy(doc: Doc, merged: boolean): Promise<boolean> {
  const layer = merged ? null : doc.active;
  if (!merged && !layer) return false;
  const rect = doc.selection ? tightBounds(doc, doc.selection) : { x: 0, y: 0, w: doc.width, h: doc.height };
  if (!rect) {
    toast({ kind: "info", title: t("Nothing is selected") });
    return false;
  }
  const data = readRegion(doc, layer ?? null, rect, doc.selection);
  try {
    await writeImage({ data: new Uint8Array(data.buffer), width: rect.w, height: rect.h });
    return true;
  } catch (e) {
    failed(t("Couldn't copy"), e);
    return false;
  }
}

/** Where a paste lands: the top-left of the part of the canvas on screen (Paint.NET). */
function pastePoint(doc: Doc): { x: number; y: number } {
  if (!doc.view) return { x: 0, y: 0 };
  const [x, y] = toImage(doc.view, 0, 0);
  return { x: Math.max(0, Math.min(doc.width - 1, Math.ceil(x))), y: Math.max(0, Math.min(doc.height - 1, Math.ceil(y))) };
}

async function clipboardImage(): Promise<Pixels | null> {
  try {
    const px = await readImage();
    if (!px) toast({ kind: "info", title: t("There's no image on the clipboard") });
    return px;
  } catch (e) {
    failed(t("Couldn't paste"), e);
    return null;
  }
}

let pasted = 1;

function pasteIntoNewImage(px: Pixels) {
  const doc = new Doc(px.width, px.height, t("Pasted image {0}", pasted++));
  const layer = newLayer(doc, t("Background"));
  layer.tiles = tilesFromImage(doc, { data: px.data, width: px.width, height: px.height });
  doc.layers = [layer];
  doc.activeId = layer.id;
  doc.markAllDirty();
  addDoc(doc);
}

export const clipboardCommands = {
  copy: async (merged = false) => {
    const doc = activeDoc();
    if (doc) await copy(doc, merged);
  },

  cut: async () => {
    const doc = activeDoc();
    if (doc && (await copy(doc, false))) selectCommands.erase();
  },

  /** `here`: floating on the active layer, ready to move; `layer`: the same, on a new layer; `image`: a new document. */
  paste: async (where: "here" | "layer" | "image") => {
    const px = await clipboardImage();
    if (!px) return;
    const doc = activeDoc();
    if (where === "image" || !doc) return pasteIntoNewImage(px);
    settle(doc);
    let pre = null;
    let layerId = doc.active?.id;
    if (where === "layer" || layerId === undefined) {
      const layer = newLayer(doc, nextLayerName(doc));
      pre = addLayerStep(doc, layer, undefined, t("New layer"));
      layerId = layer.id;
    }
    const f = Floating.paste(doc, layerId, px, pastePoint(doc), pre);
    f.label = where === "layer" ? t("Paste into new layer") : t("Paste");
    doc.floating = f;
    app.tool = "move-pixels";
    doc.touch();
    afterEdit();
    changed();
  },
};
