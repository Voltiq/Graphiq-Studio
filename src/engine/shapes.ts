/*
 * Shape layers: a rectangle, rounded rectangle, ellipse, polygon, star, arrow or line, kept as a
 * description (its box, fill and stroke) and drawn into the layer's tiles. Like text, a shape layer
 * stays editable until something changes its pixels some other way.
 */

import type { Doc } from "./document";
import { tilesFromScaledSource, tilesFromSource } from "./renderer";
import type { Tile } from "./tile";

export type ShapeKind = "rect" | "rounded" | "ellipse" | "polygon" | "star" | "arrow" | "line";
export type LineCap = "none" | "round" | "square" | "arrow";

export const SHAPE_KINDS: ShapeKind[] = ["rect", "rounded", "ellipse", "polygon", "star", "arrow"];

export interface ShapeSpec {
  kind: ShapeKind;
  /** The box, in image pixels. A line goes from (x, y) to (x + w, y + h), so w and h may be negative. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Straight RGBA, 0–255 and opacity 0–1; null for none. A line has only a stroke. */
  fill: [number, number, number, number] | null;
  stroke: [number, number, number, number] | null;
  /** Stroke width in image pixels (a line's thickness). */
  width: number;
  /** Rounded rectangle: the corners' radius. */
  radius: number;
  /** Polygon and star: how many corners (points). */
  sides: number;
  /** Star: the inner corners' distance from the middle, as a share of the outer. */
  inner: number;
  /** Line: its ends. */
  startCap: LineCap;
  endCap: LineCap;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The box with a positive width and height. */
export function normBox(s: Pick<ShapeSpec, "x" | "y" | "w" | "h">): Box {
  return { x: Math.min(s.x, s.x + s.w), y: Math.min(s.y, s.y + s.h), w: Math.abs(s.w), h: Math.abs(s.h) };
}

/** A new box for the shape, keeping which way a line runs. */
export function withBox(s: ShapeSpec, b: Box): Pick<ShapeSpec, "x" | "y" | "w" | "h"> {
  if (s.kind !== "line") return { x: b.x, y: b.y, w: b.w, h: b.h };
  return { x: s.w < 0 ? b.x + b.w : b.x, y: s.h < 0 ? b.y + b.h : b.y, w: s.w < 0 ? -b.w : b.w, h: s.h < 0 ? -b.h : b.h };
}

/** The corners of a polygon or star inside the box, from the top, clockwise. */
export function corners(s: ShapeSpec): [number, number][] {
  const b = normBox(s);
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const n = Math.max(3, Math.round(s.sides));
  const star = s.kind === "star";
  const count = star ? n * 2 : n;
  const pts: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / count;
    const k = star && i % 2 ? Math.max(0.05, Math.min(1, s.inner)) : 1;
    pts.push([cx + Math.cos(a) * (b.w / 2) * k, cy + Math.sin(a) * (b.h / 2) * k]);
  }
  return pts;
}

/** The outline of a closed shape. */
export function shapePath(s: ShapeSpec): Path2D {
  const p = new Path2D();
  const b = normBox(s);
  switch (s.kind) {
    case "rect":
      p.rect(b.x, b.y, b.w, b.h);
      break;
    case "rounded":
      p.roundRect(b.x, b.y, b.w, b.h, Math.max(0, Math.min(s.radius, b.w / 2, b.h / 2)));
      break;
    case "ellipse":
      p.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
      break;
    case "polygon":
    case "star": {
      const pts = corners(s);
      pts.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y)));
      p.closePath();
      break;
    }
    case "arrow": {
      // Pointing right: a shaft half the box's height, a head as long as the box is high (at most half its length).
      const head = Math.min(b.h, b.w / 2);
      const shaft = b.h * 0.25;
      const cy = b.y + b.h / 2;
      const x1 = b.x + b.w - head;
      p.moveTo(b.x, cy - shaft);
      p.lineTo(x1, cy - shaft);
      p.lineTo(x1, b.y);
      p.lineTo(b.x + b.w, cy);
      p.lineTo(x1, b.y + b.h);
      p.lineTo(x1, cy + shaft);
      p.lineTo(b.x, cy + shaft);
      p.closePath();
      break;
    }
    case "line":
      break;
  }
  return p;
}

/** An arrowhead's size for a line of this width. */
const headLength = (width: number) => Math.max(6, width * 4);

