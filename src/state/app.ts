/*
 * The app's state: open documents, the tool, colours and tool settings, and
 * preferences. One mutable object and a revision counter; components read it
 * through `useApp()` and re-render when `bump()` is called. The engine's
 * objects (documents, layers) are mutated in place by engine functions, then
 * bumped.
 */

import { PLAIN_SHAPE, type BrushShape } from "../engine/dynamics";
import type { GradientKind, GradientStop } from "../engine/gradient";
import type { Resample } from "../engine/resample";
import type { WarpPreset } from "../engine/warp";
import { useSyncExternalStore } from "react";
import type { Doc } from "../engine/document";
import type { SelectMode } from "../engine/selection";

export type ToolId = "move-pixels" | "move-selection" | "crop" | "perspective-crop" | "select-rect" | "select-lasso" | "select-ellipse" | "magic-wand" | "brush" | "pencil" | "eraser" | "paint-bucket" | "gradient" | "clone" | "spot-heal" | "heal" | "patch" | "red-eye" | "recolor" | "dodge" | "burn" | "sponge" | "smudge" | "blur-brush" | "sharpen-brush" | "text" | "shape" | "line" | "pen" | "picker" | "pan" | "zoom";

export const SELECT_TOOLS: ToolId[] = ["select-rect", "select-lasso", "select-ellipse", "magic-wand"];
export const isSelectTool = (tool: ToolId) => SELECT_TOOLS.includes(tool);
export const isMoveTool = (tool: ToolId) => tool === "move-pixels" || tool === "move-selection";

export interface SelectSettings {
  /** What a new shape does to the selection when no key is held. */
  mode: SelectMode;
  /** Smooth edges for the ellipse and lasso. */
  antialias: boolean;
  /** Freehand: drag the outline. Polygon: click the corners, double-click or Enter to close. */
  lasso: "freehand" | "polygon";
}

export interface WandSettings {
  /** 0–1: how far a colour may be from the one clicked. */
  tolerance: number;
  /** Every matching pixel, not just the connected ones. */
  global: boolean;
  /** Look at the whole image instead of the active layer. */
  sampleImage: boolean;
}

export interface BucketSettings {
  /** 0–1: how far a colour may be from the one clicked. */
  tolerance: number;
  /** Every matching pixel, not just the connected ones (Shift for one click). */
  global: boolean;
  /** Look at the whole image instead of the active layer (Ctrl for one click). */
  sampleImage: boolean;
  /** 0–1. */
  opacity: number;
}

export interface GradientSettings {
  kind: GradientKind;
  stops: GradientStop[];
  /** 0–1. */
  opacity: number;
  reverse: boolean;
  /** Fades the layer out along the gradient instead of painting colours. */
  transparency: boolean;
}

export interface Rgba {
  r: number;
  g: number;
  b: number;
  /** 0–1. */
  a: number;
}

export interface BrushSettings {
  /** Diameter in image pixels. */
  size: number;
  /** 0–1. */
  hardness: number;
  opacity: number;
  flow: number;
  /** Distance between dabs as a share of the diameter. */
  spacing: number;
  /** 0 (none) – 1 (strong). */
  smoothing: number;
  pressureSize: boolean;
  pressureFlow: boolean;
  /** The tip and its dynamics (the brush and eraser; the pencil is always plain). */
  shape: BrushShape;
}

/** The clone stamp's and healing tools' brush, and what they read. */
export interface RetouchSettings extends BrushSettings {
  /** The source moves with each stroke (off: every stroke starts from the source point). */
  aligned: boolean;
  /** Read every visible layer merged, not just the active one. */
  sampleAll: boolean;
  /** Red-eye: how much darker the pupil gets, 0–1. */
  darken: number;
  /** Dodge and burn: the tones they work on most. */
  range: "shadows" | "midtones" | "highlights";
  /** Sponge: adds colour instead of taking it away. */
  saturate: boolean;
  /** Recolour: how far a colour may be from the one replaced, 0–1. */
  tolerance: number;
  /** Recolour: replace the colour under the first dab, not the secondary colour. */
  sampleOnce: boolean;
}

export type ThemeChoice = "dark" | "light" | "system";

export interface Prefs {
  theme: ThemeChoice;
  accent: string;
  checkUpdates: boolean;
  /** Most tiles kept on the GPU before history moves to memory. */
  gpuTileBudget: number;
  /** Where pen pressure comes from: Windows Ink (with the pointer) or Wintab. */
  penInput: "ink" | "wintab";
  /** −1 (a firm pen: light touches count for less) to 1 (a soft one); 0 is straight. */
  pressureCurve: number;
}

const PREFS_KEY = "graphiq-studio.prefs";
const TOOLS_KEY = "graphiq-studio.tools";

