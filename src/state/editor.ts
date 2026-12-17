/*
 * What the menus, keys and panels do to documents: open, create, close,
 * export, undo, and the layer and image commands. Each mutates the engine's
 * objects through engine functions (so it can be undone), then bumps the app
 * state and asks for a redraw.
 */

import {
  addLayer,
  combine,
  commit,
  deleteLayer,
  duplicateLayer,
  groupLayers,
  maskChange,
  maskLayer,
  maskStep,
  removeStep,
  cloneLayer,
  setFillStep,
  setMaskProps,
  tilesStep,
  vectorMaskStep,
  mapPixels,
  moveLayer,
  moveLayerTo,
  newGroup,
  newLayer,
  nextLayerName,
  replaceLayers,
  reshape,
  setLayerProps,
  spliceLayers,
  ungroupLayers,
  type Doc,
  type Layer,
  releaseMask,
  styleStep,
  type LayerStyle,
} from "../engine/document";
import { forgetSelection } from "./select";
import { Floating } from "../engine/floating";
import { blankDoc, decode, docFromImage, encode, FORMAT_INFO, type ExportFormat } from "../engine/io";
import { fillMask, filteredTiles, freeCompTexture, mergeTiles, pruneVectorMasks, transformTiles, type Affine } from "../engine/renderer";
import { dropLiveFilters, liveFilterTiles } from "../engine/livefilters";
import { dropEffects, effectTiles } from "../engine/effects";
import { ADJUST, adjustTiles, defaults, type AdjustId } from "../engine/adjust";
import { colourContext } from "./adjust";
import type { FillKind, FillSpec } from "../engine/fills";
import { resolveStops } from "../engine/gradient";
import type { Tile } from "../engine/tile";
import { enforceBudget } from "../engine/tile";
import { baseName, errorText, readFile, saveBytes, stripExtension } from "../lib/api";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { activeDoc, app, bump } from "./app";
import { ask, openDialog } from "./dialogs";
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
  pruneVectorMasks(doc, true);
  dropLiveFilters(doc);
  dropEffects(doc);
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
  for (const d of app.docs) {
    d.tilesInUse(inUse);
    pruneVectorMasks(d);
  }
  liveFilterTiles(inUse);
  effectTiles(inUse);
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

/** A colour as it paints on `layer`: its grey on a mask, itself anywhere else. */
export function maskInk<C extends { r: number; g: number; b: number }>(layer: Layer | undefined, c: C): C {
  if (!layer || layer.id >= 0) return c;
  const y = Math.round(0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b);
  return { ...c, r: y, g: y, b: y };
}

/** Says why the active layer can't be changed this way, or returns true when it can. */
export function canChange(doc: Doc, layer: Layer | undefined, what: "pixels" | "position" | "all"): layer is Layer {
  if (!layer) return false;
  if (what !== "all" && layer.children) {
    toast({ kind: "info", title: t("A group has no pixels of its own"), description: t("Pick a layer in the group to change it.") });
    return false;
  }
  if (what !== "all" && (layer.adjust || layer.fill)) {
    toast({
      kind: "info",
      title: layer.adjust ? t("“{0}” is an adjustment layer", layer.name) : t("“{0}” is a fill layer", layer.name),
      description: layer.adjust
        ? t("It has no pixels: paint on its mask, or double-click its thumbnail to change its settings.")
        : t("Paint on its mask, double-click its thumbnail to change the fill, or rasterize it to paint on it."),
    });
    return false;
  }
  if (doc.locked(layer, what)) {
    toast({
      kind: "info",
      title: t("“{0}” is locked", layer.name),
      description: what === "position" ? t("Unlock its position in the Layers panel to move it.") : t("Unlock it in the Layers panel to change it."),
    });
    return false;
  }
  return true;
}

