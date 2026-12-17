/*
 * Every command, with its menu label, icon and keys. The menu bar, the
 * keyboard handler and (later) the command palette and the shortcut editor
 * all read this one list. Keys follow Paint.NET's documentation
 * (paint.net/doc/latest/KeyboardMouseCommands.html).
 */

import { liveSession } from "./live";
import { hasPath, pathCommands } from "./paths";
import { defineTipFromSelection } from "./brushes";
import { t } from "../lib/i18n";
import { IN_TAURI, pickImages } from "../lib/api";
import { activeDoc, app, bump, paintSettings, type ToolId } from "./app";
import { openDialog } from "./dialogs";
import { closeAll, closeDoc, imageCommands, layerCommands, maskCommands, openFiles, quickExport, redo, selectDoc, settle, undo } from "./editor";
import { actualSize, fit, zoomStep } from "./viewport";
import { selectCommands as sel } from "./select";
import { clipboardCommands as clip } from "./clipboard";
import { ADJUSTMENTS, ADJUST_MENU, AUTO, runAdjustment, runAuto } from "./adjust";
import { FILTER, FILTERS } from "../engine/filters";
import { EFFECTS_MENU, filterPrefs, lastFilter, liveFilterCommands, repeatFilter, runFilter } from "./filter";
import { swapColors } from "../components/ColorPicker";
import { canStyle, styleCommands } from "./style";
import { resizeCommands } from "./resize";
import { freeTransform } from "./transform";
import { warpCommand } from "./warp";
import { openLiquify } from "./liquify";
import { EFFECT_ICONS, EFFECT_KINDS, EFFECT_NAMES } from "../engine/effects";

export interface Command {
  id: string;
  label: string;
  /** Lucide icon name, for menus. */
  icon?: string;
  /** Key combinations, like "Ctrl+Shift+N"; the first is shown in menus. */
  keys?: string[];
  enabled?: () => boolean;
  checked?: () => boolean;
  run: () => void;
}

const hasDoc = () => activeDoc() !== null;
const canStyleActive = () => canStyle(activeDoc()?.active, true);
// Undo while typing takes the new text back, even before the first step.
const canUndo = () => !!liveSession() || !!activeDoc()?.history.canUndo;
const canRedo = () => !!activeDoc()?.history.canRedo;
const hasLayerBelow = () => {
  const a = activeDoc()?.active;
  return !!a && (!!a.children || activeDoc()!.siblingsOf(a).indexOf(a) > 0);
};
const isGroup = () => !!activeDoc()?.active?.children;
const hasMask = () => !!activeDoc()?.active?.mask;
const hasVectorMask = () => !!activeDoc()?.active?.vmask;
const hasSelection = () => !!activeDoc()?.selection;
const multiLayer = () => {
  const d = activeDoc();
  return !!d && (d.layers.length > 1 || d.layers[0] !== d.active);
};

function cycleTab(dir: 1 | -1) {
  if (!app.docs.length) return;
  const i = app.docs.findIndex((d) => d.id === app.activeDocId);
  selectDoc(app.docs[(i + dir + app.docs.length) % app.docs.length].id);
}

function moveTab(dir: 1 | -1) {
  const i = app.docs.findIndex((d) => d.id === app.activeDocId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= app.docs.length) return;
  const [doc] = app.docs.splice(i, 1);
  app.docs.splice(j, 0, doc);
  bump();
}

export function resizeBrush(delta: number) {
  const s = paintSettings();
  if (!s) return;
  s.size = Math.max(1, Math.min(2000, Math.round(s.size + delta)));
  bump();
}

export async function quit() {
  if (!(await closeAll())) return;
  if (IN_TAURI) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    try {
      await getCurrentWindow().destroy();
    } catch {
      // The window must go whatever happens: an empty window that can't be closed is worse.
      const { exit } = await import("@tauri-apps/plugin-process");
      await exit(0);
    }
  }
}

/** Commands that leave the document alone, so pixels being moved stay afloat. */
const KEEPS_FLOATING = /^(view|help|color|brush)\.|^(edit\.undo|edit\.redo|edit\.settings|edit\.pasteImage|file\.new|file\.open)$/;

