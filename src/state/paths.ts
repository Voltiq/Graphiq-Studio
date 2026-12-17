/*
 * The pen tool and the Paths panel's commands. A pen gesture (press, drag, let go) edits the active
 * path directly and is one step in the history when it ends; filling, stroking and making a
 * selection from a path work on the active layer and selection like any other edit.
 */

import { StrokeSession } from "../engine/brush";
import { commit, pathsState, pathsStep, tilesStep, type Doc, type PathsState } from "../engine/document";
import {
  corner,
  deleteNode,
  flatten,
  hitNode,
  hitSegment,
  insertNode,
  isEmptyPath,
  moveAnchor,
  moveHandle,
  pathBounds,
  pullHandles,
  reverseSub,
  snap45,
  toCorner,
  toPath2D,
  withNode,
  type NodePart,
  type SubPath,
  type VectorPath,
} from "../engine/paths";
import { fillMask } from "../engine/renderer";
import { invalidate } from "./viewport";
import { maskFromShape, type SelectMode } from "../engine/selection";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { activeDoc, app, bump, type Rgba } from "./app";
import { afterEdit, canChange, changed, maskInk, settle } from "./editor";
import { applyShape } from "./select";

const KEY = "graphiq-studio.pen";

export interface PenSettings {
  /** Stroke path: the brush thins towards both ends, as if pressed harder in the middle. */
  simulatePressure: boolean;
}