export const DEFAULT_PREFS: Prefs = { theme: "dark", accent: "#6457f0", checkUpdates: true, gpuTileBudget: 3000, penInput: "ink", pressureCurve: 0 };

const DEFAULT_BRUSH: BrushSettings = { size: 24, hardness: 0.8, opacity: 1, flow: 1, spacing: 0.12, smoothing: 0.2, pressureSize: true, pressureFlow: false, shape: PLAIN_SHAPE };

/** Saved brush settings over the defaults, the shape field by field (older saves have none). */
function savedBrush(base: BrushSettings, saved: Partial<BrushSettings> | undefined): BrushSettings {
  return { ...base, ...saved, shape: { ...PLAIN_SHAPE, ...base.shape, ...saved?.shape } };
}

const DEFAULT_RETOUCH: RetouchSettings = {
  ...DEFAULT_BRUSH,
  hardness: 0.5,
  size: 60,
  aligned: true,
  sampleAll: false,
  darken: 0.5,
  pressureSize: false,
  range: "midtones",
  saturate: false,
  tolerance: 0.4,
  sampleOnce: false,
};

const DEFAULT_BUCKET: BucketSettings = { tolerance: 0.35, global: false, sampleImage: false, opacity: 1 };
const DEFAULT_GRADIENT: GradientSettings = {
  kind: "linear",
  stops: [
    { at: 0, color: "primary", alpha: 1 },
    { at: 1, color: "secondary", alpha: 1 },
  ],
  opacity: 1,
  reverse: false,
  transparency: false,
};

function load<T extends object>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return { ...fallback, ...JSON.parse(raw) };
  } catch {
    // Unreadable or no storage: defaults.
  }
  return fallback;
}

/** The crop tool's options. Ratio: "free", "original", or "w:h" (custom: `custom`). */
export type TransformMode = "scale" | "skew" | "distort" | "perspective" | "warp";

export interface CropSettings {
  ratio: string;
  custom: [number, number];
  /** Taller than wide: the ratio turned. */
  portrait: boolean;
  overlay: "thirds" | "golden" | "grid" | "diagonal" | "none";
}
export const DEFAULT_CROP: CropSettings = { ratio: "free", custom: [4, 3], portrait: false, overlay: "thirds" };

const savedTools = load(TOOLS_KEY, {
  brush: DEFAULT_BRUSH,
  eraser: { ...DEFAULT_BRUSH, hardness: 0.6, size: 40 },
  pencil: { ...DEFAULT_BRUSH, size: 1, hardness: 1, spacing: 0.5, smoothing: 0, pressureSize: false },
  primary: { r: 17, g: 19, b: 24, a: 1 } as Rgba,
  secondary: { r: 255, g: 255, b: 255, a: 1 } as Rgba,
  recent: [] as string[],
  select: { mode: "replace", antialias: true, lasso: "freehand" } as SelectSettings,
  wand: { tolerance: 0.35, global: false, sampleImage: false } as WandSettings,
  bucket: DEFAULT_BUCKET,
  gradient: DEFAULT_GRADIENT,
  clone: DEFAULT_RETOUCH,
  heal: DEFAULT_RETOUCH,
  spotHeal: { ...DEFAULT_RETOUCH, size: 40, hardness: 0.7 },
  redEye: { ...DEFAULT_RETOUCH, size: 30, hardness: 0.6 },
  recolor: { ...DEFAULT_RETOUCH, size: 40, hardness: 0.7 },
  dodge: { ...DEFAULT_RETOUCH, opacity: 0.5 },
  burn: { ...DEFAULT_RETOUCH, opacity: 0.5 },
  sponge: { ...DEFAULT_RETOUCH, opacity: 0.5 },
  smudge: { ...DEFAULT_RETOUCH, size: 40, opacity: 0.5 },
  blurBrush: { ...DEFAULT_RETOUCH, opacity: 0.5 },
  sharpenBrush: { ...DEFAULT_RETOUCH, opacity: 0.5 },
  crop: DEFAULT_CROP,
});

