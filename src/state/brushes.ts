/*
 * Brush presets: a tip with its dynamics and the brush's size, hardness, flow and spacing, kept under a
 * name. The app has a set of its own; more can be saved from the brush as it is, and image tips made from
 * a selection. Both are kept on this PC.
 */

import { PLAIN_SHAPE, type BrushShape } from "../engine/dynamics";
import { getGpu } from "../engine/context";
import type { Doc } from "../engine/document";
import { readRect, Snapshot } from "../engine/retouch";
import { tightBounds } from "../engine/selection";
import { addCustomTip, loadCustomTips, removeCustomTip, saveCustomTips, tipFromPixels } from "../engine/tips";
import { dropTipTexture } from "../engine/renderer";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { app, bump, type BrushSettings, type ToolId } from "./app";

export interface BrushPreset {
  id: string;
  name: string;
  size: number;
  hardness: number;
  flow: number;
  spacing: number;
  pressureSize: boolean;
  pressureFlow: boolean;
  shape: BrushShape;
  /** Made by the user (it can be renamed and deleted). */
  own?: boolean;
}

const shape = (s: Partial<BrushShape>): BrushShape => ({ ...PLAIN_SHAPE, ...s });

const preset = (id: string, name: string, p: Partial<Omit<BrushPreset, "id" | "name" | "shape">>, s: Partial<BrushShape> = {}): BrushPreset => ({
  id,
  name,
  size: 24,
  hardness: 0.8,
  flow: 1,
  spacing: 0.12,
  pressureSize: true,
  pressureFlow: false,
  ...p,
  shape: shape(s),
});

/** The app's own presets. */
export const BUILT_IN_PRESETS: BrushPreset[] = [
  preset("soft-round", "Soft round", { size: 40, hardness: 0, spacing: 0.1 }),
  preset("hard-round", "Hard round", { size: 20, hardness: 1, spacing: 0.1 }),
  preset("airbrush", "Airbrush", { size: 80, hardness: 0, flow: 0.08, spacing: 0.05, pressureSize: false, pressureFlow: true }),
  preset("ink-pen", "Ink pen", { size: 8, hardness: 0.95, spacing: 0.05 }),
  preset("square", "Square", { size: 24, hardness: 1, spacing: 0.1, pressureSize: false }, { tip: "square" }),
  preset("calligraphy", "Calligraphy", { size: 30, hardness: 0.9, spacing: 0.04 }, { angle: 45, roundness: 0.18 }),
  preset("chalk", "Chalk", { size: 40, hardness: 1, spacing: 0.15, pressureSize: false }, { tip: "chalk", angleJitter: 1, sizeJitter: 0.15, grain: 0.4, grainScale: 6 }),
  preset("charcoal", "Charcoal", { size: 50, hardness: 1, spacing: 0.08, flow: 0.7 }, { tip: "charcoal", angleMode: "direction", angleJitter: 0.08, grain: 0.5, grainScale: 4 }),
  preset("spatter", "Spatter", { size: 70, hardness: 1, spacing: 0.45, pressureSize: false }, { tip: "spatter", angleJitter: 1, sizeJitter: 0.5, scatter: 0.6 }),
  preset("bristles", "Flat bristles", { size: 46, hardness: 1, spacing: 0.03, flow: 0.6 }, { tip: "bristles", angleMode: "direction", angle: 90, roundness: 0.6 }),
  preset("leaves", "Leaves", { size: 90, hardness: 1, spacing: 0.7, pressureSize: false }, { tip: "leaves", angleJitter: 1, sizeJitter: 0.5, scatter: 1, hueJitter: 0.08, brightJitter: 0.4 }),
  preset("watercolour", "Watercolour", { size: 70, hardness: 0.2, spacing: 0.08, flow: 0.35, pressureSize: false }, { wet: true, grain: 0.35, grainScale: 18 }),
  preset("confetti", "Confetti", { size: 24, hardness: 0.9, spacing: 1.2, pressureSize: false }, { scatter: 1.5, sizeJitter: 0.7, hueJitter: 1 }),
  preset("stipple", "Stipple", { size: 60, hardness: 1, spacing: 0.25, pressureSize: false }, { dual: 7 }),
];

const PRESETS_KEY = "graphiq.brushPresets";
const TIPS_KEY = "graphiq.brushTips";

function loadOwn(): BrushPreset[] {
  try {
    const list = JSON.parse(localStorage.getItem(PRESETS_KEY) ?? "[]") as BrushPreset[];
    return list.map((p) => ({ ...p, own: true, shape: shape(p.shape) }));
  } catch {
    return [];
  }
}

let own: BrushPreset[] = loadOwn();
loadCustomTips(localStorage.getItem(TIPS_KEY));