export const layerCommands = {
  add: () => withDoc((doc) => addLayer(doc, newLayer(doc, nextLayerName(doc)))),
  addGroup: () => withDoc((doc) => addLayer(doc, newGroup(doc, nextGroupName(doc)), doc.placeNew(), t("New group"))),
  duplicate: () => withDoc((doc, layer) => duplicateLayer(doc, layer)),
  remove: () =>
    withDoc((doc) => {
      const layers = doc.pickedLayers().filter((l) => canChange(doc, l, "all"));
      if (!layers.length) return;
      if (layers.length === 1) {
        if (!deleteLayer(doc, layers[0], layers[0].children ? t("Delete group") : t("Delete layer"))) toast({ kind: "info", title: t("An image needs at least one layer") });
        return;
      }
      // Several: one step that deletes them all, keeping at least one layer in the image.
      const steps = [];
      for (const l of layers) if (doc.layers.length > 1 || doc.layers[0] !== l) steps.push(removeStep(doc, l, t("Delete layers")));
      if (steps.length) commit(doc, combine(t("Delete layers"), "trash-2", steps));
      doc.picked.clear();
    }),
  mergeDown: () =>
    withDoc((doc, layer) => {
      const list = doc.siblingsOf(layer);
      const i = list.indexOf(layer);
      if (layer.children) {
        // A group merges into one layer.
        if (!canChange(doc, layer, "all")) return;
        const merged: Layer = { ...newLayer(doc, layer.name), opacity: layer.opacity, blend: layer.passThrough ? "normal" : layer.blend, visible: layer.visible, label: layer.label, clip: layer.clip };
        // As the group looks, its masks included.
        merged.tiles = mergeTiles(doc, [layer], true);
        spliceLayers(doc, list, i, 1, [merged], merged.id, t("Merge group"), "merge");
        return;
      }
      if (i <= 0) return;
      const below = list[i - 1];
      if (below.children) return void toast({ kind: "info", title: t("Can't merge into a group"), description: t("Merge the group first, or move the layer into it.") });
      if (below.adjust || below.fill)
        return void toast({
          kind: "info",
          title: below.adjust ? t("Can't merge into an adjustment layer") : t("Can't merge into a fill layer"),
          description: below.adjust ? t("It has no pixels to merge into. Merge it down onto a layer instead.") : t("Rasterize it first."),
        });
      if (!canChange(doc, below, "pixels") || !canChange(doc, layer, "all")) return;
      const merged: Layer = { ...newLayer(doc, below.name), opacity: below.opacity, blend: below.blend, visible: below.visible, label: below.label, clip: below.clip };
      merged.tiles = mergeTiles(doc, [below, layer]);
      spliceLayers(doc, list, i - 1, 2, [merged], merged.id, t("Merge down"), "merge");
    }),
  flatten: () =>
    withDoc((doc) => {
      const only = doc.layers[0];
      if (doc.layers.length < 2 && !only?.children && only?.blend === "normal" && only?.opacity === 1) return;
      const visible = doc.layers.filter((l) => l.visible);
      const flat = newLayer(doc, t("Background"));
      flat.tiles = mergeTiles(doc, visible, false);
      replaceLayers(doc, [flat], flat.id, t("Flatten"), "layers");
    }),
  group: () =>
    withDoc((doc) => {
      const layers = doc.pickedLayers();
      if (!layers.length) return;
      groupLayers(doc, layers, newGroup(doc, nextGroupName(doc)), t("Group layers"));
    }),
  /** A new adjustment layer above the active one, its dialog open when it has settings. */
  addAdjustment: (id: AdjustId) =>
    withDoc((doc) => {
      const d = ADJUST[id];
      const layer: Layer = {
        ...newLayer(doc, t(d.name)),
        adjust: { id, params: defaults(d), lut: d.lutFrom?.(defaults(d), colourContext()) ?? null },
        mask: { tiles: new Array(doc.tileCount).fill(null), fill: 1, enabled: true, linked: true, rev: 0 },
      };
      addLayer(doc, layer, doc.placeNew(), t("New adjustment layer"));
      if (d.params.length || d.dialog) openDialog({ kind: "adjust", docId: doc.id, id });
    }),
  /** A new fill layer above the active one, its dialog open. */
  addFill: (kind: FillKind) =>
    withDoc((doc) => {
      const layer: Layer = {
        ...newLayer(doc, kind === "solid" ? t("Colour fill") : kind === "gradient" ? t("Gradient fill") : t("Pattern fill")),
        fill: defaultFill(kind),
        mask: { tiles: new Array(doc.tileCount).fill(null), fill: 1, enabled: true, linked: true, rev: 0 },
      };
      addLayer(doc, layer, doc.placeNew(), t("New fill layer"));
      openDialog({ kind: "fill", docId: doc.id, layerId: layer.id });
    }),
  /** Turns a fill, text or shape layer into plain pixels (its masks stay, unless it has effects). */
  rasterize: () =>
    withDoc((doc, layer) => {
      const live = !!layer.filters?.length;
      const styled = !!layer.style;
      if (!layer.fill && !layer.text && !layer.shape && !live && !styled)
        return void toast({ kind: "info", title: t("Nothing to rasterize"), description: t("Fill, text and shape layers, and layers with live filters or effects, can be rasterized.") });
      if (!canChange(doc, layer, "all")) return;
      const plain: Layer = { ...layer, mask: undefined, vmask: undefined, clip: false };
      // Live filters are baked in as they look; effects too, with the masks that shape them.
      const tiles = styled ? mergeTiles(doc, [layer], true) : layer.fill ? mergeTiles(doc, [plain], true) : live ? filteredTiles(doc, layer) : layer.tiles.map((t) => t?.retain() ?? null);
      const flat: Layer = { ...cloneLayer(layer, layer.name), fill: undefined, text: undefined, shape: undefined, filters: undefined, style: undefined };
      if (styled) {
        releaseMask(flat.mask);
        flat.mask = undefined;
        flat.vmask = undefined;
      }
      flat.tiles.forEach((t) => t?.release());
      flat.tiles = tiles;
      flat.filterMask?.tiles.forEach((t) => t?.release());
      flat.filterMask = undefined;
      const list = doc.siblingsOf(layer);
      spliceLayers(doc, list, list.indexOf(layer), 1, [flat], flat.id, t("Rasterize layer"), "layers");
    }),
  /** Clips the active layer to the one below it (a clipping mask), or releases it. */
  clip: () =>
    withDoc((doc, layer) => {
      if (!canChange(doc, layer, "all")) return;
      const list = doc.siblingsOf(layer);
      const i = list.indexOf(layer);
      if (!layer.clip && i === 0) return void toast({ kind: "info", title: t("Nothing below to clip to"), description: t("A clipping mask shows a layer only where the layer under it has pixels.") });
      setLayerProps(doc, layer, { clip: !layer.clip }, layer.clip ? t("Release clipping mask") : t("Create clipping mask"));
      // Layers clipped above it now clip to a different base.
      doc.markAllDirty();
    }),
  ungroup: () =>
    withDoc((doc, layer) => {
      if (!layer.children) return void toast({ kind: "info", title: t("Pick a group to ungroup") });
      if (!canChange(doc, layer, "all")) return;
      ungroupLayers(doc, layer);
    }),
  toggleVisible: () => withDoc((doc, layer) => setLayerProps(doc, layer, { visible: !layer.visible }, layer.visible ? t("Hide layer") : t("Show layer"))),
  moveUp: () =>
    withDoc((doc, layer) => {
      const list = doc.siblingsOf(layer);
      const i = list.indexOf(layer);
      const parent = doc.parentOf(layer);
      // At the top of a group, it steps out above the group.
      if (i === list.length - 1 && parent) moveLayerTo(doc, layer, { list: doc.siblingsOf(parent), index: doc.siblingsOf(parent).indexOf(parent) + 1 });
      else moveLayer(doc, layer, i + 1);
    }),
  moveDown: () =>
    withDoc((doc, layer) => {
      const list = doc.siblingsOf(layer);
      const i = list.indexOf(layer);
      const parent = doc.parentOf(layer);
      if (i === 0 && parent) moveLayerTo(doc, layer, { list: doc.siblingsOf(parent), index: doc.siblingsOf(parent).indexOf(parent) });
      else moveLayer(doc, layer, i - 1);
    }),
  moveTop: () => withDoc((doc, layer) => moveLayer(doc, layer, doc.siblingsOf(layer).length - 1)),
  moveBottom: () => withDoc((doc, layer) => moveLayer(doc, layer, 0)),
  selectAbove: () => withDoc((doc, layer) => selectRow(doc, layer, -1)),
  selectBelow: () => withDoc((doc, layer) => selectRow(doc, layer, 1)),
  selectTop: () => withDoc((doc) => selectRow(doc, null, -Infinity)),
  selectBottom: () => withDoc((doc) => selectRow(doc, null, Infinity)),
  flipH: () => withDoc((doc, layer) => transformLayer(doc, layer, [-1, 0, 0, 1, doc.width, 0], t("Flip layer horizontally"))),
  flipV: () => withDoc((doc, layer) => transformLayer(doc, layer, [1, 0, 0, -1, 0, doc.height], t("Flip layer vertically"))),
};

