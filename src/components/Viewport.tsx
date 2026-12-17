import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { StrokeSession } from "../engine/brush";
import { getGpu } from "../engine/context";
import { frames, type Doc, type Layer } from "../engine/document";
import { drawView, processDirty, readPixel, visibleTiles } from "../engine/renderer";
import { toImage, zoomAbout } from "../engine/view";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { activeDoc, app, bump, isMoveTool, paintSettings, rememberColor, retouchSettings, type Rgba } from "../state/app";
import { afterEdit, canChange, changed, maskInk, settle } from "../state/editor";
import { applyAffine, Floating, type Affine } from "../engine/floating";
import { applyXf, cornerOf, IDENTITY, sideOf, type BoxOp, type Xf } from "../engine/xform";
import type { Rect } from "../engine/selection";
import { dragTransform, dragXf, floatFor, HANDLES, insideQuad, moveBox, nudge, type XformOp } from "../state/transform";
import { commitCrop, cropCursor, cropDown, cropHit, cropMove, cropSession, cropUp, type CropDrag } from "../state/crop";
import { commitPerspective, perspectiveDown, perspectiveHit, perspectiveMove, perspectiveSession, perspectiveUp, type PerspectiveDrag } from "../state/perspective";
import { CropOverlay, PerspectiveOverlay } from "./CropOverlay";
import { WarpOverlay } from "./WarpOverlay";
import { warpDown, warpHit, warpMove, type WarpDrag } from "../state/warp";
import { pointer } from "../state/pointer";
import { selectCommands, selectEllipse, selectLasso, selectRect, selectWand } from "../state/select";
import type { SelectMode } from "../engine/selection";
import { bucketFill, GradientDrag } from "../state/fill";
import { insideSelection, PatchDrag, RetouchStroke, setSource, sourceMark } from "../state/retouch";
import { SmudgeStroke } from "../state/smudge";
import { penPressure, penTilt } from "../state/pen";
import { beginText, textSession, textTool, TextSession } from "../state/text";
import { liveSession } from "../state/live";
import { beginShape, shapeSession, ShapeSession, shapeTool } from "../state/shapes";
import { dragBox, hitsShape, normBox, withBox } from "../engine/shapes";
import { hitsText, layoutText } from "../engine/text";
import { hitNode, hitSegment, svgPath } from "../engine/paths";
import { activePath, pen, PenDrag, showsHandles, stopDrawing } from "../state/paths";
import { TextEditor } from "./TextEditor";
import { invalidate, onViewChange, setView, stepAnimation, takeInvalidation, targetView, viewport, zoomStep } from "../state/viewport";

const CHECKER = {
  dark: { light: [0.2, 0.215, 0.24] as [number, number, number], dark: [0.15, 0.16, 0.18] as [number, number, number] },
  light: { light: [1, 1, 1] as [number, number, number], dark: [0.87, 0.88, 0.9] as [number, number, number] },
};

type Drag =
  | { kind: "pan"; x: number; y: number; vx: number; vy: number }
  | { kind: "paint"; session: StrokeSession; label: string; icon: string }
  | { kind: "pick"; target: "primary" | "secondary"; composite: boolean }
  | { kind: "marquee"; shape: "rect" | "ellipse"; x0: number; y0: number; x1: number; y1: number; square: boolean; mode: SelectMode }
  | { kind: "lasso"; points: [number, number][]; mode: SelectMode }
  | { kind: "polygon"; points: [number, number][]; mode: SelectMode; hover: [number, number] | null }
  | { kind: "xform"; op: XformOp; m0: Xf; box: Rect; start: [number, number]; float: Floating }
  | { kind: "gradient"; g: GradientDrag; end: [number, number] }
  | { kind: "retouch"; r: RetouchStroke | SmudgeStroke }
  | { kind: "patch"; p: PatchDrag }
  | { kind: "text-move"; s: TextSession; start: [number, number]; x0: number; y0: number }
  | { kind: "shape-draw"; s: ShapeSession; x0: number; y0: number }
  | { kind: "shape-edit"; s: ShapeSession; op: BoxOp; box: Rect; start: [number, number] }
  | { kind: "line-end"; s: ShapeSession; end: 0 | 1 }
  | { kind: "pen"; p: PenDrag }
  | { kind: "crop"; c: CropDrag }
  | { kind: "perspective"; p: PerspectiveDrag }
  | { kind: "warp"; w: WarpDrag };

const penMods = (e: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }) => ({ shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey });

/** A number for each array of paths, so the overlay redraws only when they change. */
const pathIds = new WeakMap<object, number>();
let pathIdNext = 0;
const idOf = (o: object) => {
  let id = pathIds.get(o);
  if (id === undefined) pathIds.set(o, (id = ++pathIdNext));
  return id;
};

/** The topmost shown shape layer under an image point. */
function shapeLayerAt(d: Doc, x: number, y: number): Layer | null {
  const slack = (4 * viewport.dpr) / (d.view?.zoom ?? 1);
  const all = d.allLayers;
  for (let i = all.length - 1; i >= 0; i--) {
    const l = all[i];
    if (l.shape && d.shows(l) && hitsShape(l.shape, x, y, slack)) return l;
  }
  return null;
}

/** The shape being edited's box for the handles (lines have handles at their ends instead). */
function shapeBox(d: Doc): { box: Rect; m: Affine } | null {
  const s = shapeSession();
  if (!s || s.doc !== d || s.spec.kind === "line" || (app.tool !== "shape" && app.tool !== "line")) return null;
  const b = normBox(s.spec);
  return { box: { x: b.x, y: b.y, w: Math.max(b.w, 1), h: Math.max(b.h, 1) }, m: IDENTITY };
}

/** Which end of the line being edited is under a screen point, if one is. */
function lineEndAt(d: Doc, sx: number, sy: number): 0 | 1 | null {
  const s = shapeSession();
  if (!s || s.doc !== d || s.spec.kind !== "line" || !d.view) return null;
  const v = d.view;
  const ends: [number, number][] = [
    [s.spec.x, s.spec.y],
    [s.spec.x + s.spec.w, s.spec.y + s.spec.h],
  ];
  for (const i of [1, 0] as const) {
    const [x, y] = ends[i];
    if (Math.hypot(Math.round(v.x) + x * v.zoom - sx, Math.round(v.y) + y * v.zoom - sy) <= 7 * viewport.dpr) return i;
  }
  return null;
}

/** The topmost shown text layer whose text is under an image point. */
function textLayerAt(d: Doc, x: number, y: number): Layer | null {
  const slack = (4 * viewport.dpr) / (d.view?.zoom ?? 1);
  const all = d.allLayers;
  for (let i = all.length - 1; i >= 0; i--) {
    const l = all[i];
    if (l.text && d.shows(l) && hitsText(l.text, x, y, slack)) return l;
  }
  return null;
}

