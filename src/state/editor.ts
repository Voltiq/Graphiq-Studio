/*
 * What the menus, keys and panels do to documents: open, create, close,
 * export, undo, and the layer and image commands. Each mutates the engine's
 * objects through engine functions (so it can be undone), then bumps the app
 * state and asks for a redraw.
 */

import { addLayer, deleteLayer, duplicateLayer, moveLayer, newLayer, nextLayerName, replaceLayers, reshape, setLayerProps, type Doc, type Layer } from "../engine/document";
import { forgetSelection } from "./select";
import { Floating } from "../engine/floating";
import { blankDoc, decode, docFromImage, encode, FORMAT_INFO, type ExportFormat } from "../engine/io";
import { freeCompTexture, mergeTiles, transformTiles, type Affine } from "../engine/renderer";
import { enforceBudget } from "../engine/tile";
import { baseName, errorText, readFile, saveBytes, stripExtension } from "../lib/api";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { activeDoc, app, bump } from "./app";
import { ask } from "./dialogs";
import { fit, invalidate } from "./viewport";
import { liveSession, settleLive } from "./live";

export function changed() {
  invalidate();
  bump();
}

export function addDoc(doc: Doc) {
  // Leaving a document puts down what was being moved in it.
  settle();
  app.docs.push(doc);
  app.activeDocId = doc.id;
  changed();
  // The viewport sizes itself on the next frame; fit then.
  requestAnimationFrame(() => {
    fit(doc, false);
    changed();
  });
}

export function selectDoc(id: number) {
  if (id !== app.activeDocId) settle();
  app.activeDocId = id;
  changed();
}

/** Opens image files (paths in the app, File objects in a browser); each becomes a document. */
export async function openFiles(files: (string | File)[]) {
  for (const f of files) {
    const name = typeof f === "string" ? baseName(f) : f.name;
    try {
      const bytes = typeof f === "string" ? await readFile(f) : new Uint8Array(await f.arrayBuffer());
      const image = await decode(bytes);
      const doc = docFromImage(image, stripExtension(name));
      image.close();
      doc.path = typeof f === "string" ? f : null;
      addDoc(doc);
    } catch (e) {
      const msg = errorText(e);
      toast({
        kind: "error",
        title: t("Couldn't open {0}", name),
        description: /decode|source image|InvalidStateError/i.test(msg) ? t("It isn't an image Graphiq Studio can read, or the file is damaged.") : msg,
      });
    }
  }
}

let untitled = 1;
export function newDocument(width: number, height: number, fill: [number, number, number, number] | null, name?: string) {
  addDoc(blankDoc(width, height, name || t("Untitled-{0}", untitled++), fill));
}

/** Closes a document, asking first when it has unsaved changes. Resolves false if the user kept it open. */
export async function closeDoc(doc: Doc): Promise<boolean> {
  if (doc.modified) {
    app.activeDocId = doc.id;
    changed();
    const answer = await ask({
      title: t("Keep the changes to {0}?", doc.name),
      body: t("If you close it now, the changes since it was last exported are lost."),
      buttons: [
        { id: "export", label: t("Export…"), appearance: "primary" },
        { id: "discard", label: t("Close without saving"), appearance: "danger" },
        { id: "cancel", label: t("Cancel"), appearance: "subtle" },
      ],
    });
    if (answer === "cancel") return false;
    if (answer === "export") {
      const ok = await quickExport(doc);
      if (!ok) return false;
    }
  }
  const i = app.docs.indexOf(doc);
  app.docs.splice(i, 1);
  forgetSelection(doc);
  doc.dispose(freeCompTexture);
  if (app.activeDocId === doc.id) app.activeDocId = app.docs[Math.min(i, app.docs.length - 1)]?.id ?? null;
  changed();
  return true;
}

/** Closes every document; false if one was kept open. */
export async function closeAll(): Promise<boolean> {
  for (const doc of [...app.docs]) if (!(await closeDoc(doc))) return false;
  return true;
}

export function formatFromPath(path: string): ExportFormat | null {
  const ext = path.split(".").pop()?.toLowerCase();
  if (ext === "png") return "png";
  if (ext === "jpg" || ext === "jpeg" || ext === "jfif") return "jpeg";
  if (ext === "webp") return "webp";
  return null;
}