export const app = {
  docs: [] as Doc[],
  activeDocId: null as number | null,
  tool: "brush" as ToolId,
  /** The tool before a temporary one (Space for pan). */
  springTool: null as ToolId | null,
  primary: savedTools.primary,
  secondary: savedTools.secondary,
  /** Which colour the picker edits (Paint.NET's C switches it). */
  activeColor: "primary" as "primary" | "secondary",
  recentColors: savedTools.recent,
  brush: savedBrush(DEFAULT_BRUSH, savedTools.brush),
  eraser: savedBrush(DEFAULT_BRUSH, savedTools.eraser),
  pencil: { ...DEFAULT_BRUSH, ...savedTools.pencil },
  select: Object.assign({ mode: "replace", antialias: true, lasso: "freehand" } as SelectSettings, savedTools.select),
  wand: Object.assign({ tolerance: 0.35, global: false, sampleImage: false } as WandSettings, savedTools.wand),
  bucket: { ...DEFAULT_BUCKET, ...savedTools.bucket },
  gradient: { ...DEFAULT_GRADIENT, ...savedTools.gradient },
  clone: { ...DEFAULT_RETOUCH, ...savedTools.clone } as RetouchSettings,
  heal: { ...DEFAULT_RETOUCH, ...savedTools.heal } as RetouchSettings,
  spotHeal: { ...DEFAULT_RETOUCH, ...savedTools.spotHeal } as RetouchSettings,
  redEye: { ...DEFAULT_RETOUCH, ...savedTools.redEye } as RetouchSettings,
  recolor: { ...DEFAULT_RETOUCH, ...savedTools.recolor } as RetouchSettings,
  dodge: { ...DEFAULT_RETOUCH, ...savedTools.dodge } as RetouchSettings,
  burn: { ...DEFAULT_RETOUCH, ...savedTools.burn } as RetouchSettings,
  sponge: { ...DEFAULT_RETOUCH, ...savedTools.sponge } as RetouchSettings,
  smudge: { ...DEFAULT_RETOUCH, ...savedTools.smudge } as RetouchSettings,
  blurBrush: { ...DEFAULT_RETOUCH, ...savedTools.blurBrush } as RetouchSettings,
  sharpenBrush: { ...DEFAULT_RETOUCH, ...savedTools.sharpenBrush } as RetouchSettings,
  crop: { ...DEFAULT_CROP, ...savedTools.crop } as CropSettings,
  /** The crop tool draws a line to straighten along (Ctrl does it for one drag). */
  cropStraighten: false,
  /** What the move box's handles do: scale (and rotate outside), skew, distort or perspective. */
  transformMode: "scale" as TransformMode,
  /** The warp preset and how far it bends (-1 to 1). */
  warp: { preset: "custom" as WarpPreset, bend: 0.5 },
  /** How transformed pixels are resampled when put down. */
  transformResample: (globalThis.localStorage?.getItem("graphiq-studio.transformResample") ?? "bicubic") as Resample,
  /** Quick mask: the selection shows as a red tint and painting edits it. */
  quickMask: false,
  prefs: { ...DEFAULT_PREFS, ...load(PREFS_KEY, DEFAULT_PREFS) },
};

let rev = 0;
const listeners = new Set<() => void>();
let saveTimer = 0;

export function bump() {
  rev++;
  listeners.forEach((l) => l());
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(persist, 400);
}

function persist() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(app.prefs));
    localStorage.setItem(
      TOOLS_KEY,
      JSON.stringify({
        brush: app.brush,
        eraser: app.eraser,
        pencil: app.pencil,
        primary: app.primary,
        secondary: app.secondary,
        recent: app.recentColors,
        select: app.select,
        wand: app.wand,
        bucket: app.bucket,
        gradient: app.gradient,
        clone: app.clone,
        heal: app.heal,
        spotHeal: app.spotHeal,
        redEye: app.redEye,
        recolor: app.recolor,
        dodge: app.dodge,
        burn: app.burn,
        sponge: app.sponge,
        smudge: app.smudge,
        blurBrush: app.blurBrush,
        sharpenBrush: app.sharpenBrush,
        crop: app.crop,
      }),
    );
  } catch {
    // Not fatal.
  }
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Re-renders the caller whenever the app state changes. */
export function useApp() {
  useSyncExternalStore(subscribe, () => rev);
  return app;
}

export function activeDoc(): Doc | null {
  return app.docs.find((d) => d.id === app.activeDocId) ?? null;
}

/** The settings of the painting tool in use, if it is one. */
export function paintSettings(tool = app.tool): BrushSettings | null {
  return tool === "brush" ? app.brush : tool === "eraser" ? app.eraser : tool === "pencil" ? app.pencil : retouchSettings(tool);
}

/** The settings of the retouch tool in use, if it is one. */
export function retouchSettings(tool = app.tool): RetouchSettings | null {
  const map: Partial<Record<ToolId, RetouchSettings>> = {
    clone: app.clone,
    heal: app.heal,
    "spot-heal": app.spotHeal,
    "red-eye": app.redEye,
    recolor: app.recolor,
    dodge: app.dodge,
    burn: app.burn,
    sponge: app.sponge,
    smudge: app.smudge,
    "blur-brush": app.blurBrush,
    "sharpen-brush": app.sharpenBrush,
  };
  return map[tool] ?? null;
}

export function rememberColor(c: Rgba) {
  const hex = rgbToHex(c);
  app.recentColors = [hex, ...app.recentColors.filter((h) => h !== hex)].slice(0, 14);
}

export function rgbToHex({ r, g, b }: Rgba): string {
  return "#" + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
}

export function hexToRgb(hex: string): Rgba | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
}