/** Where a point on the move box is on screen, in device pixels. */
function boxPoint(d: Doc, at: { box: Rect; m: Xf }, u: number, v: number): [number, number] {
  const [x, y] = applyXf(at.m, at.box.x + u * at.box.w, at.box.y + v * at.box.h);
  const view = d.view!;
  return [Math.round(view.x) + x * view.zoom, Math.round(view.y) + y * view.zoom];
}

/** What a press at (sx, sy) on the move box would do, and the cursor for it. */
function hitBox(d: Doc, at: { box: Rect; m: Xf }, sx: number, sy: number): { op: BoxOp; cursor: string } {
  const r = 7 * viewport.dpr;
  const c = boxPoint(d, at, 0.5, 0.5);
  for (const [, hx, hy] of HANDLES) {
    const [px, py] = boxPoint(d, at, hx, hy);
    if (Math.hypot(sx - px, sy - py) <= r) {
      // The resize cursor that points the way this handle moves on screen.
      const angle = Math.atan2(py - c[1], px - c[0]);
      const k = ((Math.round(angle / (Math.PI / 4)) % 4) + 4) % 4;
      return { op: { kind: "scale", hx, hy }, cursor: ["ew", "nwse", "ns", "nesw"][k] };
    }
  }
  const quad = [boxPoint(d, at, 0, 0), boxPoint(d, at, 1, 0), boxPoint(d, at, 1, 1), boxPoint(d, at, 0, 1)];
  return insideQuad(quad, sx, sy) ? { op: { kind: "move" }, cursor: "move" } : { op: { kind: "rotate" }, cursor: "rotate" };
}

/**
 * What dragging a handle of the move box does: the option bar's mode, or for one drag Ctrl (distort; with
 * Shift on a side, skew) or Ctrl+Alt+Shift on a corner (perspective).
 */