export function buildCommands(): Command[] {
  // Anything else puts down what the move tools are moving first.
  // Copied with their property descriptors, so a label that's a getter (Repeat <effect>) stays one.
  return commandList().map((c) =>
    KEEPS_FLOATING.test(c.id) ? c : Object.defineProperties({} as Command, { ...Object.getOwnPropertyDescriptors(c), run: { value: () => (settle(), c.run()), enumerable: true } }),
  );
}

function commandList(): Command[] {
  const doc = () => activeDoc()!;
  return [
    // File
    { id: "file.new", label: t("New…"), icon: "file-plus", keys: ["Ctrl+N"], run: () => openDialog({ kind: "new" }) },
    { id: "file.open", label: t("Open…"), icon: "folder-open", keys: ["Ctrl+O"], run: async () => openFiles(await pickImages(t("Open images"), t("Images"))) },
    { id: "file.close", label: t("Close"), icon: "x", keys: ["Ctrl+W", "Ctrl+F4"], enabled: hasDoc, run: () => void closeDoc(doc()) },
    { id: "file.export", label: t("Save"), icon: "save", keys: ["Ctrl+S"], enabled: hasDoc, run: () => void quickExport(doc()) },
    { id: "file.exportAs", label: t("Export as…"), icon: "download", keys: ["Ctrl+Shift+S"], enabled: hasDoc, run: () => openDialog({ kind: "export", docId: doc().id }) },
    { id: "file.quit", label: t("Exit"), icon: "log-out", keys: ["Alt+F4"], run: () => void quit() },

    // Edit
    { id: "edit.undo", label: t("Undo"), icon: "undo-2", keys: ["Ctrl+Z"], enabled: canUndo, run: undo },
    { id: "edit.redo", label: t("Redo"), icon: "redo-2", keys: ["Ctrl+Y"], enabled: canRedo, run: redo },
    { id: "edit.cut", label: t("Cut"), icon: "scissors", keys: ["Ctrl+X", "Shift+Delete"], enabled: hasDoc, run: () => void clip.cut() },
    { id: "edit.copy", label: t("Copy"), icon: "clipboard-copy", keys: ["Ctrl+C", "Ctrl+Insert"], enabled: hasDoc, run: () => void clip.copy() },
    { id: "edit.copyMerged", label: t("Copy merged"), icon: "layers", keys: ["Ctrl+Shift+C"], enabled: hasDoc, run: () => void clip.copy(true) },
    { id: "edit.paste", label: t("Paste"), icon: "clipboard-paste", keys: ["Ctrl+V", "Shift+Insert"], run: () => void clip.paste("here") },
    { id: "edit.pasteLayer", label: t("Paste into new layer"), icon: "layers-plus", keys: ["Ctrl+Shift+V"], enabled: hasDoc, run: () => void clip.paste("layer") },
    { id: "edit.pasteImage", label: t("Paste into new image"), icon: "file-plus", keys: ["Ctrl+Alt+V"], run: () => void clip.paste("image") },
    { id: "edit.erase", label: t("Erase selection"), icon: "eraser", keys: ["Delete"], enabled: hasDoc, run: sel.erase },
    { id: "edit.fill", label: t("Fill selection"), icon: "paint-bucket", keys: ["Backspace"], enabled: hasDoc, run: () => sel.fill("primary") },
    { id: "edit.defineTip", label: t("Make brush tip from selection"), icon: "brush", enabled: hasDoc, run: () => defineTipFromSelection(activeDoc()!) },
    { id: "edit.fillSecondary", label: t("Fill selection with the secondary colour"), keys: ["Shift+Backspace"], enabled: hasDoc, run: () => sel.fill("secondary") },
    { id: "edit.settings", label: t("Settings…"), icon: "settings", keys: ["Alt+X"], run: () => openDialog({ kind: "settings" }) },

    // Select
    { id: "select.all", label: t("Select all"), icon: "square-dashed", keys: ["Ctrl+A"], enabled: hasDoc, run: sel.all },
    { id: "select.none", label: t("Deselect"), icon: "square-x", keys: ["Ctrl+D", "Enter"], enabled: hasSelection, run: sel.none },
    { id: "select.invert", label: t("Invert selection"), keys: ["Ctrl+I"], enabled: hasDoc, run: sel.invert },
    ...(["feather", "smooth", "expand", "contract", "border"] as const).map((op) => ({
      id: `select.${op}`,
      label: t(`${op[0].toUpperCase()}${op.slice(1)}…`),
      keys: op === "feather" ? ["Ctrl+Alt+D", "Shift+F6"] : undefined,
      enabled: hasSelection,
      run: () => openDialog({ kind: "refine", docId: doc().id, op }),
    })),
    { id: "select.colorRange", label: t("Colour range…"), icon: "pipette", enabled: hasDoc, run: () => openDialog({ kind: "color-range", docId: doc().id }) },
    {
      id: "select.quickMask",
      label: t("Quick mask"),
      icon: "square-dashed",
      keys: ["Q"],
      enabled: hasDoc,
      checked: () => app.quickMask,
      run: () => {
        app.quickMask = !app.quickMask;
        // Painting is how a quick mask is made: switch to the brush if the tool can't paint.
        if (app.quickMask && !paintSettings()) app.tool = "brush";
        bump();
      },
    },
    { id: "select.reselect", label: t("Reselect"), keys: ["Ctrl+Shift+J"], enabled: sel.canReselect, run: sel.reselect },
    { id: "path.toSelection", label: t("Path to selection"), icon: "square-dashed", keys: ["Ctrl+Enter"], enabled: hasPath, run: () => pathCommands.toSelection() },
    { id: "path.fill", label: t("Fill path"), icon: "paint-bucket", enabled: hasPath, run: pathCommands.fill },
    { id: "path.stroke", label: t("Stroke path"), icon: "brush", enabled: hasPath, run: pathCommands.stroke },
    { id: "path.new", label: t("New path"), icon: "pen-tool", enabled: hasDoc, run: pathCommands.newPath },
    { id: "path.delete", label: t("Delete path"), icon: "trash-2", enabled: hasPath, run: pathCommands.deletePath },

    // View
    { id: "view.zoomIn", label: t("Zoom in"), icon: "zoom-in", keys: ["Ctrl+=", "Ctrl++", "Ctrl+Shift++", "Ctrl+Shift+=", "Ctrl+NumpadAdd"], enabled: hasDoc, run: () => zoomStep(doc(), 1) },
    { id: "view.zoomOut", label: t("Zoom out"), icon: "zoom-out", keys: ["Ctrl+-", "Ctrl+NumpadSubtract"], enabled: hasDoc, run: () => zoomStep(doc(), -1) },
    { id: "view.fit", label: t("Zoom to window"), icon: "maximize", keys: ["Ctrl+B"], enabled: hasDoc, run: () => fit(doc()) },
    { id: "view.zoomSelection", label: t("Zoom to selection"), keys: ["Ctrl+Shift+B"], enabled: hasSelection, run: sel.zoomTo },
    { id: "view.actual", label: t("Actual size"), icon: "scan", keys: ["Ctrl+0", "Ctrl+Alt+0"], enabled: hasDoc, run: () => actualSize(doc()) },
    { id: "view.nextTab", label: t("Next image"), keys: ["Ctrl+Tab", "Ctrl+PageDown"], enabled: () => app.docs.length > 1, run: () => cycleTab(1) },
    { id: "view.prevTab", label: t("Previous image"), keys: ["Ctrl+Shift+Tab", "Ctrl+PageUp"], enabled: () => app.docs.length > 1, run: () => cycleTab(-1) },
    { id: "view.tabLeft", label: t("Move tab left"), keys: ["Ctrl+Shift+PageUp"], run: () => moveTab(-1) },
    { id: "view.tabRight", label: t("Move tab right"), keys: ["Ctrl+Shift+PageDown"], run: () => moveTab(1) },
    ...Array.from({ length: 9 }, (_, i) => ({
      id: `view.tab${i + 1}`,
      label: t("Image {0}", i + 1),
      keys: [`Alt+${i + 1}`],
      enabled: () => app.docs.length > i,
      run: () => selectDoc(app.docs[i].id),
    })),

    // Image
    { id: "image.crop", label: t("Crop to selection"), icon: "crop", keys: ["Ctrl+Shift+X"], enabled: hasSelection, run: sel.crop },
    { id: "image.size", label: t("Image size…"), icon: "scaling", keys: ["Ctrl+R"], enabled: hasDoc, run: resizeCommands.imageSize },
    { id: "image.canvasSize", label: t("Canvas size…"), icon: "frame", keys: ["Ctrl+Shift+R"], enabled: hasDoc, run: resizeCommands.canvasSize },
    { id: "image.rotate", label: t("Rotate…"), icon: "rotate-cw-square", enabled: hasDoc, run: resizeCommands.rotate },
    { id: "image.flatten", label: t("Flatten"), icon: "layers", keys: ["Ctrl+Shift+F"], enabled: hasDoc, run: layerCommands.flatten },
    { id: "image.rotateCw", label: t("Rotate 90° clockwise"), icon: "rotate-cw", keys: ["Ctrl+H"], enabled: hasDoc, run: imageCommands.rotateCw },
    { id: "image.rotateCcw", label: t("Rotate 90° counter-clockwise"), icon: "rotate-ccw", keys: ["Ctrl+G"], enabled: hasDoc, run: imageCommands.rotateCcw },
    { id: "image.rotate180", label: t("Rotate 180°"), icon: "refresh-cw", enabled: hasDoc, run: imageCommands.rotate180 },
    { id: "image.flipH", label: t("Flip horizontal"), icon: "flip-horizontal-2", enabled: hasDoc, run: imageCommands.flipH },
    { id: "image.flipV", label: t("Flip vertical"), icon: "flip-vertical-2", enabled: hasDoc, run: imageCommands.flipV },

    // Layers
    { id: "layer.new", label: t("Add new layer"), icon: "plus", keys: ["Ctrl+Shift+N"], enabled: hasDoc, run: layerCommands.add },
    { id: "layer.delete", label: t("Delete layer"), icon: "trash-2", keys: ["Ctrl+Shift+Delete"], enabled: multiLayer, run: layerCommands.remove },
    { id: "layer.newGroup", label: t("New group"), icon: "folder-plus", enabled: hasDoc, run: layerCommands.addGroup },
    { id: "layer.group", label: t("Group layers"), icon: "folder", enabled: hasDoc, run: layerCommands.group },
    { id: "layer.ungroup", label: t("Ungroup layers"), icon: "folder-open", enabled: isGroup, run: layerCommands.ungroup },
    { id: "layer.clip", label: t("Clipping mask"), icon: "corner-left-down", keys: ["Ctrl+Alt+G"], checked: () => !!activeDoc()?.active?.clip, enabled: () => !!activeDoc()?.active, run: layerCommands.clip },
    { id: "mask.add", label: t("Add mask"), icon: "square-dashed", enabled: () => !!activeDoc()?.active && !hasMask(), run: () => maskCommands.add(false) },
    { id: "mask.addHide", label: t("Add mask that hides"), enabled: () => !!activeDoc()?.active && !hasMask(), run: () => maskCommands.add(true) },
    { id: "mask.edit", label: t("Paint on the mask"), checked: () => !!activeDoc()?.maskEditing && activeDoc()?.maskKind === "mask", enabled: hasMask, run: () => maskCommands.edit(!activeDoc()?.maskEditing) },
    { id: "mask.view", label: t("Show the mask"), checked: () => !!activeDoc()?.viewMask, enabled: () => hasMask() || hasVectorMask(), run: maskCommands.view },
    { id: "mask.toggle", label: t("Turn mask on or off"), enabled: hasMask, run: maskCommands.toggle },
    { id: "mask.invert", label: t("Invert mask"), enabled: hasMask, run: maskCommands.invert },
    { id: "mask.link", label: t("Link mask to layer"), checked: () => !!activeDoc()?.active?.mask?.linked, enabled: hasMask, run: maskCommands.toggleLink },
    { id: "mask.apply", label: t("Apply mask"), enabled: () => hasMask() && !isGroup(), run: maskCommands.apply },
    { id: "mask.delete", label: t("Delete mask"), enabled: hasMask, run: maskCommands.remove },
    { id: "mask.addVector", label: t("Add vector mask from path"), icon: "pen-tool", enabled: () => !!activeDoc() && activeDoc()!.pathId !== null && !hasVectorMask(), run: maskCommands.addVector },
    { id: "mask.toggleVector", label: t("Turn vector mask on or off"), enabled: hasVectorMask, run: maskCommands.toggleVector },
    { id: "mask.deleteVector", label: t("Delete vector mask"), enabled: hasVectorMask, run: maskCommands.removeVector },
    { id: "layer.duplicate", label: t("Duplicate layer"), icon: "copy", keys: ["Ctrl+Shift+D"], enabled: hasDoc, run: layerCommands.duplicate },
    { id: "layer.mergeDown", label: t("Merge layer down / merge group"), icon: "merge", keys: ["Ctrl+M"], enabled: hasLayerBelow, run: layerCommands.mergeDown },
    { id: "layer.toggle", label: t("Show or hide layer"), icon: "eye", keys: ["Ctrl+,"], enabled: hasDoc, run: layerCommands.toggleVisible },
    { id: "layer.flipH", label: t("Flip layer horizontal"), icon: "flip-horizontal-2", enabled: hasDoc, run: layerCommands.flipH },
    { id: "filter.liquify", label: t("Liquify…"), icon: "waves", enabled: hasDoc, run: openLiquify },
    { id: "edit.warp", label: t("Warp"), icon: "waves", enabled: hasDoc, run: () => warpCommand(activeDoc()) },
    { id: "edit.freeTransform", label: t("Free transform"), icon: "scaling", keys: ["Ctrl+T"], enabled: hasDoc, run: () => freeTransform(activeDoc()) },
    { id: "layer.rotateZoom", label: t("Rotate / zoom layer…"), icon: "rotate-cw-square", keys: ["Ctrl+Shift+Z"], enabled: hasDoc, run: resizeCommands.rotateZoom },
    { id: "layer.flipV", label: t("Flip layer vertical"), icon: "flip-vertical-2", enabled: hasDoc, run: layerCommands.flipV },
    { id: "layer.up", label: t("Move layer up"), icon: "arrow-up", keys: ["Alt+Shift+PageUp"], enabled: hasDoc, run: layerCommands.moveUp },
    { id: "layer.down", label: t("Move layer down"), icon: "arrow-down", keys: ["Alt+Shift+PageDown"], enabled: hasDoc, run: layerCommands.moveDown },
    { id: "layer.toTop", label: t("Move layer to top"), keys: ["Ctrl+Alt+Shift+PageUp"], enabled: hasDoc, run: layerCommands.moveTop },
    { id: "layer.toBottom", label: t("Move layer to bottom"), keys: ["Ctrl+Alt+Shift+PageDown"], enabled: hasDoc, run: layerCommands.moveBottom },
    { id: "layer.selectAbove", label: t("Go to layer above"), keys: ["Alt+PageUp"], enabled: hasDoc, run: layerCommands.selectAbove },
    { id: "layer.selectBelow", label: t("Go to layer below"), keys: ["Alt+PageDown"], enabled: hasDoc, run: layerCommands.selectBelow },
    { id: "layer.selectTop", label: t("Go to top layer"), keys: ["Ctrl+Alt+PageUp"], enabled: hasDoc, run: layerCommands.selectTop },
    { id: "layer.selectBottom", label: t("Go to bottom layer"), keys: ["Ctrl+Alt+PageDown"], enabled: hasDoc, run: layerCommands.selectBottom },
    {
      id: "layer.properties",
      label: t("Layer properties…"),
      icon: "sliders-horizontal",
      keys: ["F4"],
      enabled: hasDoc,
      run: () => openDialog({ kind: "layer-props", docId: doc().id, layerId: doc().active!.id }),
    },

    // Adjustments
    ...ADJUSTMENTS.map((d) => ({
      id: `adjust.${d.id}`,
      label: t(d.name) + (d.params.length || d.dialog ? "…" : ""),
      icon: d.icon,
      keys: d.keys,
      enabled: hasDoc,
      run: () => runAdjustment(d),
    })),
    { id: "layer.fill.solid", label: t("New colour fill layer"), icon: "paint-bucket", enabled: hasDoc, run: () => layerCommands.addFill("solid") },
    { id: "layer.fill.gradient", label: t("New gradient fill layer"), icon: "blend", enabled: hasDoc, run: () => layerCommands.addFill("gradient") },
    { id: "layer.fill.pattern", label: t("New pattern fill layer"), icon: "grid-3x3", enabled: hasDoc, run: () => layerCommands.addFill("pattern") },
    { id: "layer.rasterize", label: t("Rasterize layer"), enabled: () => { const l = activeDoc()?.active; return !!(l?.fill || l?.text || l?.shape || l?.filters?.length || l?.style); }, run: layerCommands.rasterize },
    { id: "style.open", label: t("Layer style…"), icon: "sparkles", enabled: canStyleActive, run: () => styleCommands.open() },
    ...EFFECT_KINDS.map((k) => ({ id: `style.${k}`, label: t("{0}…", t(EFFECT_NAMES[k])), icon: EFFECT_ICONS[k], enabled: canStyleActive, run: () => styleCommands.open(k) })),
    { id: "style.toggle", label: t("Show effects"), icon: "eye", checked: () => { const s = activeDoc()?.active?.style; return !!s && !s.hidden; }, enabled: () => !!activeDoc()?.active?.style, run: () => styleCommands.toggle() },
    { id: "style.copy", label: t("Copy layer style"), icon: "copy", enabled: () => !!activeDoc()?.active?.style, run: () => styleCommands.copy() },
    { id: "style.paste", label: t("Paste layer style"), icon: "clipboard-paste", enabled: () => canStyleActive() && styleCommands.hasCopy(), run: () => styleCommands.paste() },
    { id: "style.clear", label: t("Clear layer style"), icon: "trash-2", enabled: () => !!activeDoc()?.active?.style, run: () => styleCommands.clear() },
    ...ADJUSTMENTS.map((d) => ({
      id: `layer.adjust.${d.id}`,
      label: t("New {0} layer", t(d.name)),
      icon: d.icon,
      enabled: hasDoc,
      run: () => layerCommands.addAdjustment(d.id),
    })),
    ...AUTO.map((a) => ({ id: `adjust.${a.id}`, label: t(a.name), icon: a.icon, keys: a.keys, enabled: hasDoc, run: () => runAuto(a.id) })),

    // Effects
    ...FILTERS.map((d) => ({ id: `filter.${d.id}`, label: t(d.name) + "…", icon: d.icon, keys: d.keys, enabled: hasDoc, run: () => runFilter(d) })),
    {
      id: "filter.repeat",
      get label() {
        return lastFilter ? t("Repeat {0}", t(FILTER[lastFilter.id].name).toLowerCase()) : t("Repeat effect");
      },
      icon: "repeat",
      keys: ["Ctrl+F"],
      enabled: () => hasDoc() && !!lastFilter,
      run: repeatFilter,
    },
    {
      id: "filter.live",
      label: t("Add effects as live filters"),
      icon: "sparkles",
      checked: () => filterPrefs.live,
      run: () => {
        filterPrefs.live = !filterPrefs.live;
        bump();
      },
    },
    {
      id: "filter.clearLive",
      label: t("Delete live filters"),
      icon: "trash-2",
      enabled: () => !!activeDoc()?.active?.filters?.length,
      run: () => {
        const doc = activeDoc();
        if (doc?.active) liveFilterCommands.clear(doc, doc.active);
      },
    },

    // Colours and brush
    { id: "color.swap", label: t("Swap colours"), icon: "arrow-left-right", keys: ["X"], run: swapColors },
    {
      id: "color.switch",
      label: t("Edit the other colour"),
      keys: ["C"],
      run: () => {
        app.activeColor = app.activeColor === "primary" ? "secondary" : "primary";
        bump();
      },
    },
    { id: "brush.smaller", label: t("Smaller brush"), keys: ["["], run: () => resizeBrush(-1) },
    { id: "brush.larger", label: t("Larger brush"), keys: ["]"], run: () => resizeBrush(1) },
    { id: "brush.smaller5", label: t("Brush smaller by 5"), keys: ["Ctrl+["], run: () => resizeBrush(-5) },
    { id: "brush.larger5", label: t("Brush larger by 5"), keys: ["Ctrl+]"], run: () => resizeBrush(5) },

    // Help
    { id: "help.shortcuts", label: t("Keyboard shortcuts"), icon: "keyboard", keys: ["F1"], run: () => openDialog({ kind: "shortcuts" }) },
    { id: "help.updates", label: t("Check for updates…"), icon: "refresh-cw", run: () => openDialog({ kind: "settings", section: "updates" }) },
    { id: "help.about", label: t("About Graphiq Studio"), icon: "info", run: () => openDialog({ kind: "about" }) },
  ];
}

