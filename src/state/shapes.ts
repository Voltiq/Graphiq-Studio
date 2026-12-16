/*
 * The shape and line tools: their settings, and editing a shape layer on the canvas (a live-layer
 * session, see live.ts, whose description is the shape).
 */

import type { Doc, Layer } from "../engine/document";
import { isEmptyShape, renderShape, type Box, type LineCap, type ShapeKind, type ShapeSpec } from "../engine/shapes";
import { t } from "../lib/i18n";
import { app, bump, type Rgba } from "./app";
import { beginLive, liveSession, LiveSession, settleLive, type Tiles } from "./live";

export interface ShapeSettings {
  kind: Exclude<ShapeKind, "line">;
  fill: boolean;
  stroke: boolean;
  width: number;
  radius: number;
  sides: number;
  inner: number;
  /** The line tool's own. */
  lineWidth: number;
  startCap: LineCap;
  endCap: LineCap;
}

const SHAPES_KEY = "graphiq-studio.shapes";

const DEFAULTS: ShapeSettings = { kind: "rect", fill: true, stroke: false, width: 8, radius: 24, sides: 6, inner: 0.5, lineWidth: 8, startCap: "round", endCap: "round" };

function saved(): ShapeSettings {
  try {
    const raw = localStorage.getItem(SHAPES_KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    // Defaults.
  }
  return { ...DEFAULTS };
}

export const shapeTool = saved();

export function saveShapeSettings() {
  try {
    localStorage.setItem(SHAPES_KEY, JSON.stringify(shapeTool));
  } catch {
    // No storage.
  }
}

export const SHAPE_NAMES: Record<ShapeKind, string> = {
  rect: "Rectangle",
  rounded: "Rounded rectangle",
  ellipse: "Ellipse",
  polygon: "Polygon",
  star: "Star",
  arrow: "Arrow",
  line: "Line",
};

const rgba = (c: Rgba): [number, number, number, number] => [c.r, c.g, c.b, c.a];

/** A new shape's description from the tool's settings: filled with the primary colour, outlined in the secondary (a line in the primary). */
export function newShapeSpec(kind: ShapeKind, box: Box): ShapeSpec {
  const s = shapeTool;
  const line = kind === "line";
  return {
    kind,
    ...box,
    fill: !line && s.fill ? rgba(app.primary) : null,
    stroke: line ? rgba(app.primary) : s.stroke ? rgba(app.secondary) : null,
    width: line ? s.lineWidth : s.width,
    radius: s.radius,
    sides: s.sides,
    inner: s.inner,
    startCap: s.startCap,
    endCap: s.endCap,
  };
}

export class ShapeSession extends LiveSession<"shape"> {
  private constructor(doc: Doc, layer: Layer, isNew: boolean) {
    super(doc, layer, isNew, "shape");
  }

  static create(doc: Doc, kind: ShapeKind, box: Box): ShapeSession {
    const layer = LiveSession.blank(doc, t(SHAPE_NAMES[kind]));
    layer.shape = newShapeSpec(kind, box);
    const s = new ShapeSession(doc, layer, true);
    s.update({});
    return s;
  }

  static edit(doc: Doc, layer: Layer): ShapeSession | null {
    return layer.shape ? new ShapeSession(doc, layer, false) : null;
  }

  protected render(spec: ShapeSpec, scale: number): Tiles {
    return renderShape(this.doc, spec, scale);
  }

  protected isEmpty() {
    return isEmptyShape(this.spec);
  }

  protected labels() {
    const line = this.spec.kind === "line";
    return { add: t(SHAPE_NAMES[this.spec.kind]), edit: line ? t("Edit line") : t("Edit shape"), icon: line ? "pen-line" : "shapes" };
  }
}

export function shapeSession(): ShapeSession | null {
  const s = liveSession();
  return s instanceof ShapeSession ? s : null;
}

export function beginShape(s: ShapeSession | null): ShapeSession | null {
  return beginLive(s);
}

export function settleShape(cancel = false) {
  if (shapeSession()) settleLive(cancel);
}

/**
 * Changes a shape setting: the tool's, and the shape being edited's too. A fill or stroke turned on
 * takes the primary or secondary colour.
 */
export function setShape(patch: Partial<ShapeSettings>) {
  Object.assign(shapeTool, patch);
  saveShapeSettings();
  const s = shapeSession();
  if (s) {
    const line = s.spec.kind === "line";
    const sp: Partial<ShapeSpec> = {};
    if (patch.kind && !line) sp.kind = patch.kind;
    if (patch.fill !== undefined && !line) sp.fill = patch.fill ? rgba(app.primary) : null;
    if (patch.stroke !== undefined && !line) sp.stroke = patch.stroke ? rgba(app.secondary) : null;
    if (patch.width !== undefined && !line) sp.width = patch.width;
    if (patch.lineWidth !== undefined && line) sp.width = patch.lineWidth;
    for (const k of ["radius", "sides", "inner", "startCap", "endCap"] as const) if (patch[k] !== undefined) (sp as Record<string, unknown>)[k] = patch[k];
    s.update(sp);
  } else bump();
}

/** A, while the shape tool is in use: the next shape. */
export function nextShapeKind(back = false) {
  const kinds: ShapeSettings["kind"][] = ["rect", "rounded", "ellipse", "polygon", "star", "arrow"];
  const i = kinds.indexOf(shapeTool.kind);
  setShape({ kind: kinds[(i + (back ? -1 : 1) + kinds.length) % kinds.length] });
}