/** Writes the document to `path` in `format`; marks it saved. */
export async function exportTo(doc: Doc, path: string, format: ExportFormat, quality: number): Promise<boolean> {
  try {
    const bytes = await encode(doc, format, quality);
    await saveBytes(path, bytes, FORMAT_INFO[format].mime);
    doc.path = path;
    doc.savedAt = doc.history.index;
    changed();
    toast({ kind: "success", title: t("Exported {0}", baseName(path)), description: `${(bytes.length / 1048576).toFixed(1)} MB` });
    return true;
  } catch (e) {
    toast({ kind: "error", title: t("Couldn't export {0}", baseName(path)), description: errorText(e) });
    return false;
  }
}

/** Saves over the file it came from when that's a format we write; otherwise asks where. */
export async function quickExport(doc: Doc): Promise<boolean> {
  const format = doc.path ? formatFromPath(doc.path) : null;
  if (doc.path && format) return exportTo(doc, doc.path, format, 0.92);
  const { pickSavePath } = await import("../lib/api");
  const path = await pickSavePath(t("Export image"), `${doc.name}.png`, [{ name: "PNG", extensions: ["png"] }, { name: "JPEG", extensions: ["jpg", "jpeg"] }, { name: "WebP", extensions: ["webp"] }]);
  if (!path) return false;
  return exportTo(doc, path, formatFromPath(path) ?? "png", 0.92);
}

// ----- History -----

/** Runs a history move; when it changes the canvas size (a rotation, a crop), the view fits the new shape. */
function moveInHistory(doc: Doc, move: () => unknown) {
  const { width, height } = doc;
  if (!move()) return;
  doc.touch();
  if (doc.width !== width || doc.height !== height) fit(doc, true);
  changed();
}

/**
 * Puts down what the move tools are moving, as a history step (or, with
 * `cancel`, puts it back where it came from). Anything else that changes the
 * document does this first.
 */
export function settle(doc: Doc | null = activeDoc(), cancel = false) {
  // Text being typed or a shape being drawn is put in the history first (an undo takes it back).
  if (liveSession()) settleLive(cancel);
  const f = doc?.floating;
  if (!doc || !(f instanceof Floating)) return;
  if (cancel) f.cancel();
  else f.put(f.label ?? (f.pixels ? t("Move selected pixels") : t("Move selection")), f.label ? "clipboard-paste" : f.pixels ? "move" : "square-dashed-mouse-pointer");
  afterEdit();
  changed();
}

export function undo() {
  const doc = activeDoc();
  // Undo while typing (or shaping) takes the layer back as it was.
  if (liveSession()) return settle(doc, true);
  // Undo while moving takes the move back.
  if (doc?.floating) return settle(doc, true);
  if (doc) moveInHistory(doc, () => doc.history.undo());
}

export function redo() {
  const doc = activeDoc();
  settle(doc);
  if (doc) moveInHistory(doc, () => doc.history.redo());
}

export function goToHistory(doc: Doc, count: number) {
  settle(doc, true);
  moveInHistory(doc, () => {
    doc.history.goTo(count);
    return true;
  });
}

/** Keeps GPU memory in check after an edit: older history moves to memory. */
export function afterEdit() {
  const inUse = new Set<import("../engine/tile").Tile>();
  for (const d of app.docs) d.tilesInUse(inUse);
  enforceBudget(app.prefs.gpuTileBudget, inUse);
}

// ----- Layers -----

function withDoc(fn: (doc: Doc, layer: Layer) => void) {
  const doc = activeDoc();
  settle(doc);
  const layer = doc?.active;
  if (!doc || !layer) return;
  fn(doc, layer);
  afterEdit();
  changed();
}