function saveOwn() {
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(own.map(({ own: _, ...p }) => p)));
  } catch {
    toast({ kind: "warning", title: t("The brushes couldn't be saved"), description: t("This PC's storage for the app is full.") });
  }
}

export function allPresets(): BrushPreset[] {
  return [...BUILT_IN_PRESETS, ...own];
}

/** The settings a preset sets, for the brush or eraser. */
export function presetTarget(tool: ToolId): BrushSettings {
  return tool === "eraser" ? app.eraser : app.brush;
}

/** Whether the settings are the preset's (so the panel can show it chosen). */
export function matchesPreset(s: BrushSettings, p: BrushPreset): boolean {
  return (
    s.size === p.size &&
    s.hardness === p.hardness &&
    s.flow === p.flow &&
    s.spacing === p.spacing &&
    JSON.stringify({ ...PLAIN_SHAPE, ...s.shape }) === JSON.stringify({ ...PLAIN_SHAPE, ...p.shape })
  );
}

/** Puts a preset on the brush (or the eraser, when it's the tool), switching to the brush from other tools. */
export function applyPreset(p: BrushPreset) {
  if (app.tool !== "brush" && app.tool !== "eraser") app.tool = "brush";
  const s = presetTarget(app.tool);
  s.size = p.size;
  s.hardness = p.hardness;
  s.flow = p.flow;
  s.spacing = p.spacing;
  s.pressureSize = p.pressureSize;
  s.pressureFlow = p.pressureFlow;
  s.shape = { ...p.shape };
  bump();
}

/** Saves the brush as it is under `name`. */
export function savePreset(name: string, tool: ToolId = app.tool) {
  const s = presetTarget(tool);
  own = [
    ...own,
    {
      id: `own-${Date.now().toString(36)}`,
      name,
      size: s.size,
      hardness: s.hardness,
      flow: s.flow,
      spacing: s.spacing,
      pressureSize: s.pressureSize,
      pressureFlow: s.pressureFlow,
      shape: { ...s.shape },
      own: true,
    },
  ];
  saveOwn();
  bump();
}

export function renamePreset(id: string, name: string) {
  own = own.map((p) => (p.id === id ? { ...p, name } : p));
  saveOwn();
  bump();
}

export function deletePreset(id: string) {
  own = own.filter((p) => p.id !== id);
  saveOwn();
  bump();
}

/**
 * Makes an image tip from the selected pixels of the active layer (or of the whole picture, when there's
 * no selection): dark paints, light doesn't. The brush takes it on.
 */
export function defineTipFromSelection(doc: Doc) {
  const layer = doc.active;
  if (!layer) return;
  const box = doc.selection ? tightBounds(doc, doc.selection) : { x: 0, y: 0, w: doc.width, h: doc.height };
  if (!box || box.w < 1 || box.h < 1) return;
  if (box.w * box.h > 4096 * 4096) {
    toast({ kind: "info", title: t("The area is too big for a brush tip"), description: t("Select a smaller area, at most 4096 pixels across.") });
    return;
  }
  getGpu();
  const snap = new Snapshot(doc, layer, false);
  let px: Uint8Array;
  try {
    px = readRect(doc, (idx) => snap.tile(idx), box);
  } finally {
    snap.release();
  }
  const tip = tipFromPixels(px, box.w, box.h);
  if (!tip) {
    toast({ kind: "info", title: t("Nothing to make a tip from"), description: t("The tip is made from the dark pixels of the selection, and there are none.") });
    return;
  }
  const id = `tip-${Date.now().toString(36)}`;
  addCustomTip({ id, name: t("Tip {0}", box.w + "×" + box.h), ...tip });
  try {
    localStorage.setItem(TIPS_KEY, saveCustomTips());
  } catch {
    toast({ kind: "warning", title: t("The tip couldn't be kept"), description: t("This PC's storage for the app is full; the tip lasts until the app closes.") });
  }
  if (app.tool !== "brush" && app.tool !== "eraser") app.tool = "brush";
  const s = presetTarget(app.tool);
  s.shape = { ...s.shape, tip: id };
  s.size = Math.max(4, Math.min(500, Math.max(tip.width, tip.height)));
  bump();
  toast({ kind: "success", title: t("Brush tip made"), description: t("The brush paints with it now; it's kept with the image tips.") });
}

/** Removes an image tip made from a selection; brushes using it go back to round. */
export function deleteTip(id: string) {
  removeCustomTip(id);
  dropTipTexture(id);
  for (const s of [app.brush, app.eraser]) if (s.shape.tip === id) s.shape = { ...s.shape, tip: "round" };
  own = own.map((p) => (p.shape.tip === id ? { ...p, shape: { ...p.shape, tip: "round" } } : p));
  saveOwn();
  try {
    localStorage.setItem(TIPS_KEY, saveCustomTips());
  } catch {
    // Kept as it was.
  }
  bump();
}
