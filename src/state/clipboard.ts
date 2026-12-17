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
import { mergeTiles, tilesFromImage } from "../engine/renderer";
import { tightBounds } from "../engine/selection";
import { toImage } from "../engine/view";
import { IN_TAURI, errorText } from "../lib/api";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { activeDoc, app } from "./app";
import { addDoc, afterEdit, canChange, changed, settle } from "./editor";
import { selectCommands } from "./select";

interface Pixels {
  data: Uint8Array;
  width: number;
  height: number;
  /** Gives back the memory `data` lives in, once it has been used. */
  release?: () => void;
}

/*
 * In the app, big images cross in WebView2 shared buffers: memory the page and
 * Rust both see, instead of copies through the IPC (about 55 MB/s, so seconds
 * for 8000 × 6000). Rust posts each buffer with {graphiqClipboard: id}; the
 * buffer and the command's answer can arrive in either order.
 */
interface SharedBufferEvent extends Event {
  additionalData: { graphiqClipboard?: number } | null;
  getBuffer(): ArrayBuffer;
}
interface WebView2 {
  addEventListener(type: "sharedbufferreceived", f: (e: SharedBufferEvent) => void): void;
  releaseBuffer(buffer: ArrayBuffer): void;
}
const webview = (globalThis as { chrome?: { webview?: WebView2 } }).chrome?.webview;
const arrived = new Map<number, ArrayBuffer>();
const waiting = new Map<number, (b: ArrayBuffer) => void>();
let shared = IN_TAURI && typeof webview?.releaseBuffer === "function";
webview?.addEventListener("sharedbufferreceived", (e) => {
  const id = e.additionalData?.graphiqClipboard;
  if (typeof id !== "number") return;
  const buffer = e.getBuffer();
  const take = waiting.get(id);
  if (take) {
    waiting.delete(id);
    take(buffer);
  } else arrived.set(id, buffer);
});

function sharedBuffer(id: number): Promise<ArrayBuffer> {
  const ready = arrived.get(id);
  if (ready) {
    arrived.delete(id);
    return Promise.resolve(ready);
  }
  return new Promise((resolve, reject) => {
    waiting.set(id, resolve);
    setTimeout(() => {
      if (waiting.delete(id)) reject(new Error(t("The image didn't arrive.")));
    }, 10000);
  });
}

function release(buffer: ArrayBuffer) {
  try {
    webview?.releaseBuffer(buffer);
  } catch {
    // Already closed on the Rust side.
  }
}

/** Whether to use the IPC instead because shared buffers aren't there (an old WebView2). */
function unsupported(e: unknown) {
  if (String(e) !== "unsupported") return false;
  shared = false;
  return true;
}

/** Copies an image to the clipboard; `fill` writes its pixels into the array it is given, or a new one. */
async function writeImage(width: number, height: number, fill: (into?: Uint8Array) => Uint8Array) {
  if (IN_TAURI) {
    const { invoke } = await import("@tauri-apps/api/core");
    if (shared) {
      try {
        const id = await invoke<number>("clipboard_shared_begin", { size: width * height * 4 });
        const buffer = await sharedBuffer(id);
        try {
          fill(new Uint8Array(buffer));
          await invoke("clipboard_write_shared", { id, width, height });
        } finally {
          release(buffer);
        }
        return;
      } catch (e) {
        if (!unsupported(e)) throw e;
      }
    }
    await invoke("clipboard_write_image", fill(), { headers: { width: String(width), height: String(height) } });
    return;
  }
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(fill()), width, height), 0, 0);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}

/** The image on the clipboard, or null when there is none. */
async function readImage(): Promise<Pixels | null> {
  if (IN_TAURI) {
    const { invoke } = await import("@tauri-apps/api/core");
    if (shared) {
      try {
        const r = await invoke<{ id: number; width: number; height: number } | null>("clipboard_read_shared");
        if (!r) return null;
        const buffer = await sharedBuffer(r.id);
        const data = new Uint8Array(buffer, 0, r.width * r.height * 4);
        return { data, width: r.width, height: r.height, release: () => release(buffer) };
      } catch (e) {
        if (!unsupported(e)) throw e;
      }
    }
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
  const layer = merged ? null : doc.target;
  if (!merged && !layer) return false;
  const rect = doc.selection ? tightBounds(doc, doc.selection) : { x: 0, y: 0, w: doc.width, h: doc.height };
  if (!rect) {
    toast({ kind: "info", title: t("Nothing is selected") });
    return false;
  }
  const sel = doc.selection;
  // A group copies its layers merged.
  const from = layer?.children ? { ...layer, tiles: mergeTiles(doc, [layer], false) } : layer;
  try {
    await writeImage(rect.w, rect.h, (into) => readRegion(doc, from ?? null, rect, sel, into));
    return true;
  } catch (e) {
    failed(t("Couldn't copy"), e);
    return false;
  } finally {
    if (from !== layer) from?.tiles.forEach((t) => t?.release());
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
    if (doc && canChange(doc, doc.target, "pixels") && (await copy(doc, false))) selectCommands.erase();
  },

  /** `here`: floating on the active layer, ready to move; `layer`: the same, on a new layer; `image`: a new document. */
  paste: async (where: "here" | "layer" | "image") => {
    const px = await clipboardImage();
    if (!px) return;
    try {
      place(px, where);
    } finally {
      px.release?.();
    }
  },
};

/** Puts pasted pixels where they go. They are on the GPU when this returns. */
function place(px: Pixels, where: "here" | "layer" | "image") {
  const doc = activeDoc();
  if (where === "image" || !doc) return pasteIntoNewImage(px);
  settle(doc);
  let pre = null;
  let layerId = doc.active?.id ?? 0;
  // Into a group or a locked layer, pasting makes a layer of its own.
  const into = doc.active;
  if (where === "layer" || !into || into.children || doc.locked(into, "pixels") || doc.locked(into, "position")) {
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
}