/** Draws a line with its ends. */
function drawLine(ctx: OffscreenCanvasRenderingContext2D, s: ShapeSpec) {
  if (!s.stroke) return;
  const len = Math.hypot(s.w, s.h);
  if (len < 0.5) return;
  const ux = s.w / len;
  const uy = s.h / len;
  const head = Math.min(headLength(s.width), len / 2);
  let x0 = s.x;
  let y0 = s.y;
  let x1 = s.x + s.w;
  let y1 = s.y + s.h;
  // The line stops where an arrowhead starts.
  if (s.startCap === "arrow") (x0 += ux * head * 0.8), (y0 += uy * head * 0.8);
  if (s.endCap === "arrow") (x1 -= ux * head * 0.8), (y1 -= uy * head * 0.8);
  const [r, g, b, a] = s.stroke;
  ctx.strokeStyle = ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a})`;
  ctx.lineWidth = s.width;
  // A cap for both ends: canvas has one per line, so a different start is drawn as its own dot.
  const cap = (c: LineCap): CanvasLineCap => (c === "round" ? "round" : c === "square" ? "square" : "butt");
  ctx.lineCap = cap(s.endCap);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  if (cap(s.startCap) !== cap(s.endCap) && s.startCap !== "arrow") {
    // Redraw the first half with the start's cap.
    ctx.lineCap = cap(s.startCap);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo((x0 + x1) / 2, (y0 + y1) / 2);
    ctx.stroke();
  }
  const arrow = (tx: number, ty: number, dx: number, dy: number) => {
    const w = Math.max(s.width * 1.6, head * 0.55);
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(tx - dx * head - dy * w, ty - dy * head + dx * w);
    ctx.lineTo(tx - dx * head + dy * w, ty - dy * head - dx * w);
    ctx.closePath();
    ctx.fill();
  };
  if (s.endCap === "arrow") arrow(s.x + s.w, s.y + s.h, ux, uy);
  if (s.startCap === "arrow") arrow(s.x, s.y, -ux, -uy);
}

/** How far the drawing reaches past the box (half the stroke, arrowheads, mitred corners). */
function reach(s: ShapeSpec): number {
  if (s.kind === "line") return Math.max(s.width, headLength(s.width)) + 2;
  if (!s.stroke) return 2;
  // Sharp corners (stars, arrows) can reach well past half the stroke.
  const miter = s.kind === "star" || s.kind === "arrow" || s.kind === "polygon" ? 4 : 1;
  return (s.width / 2) * miter + 2;
}

/**
 * The shape drawn into tiles of its own (null where it has nothing). A `scale` under 1 draws a quick
 * draft at that resolution (while it's dragged), stretched to size on the GPU.
 */
export function renderShape(doc: Doc, s: ShapeSpec, scale = 1): (Tile | null)[] {
  const b = normBox(s);
  const pad = Math.ceil(reach(s));
  const ox = Math.floor(b.x) - pad;
  const oy = Math.floor(b.y) - pad;
  const cx0 = Math.max(ox, 0);
  const cy0 = Math.max(oy, 0);
  const cw = Math.min(Math.ceil(b.x + b.w) + pad + 1, doc.width) - cx0;
  const ch = Math.min(Math.ceil(b.y + b.h) + pad + 1, doc.height) - cy0;
  if (cw <= 0 || ch <= 0 || isEmptyShape(s)) return new Array(doc.tileCount).fill(null);
  const k = Math.min(1, scale);
  const dw = Math.max(1, Math.ceil(cw * k));
  const dh = Math.max(1, Math.ceil(ch * k));
  const ctx = new OffscreenCanvas(dw, dh).getContext("2d")!;
  ctx.scale(dw / cw, dh / ch);
  ctx.translate(-cx0, -cy0);
  if (s.kind === "line") drawLine(ctx, s);
  else {
    const path = shapePath(s);
    if (s.fill) {
      const [r, g, bl, a] = s.fill;
      ctx.fillStyle = `rgba(${r}, ${g}, ${bl}, ${a})`;
      ctx.fill(path);
    }
    if (s.stroke && s.width > 0) {
      const [r, g, bl, a] = s.stroke;
      ctx.strokeStyle = `rgba(${r}, ${g}, ${bl}, ${a})`;
      ctx.lineWidth = s.width;
      ctx.lineJoin = s.kind === "rounded" || s.kind === "ellipse" ? "round" : "miter";
      ctx.miterLimit = 4;
      ctx.stroke(path);
    }
  }
  return k < 1 ? tilesFromScaledSource(doc, ctx.canvas, dw, dh, cx0, cy0, cw, ch) : tilesFromSource(doc, ctx.canvas, cw, ch, cx0, cy0);
}

/** A shape with nothing to draw: no size, or neither fill nor stroke. */
export function isEmptyShape(s: ShapeSpec): boolean {
  if (s.kind === "line") return !s.stroke || Math.hypot(s.w, s.h) < 1 || s.width <= 0;
  return Math.abs(s.w) < 1 || Math.abs(s.h) < 1 || (!s.fill && !(s.stroke && s.width > 0));
}

/** Whether an image point is on the shape's box (or near its line). */
export function hitsShape(s: ShapeSpec, x: number, y: number, slack = 0): boolean {
  if (s.kind === "line") {
    const len2 = s.w * s.w + s.h * s.h;
    const t = len2 ? Math.max(0, Math.min(1, ((x - s.x) * s.w + (y - s.y) * s.h) / len2)) : 0;
    return Math.hypot(x - (s.x + t * s.w), y - (s.y + t * s.h)) <= s.width / 2 + slack;
  }
  const b = normBox(s);
  const r = (s.stroke ? s.width / 2 : 0) + slack;
  return x >= b.x - r && x <= b.x + b.w + r && y >= b.y - r && y <= b.y + b.h + r;
}

/**
 * The box a drag from (x0, y0) to (x1, y1) draws. Shift makes it square (a line: steps of 45°), Alt
 * draws it from the middle out.
 */
export function dragBox(kind: ShapeKind, x0: number, y0: number, x1: number, y1: number, shift: boolean, alt: boolean): Box {
  let dx = x1 - x0;
  let dy = y1 - y0;
  if (shift) {
    if (kind === "line") {
      const len = Math.hypot(dx, dy);
      const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      dx = Math.cos(a) * len;
      dy = Math.sin(a) * len;
    } else {
      const m = Math.max(Math.abs(dx), Math.abs(dy));
      dx = Math.sign(dx || 1) * m;
      dy = Math.sign(dy || 1) * m;
    }
  }
  if (kind === "line") return alt ? { x: x0 - dx, y: y0 - dy, w: dx * 2, h: dy * 2 } : { x: x0, y: y0, w: dx, h: dy };
  if (alt) return { x: x0 - Math.abs(dx), y: y0 - Math.abs(dy), w: Math.abs(dx) * 2, h: Math.abs(dy) * 2 };
  return normBox({ x: x0, y: y0, w: dx, h: dy });
}