function xformOp(op: BoxOp, e: { ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): XformOp {
  if (op.kind !== "scale") return op;
  const corner = cornerOf(op.hx, op.hy);
  const side = sideOf(op.hx, op.hy);
  let mode = app.transformMode;
  if (e.ctrlKey) mode = corner >= 0 ? (e.altKey && e.shiftKey ? "perspective" : "distort") : e.shiftKey ? "skew" : "distort";
  if (mode === "scale") return op;
  if (corner < 0) return mode === "distort" ? { kind: "distort-side", side } : { kind: "skew", side };
  return mode === "distort" ? { kind: "distort", corner } : mode === "skew" ? { kind: "skew-corner", corner } : { kind: "perspective", corner };
}

/** The selection mode for a click: Ctrl adds, Alt subtracts; with the right button Ctrl inverts and Alt intersects (Paint.NET). */
function modeFor(e: { ctrlKey: boolean; altKey: boolean; button: number }): SelectMode {
  const right = e.button === 2;
  if (e.ctrlKey) return right ? "xor" : "add";
  if (e.altKey) return right ? "intersect" : "subtract";
  return app.select.mode;
}

/** A marquee's rectangle in image pixels, squared when asked, with whole-pixel corners for the rectangle. */
function marqueeRect(g: Extract<Drag, { kind: "marquee" }>) {
  let dx = g.x1 - g.x0;
  let dy = g.y1 - g.y0;
  if (g.square) {
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * m;
    dy = Math.sign(dy || 1) * m;
  }
  let x = Math.min(g.x0, g.x0 + dx);
  let y = Math.min(g.y0, g.y0 + dy);
  let w = Math.abs(dx);
  let h = Math.abs(dy);
  if (g.shape === "rect") {
    const x2 = Math.round(x + w);
    const y2 = Math.round(y + h);
    x = Math.round(x);
    y = Math.round(y);
    w = x2 - x;
    h = y2 - y;
  }
  return { x, y, w, h };
}

/**
 * The canvas: draws the active document on the GPU every frame something
 * changed, and turns pointer input into strokes, picks, pans and zooms.
 */
export function Viewport({ doc }: { doc: Doc }) {
  const host = useRef<HTMLDivElement>(null);
  const shadow = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const outline = useRef<SVGSVGElement>(null);
  const handles = useRef<SVGSVGElement>(null);
  const pathSvg = useRef<SVGSVGElement>(null);
  const pathKey = useRef("");
  const gradientLine = useRef<SVGSVGElement>(null);
  const source = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [glError, setGlError] = useState<string | null>(null);

  // Put the shared canvas into this viewport and keep its size in step.
  useLayoutEffect(() => {
    let gpu;
    try {
      gpu = getGpu();
    } catch (e) {
      setGlError(String((e as Error).message));
      return;
    }
    const el = host.current!;
    el.prepend(gpu.canvas);
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const r = el.getBoundingClientRect();
      const w = Math.max(1, Math.round(r.width * dpr));
      const h = Math.max(1, Math.round(r.height * dpr));
      const d = activeDoc();
      // Keep the image centred where it was as the window resizes.
      if (d?.view && viewport.width > 1) {
        d.view = { ...d.view, x: d.view.x + (w - viewport.width) / 2, y: d.view.y + (h - viewport.height) / 2 };
      }
      viewport.width = w;
      viewport.height = h;
      viewport.dpr = dpr;
      gpu.canvas.width = w;
      gpu.canvas.height = h;
      gpu.canvas.style.width = `${r.width}px`;
      gpu.canvas.style.height = `${r.height}px`;
      invalidate();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    return () => ro.disconnect();
  }, []);

  // The frame loop. It runs while there is something to draw and sleeps after a few idle frames, so an
  // open image costs no CPU; new dirty tiles, view changes and app changes wake it.
  useEffect(() => {
    let raf = 0;
    let idle = 0;
    let antsPhase = 0;
    let antsTimer = 0;
    const ANTS_MS = 60;
    const frame = (now: number) => {
      raf = 0;
      const d = activeDoc();
      if (!d) return;
      const animating = stepAnimation(now);
      let draw = takeInvalidation() || animating;
      if (d.dirty.size) {
        // While something floats, rebuild a share of the tiles each frame so dragging stays smooth; the rest follow.
        // While pixels move or an adjustment previews, every frame redoes the same tiles: a few at a time keeps frames even.
        processDirty(d, visibleTiles(d, viewport.width, viewport.height), d.floating || d.adjusting || d.previewing ? 48 : 600);
        draw = true;
      }
      idle = draw || d.dirty.size ? 0 : idle + 1;
      // Only one loop: a wake while this frame ran may have asked for the next one already.
      if (idle < 30 && !raf) raf = requestAnimationFrame(frameAndHandles);
      // Marching ants: the dash moves a pixel every 60 ms while there is a selection. When nothing
      // else is happening the loop sleeps and a timer wakes it for the next step, rather than running every frame.
      const ants = !!d.selection && !app.quickMask;
      if (ants) {
        const phase = Math.floor(now / ANTS_MS);
        if (phase !== antsPhase) {
          antsPhase = phase;
          draw = true;
        }
        if (!raf && !antsTimer) {
          antsTimer = window.setTimeout(() => {
            antsTimer = 0;
            if (!raf) raf = requestAnimationFrame(frameAndHandles);
          }, ANTS_MS - (now % ANTS_MS) + 1);
        }
      }
      if (!draw || !d.view) return;
      const theme = document.documentElement.dataset.theme === "light" ? CHECKER.light : CHECKER.dark;
      drawView(d, {
        width: viewport.width,
        height: viewport.height,
        dpr: viewport.dpr,
        checkerLight: theme.light,
        checkerDark: theme.dark,
        antsPhase,
        quickMask: app.quickMask,
      });
      drawOutline(d);
      placeShadow(d);
    };
    const frameAndHandles = (now: number) => {
      frame(now);
      const d = activeDoc();
      if (d) {
        drawHandles(d);
        drawPaths(d);
      }
    };
    frames.wake = () => {
      idle = 0;
      if (!raf) raf = requestAnimationFrame(frameAndHandles);
    };
    frames.wake();
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(antsTimer);
      frames.wake = () => {};
    };
  }, []);

  // Any change to the app (another tab, a layer shown or hidden, the theme) may change the picture.
  useEffect(() => frames.wake());

  useEffect(() => {
    invalidate();
    return onViewChange(() => placeShadow(activeDoc()));
  }, [doc]);

  const shadowKey = useRef("");
  function placeShadow(d: Doc | null) {
    const el = shadow.current;
    if (!el || !d?.view) return;
    // Only when the view moved: writing the same styles still costs a style pass.
    const key = `${Math.round(d.view.x)},${Math.round(d.view.y)},${d.view.zoom},${d.width},${d.height},${viewport.dpr}`;
    if (key === shadowKey.current) return;
    shadowKey.current = key;
    const k = 1 / viewport.dpr;
    el.style.transform = `translate(${Math.round(d.view.x) * k}px, ${Math.round(d.view.y) * k}px)`;
    el.style.width = `${d.width * d.view.zoom * k}px`;
    el.style.height = `${d.height * d.view.zoom * k}px`;
  }

  /** Device-pixel position of an event in the viewport. */
  function local(e: { clientX: number; clientY: number }): [number, number] {
    const r = host.current!.getBoundingClientRect();
    return [(e.clientX - r.left) * viewport.dpr, (e.clientY - r.top) * viewport.dpr];
  }

  function moveCursor(e: React.PointerEvent | PointerEvent) {
    const el = cursor.current;
    const d = activeDoc();
    if (!el || !d?.view) return;
    const [sx, sy] = local(e);
    const [ix, iy] = toImage(d.view, sx, sy);
    pointer.set(ix, iy, true);
    moveSource(d, ix, iy);
    const s = paintSettings();
    if (!s) {
      el.style.display = "none";
      return;
    }
    const size = Math.max(1, (s.size * d.view.zoom) / viewport.dpr);
    el.style.display = "block";
    el.style.width = el.style.height = `${size}px`;
    // The outline follows the tip: square corners, and its angle and roundness when they're fixed.
    const shape = (app.tool === "brush" || app.tool === "eraser") && "shape" in s ? s.shape : null;
    const turn = shape && shape.angleMode === "fixed" ? ` rotate(${-shape.angle}deg) scaleY(${Math.max(0.05, shape.roundness)})` : "";
    el.style.transform = `translate(${sx / viewport.dpr - size / 2}px, ${sy / viewport.dpr - size / 2}px)${turn}`;
    el.classList.toggle("is-tiny", size < 6);
    el.classList.toggle("is-square", shape?.tip === "square");
  }

  /** The clone stamp's and healing brush's source, as a small cross where it is. */
  function moveSource(d: Doc, ix: number, iy: number) {
    const el = source.current;
    if (!el || !d.view) return;
    const tool = app.tool;
    const g = drag.current;
    let at: [number, number] | null = null;
    if (tool === "clone" || tool === "heal") {
      const shift = g?.kind === "retouch" ? g.r.shift : null;
      at = shift ? [ix + shift[0], iy + shift[1]] : sourceMark(d, ix, iy, retouchSettings(tool)!);
    }
    if (!at) {
      el.style.display = "none";
      return;
    }
    const k = 1 / viewport.dpr;
    el.style.display = "block";
    el.style.transform = `translate(${(d.view.x + at[0] * d.view.zoom) * k}px, ${(d.view.y + at[1] * d.view.zoom) * k}px)`;
  }

  /** The shape being drawn by a selection tool, as a dashed outline over the canvas. */
  function drawOutline(d: Doc) {
    const el = outline.current;
    const g = drag.current;
    if (!el) return;
    if (!d.view || !g || (g.kind !== "marquee" && g.kind !== "lasso" && g.kind !== "polygon" && g.kind !== "patch")) {
      if (el.classList.contains("is-drawing")) {
        el.classList.remove("is-drawing");
        el.querySelectorAll("path").forEach((p) => p.setAttribute("d", ""));
      }
      return;
    }
    const k = 1 / viewport.dpr;
    const v = d.view;
    const sx = (x: number) => ((v.x + x * v.zoom) * k).toFixed(1);
    const sy = (y: number) => ((v.y + y * v.zoom) * k).toFixed(1);
    let path = "";
    if (g.kind === "patch") {
      // Where the replacement comes from: the selection's box, moved.
      const b = g.p.box;
      const [dx, dy] = g.p.shift;
      path = `M${sx(b.x + dx)} ${sy(b.y + dy)}H${sx(b.x + dx + b.w)}V${sy(b.y + dy + b.h)}H${sx(b.x + dx)}Z`;
    } else if (g.kind === "lasso" || g.kind === "polygon") {
      const pts = g.kind === "polygon" && g.hover ? [...g.points, g.hover] : g.points;
      path = pts.map(([x, y], i) => `${i ? "L" : "M"}${sx(x)} ${sy(y)}`).join("");
      if (pts.length > 2) path += "Z";
    } else {
      const r = marqueeRect(g);
      if (g.shape === "rect") path = `M${sx(r.x)} ${sy(r.y)}H${sx(r.x + r.w)}V${sy(r.y + r.h)}H${sx(r.x)}Z`;
      else {
        const rx = ((r.w / 2) * v.zoom * k).toFixed(1);
        const ry = ((r.h / 2) * v.zoom * k).toFixed(1);
        const cy = sy(r.y + r.h / 2);
        path = `M${sx(r.x)} ${cy}A${rx} ${ry} 0 1 0 ${sx(r.x + r.w)} ${cy}A${rx} ${ry} 0 1 0 ${sx(r.x)} ${cy}Z`;
      }
    }
    el.classList.add("is-drawing");
    el.querySelectorAll("path").forEach((p) => p.setAttribute("d", path));
  }

  /** The move tools' box and handles over the canvas, when one of them is in use. */
  const handlesKey = useRef("");
  /** What the pen would do here, for its cursor. */
  function penCursor(d: Doc, x: number, y: number, e: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }): string {
    const p = activePath(d);
    if (!p) return "";
    const r = (6 * viewport.dpr) / d.view!.zoom;
    const drawing = pen.drawing?.doc === d ? pen.drawing : null;
    const hit = hitNode(p, x, y, r, (s, n) => showsHandles(d, s, n) || (drawing?.sub === s && n === (p.subs[s]?.nodes.length ?? 0) - 1));
    if (hit) {
      if (drawing && hit.sub === drawing.sub && hit.node === 0 && hit.part === "anchor") return "close";
      if (e.altKey && hit.part === "anchor" && !(e.ctrlKey || e.metaKey)) return "convert";
      return "move";
    }
    if (e.ctrlKey || e.metaKey) return hitSegment(p, x, y, r) ? "move" : "";
    if (!drawing && hitSegment(p, x, y, r)) return "add";
    return "";
  }

  /** The active path over the canvas; with the pen, its anchors, handles and the next segment too. */
  function drawPaths(d: Doc) {
    const el = pathSvg.current;
    const v = d.view;
    if (!el) return;
    const p = activePath(d);
    const tool = app.tool;
    const key = p && v ? `${d.id}|${idOf(d.paths)}|${d.pathId}|${v.x},${v.y},${v.zoom}|${tool}|${pen.rev}|${viewport.dpr}` : "";
    if (key === pathKey.current) return;
    pathKey.current = key;
    if (!p || !v) {
      el.classList.remove("is-on");
      return;
    }
    el.classList.add("is-on");
    const k = 1 / viewport.dpr;
    const m: Affine = [v.zoom * k, 0, 0, v.zoom * k, Math.round(v.x) * k, Math.round(v.y) * k];
    const [under, line, rubber, marks] = Array.from(el.children) as SVGElement[];
    const dp = svgPath(p, m);
    under.setAttribute("d", dp);
    line.setAttribute("d", dp);
    const editing = tool === "pen";
    const drawing = editing && pen.drawing?.doc === d && p.subs[pen.drawing.sub] && !p.subs[pen.drawing.sub].closed ? pen.drawing : null;
    const last = drawing ? p.subs[drawing.sub].nodes[p.subs[drawing.sub].nodes.length - 1] : null;
    const s = (x: number, y: number) => applyAffine(m, x, y).map((q) => q.toFixed(1)).join(" ");
    rubber.setAttribute("d", last && pen.hover ? `M${s(last.x, last.y)}C${s(last.ox, last.oy)} ${s(pen.hover[0], pen.hover[1])} ${s(pen.hover[0], pen.hover[1])}` : "");
    if (!editing) {
      marks.innerHTML = "";
      return;
    }
    let html = "";
    let anchors = "";
    p.subs.forEach((sub, si) =>
      sub.nodes.forEach((n, ni) => {
        const [ax, ay] = applyAffine(m, n.x, n.y);
        const shown = showsHandles(d, si, ni) || (drawing?.sub === si && ni === sub.nodes.length - 1);
        if (shown) {
          for (const [hx, hy, has] of [
            [n.ix, n.iy, n.ix !== n.x || n.iy !== n.y],
            [n.ox, n.oy, n.ox !== n.x || n.oy !== n.y],
          ] as [number, number, boolean][]) {
            if (!has) continue;
            const [qx, qy] = applyAffine(m, hx, hy);
            html += `<line x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${qx.toFixed(1)}" y2="${qy.toFixed(1)}"/><circle cx="${qx.toFixed(1)}" cy="${qy.toFixed(1)}" r="3.5"/>`;
          }
        }
        const sel = pen.selected?.doc === d && pen.selected.sub === si && pen.selected.node === ni;
        anchors += `<rect class="${sel ? "is-selected" : ""}" x="${(ax - 3.5).toFixed(1)}" y="${(ay - 3.5).toFixed(1)}" width="7" height="7"/>`;
      }),
    );
    marks.innerHTML = html + anchors;
  }

  function drawHandles(d: Doc) {
    const el = handles.current;
    if (!el) return;
    const tool = app.tool;
    // Warping, the net has its own handles.
    const at = d.view && isMoveTool(tool) ? (app.transformMode === "warp" ? null : moveBox(d, tool === "move-pixels")) : d.view ? shapeBox(d) : null;
    const corners = at ? [boxPoint(d, at, 0, 0), boxPoint(d, at, 1, 0), boxPoint(d, at, 1, 1), boxPoint(d, at, 0, 1)] : [];
    // A line being edited: a handle at each end.
    const ls = shapeSession();
    const line = !at && d.view && ls && ls.doc === d && ls.spec.kind === "line" && (tool === "shape" || tool === "line") ? ls.spec : null;
    const ends: [number, number][] = line
      ? [
          [Math.round(d.view!.x) + line.x * d.view!.zoom, Math.round(d.view!.y) + line.y * d.view!.zoom],
          [Math.round(d.view!.x) + (line.x + line.w) * d.view!.zoom, Math.round(d.view!.y) + (line.y + line.h) * d.view!.zoom],
        ]
      : [];
    const key = corners.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ") + (d.floating ? "f" : "") + ends.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ");
    if (key === handlesKey.current) return;
    handlesKey.current = key;
    const k = 1 / viewport.dpr;
    el.classList.toggle("is-line", !!line);
    if (line) {
      el.classList.add("is-on");
      el.querySelectorAll("polygon").forEach((p) => p.setAttribute("points", ends.map(([x, y]) => `${(x * k).toFixed(1)},${(y * k).toFixed(1)}`).join(" ")));
      el.querySelectorAll("rect").forEach((r, i) => {
        const p = i === 0 ? ends[0] : i === 4 ? ends[1] : null;
        r.style.display = p ? "" : "none";
        if (p) {
          r.setAttribute("x", (p[0] * k - 4).toFixed(1));
          r.setAttribute("y", (p[1] * k - 4).toFixed(1));
        }
      });
      return;
    }
    el.querySelectorAll("rect").forEach((r) => (r.style.display = ""));
    if (!at) {
      el.classList.remove("is-on");
      return;
    }
    el.classList.add("is-on");
    el.classList.toggle("is-floating", !!d.floating);
    const pts = corners.map(([x, y]) => `${(x * k).toFixed(1)},${(y * k).toFixed(1)}`).join(" ");
    el.querySelectorAll("polygon").forEach((p) => p.setAttribute("points", pts));
    el.querySelectorAll("rect").forEach((r, i) => {
      const [, hx, hy] = HANDLES[i];
      const [x, y] = boxPoint(d, at, hx, hy);
      r.setAttribute("x", (x * k - 4).toFixed(1));
      r.setAttribute("y", (y * k - 4).toFixed(1));
    });
  }

  /** The gradient tool's line, while one is dragged. */
  function drawGradientLine(d: Doc) {
    const el = gradientLine.current;
    const g = drag.current;
    if (!el) return;
    if (g?.kind !== "gradient" || !d.view) {
      el.classList.remove("is-on");
      return;
    }
    const k = 1 / viewport.dpr;
    const v = d.view;
    const at = (x: number, y: number) => [((v.x + x * v.zoom) * k).toFixed(1), ((v.y + y * v.zoom) * k).toFixed(1)];
    const [x0, y0] = at(g.g.x0, g.g.y0);
    const [x1, y1] = at(...g.end);
    el.querySelectorAll("line").forEach((l) => {
      l.setAttribute("x1", x0);
      l.setAttribute("y1", y0);
      l.setAttribute("x2", x1);
      l.setAttribute("y2", y1);
    });
    const [c0, c1] = el.querySelectorAll("circle");
    c0.setAttribute("cx", x0);
    c0.setAttribute("cy", y0);
    c1.setAttribute("cx", x1);
    c1.setAttribute("cy", y1);
    el.classList.add("is-on");
  }

  function color(c: Rgba): [number, number, number, number] {
    return [c.r / 255, c.g / 255, c.b / 255, c.a];
  }

  /** Closes the polygon lasso into a selection (or drops it when it has too few corners). */
  function finishPolygon(apply: boolean) {
    const g = drag.current;
    const d = activeDoc();
    if (g?.kind !== "polygon") return;
    drag.current = null;
    if (d) {
      drawOutline(d);
      if (apply && g.points.length >= 3) selectLasso(d, g.points, g.mode);
    }
  }

  function onPointerDown(e: React.PointerEvent) {
    const d = activeDoc();
    if (!d?.view) return;
    const poly = drag.current;
    if (poly?.kind === "polygon") {
      if (e.button !== 0) return finishPolygon(e.button === 2);
      const [px, py] = toImage(d.view, ...local(e));
      const [fx, fy] = poly.points[0];
      // A double-click, or a click on the first corner, closes the shape.
      if (e.detail >= 2 || (poly.points.length > 2 && Math.hypot(px - fx, py - fy) * d.view.zoom < 8 * viewport.dpr)) return finishPolygon(true);
      poly.points.push([px, py]);
      drawOutline(d);
      return;
    }
    if (drag.current) return;
    host.current!.focus({ preventScroll: true });
    const tool = app.tool;
    const [sx, sy] = local(e);
    const [ix, iy] = toImage(d.view, sx, sy);
    const capture = () => {
      try {
        host.current!.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointer: no capture.
      }
    };

    if (e.button === 1 || tool === "pan") {
      e.preventDefault();
      capture();
      drag.current = { kind: "pan", x: e.clientX, y: e.clientY, vx: d.view.x, vy: d.view.y };
      host.current!.classList.add("is-grabbing");
      return;
    }
    if (e.button !== 0 && e.button !== 2) return;
    const secondary = e.button === 2;

    if (tool === "crop") {
      if (secondary) return;
      // A double-click inside the box crops.
      const s = cropSession(d);
      if (s && e.detail >= 2 && cropHit(s.box, ix, iy, 0).kind === "move" && !s.fresh) return commitCrop(d);
      const c = cropDown(d, ix, iy, (7 * viewport.dpr) / d.view.zoom, app.cropStraighten || e.ctrlKey);
      if (!c) return;
      capture();
      drag.current = { kind: "crop", c };
      return;
    }

    if (tool === "perspective-crop") {
      if (secondary) return;
      const s = perspectiveSession(d);
      const slack = (7 * viewport.dpr) / d.view.zoom;
      if (s && e.detail >= 2 && !s.fresh && perspectiveHit(s.quad, ix, iy, slack).kind === "move") return commitPerspective(d);
      const p = perspectiveDown(d, ix, iy, slack);
      if (!p) return;
      capture();
      drag.current = { kind: "perspective", p };
      return;
    }

    if (isMoveTool(tool) && app.transformMode === "warp") {
      if (secondary) return;
      if (tool === "move-pixels" && !canChange(d, d.active, "position")) return;
      const w = warpDown(d, ix, iy, (7 * viewport.dpr) / d.view.zoom);
      if (!w) return;
      capture();
      drag.current = { kind: "warp", w };
      changed();
      return;
    }

    if (isMoveTool(tool)) {
      const pixels = tool === "move-pixels";
      const at = moveBox(d, pixels);
      if (!at) {
        if (!pixels) toast({ kind: "info", title: t("Nothing is selected"), description: t("Select something to move its outline.") });
        return;
      }
      if (pixels && !canChange(d, d.active, "position")) return;
      if (pixels && d.active && !d.active.visible) {
        toast({ kind: "warning", title: t("The layer is hidden"), description: t("Show it to move its pixels.") });
        return;
      }
      const op = secondary ? ({ kind: "rotate" } as const) : xformOp(hitBox(d, at, sx, sy).op, e);
      // Ctrl+drag moves a copy, leaving the pixels where they were (Paint.NET).
      const f = floatFor(d, pixels, pixels && e.ctrlKey);
      if (!f) return;
      capture();
      drag.current = { kind: "xform", op, m0: f.xf, box: f.box, start: [ix, iy], float: f };
      return;
    }

    if (tool === "zoom") {
      zoomStep(d, secondary || e.altKey ? -1 : 1, [sx, sy]);
      return;
    }
    if (tool === "picker") {
      capture();
      drag.current = { kind: "pick", target: secondary ? "secondary" : "primary", composite: e.ctrlKey };
      pick(d, ix, iy);
      return;
    }
    if (tool === "magic-wand") {
      selectWand(d, ix, iy, modeFor(e), e.shiftKey || app.wand.global);
      return;
    }
    if (tool === "select-rect" || tool === "select-ellipse") {
      capture();
      drag.current = { kind: "marquee", shape: tool === "select-rect" ? "rect" : "ellipse", x0: ix, y0: iy, x1: ix, y1: iy, square: e.shiftKey, mode: modeFor(e) };
      drawOutline(d);
      return;
    }
    if (tool === "select-lasso" && app.select.lasso === "polygon" && e.button === 0) {
      drag.current = { kind: "polygon", points: [[ix, iy]], mode: modeFor(e), hover: null };
      drawOutline(d);
      return;
    }
    if (tool === "select-lasso") {
      capture();
      drag.current = { kind: "lasso", points: [[ix, iy]], mode: modeFor(e) };
      return;
    }
    if ((tool === "paint-bucket" || tool === "gradient") && !canChange(d, d.target, "pixels")) return;
    if (tool === "paint-bucket") {
      // Shift fills matching colours everywhere; Ctrl looks at the whole image (or the layer, when the option is on).
      bucketFill(d, ix, iy, maskInk(d.target, secondary ? app.secondary : app.primary), { global: e.shiftKey || app.bucket.global, sampleImage: e.ctrlKey !== app.bucket.sampleImage });
      return;
    }
    const rs = retouchSettings(tool);
    if (rs) {
      // Ctrl+click picks where the clone stamp and healing brush copy from.
      if ((tool === "clone" || tool === "heal") && e.ctrlKey) {
        setSource(d, ix, iy);
        moveSource(d, ix, iy);
        return;
      }
      if (!canChange(d, d.target, "pixels")) return;
      const r = tool === "smudge" ? SmudgeStroke.start(d, ix, iy, rs) : RetouchStroke.start(d, tool, ix, iy, rs);
      if (!r) return;
      // Red-eye works on a click.
      if (tool === "red-eye") return r.end();
      capture();
      drag.current = { kind: "retouch", r };
      moveSource(d, ix, iy);
      return;
    }
    if (tool === "patch") {
      capture();
      // Inside the selection: drag it to where the replacement comes from. Elsewhere: draw the area.
      if (insideSelection(d, ix, iy)) {
        if (!canChange(d, d.target, "pixels")) return;
        const p = PatchDrag.begin(d, ix, iy, app.clone.sampleAll);
        if (p) {
          drag.current = { kind: "patch", p };
          drawOutline(d);
        }
      } else drag.current = { kind: "lasso", points: [[ix, iy]], mode: modeFor(e) };
      return;
    }
    if (tool === "pen") {
      if (secondary) return;
      e.preventDefault();
      capture();
      drag.current = { kind: "pen", p: PenDrag.down(d, ix, iy, (6 * viewport.dpr) / d.view.zoom, penMods(e)) };
      return;
    }
    if (tool === "shape" || tool === "line") {
      if (secondary) return;
      const cur = shapeSession();
      if (cur && cur.doc === d) {
        // The line's ends, the shape's handles, or inside its box: edit it.
        const end = lineEndAt(d, sx, sy);
        if (end !== null) {
          capture();
          drag.current = { kind: "line-end", s: cur, end };
          return;
        }
        const at = shapeBox(d);
        const hit = at && hitBox(d, at, sx, sy);
        if ((at && hit && hit.op.kind !== "rotate") || (cur.spec.kind === "line" && hitsShape(cur.spec, ix, iy, (4 * viewport.dpr) / d.view.zoom))) {
          capture();
          drag.current = { kind: "shape-edit", s: cur, op: hit && hit.op.kind !== "rotate" ? hit.op : { kind: "move" }, box: normBox(cur.spec), start: [ix, iy] };
          return;
        }
      }
      settle(d);
      // On another shape: edit it (and move it, when dragged).
      const under = shapeLayerAt(d, ix, iy);
      if (under && !canChange(d, under, "pixels")) return;
      if (under) {
        const s = beginShape(ShapeSession.edit(d, under));
        if (s) {
          capture();
          drag.current = { kind: "shape-edit", s, op: { kind: "move" }, box: normBox(s.spec), start: [ix, iy] };
          drawHandles(d);
        }
        return;
      }
      const kind = tool === "line" ? "line" : shapeTool.kind;
      const s = beginShape(ShapeSession.create(d, kind, { x: ix, y: iy, w: 0, h: 0 }));
      if (s) {
        capture();
        drag.current = { kind: "shape-draw", s, x0: ix, y0: iy };
      }
      return;
    }
    if (tool === "text") {
      if (secondary) return;
      const cur = textSession();
      // Ctrl+drag moves the text being typed.
      if (cur && e.ctrlKey) {
        capture();
        drag.current = { kind: "text-move", s: cur, start: [ix, iy], x0: cur.spec.x, y0: cur.spec.y };
        return;
      }
      e.preventDefault();
      const hit = textLayerAt(d, ix, iy);
      if (cur && hit === cur.layer) return;
      if (hit && !canChange(d, hit, "pixels")) return;
      // A click on text edits it; anywhere else starts new text with its first baseline at the click.
      settle(d);
      const style = { ...textTool.style, text: "Hg", x: 0, y: 0, color: [0, 0, 0, 1] as [number, number, number, number] };
      beginText(hit ? TextSession.edit(d, hit) : TextSession.create(d, ix, iy - layoutText(style).baseline));
      return;
    }
    if (tool === "gradient") {
      const g = GradientDrag.start(d, ix, iy, secondary);
      if (!g) return;
      capture();
      drag.current = { kind: "gradient", g, end: [ix, iy] };
      drawGradientLine(d);
      return;
    }
    const s = paintSettings(tool);
    const layer = d.target;
    if (!s || !layer) return;
    if (!app.quickMask && !canChange(d, layer, "pixels")) return;
    if (!layer.visible && !app.quickMask) {
      toast({ kind: "warning", title: t("The layer is hidden"), description: t("Show it to paint on it.") });
      return;
    }
    capture();
    const erase = tool === "eraser";
    // On a mask, colours paint as their grey.
    const c = maskInk(layer, secondary ? app.secondary : app.primary);
    // Quick mask: painting selects, erasing (or the right button) deselects.
    const mask = app.quickMask;
    const mode = erase || (mask && secondary) ? 2 : 1;
    const session = new StrokeSession(d, layer.id, mode, color(c), s.opacity, {
      size: s.size,
      hardness: s.hardness,
      flow: s.flow,
      spacing: s.spacing,
      smoothing: s.smoothing,
      pressureSize: s.pressureSize,
      pressureFlow: s.pressureFlow,
      aliased: tool === "pencil",
    }, mask, undefined, tool === "pencil" ? undefined : s.shape);
    const label = mask ? t("Quick mask") : tool === "eraser" ? t("Eraser") : tool === "pencil" ? t("Pencil") : t("Paintbrush");
    const icon = mask ? "square-dashed" : tool === "eraser" ? "eraser" : tool === "pencil" ? "pencil" : "brush";
    drag.current = { kind: "paint", session, label, icon };
    session.add(ix, iy, pressureOf(e.nativeEvent), tiltOf(e.nativeEvent));
  }

  const pressureOf = penPressure;
  const tiltOf = penTilt;

  function pick(d: Doc, ix: number, iy: number) {
    const g = drag.current;
    if (g?.kind !== "pick") return;
    const px = readPixel(d, ix, iy, g.composite || d.active?.children ? null : d.active ?? null);
    if (!px) return;
    app[g.target] = { r: px[0], g: px[1], b: px[2], a: Math.round((px[3] / 255) * 100) / 100 };
    bump();
  }

  function onPointerMove(e: React.PointerEvent) {
    moveCursor(e);
    const g = drag.current;
    const d = activeDoc();
    if (!d?.view) return;
    if (!g && isMoveTool(app.tool)) {
      if (app.transformMode === "warp") host.current!.dataset.xf = warpHit(d, ...toImage(d.view, ...local(e)), (7 * viewport.dpr) / d.view.zoom) ? "move" : "";
      else {
        const at = moveBox(d, app.tool === "move-pixels");
        host.current!.dataset.xf = at ? hitBox(d, at, ...local(e)).cursor : "";
      }
    }
    if (g?.kind === "warp") {
      warpMove(g.w, ...toImage(d.view, ...local(e)));
      return;
    }
    if (!g && app.tool === "crop") {
      const s = cropSession(d);
      const [ix, iy] = toImage(d.view, ...local(e));
      host.current!.dataset.xf = s && !(app.cropStraighten || e.ctrlKey) ? cropCursor(cropHit(s.box, ix, iy, (7 * viewport.dpr) / d.view.zoom), s.box.angle) : "";
    }
    if (!g && app.tool === "perspective-crop") {
      const s = perspectiveSession(d);
      const op = s ? perspectiveHit(s.quad, ...toImage(d.view, ...local(e)), (7 * viewport.dpr) / d.view.zoom).kind : "none";
      host.current!.dataset.xf = op === "none" ? "" : "move";
    }
    if (g?.kind === "perspective") {
      perspectiveMove(d, g.p, ...toImage(d.view, ...local(e)));
      return;
    }
    if (g?.kind === "crop") {
      cropMove(d, g.c, ...toImage(d.view, ...local(e)), { shift: e.shiftKey, alt: e.altKey });
      return;
    }
    if (!g && (app.tool === "shape" || app.tool === "line")) {
      const [sx, sy] = local(e);
      const at = shapeBox(d);
      const c = at ? hitBox(d, at, sx, sy).cursor : "";
      const s = shapeSession();
      const onLine = s?.spec.kind === "line" && (lineEndAt(d, sx, sy) !== null || hitsShape(s.spec, ...toImage(d.view, sx, sy), (4 * viewport.dpr) / d.view.zoom));
      host.current!.dataset.xf = onLine ? "move" : c === "rotate" ? "" : c;
    }
    if (!g && app.tool === "pen") {
      const [ix, iy] = toImage(d.view, ...local(e));
      pen.hover = [ix, iy];
      pen.rev++;
      host.current!.dataset.pen = penCursor(d, ix, iy, e);
      invalidate();
    }
    if (g?.kind === "pen") {
      g.p.move(...toImage(d.view, ...local(e)), penMods(e));
      return;
    }
    if (!g) return;
    if (g.kind === "xform") {
      const now = toImage(d.view, ...local(e));
      const x = dragXf(g.op, g.box, g.m0, g.start, now, { shift: e.shiftKey, alt: e.altKey });
      // A drag that would cross or dent the box stops where it last made sense.
      if (x) g.float.setTransform(x);
      return;
    }
    if (g.kind === "pan") {
      const k = viewport.dpr;
      setView(d, { zoom: d.view.zoom, x: g.vx + (e.clientX - g.x) * k, y: g.vy + (e.clientY - g.y) * k });
      return;
    }
    if (g.kind === "patch") {
      g.p.moveTo(...toImage(d.view, ...local(e)));
      drawOutline(d);
      return;
    }
    if (g.kind === "text-move") {
      const [ix, iy] = toImage(d.view, ...local(e));
      g.s.update({ x: Math.round(g.x0 + ix - g.start[0]), y: Math.round(g.y0 + iy - g.start[1]) });
      return;
    }
    if (g.kind === "shape-draw") {
      const [ix, iy] = toImage(d.view, ...local(e));
      const b = dragBox(g.s.spec.kind, g.x0, g.y0, ix, iy, e.shiftKey, e.altKey);
      g.s.drag({ x: b.x, y: b.y, w: b.w, h: b.h });
      return;
    }
    if (g.kind === "shape-edit") {
      const now = toImage(d.view, ...local(e));
      const box = { ...g.box, w: Math.max(g.box.w, 1), h: Math.max(g.box.h, 1) };
      const m = dragTransform(g.op, box, IDENTITY, g.start, now, { shift: e.shiftKey, alt: e.altKey });
      const [x0, y0] = applyAffine(m, box.x, box.y);
      const [x1, y1] = applyAffine(m, box.x + box.w, box.y + box.h);
      const nb = normBox({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
      // A line keeps its length across or down when it was flat that way.
      if (g.box.w < 1) nb.w = g.box.w;
      if (g.box.h < 1) nb.h = g.box.h;
      g.s.drag(withBox(g.s.spec, nb));
      return;
    }
    if (g.kind === "line-end") {
      const [ix, iy] = toImage(d.view, ...local(e));
      const sp = g.s.spec;
      // The other end stays; Shift keeps the line to steps of 45°.
      const [ox, oy] = g.end === 1 ? [sp.x, sp.y] : [sp.x + sp.w, sp.y + sp.h];
      const b = dragBox("line", ox, oy, ix, iy, e.shiftKey, false);
      g.s.drag(g.end === 1 ? b : { x: b.x + b.w, y: b.y + b.h, w: -b.w, h: -b.h });
      return;
    }
    if (g.kind === "gradient") {
      const [ix, iy] = toImage(d.view, ...local(e));
      g.end = g.g.moveTo(ix, iy, e.shiftKey, (3 * viewport.dpr) / d.view.zoom);
      drawGradientLine(d);
      return;
    }
    if (g.kind === "polygon") {
      g.hover = toImage(d.view, ...local(e));
      drawOutline(d);
      return;
    }
    if (g.kind === "marquee") {
      [g.x1, g.y1] = toImage(d.view, ...local(e));
      g.square = e.shiftKey;
      drawOutline(d);
      return;
    }
    const events = typeof e.nativeEvent.getCoalescedEvents === "function" ? e.nativeEvent.getCoalescedEvents() : [e.nativeEvent];
    for (const ev of events.length ? events : [e.nativeEvent]) {
      const [ix, iy] = toImage(d.view, ...local(ev));
      if (g.kind === "paint") g.session.add(ix, iy, pressureOf(ev), tiltOf(ev));
      else if (g.kind === "retouch") g.r.add(ix, iy, pressureOf(ev));
      else if (g.kind === "lasso") {
        const last = g.points[g.points.length - 1];
        // A new point only once the pointer has moved a screen pixel.
        if (Math.hypot(ix - last[0], iy - last[1]) * d.view.zoom >= viewport.dpr) g.points.push([ix, iy]);
      } else pick(d, ix, iy);
    }
  }

  function onPointerUp() {
    const g = drag.current;
    if (g?.kind === "polygon") return;
    drag.current = null;
    host.current?.classList.remove("is-grabbing");
    const d = activeDoc();
    if (!g || !d) return;
    if (g.kind === "xform") {
      changed();
    } else if (g.kind === "warp") {
      changed();
    } else if (g.kind === "perspective") {
      perspectiveUp(d);
    } else if (g.kind === "crop") {
      cropUp(d, g.c);
    } else if (g.kind === "gradient") {
      g.g.end();
      drawGradientLine(d);
    } else if (g.kind === "retouch") {
      g.r.end();
    } else if (g.kind === "patch") {
      g.p.end();
      drawOutline(d);
    } else if (g.kind === "shape-draw" || g.kind === "shape-edit" || g.kind === "line-end") {
      g.s.finish();
    } else if (g.kind === "pen") {
      g.p.up();
    } else if (g.kind === "text-move") {
      // Back to typing.
      (host.current?.querySelector(".text-editor") as HTMLElement | null)?.focus({ preventScroll: true });
    } else if (g.kind === "paint") {
      g.session.end(g.label, g.icon);
      d.touch();
      afterEdit();
      changed();
    } else if (g.kind === "pick") {
      rememberColor(app[g.target]);
      bump();
    } else if (g.kind === "marquee") {
      drawOutline(d);
      const r = marqueeRect(g);
      // A click without a drag clears the selection (when replacing), like everywhere else.
      if (r.w * (d.view?.zoom ?? 1) < 2 || r.h * (d.view?.zoom ?? 1) < 2) {
        if (g.mode === "replace" && d.selection) selectCommands.none();
        return;
      }
      if (g.shape === "rect") selectRect(d, r, g.mode);
      else selectEllipse(d, r, g.mode);
    } else if (g.kind === "lasso") {
      drawOutline(d);
      if (g.points.length >= 3) selectLasso(d, g.points, g.mode);
      else if (g.mode === "replace" && d.selection) selectCommands.none();
    }
  }

  // While a polygon lasso is open, Enter closes it, Esc drops it and Backspace takes back the last corner.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const g = drag.current;
      const d = activeDoc();
      const typing = e.target instanceof HTMLElement && (e.target.closest("input, textarea, select, [contenteditable]") || document.querySelector(".modal"));
      if (d && !typing && !g && !e.altKey) {
        // The move tools: arrows nudge (Ctrl: 10 px); Enter puts it down, Esc puts it back.
        const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (arrow && isMoveTool(app.tool)) {
          const step = e.ctrlKey ? 10 : 1;
          nudge(d, arrow[0] * step, arrow[1] * step);
        } else if (d.floating && (e.key === "Enter" || e.key === "Escape")) settle(d, e.key === "Escape");
        // Text being typed (with the caret elsewhere) or a shape: Enter or Esc puts it down.
        else if (liveSession() && (e.key === "Enter" || e.key === "Escape")) settle(d);
        else return;
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if ((g?.kind === "gradient" || g?.kind === "retouch" || g?.kind === "patch") && e.key === "Escape") {
        drag.current = null;
        if (g.kind === "gradient") g.g.end(true);
        else if (g.kind === "retouch") g.r.end(true);
        else g.p.end(true);
        if (d) {
          drawGradientLine(d);
          drawOutline(d);
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      if (g?.kind !== "polygon") return;
      if (e.key === "Enter") finishPolygon(true);
      else if (e.key === "Escape") finishPolygon(false);
      else if (e.key === "Backspace") {
        if (g.points.length > 1) g.points.pop();
        else return finishPolygon(false);
        const d = activeDoc();
        if (d) drawOutline(d);
      } else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // A tool change or another document drops an open polygon, or a gradient being drawn.
  useEffect(() => {
    const g = drag.current;
    if (g?.kind === "polygon") finishPolygon(false);
    if (g?.kind === "gradient") {
      drag.current = null;
      g.g.end(true);
      drawGradientLine(doc);
    }
    if (g?.kind === "retouch" || g?.kind === "patch") {
      drag.current = null;
      if (g.kind === "retouch") g.r.end(true);
      else g.p.end(true);
      drawOutline(doc);
    }
    if (source.current && app.tool !== "clone" && app.tool !== "heal") source.current.style.display = "none";
  }, [app.tool, doc]);

  // Another tool puts down what the move tools were moving; so does leaving the document.
  useEffect(() => {
    const f = doc.floating;
    if (f instanceof Floating && (!isMoveTool(app.tool) || f.pixels !== (app.tool === "move-pixels"))) settle(doc);
    // So does leaving the shape tools while a shape is being edited.
    const s = shapeSession();
    if (s && (s.doc !== doc || (app.tool !== "shape" && app.tool !== "line"))) settle(s.doc);
    if (host.current && !isMoveTool(app.tool)) host.current.dataset.xf = "";
    // Leaving the pen (or the document) ends the path being drawn.
    if (app.tool !== "pen" || pen.drawing?.doc !== doc) stopDrawing();
    if (host.current && app.tool !== "pen") host.current.dataset.pen = "";
    drawHandles(doc);
  }, [app.tool, doc]);

  // Wheel: scroll, Shift+wheel sideways, Ctrl+wheel (and touchpad pinch) zooms about the pointer.
  useEffect(() => {
    const el = host.current!;
    const onWheel = (e: WheelEvent) => {
      const d = activeDoc();
      if (!d?.view) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
      const v = targetView(d) ?? d.view;
      if (e.ctrlKey || e.metaKey) {
        const [sx, sy] = local(e);
        const factor = Math.exp(-e.deltaY * unit * 0.0022);
        setView(d, zoomAbout(d.view, v.zoom * factor, sx, sy));
      } else {
        const dx = (e.shiftKey ? e.deltaY : e.deltaX) * unit * viewport.dpr;
        const dy = (e.shiftKey ? 0 : e.deltaY) * unit * viewport.dpr;
        setView(d, { zoom: d.view.zoom, x: d.view.x - dx, y: d.view.y - dy });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const tool = app.tool;
  // Switching to a tool without a brush (Space for pan, say) hides the brush outline at once.
  useEffect(() => {
    if (!paintSettings(tool) && cursor.current) cursor.current.style.display = "none";
  }, [tool]);
  if (glError) {
    return (
      <div className="viewport viewport-error">
        <p>{glError}</p>
      </div>
    );
  }
  return (
    <div
      ref={host}
      className={`viewport tool-${tool}`}
      tabIndex={-1}
      role="application"
      aria-label={t("Canvas: {0}", doc.name)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => {
        if (cursor.current) cursor.current.style.display = "none";
        pointer.set(0, 0, false);
        if (pen.hover) {
          pen.hover = null;
          pen.rev++;
          invalidate();
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div ref={shadow} className="art-shadow" aria-hidden="true" />
      <div ref={cursor} className="brush-cursor" aria-hidden="true" />
      <div ref={source} className="clone-source" aria-hidden="true" />
      <svg ref={outline} className="select-outline" aria-hidden="true">
        <path className="select-outline-under" />
        <path className="select-outline-dash" />
      </svg>
      <svg ref={gradientLine} className="gradient-line" aria-hidden="true">
        <line className="gradient-line-under" />
        <line className="gradient-line-over" />
        <circle r="4" />
        <circle r="4" />
      </svg>
      <TextEditor />
      <CropOverlay doc={doc} />
      <PerspectiveOverlay doc={doc} />
      <WarpOverlay doc={doc} />
      <svg ref={pathSvg} className="path-overlay" aria-hidden="true">
        <path className="path-under" />
        <path className="path-line" />
        <path className="path-rubber" />
        <g className="path-marks" />
      </svg>
      <svg ref={handles} className="xform-box" aria-hidden="true">
        <polygon className="xform-under" />
        <polygon className="xform-line" />
        {HANDLES.map(([h]) => (
          <rect key={h} width="8" height="8" rx="1.5" />
        ))}
      </svg>
    </div>
  );
}