function loadPen(): PenSettings {
  const base: PenSettings = { simulatePressure: false };
  try {
    return { ...base, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return base;
  }
}

export const penTool: PenSettings = loadPen();

export function savePen(patch: Partial<PenSettings>) {
  Object.assign(penTool, patch);
  localStorage.setItem(KEY, JSON.stringify(penTool));
  bump();
}

/** What the pen is doing: the open subpath it adds to, the anchor last touched, where the pointer is. */
export const pen = {
  drawing: null as { doc: Doc; sub: number } | null,
  selected: null as { doc: Doc; sub: number; node: number } | null,
  hover: null as [number, number] | null,
  /** Bumps whenever the above change, for the overlay. */
  rev: 0,
};

function penChanged() {
  pen.rev++;
  invalidate();
}

export function activePath(doc: Doc | null): VectorPath | null {
  if (!doc || doc.pathId === null) return null;
  return doc.paths.find((p) => p.id === doc.pathId) ?? null;
}

function putPath(doc: Doc, p: VectorPath) {
  doc.paths = doc.paths.map((q) => (q.id === p.id ? p : q));
  doc.touch();
  penChanged();
}

function nextId(doc: Doc) {
  return doc.paths.reduce((m, p) => Math.max(m, p.id), 0) + 1;
}

function nextName(doc: Doc) {
  const names = new Set(doc.paths.map((p) => p.name));
  let n = 1;
  while (names.has(t("Path {0}", n))) n++;
  return t("Path {0}", n);
}

/** The active path, made (empty, and active) if there is none. */
function ensurePath(doc: Doc): VectorPath {
  const cur = activePath(doc);
  if (cur) return cur;
  const p: VectorPath = { id: nextId(doc), name: nextName(doc), subs: [] };
  doc.paths = [...doc.paths, p];
  doc.pathId = p.id;
  return p;
}

/** Stops adding to an open subpath, and forgets the anchor last touched when `deselect`. */
export function stopDrawing(deselect = false) {
  if (!pen.drawing && !(deselect && pen.selected)) return;
  pen.drawing = null;
  if (deselect) pen.selected = null;
  penChanged();
  bump();
}

/** Handles are shown for the anchor last touched and its neighbours (and the one being drawn). */
export function showsHandles(doc: Doc, sub: number, node: number): boolean {
  const s = pen.selected;
  if (s && s.doc === doc && s.sub === sub && Math.abs(s.node - node) <= 1) return true;
  const p = activePath(doc);
  const n = p?.subs[sub]?.nodes.length ?? 0;
  // Neighbours across the join of a closed subpath.
  if (s && s.doc === doc && s.sub === sub && p?.subs[sub]?.closed && n > 2 && (s.node + 1) % n === node) return true;
  if (s && s.doc === doc && s.sub === sub && p?.subs[sub]?.closed && n > 2 && (node + 1) % n === s.node) return true;
  return false;
}

type Op =
  | { kind: "pull"; sub: number; node: number; oneSide: boolean }
  | { kind: "anchor"; sub: number; node: number; start: [number, number]; x0: number; y0: number }
  | { kind: "handle"; sub: number; node: number; part: "in" | "out" }
  | { kind: "convert"; sub: number; node: number }
  | { kind: "subpath"; sub: number; start: [number, number]; orig: SubPath }
  | { kind: "done" };

export interface Mods {
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
}

/** One press of the pen, from the button going down to it coming up. */
export class PenDrag {
  private moved = false;
  private constructor(
    readonly doc: Doc,
    private readonly before: PathsState,
    private op: Op,
    private label: string,
  ) {}

  /** The press at (x, y) in image pixels; `r` is how near counts as on something, in image pixels. */
  static down(doc: Doc, x: number, y: number, r: number, mods: Mods): PenDrag {
    settle(doc);
    const path = activePath(doc);
    const drawing = pen.drawing?.doc === doc ? pen.drawing : null;
    let before = pathsState(doc);
    const hit = path ? hitNode(path, x, y, r, (s, n) => showsHandles(doc, s, n) || (drawing?.sub === s && n === path.subs[s].nodes.length - 1)) : null;
    const select = (sub: number, node: number) => {
      pen.selected = { doc, sub, node };
      penChanged();
    };

    // Ctrl: move what's under the pointer, never draw.
    if (mods.ctrl) {
      if (path && hit) {
        select(hit.sub, hit.node);
        return hit.part === "anchor" ? PenDrag.anchorDrag(doc, before, path, hit.sub, hit.node, x, y) : new PenDrag(doc, before, { kind: "handle", sub: hit.sub, node: hit.node, part: hit.part }, t("Move handle"));
      }
      const seg = path && hitSegment(path, x, y, r);
      if (path && seg) {
        pen.selected = null;
        return new PenDrag(doc, before, { kind: "subpath", sub: seg.sub, start: [x, y], orig: path.subs[seg.sub] }, t("Move path"));
      }
      stopDrawing(true);
      return new PenDrag(doc, before, { kind: "done" }, "");
    }

    if (drawing && path) {
      const s = path.subs[drawing.sub];
      const last = s.nodes.length - 1;
      // On the first anchor: close the subpath (dragging shapes the curve through it).
      if (hit && hit.sub === drawing.sub && hit.node === 0 && hit.part === "anchor" && s.nodes.length > 1) {
        putPath(doc, { ...path, subs: path.subs.map((q, i) => (i === drawing.sub ? { ...q, closed: true } : q)) });
        pen.drawing = null;
        select(drawing.sub, 0);
        return new PenDrag(doc, before, { kind: "pull", sub: drawing.sub, node: 0, oneSide: false }, t("Close path"));
      }
      // On the last anchor: pull its outgoing handle again.
      if (hit && hit.sub === drawing.sub && hit.node === last && hit.part !== "in") {
        return new PenDrag(doc, before, { kind: "pull", sub: drawing.sub, node: last, oneSide: true }, t("Move handle"));
      }
      const prev = s.nodes[last];
      const [nx, ny] = mods.shift ? snap45(prev.x, prev.y, x, y) : [x, y];
      putPath(doc, { ...path, subs: path.subs.map((q, i) => (i === drawing.sub ? { ...q, nodes: [...q.nodes, corner(nx, ny)] } : q)) });
      select(drawing.sub, last + 1);
      return new PenDrag(doc, before, { kind: "pull", sub: drawing.sub, node: last + 1, oneSide: false }, t("Add anchor"));
    }

    if (path && hit) {
      const s = path.subs[hit.sub];
      select(hit.sub, hit.node);
      if (hit.part !== "anchor") return new PenDrag(doc, before, { kind: "handle", sub: hit.sub, node: hit.node, part: hit.part }, t("Move handle"));
      // Alt on an anchor: a corner, or (dragging) new handles.
      if (mods.alt) {
        putPath(doc, withNode(path, hit.sub, hit.node, toCorner));
        return new PenDrag(doc, before, { kind: "convert", sub: hit.sub, node: hit.node }, t("Convert anchor"));
      }
      // An end of an open subpath: go on drawing from it.
      const end = !s.closed && (hit.node === s.nodes.length - 1 || hit.node === 0);
      if (end) {
        let sub = s;
        if (hit.node === 0 && s.nodes.length > 1) {
          // The same curve the other way round; not a step of its own.
          sub = reverseSub(s);
          putPath(doc, { ...path, subs: path.subs.map((q, i) => (i === hit.sub ? sub : q)) });
          before = pathsState(doc);
        }
        pen.drawing = { doc, sub: hit.sub };
        select(hit.sub, sub.nodes.length - 1);
        return new PenDrag(doc, before, { kind: "pull", sub: hit.sub, node: sub.nodes.length - 1, oneSide: true }, t("Move handle"));
      }
      return PenDrag.anchorDrag(doc, before, path, hit.sub, hit.node, x, y);
    }

    // On a curve: a new anchor there.
    const seg = path && hitSegment(path, x, y, r);
    if (path && seg) {
      putPath(doc, insertNode(path, seg.sub, seg.seg, seg.t));
      select(seg.sub, seg.seg + 1);
      const op: Op = { kind: "anchor", sub: seg.sub, node: seg.seg + 1, start: [x, y], x0: 0, y0: 0 };
      const n = activePath(doc)!.subs[seg.sub].nodes[seg.seg + 1];
      op.x0 = n.x;
      op.y0 = n.y;
      return new PenDrag(doc, before, op, t("Add anchor"));
    }

    // Anywhere else: a new subpath (in a new path if none is active).
    const p = ensurePath(doc);
    const sub = p.subs.length;
    putPath(doc, { ...p, subs: [...p.subs, { nodes: [corner(x, y)], closed: false }] });
    pen.drawing = { doc, sub };
    select(sub, 0);
    return new PenDrag(doc, before, { kind: "pull", sub, node: 0, oneSide: false }, p.subs.length ? t("Add anchor") : t("New path"));
  }

  private static anchorDrag(doc: Doc, before: PathsState, path: VectorPath, sub: number, node: number, x: number, y: number) {
    const n = path.subs[sub].nodes[node];
    return new PenDrag(doc, before, { kind: "anchor", sub, node, start: [x, y], x0: n.x, y0: n.y }, t("Move anchor"));
  }

  move(x: number, y: number, mods: Mods) {
    const path = activePath(this.doc);
    if (!path) return;
    const op = this.op;
    this.moved = true;
    switch (op.kind) {
      case "pull": {
        const n = path.subs[op.sub]?.nodes[op.node];
        if (!n) return;
        const [hx, hy] = mods.shift ? snap45(n.x, n.y, x, y) : [x, y];
        putPath(this.doc, withNode(path, op.sub, op.node, (m) => pullHandles(m, hx, hy, op.oneSide || mods.alt)));
        break;
      }
      case "convert": {
        putPath(this.doc, withNode(path, op.sub, op.node, (m) => pullHandles(m, x, y)));
        break;
      }
      case "anchor": {
        let [nx, ny] = [op.x0 + x - op.start[0], op.y0 + y - op.start[1]];
        if (mods.shift) [nx, ny] = snap45(op.x0, op.y0, nx, ny);
        putPath(this.doc, withNode(path, op.sub, op.node, (m) => moveAnchor(m, nx, ny)));
        break;
      }
      case "handle": {
        const n = path.subs[op.sub]?.nodes[op.node];
        if (!n) return;
        const [hx, hy] = mods.shift ? snap45(n.x, n.y, x, y) : [x, y];
        putPath(this.doc, withNode(path, op.sub, op.node, (m) => moveHandle(m, op.part, hx, hy, mods.alt)));
        break;
      }
      case "subpath": {
        const dx = x - op.start[0];
        const dy = y - op.start[1];
        const sub = { ...op.orig, nodes: op.orig.nodes.map((n) => moveAnchor(n, n.x + dx, n.y + dy)) };
        putPath(this.doc, { ...path, subs: path.subs.map((s, i) => (i === op.sub ? sub : s)) });
        break;
      }
    }
  }

  up() {
    if (this.op.kind === "done") return;
    if (this.op.kind === "convert" && !this.moved) this.label = t("Convert anchor");
    pathsStep(this.doc, this.before, this.label, "pen-tool");
    afterEdit();
    changed();
  }

  cancel() {
    this.doc.paths = this.before.paths;
    this.doc.pathId = this.before.id;
    pen.drawing = null;
    penChanged();
  }
}

/** Keys the pen tool takes for itself (true when it did something). */
export function penKey(combo: string): boolean {
  const doc = activeDoc();
  if (!doc) return false;
  if (combo === "Enter" || combo === "Escape") {
    if (pen.drawing?.doc === doc) {
      stopDrawing();
      return true;
    }
    if (combo === "Escape" && pen.selected) {
      stopDrawing(true);
      return true;
    }
    return false;
  }
  if (combo === "Delete" || combo === "Backspace") {
    const path = activePath(doc);
    if (!path) return false;
    const target = pen.drawing?.doc === doc ? { sub: pen.drawing.sub, node: path.subs[pen.drawing.sub].nodes.length - 1 } : pen.selected?.doc === doc ? pen.selected : null;
    if (!target || !path.subs[target.sub]?.nodes[target.node]) return false;
    const before = pathsState(doc);
    const subsBefore = path.subs.length;
    const next = deleteNode(path, target.sub, target.node);
    putPath(doc, next);
    if (next.subs.length < subsBefore) pen.drawing = null;
    const left = next.subs[target.sub]?.nodes.length ?? 0;
    pen.selected = left && next.subs.length === subsBefore ? { doc, sub: target.sub, node: Math.max(0, target.node - 1) } : null;
    if (pen.drawing && !pen.selected) pen.drawing = null;
    penChanged();
    pathsStep(doc, before, t("Delete anchor"), "pen-tool");
    afterEdit();
    changed();
    return true;
  }
  return false;
}

// ----- Paths panel and commands -----

function withPath(fn: (doc: Doc, p: VectorPath) => void) {
  const doc = activeDoc();
  settle(doc);
  const p = activePath(doc);
  if (!doc || !p) return;
  fn(doc, p);
  afterEdit();
  changed();
}

const rgba = (c: Rgba): [number, number, number, number] => [c.r / 255, c.g / 255, c.b / 255, c.a];

export function selectPath(doc: Doc, id: number | null) {
  if (doc.pathId === id) return;
  doc.pathId = id;
  pen.drawing = null;
  pen.selected = null;
  doc.touch();
  penChanged();
  bump();
}

export const pathCommands = {
  newPath: () => {
    const doc = activeDoc();
    if (!doc) return;
    settle(doc);
    const before = pathsState(doc);
    const p: VectorPath = { id: nextId(doc), name: nextName(doc), subs: [] };
    doc.paths = [...doc.paths, p];
    doc.pathId = p.id;
    pen.drawing = null;
    pen.selected = null;
    pathsStep(doc, before, t("New path"), "pen-tool");
    penChanged();
    afterEdit();
    changed();
  },
  deletePath: () =>
    withPath((doc, p) => {
      const before = pathsState(doc);
      const i = doc.paths.indexOf(p);
      doc.paths = doc.paths.filter((q) => q !== p);
      doc.pathId = doc.paths[Math.min(i, doc.paths.length - 1)]?.id ?? null;
      pen.drawing = null;
      pen.selected = null;
      pathsStep(doc, before, t("Delete path"), "trash-2");
      penChanged();
    }),
  renamePath: (doc: Doc, id: number, name: string) => {
    const p = doc.paths.find((q) => q.id === id);
    const clean = name.trim();
    if (!p || !clean || clean === p.name) return;
    const before = pathsState(doc);
    doc.paths = doc.paths.map((q) => (q.id === id ? { ...q, name: clean } : q));
    pathsStep(doc, before, t("Rename path"), "pen-tool");
    afterEdit();
    changed();
  },
  /** Fills the inside of the active path with the primary colour, on the active layer, within the selection. */
  fill: () =>
    withPath((doc, p) => {
      const layer = doc.target;
      if (!canChange(doc, layer, "pixels")) return;
      if (!layer.visible) return hidden();
      const b = pathBounds(p);
      if (!b || isEmptyPath(p)) return nothing();
      const shape = toPath2D(p);
      const mask = maskFromShape(doc, { x: Math.floor(b.x) - 1, y: Math.floor(b.y) - 1, w: Math.ceil(b.w) + 3, h: Math.ceil(b.h) + 3 }, (ctx) => ctx.fill(shape));
      const changes = fillMask(doc, layer, mask, rgba(maskInk(layer, app.primary)));
      if (changes.size) commit(doc, tilesStep(doc, layer, changes, t("Fill path"), "paint-bucket"));
    }),
  /** Paints along the active path with the paintbrush's settings and the primary colour. */
  stroke: () =>
    withPath((doc, p) => {
      const layer = doc.target;
      if (!canChange(doc, layer, "pixels")) return;
      if (!layer.visible) return hidden();
      if (isEmptyPath(p)) return nothing();
      const s = app.brush;
      const session = new StrokeSession(
        doc,
        layer.id,
        1,
        rgba(maskInk(layer, app.primary)),
        s.opacity,
        { size: s.size, hardness: s.hardness, flow: s.flow, spacing: s.spacing, smoothing: 0, pressureSize: s.pressureSize || penTool.simulatePressure, pressureFlow: s.pressureFlow, aliased: false },
        false,
        undefined,
        s.shape,
      );
      for (const { points, closed } of flatten(p, 0.2)) {
        if (points.length < 2) continue;
        const pts = closed ? [...points, points[0]] : points;
        // How far along each point is, for the simulated pressure.
        const along = [0];
        for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
        const total = along[along.length - 1] || 1;
        pts.forEach(([x, y], i) => session.add(x, y, penTool.simulatePressure ? Math.max(0.05, Math.sin((Math.PI * along[i]) / total)) : 1));
        session.lift();
      }
      session.end(t("Stroke path"), "brush");
    }),
  /** Makes a selection of the inside of the active path (with the select tools' anti-aliasing). */
  toSelection: (mode: SelectMode = "replace") =>
    withPath((doc, p) => {
      const bounds = pathBounds(p);
      if (!bounds || isEmptyPath(p)) return nothing();
      const shape = toPath2D(p);
      const mask = maskFromShape(doc, { x: Math.floor(bounds.x) - 1, y: Math.floor(bounds.y) - 1, w: Math.ceil(bounds.w) + 3, h: Math.ceil(bounds.h) + 3 }, (ctx) => ctx.fill(shape), { aliased: !app.select.antialias });
      applyShape(doc, mask, bounds, mode, t("Path to selection"), "square-dashed");
    }),
};

function hidden() {
  toast({ kind: "warning", title: t("The layer is hidden"), description: t("Show it to paint on it.") });
}

function nothing() {
  toast({ kind: "info", title: t("The path has nothing to use yet"), description: t("Draw at least two anchors with the Pen tool.") });
}

export const hasPath = () => !!activePath(activeDoc());

export type { NodePart };