// ----- Fill layers -----

/** A new fill of this kind, from the current colours and the gradient tool's colours. */
export function defaultFill(kind: FillKind): FillSpec {
  const rgb = (c: { r: number; g: number; b: number }): [number, number, number] => [c.r, c.g, c.b];
  if (kind === "solid") return { kind, color: rgb(app.primary) };
  if (kind === "gradient") return { kind, stops: resolveStops(app.gradient.stops, rgb(app.primary), rgb(app.secondary)), shape: app.gradient.kind, angle: 90, scale: 100, reverse: false };
  return { kind, pattern: "checker", fg: rgb(app.primary), bg: rgb(app.secondary), size: 64, angle: 0 };
}

/** A fill layer's new settings, as one step (the fill dialog's OK). */
export function commitFill(doc: Doc, layer: Layer, spec: FillSpec) {
  if (JSON.stringify(spec) === JSON.stringify(layer.fill)) return;
  setFillStep(doc, layer, spec, t("Fill layer"));
  changed();
}

/** Gives a layer the effects a Layer style dialog made, as one step. */
export function commitStyle(doc: Doc, layer: Layer, style: LayerStyle | undefined) {
  if (JSON.stringify(style ?? null) === JSON.stringify(layer.style ?? null)) return;
  styleStep(doc, layer, style, t("Layer style"));
  changed();
}

