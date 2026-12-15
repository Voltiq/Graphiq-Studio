/*
 * Every command, with its menu label, icon and keys. The menu bar, the
 * keyboard handler and (later) the command palette and the shortcut editor
 * all read this one list. Keys follow Paint.NET's documentation
 * (paint.net/doc/latest/KeyboardMouseCommands.html).
 */

import { t } from "../lib/i18n";
import { IN_TAURI, pickImages } from "../lib/api";
import { activeDoc, app, bump, paintSettings, type ToolId } from "./app";
import { openDialog } from "./dialogs";
import { closeAll, closeDoc, imageCommands, layerCommands, openFiles, quickExport, redo, selectDoc, undo } from "./editor";
import { actualSize, fit, zoomStep } from "./viewport";
import { swapColors } from "../components/ColorPicker";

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
const canUndo = () => !!activeDoc()?.history.canUndo;
const canRedo = () => !!activeDoc()?.history.canRedo;
const hasLayerBelow = () => {
  const d = activeDoc();
  return !!d && d.layers.indexOf(d.active!) > 0;
};
const multiLayer = () => (activeDoc()?.layers.length ?? 0) > 1;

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
    await getCurrentWindow().destroy();
  }
}

export function buildCommands(): Command[] {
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
    { id: "edit.settings", label: t("Settings…"), icon: "settings", keys: ["Alt+X"], run: () => openDialog({ kind: "settings" }) },

    // View
    { id: "view.zoomIn", label: t("Zoom in"), icon: "zoom-in", keys: ["Ctrl+=", "Ctrl++", "Ctrl+Shift++", "Ctrl+Shift+=", "Ctrl+NumpadAdd"], enabled: hasDoc, run: () => zoomStep(doc(), 1) },
    { id: "view.zoomOut", label: t("Zoom out"), icon: "zoom-out", keys: ["Ctrl+-", "Ctrl+NumpadSubtract"], enabled: hasDoc, run: () => zoomStep(doc(), -1) },
    { id: "view.fit", label: t("Zoom to window"), icon: "maximize", keys: ["Ctrl+B"], enabled: hasDoc, run: () => fit(doc()) },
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
    { id: "image.flatten", label: t("Flatten"), icon: "layers", keys: ["Ctrl+Shift+F"], enabled: hasDoc, run: layerCommands.flatten },
    { id: "image.rotateCw", label: t("Rotate 90° clockwise"), icon: "rotate-cw", keys: ["Ctrl+H"], enabled: hasDoc, run: imageCommands.rotateCw },
    { id: "image.rotateCcw", label: t("Rotate 90° counter-clockwise"), icon: "rotate-ccw", keys: ["Ctrl+G"], enabled: hasDoc, run: imageCommands.rotateCcw },
    { id: "image.rotate180", label: t("Rotate 180°"), icon: "refresh-cw", enabled: hasDoc, run: imageCommands.rotate180 },
    { id: "image.flipH", label: t("Flip horizontal"), icon: "flip-horizontal-2", enabled: hasDoc, run: imageCommands.flipH },
    { id: "image.flipV", label: t("Flip vertical"), icon: "flip-vertical-2", enabled: hasDoc, run: imageCommands.flipV },

    // Layers
    { id: "layer.new", label: t("Add new layer"), icon: "plus", keys: ["Ctrl+Shift+N"], enabled: hasDoc, run: layerCommands.add },
    { id: "layer.delete", label: t("Delete layer"), icon: "trash-2", keys: ["Ctrl+Shift+Delete"], enabled: multiLayer, run: layerCommands.remove },
    { id: "layer.duplicate", label: t("Duplicate layer"), icon: "copy", keys: ["Ctrl+Shift+D"], enabled: hasDoc, run: layerCommands.duplicate },
    { id: "layer.mergeDown", label: t("Merge layer down"), icon: "merge", keys: ["Ctrl+M"], enabled: hasLayerBelow, run: layerCommands.mergeDown },
    { id: "layer.toggle", label: t("Show or hide layer"), icon: "eye", keys: ["Ctrl+,"], enabled: hasDoc, run: layerCommands.toggleVisible },
    { id: "layer.flipH", label: t("Flip layer horizontal"), icon: "flip-horizontal-2", enabled: hasDoc, run: layerCommands.flipH },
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

/** The menu bar: each menu lists command ids, "-" is a separator. */
export const MENUS: { id: string; label: string; items: string[] }[] = [
  { id: "file", label: "File", items: ["file.new", "file.open", "-", "file.export", "file.exportAs", "-", "file.close", "file.quit"] },
  { id: "edit", label: "Edit", items: ["edit.undo", "edit.redo", "-", "color.swap", "-", "edit.settings"] },
  { id: "view", label: "View", items: ["view.zoomIn", "view.zoomOut", "view.fit", "view.actual", "-", "view.nextTab", "view.prevTab"] },
  { id: "image", label: "Image", items: ["image.rotateCw", "image.rotateCcw", "image.rotate180", "-", "image.flipH", "image.flipV", "-", "image.flatten"] },
  {
    id: "layers",
    label: "Layers",
    items: ["layer.new", "layer.duplicate", "layer.delete", "layer.mergeDown", "-", "layer.toggle", "layer.flipH", "layer.flipV", "-", "layer.up", "layer.down", "-", "layer.properties"],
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
  { id: "brush", label: "Paintbrush", icon: "brush", key: "B" },
  { id: "pencil", label: "Pencil", icon: "pencil", key: "P" },
  { id: "eraser", label: "Eraser", icon: "eraser", key: "E" },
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

/** "Ctrl+Shift+N" for a key event; letters upper case, the rest as `KeyboardEvent.key`. */
export function comboOf(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  let k = e.key;
  if (e.code.startsWith("Numpad") && (k === "+" || k === "-")) k = e.code;
  else if (k.length === 1) k = k.toUpperCase();
  else if (k === " ") k = "Space";
  // Shift changes the character on many keys; for the bracket and digit keys use the key itself.
  if (e.code.startsWith("Digit") && (e.altKey || e.ctrlKey)) k = e.code.slice(5);
  if (e.code === "BracketLeft") k = "[";
  if (e.code === "BracketRight") k = "]";
  if (e.code === "Comma") k = ",";
  parts.push(k);
  return parts.join("+");
}

/** Shown in menus and tooltips: as written, with Windows' names. */
export function keyLabel(combo: string): string {
  return combo.replace("PageUp", "PgUp").replace("PageDown", "PgDn").replace("NumpadAdd", "Num +").replace("NumpadSubtract", "Num −").replace("Delete", "Del");
}