export const layerCommands = {
  add: () => withDoc((doc) => addLayer(doc, newLayer(doc, nextLayerName(doc)))),
  duplicate: () => withDoc((doc, layer) => duplicateLayer(doc, layer)),
  remove: () =>
    withDoc((doc, layer) => {
      if (!deleteLayer(doc, layer)) toast({ kind: "info", title: t("An image needs at least one layer") });
    }),
  mergeDown: () =>
    withDoc((doc, layer) => {
      const i = doc.layers.indexOf(layer);
      if (i <= 0) return;
      const below = doc.layers[i - 1];
      const merged: Layer = { ...newLayer(doc, below.name), opacity: below.opacity, blend: below.blend, visible: below.visible };
      merged.tiles = mergeTiles(doc, [below, layer]);
      const layers = [...doc.layers.slice(0, i - 1), merged, ...doc.layers.slice(i + 1)];
      replaceLayers(doc, layers, merged.id, t("Merge down"), "merge");
    }),
  flatten: () =>
    withDoc((doc) => {
      if (doc.layers.length < 2 && doc.layers[0]?.blend === "normal" && doc.layers[0]?.opacity === 1) return;
      const visible = doc.layers.filter((l) => l.visible);
      const flat = newLayer(doc, t("Background"));
      flat.tiles = mergeTiles(doc, visible, false);
      replaceLayers(doc, [flat], flat.id, t("Flatten"), "layers");
    }),
  toggleVisible: () => withDoc((doc, layer) => setLayerProps(doc, layer, { visible: !layer.visible }, layer.visible ? t("Hide layer") : t("Show layer"))),
  moveUp: () => withDoc((doc, layer) => moveLayer(doc, layer, doc.layers.indexOf(layer) + 1)),
  moveDown: () => withDoc((doc, layer) => moveLayer(doc, layer, doc.layers.indexOf(layer) - 1)),
  moveTop: () => withDoc((doc, layer) => moveLayer(doc, layer, doc.layers.length - 1)),
  moveBottom: () => withDoc((doc, layer) => moveLayer(doc, layer, 0)),
  selectAbove: () => withDoc((doc, layer) => (doc.activeId = doc.layers[Math.min(doc.layers.length - 1, doc.layers.indexOf(layer) + 1)].id)),
  selectBelow: () => withDoc((doc, layer) => (doc.activeId = doc.layers[Math.max(0, doc.layers.indexOf(layer) - 1)].id)),
  selectTop: () => withDoc((doc) => (doc.activeId = doc.layers[doc.layers.length - 1].id)),
  selectBottom: () => withDoc((doc) => (doc.activeId = doc.layers[0].id)),
  flipH: () => withDoc((doc, layer) => transformLayer(doc, layer, [-1, 0, 0, 1, doc.width, 0], t("Flip layer horizontally"))),
  flipV: () => withDoc((doc, layer) => transformLayer(doc, layer, [1, 0, 0, -1, 0, doc.height], t("Flip layer vertically"))),
};

function transformLayer(doc: Doc, layer: Layer, m: Affine, label: string) {
  const moved: Layer = { ...layer, text: undefined, shape: undefined, tiles: transformTiles(doc, layer, m, doc.cols, doc.rows), rev: layer.rev + 1 };
  const layers = doc.layers.map((l) => (l === layer ? moved : l));
  replaceLayers(doc, layers, doc.activeId === layer.id ? moved.id : doc.activeId, label, "flip-horizontal-2");
}

// ----- Image -----

function transformImage(doc: Doc, m: Affine, width: number, height: number, label: string, icon: string) {
  const cols = Math.ceil(width / 512);
  const rows = Math.ceil(height / 512);
  const layers = doc.layers.map((l) => ({ ...l, text: undefined, shape: undefined, tiles: transformTiles(doc, l, m, cols, rows), rev: l.rev + 1 }));
  const resized = width !== doc.width || height !== doc.height;
  reshape(doc, width, height, layers, label, icon, null, m);
  if (resized) fit(doc, true);
}

export const imageCommands = {
  rotateCw: () => withDoc((doc) => transformImage(doc, [0, 1, -1, 0, doc.height, 0], doc.height, doc.width, t("Rotate 90° clockwise"), "rotate-cw")),
  rotateCcw: () => withDoc((doc) => transformImage(doc, [0, -1, 1, 0, 0, doc.width], doc.height, doc.width, t("Rotate 90° counter-clockwise"), "rotate-ccw")),
  rotate180: () => withDoc((doc) => transformImage(doc, [-1, 0, 0, -1, doc.width, doc.height], doc.width, doc.height, t("Rotate 180°"), "refresh-cw")),
  flipH: () => withDoc((doc) => transformImage(doc, [-1, 0, 0, 1, doc.width, 0], doc.width, doc.height, t("Flip horizontally"), "flip-horizontal-2")),
  flipV: () => withDoc((doc) => transformImage(doc, [1, 0, 0, -1, 0, doc.height], doc.width, doc.height, t("Flip vertically"), "flip-vertical-2")),
};