// ----- Masks -----

/** The active layer, if it can take a mask change; says why not otherwise. */
function maskable(doc: Doc): Layer | null {
  const layer = doc.active;
  if (!layer || !canChange(doc, layer, "all")) return null;
  return layer;
}

export const maskCommands = {
  /** Adds a mask that shows the selection (or everything); `hide`: that hides it (or everything). */
  add: (hide = false) =>
    withDoc((doc) => {
      const layer = maskable(doc);
      if (!layer) return;
      if (layer.mask) return void toast({ kind: "info", title: t("“{0}” already has a mask", layer.name) });
      const blank: Layer = { ...newLayer(doc, ""), tiles: new Array(doc.tileCount).fill(null) };
      let tiles: (Tile | null)[] = blank.tiles;
      if (doc.selection) {
        // The selection painted in white on a mask that hides the rest (or in black on one that shows it).
        const changes = fillMask(doc, blank, doc.selection.tiles, hide ? [0, 0, 0, 1] : [1, 1, 1, 1]);
        tiles = blank.tiles.map((_, i) => changes.get(i)?.retain() ?? null);
      }
      const fill: 0 | 1 = doc.selection ? (hide ? 1 : 0) : hide ? 0 : 1;
      maskStep(doc, layer, { tiles, fill, enabled: true, linked: true, rev: 0 }, hide ? t("Add mask (hide)") : t("Add mask"));
      doc.maskEditing = true;
    }),
  remove: () =>
    withDoc((doc) => {
      const layer = maskable(doc);
      if (layer?.mask) maskStep(doc, layer, undefined, t("Delete mask"), "trash-2");
    }),
  /** Bakes the mask into the layer's pixels and takes it away. */
  apply: () =>
    withDoc((doc) => {
      const layer = maskable(doc);
      if (!layer?.mask) return;
      if (layer.children) return void toast({ kind: "info", title: t("A group's mask can't be applied"), description: t("Merge the group first.") });
      const plain: Layer = { ...layer, mask: { ...layer.mask, enabled: true }, vmask: undefined, opacity: 1, blend: "normal", visible: true };
      const merged = mergeTiles(doc, [plain], false);
      const changes = new Map<number, Tile | null>();
      merged.forEach((t, i) => {
        if (t !== layer.tiles[i]) changes.set(i, t);
      });
      const steps = [tilesStep(doc, layer, changes, t("Apply mask"), "square-dashed"), maskChange(doc, layer, undefined, t("Apply mask"))];
      // mergeTiles held each new tile once; the step holds its own.
      merged.forEach((t) => t?.release());
      commit(doc, combine(t("Apply mask"), "square-dashed", steps));
    }),
  /** Swaps what the mask shows and hides. */
  invert: () =>
    withDoc((doc) => {
      const layer = maskable(doc);
      const m = layer?.mask;
      if (!layer || !m) return;
      // All of it, whatever is selected: the fill flips too.
      const sel = doc.selection;
      doc.selection = null;
      let changes: Map<number, Tile | null>;
      try {
        changes = adjustTiles(doc, maskLayer(layer), ADJUST.invert, {}, null);
      } finally {
        doc.selection = sel;
      }
      const tiles = m.tiles.map((t, i) => (changes.has(i) ? (changes.get(i)?.retain() ?? null) : (t?.retain() ?? null)));
      maskStep(doc, layer, { ...m, tiles, fill: m.fill ? 0 : 1, rev: m.rev + 1 }, t("Invert mask"), "contrast");
    }),
  toggle: () =>
    withDoc((doc) => {
      const layer = maskable(doc);
      if (layer?.mask) setMaskProps(doc, layer, { enabled: !layer.mask.enabled }, layer.mask.enabled ? t("Turn mask off") : t("Turn mask on"));
    }),
  toggleLink: () =>
    withDoc((doc) => {
      const layer = maskable(doc);
      if (layer?.mask) setMaskProps(doc, layer, { linked: !layer.mask.linked }, layer.mask.linked ? t("Unlink mask") : t("Link mask"));
    }),
  /** Masks the layer by the path shown in the Paths panel. */
  addVector: () =>
    withDoc((doc) => {
      const layer = maskable(doc);
      if (!layer) return;
      const path = doc.paths.find((p) => p.id === doc.pathId);
      if (!path) return void toast({ kind: "info", title: t("Pick a path first"), description: t("Draw one with the Pen (P), or pick one in the Paths panel.") });
      vectorMaskStep(doc, layer, { pathId: path.id, enabled: true }, t("Add vector mask"));
    }),
  removeVector: () =>
    withDoc((doc) => {
      const layer = maskable(doc);
      if (layer?.vmask) vectorMaskStep(doc, layer, undefined, t("Delete vector mask"));
    }),
  toggleVector: () =>
    withDoc((doc) => {
      const layer = maskable(doc);
      if (layer?.vmask) setMaskProps(doc, layer, { vector: !layer.vmask.enabled }, layer.vmask.enabled ? t("Turn vector mask off") : t("Turn vector mask on"));
    }),
  /** Edit the mask (true) or the layer's pixels (false). */
  edit: (mask: boolean) =>
    withDoc((doc, layer) => {
      doc.maskEditing = mask && !!layer.mask;
      doc.maskKind = "mask";
      doc.touch();
    }),
  /** Shows the mask in grey on the canvas, or the image again. */
  view: () =>
    withDoc((doc, layer) => {
      doc.viewMask = !doc.viewMask && !!(layer.mask || layer.vmask);
      doc.markAllDirty();
      doc.touch();
    }),
};