/** A menu's entry: a command id, "-" for a separator, or a submenu. */
export type MenuEntry = string | { label: string; icon: string; items: MenuEntry[] };

/** The menu bar: each menu lists command ids, "-" is a separator. */
export const MENUS: { id: string; label: string; items: MenuEntry[] }[] = [
  { id: "file", label: "File", items: ["file.new", "file.open", "-", "file.export", "file.exportAs", "-", "file.close", "file.quit"] },
  { id: "edit", label: "Edit", items: ["edit.undo", "edit.redo", "-", "edit.cut", "edit.copy", "edit.copyMerged", "edit.paste", "edit.pasteLayer", "edit.pasteImage", "-", "edit.erase", "edit.fill", "-", "edit.freeTransform", "edit.warp", "-", "path.fill", "path.stroke", "-", "edit.defineTip", "-", "color.swap", "-", "edit.settings"] },
  {
    id: "select",
    label: "Select",
    items: ["select.all", "select.none", "select.invert", "select.reselect", "-", "path.toSelection", "-", "select.quickMask", "select.colorRange", "-", "select.feather", "select.smooth", "select.expand", "select.contract", "select.border"],
  },
  { id: "view", label: "View", items: ["view.zoomIn", "view.zoomOut", "view.fit", "view.actual", "view.zoomSelection", "-", "view.nextTab", "view.prevTab"] },
  { id: "image", label: "Image", items: ["image.crop", "image.size", "image.canvasSize", "-", "image.rotateCw", "image.rotateCcw", "image.rotate180", "image.rotate", "-", "image.flipH", "image.flipV", "-", "image.flatten"] },
  {
    id: "adjustments",
    label: "Adjustments",
    items: [
      ...AUTO.map((a) => `adjust.${a.id}`),
      "-",
      // Shadows / highlights reads the neighbourhood, so it's a filter, but it belongs with the tones.
      ...ADJUST_MENU.flatMap((id) => (id === "-" ? ["-"] : id === "gradientMap" ? [`adjust.${id}`, "filter.shadowsHighlights"] : [`adjust.${id}`])),
    ],
  },
  { id: "effects", label: "Effects", items: ["filter.repeat", "filter.live", "filter.clearLive", "-", "filter.liquify", "-", ...EFFECTS_MENU.map((m) => ({ label: m.label, icon: m.icon, items: m.items.map((id) => `filter.${id}`) }))] },
  {
    id: "layers",
    label: "Layers",
    items: ["layer.new", "layer.duplicate", "layer.delete", "layer.mergeDown", "-", "layer.newGroup", "layer.group", "layer.ungroup", "-", { label: "New fill layer", icon: "paint-bucket", items: ["layer.fill.solid", "layer.fill.gradient", "layer.fill.pattern"] }, { label: "New adjustment layer", icon: "contrast", items: ADJUST_MENU.map((id) => (id === "-" ? "-" : `layer.adjust.${id}`)) }, "layer.clip", "layer.rasterize", { label: "Layer style", icon: "sparkles", items: ["style.open", "-", ...EFFECT_KINDS.map((k) => `style.${k}`), "-", "style.toggle", "style.copy", "style.paste", "style.clear"] }, { label: "Layer mask", icon: "square-dashed", items: ["mask.add", "mask.addHide", "-", "mask.edit", "mask.view", "-", "mask.toggle", "mask.invert", "mask.link", "-", "mask.apply", "mask.delete"] }, { label: "Vector mask", icon: "pen-tool", items: ["mask.addVector", "mask.toggleVector", "mask.deleteVector"] }, "-", "layer.toggle", "layer.flipH", "layer.flipV", "layer.rotateZoom", "-", "layer.up", "layer.down", "-", "layer.properties"],
  },
  { id: "help", label: "Help", items: ["help.shortcuts", "help.updates", "-", "help.about"] },
];

// ----- Tools -----

export interface ToolDef {
  id: ToolId;
  label: string;
  icon: string;
  /** Paint.NET's key; tools sharing a key cycle in this order. */
  key: string;
}

export const TOOLS: ToolDef[] = [
  { id: "move-pixels", label: "Move selected pixels", icon: "move", key: "M" },
  { id: "move-selection", label: "Move selection", icon: "square-dashed-mouse-pointer", key: "M" },
  // No key of its own: Paint.NET's C picks the colour to edit.
  { id: "crop", label: "Crop", icon: "crop", key: "" },
  { id: "perspective-crop", label: "Perspective crop", icon: "scan-box", key: "" },
  { id: "select-rect", label: "Rectangle select", icon: "square-dashed", key: "S" },
  { id: "select-lasso", label: "Lasso select", icon: "lasso", key: "S" },
  { id: "select-ellipse", label: "Ellipse select", icon: "circle-dashed", key: "S" },
  { id: "magic-wand", label: "Magic wand", icon: "wand-sparkles", key: "S" },
  { id: "brush", label: "Paintbrush", icon: "brush", key: "B" },
  { id: "pencil", label: "Pencil", icon: "pencil", key: "P" },
  { id: "pen", label: "Pen", icon: "pen-tool", key: "P" },
  { id: "eraser", label: "Eraser", icon: "eraser", key: "E" },
  { id: "paint-bucket", label: "Paint bucket", icon: "paint-bucket", key: "F" },
  { id: "gradient", label: "Gradient", icon: "blend", key: "G" },
  { id: "clone", label: "Clone stamp", icon: "stamp", key: "L" },
  { id: "spot-heal", label: "Spot healing brush", icon: "bandage", key: "J" },
  { id: "heal", label: "Healing brush", icon: "heart-pulse", key: "J" },
  { id: "patch", label: "Patch", icon: "square-dashed-bottom", key: "J" },
  { id: "red-eye", label: "Red-eye", icon: "scan-eye", key: "J" },
  { id: "recolor", label: "Recolour", icon: "replace", key: "R" },
  { id: "dodge", label: "Dodge", icon: "lollipop", key: "D" },
  { id: "burn", label: "Burn", icon: "flame", key: "D" },
  { id: "sponge", label: "Sponge", icon: "cuboid", key: "D" },
  { id: "smudge", label: "Smudge", icon: "pointer", key: "U" },
  { id: "blur-brush", label: "Blur brush", icon: "droplet", key: "U" },
  { id: "sharpen-brush", label: "Sharpen brush", icon: "triangle", key: "U" },
  { id: "text", label: "Text", icon: "type", key: "T" },
  { id: "shape", label: "Shapes", icon: "shapes", key: "O" },
  { id: "line", label: "Line", icon: "pen-line", key: "O" },
  { id: "picker", label: "Colour picker", icon: "pipette", key: "K" },
  { id: "pan", label: "Pan", icon: "hand", key: "H" },
  { id: "zoom", label: "Zoom", icon: "zoom-in", key: "Z" },
];

/** A tool key: picks the group's first tool, or the next one when a tool of the group is already in use (Shift goes backwards). */
export function toolKey(key: string, shift: boolean): boolean {
  const group = TOOLS.filter((tool) => tool.key === key.toUpperCase());
  if (!group.length) return false;
  const i = group.findIndex((tool) => tool.id === app.tool);
  let next: ToolDef;
  // Already in the group: the next one (Shift: the one before). Otherwise the group's first (Shift: its last).
  if (i >= 0) next = group[(i + (shift ? -1 : 1) + group.length) % group.length];
  else next = shift ? group[group.length - 1] : group[0];
  app.tool = next.id;
  bump();
  return true;
}

export { comboOf, keyLabel } from "../lib/keys";