function nextGroupName(doc: Doc): string {
  const all = doc.allLayers;
  const names = new Set(all.map((l) => l.name));
  let n = all.filter((l) => l.children).length + 1;
  while (names.has(t("Group {0}", n))) n++;
  return t("Group {0}", n);
}

/** Selects the row `step` rows away in the Layers panel (±Infinity: the top or bottom one). */
function selectRow(doc: Doc, layer: Layer | null, step: number) {
  const rows = doc.panelRows();
  const i = layer ? rows.findIndex((r) => r.layer === layer) : 0;
  const j = step === -Infinity ? 0 : step === Infinity ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, i + step));
  doc.activeId = rows[j].layer.id;
  doc.picked.clear();
}

function transformLayer(doc: Doc, layer: Layer, m: Affine, label: string) {
  if (!canChange(doc, layer, "position")) return;
  const moved = mapPixels(layer, (l) => transformTiles(doc, l, m, doc.cols, doc.rows), "linked");
  const list = doc.siblingsOf(layer);
  spliceLayers(doc, list, list.indexOf(layer), 1, [moved], doc.activeId === layer.id ? moved.id : doc.activeId, label, "flip-horizontal-2");
}

// ----- Image -----

function transformImage(doc: Doc, m: Affine, width: number, height: number, label: string, icon: string) {
  const cols = Math.ceil(width / 512);
  const rows = Math.ceil(height / 512);
  const layers = doc.layers.map((l) => mapPixels(l, (k) => transformTiles(doc, k, m, cols, rows)));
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
