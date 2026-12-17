/*
 * The move tools' handles and what dragging them does. Move selected pixels
 * (M) lifts the selection's pixels off the layer; Move selection (M again)
 * moves only the outline. Drag inside the box to move, a handle to scale
 * (Shift keeps the ratio, Alt scales about the centre), outside the box or
 * with the right button to rotate (Shift: 15° steps). Arrows nudge a pixel,
 * Ctrl+arrows ten. Enter puts it down, Esc puts it back.
 */

import { Floating, IDENTITY, type Affine } from "../engine/floating";
import { composeXf, type Xf } from "../engine/xform";
import type { Doc } from "../engine/document";
import { tightBounds, type Rect } from "../engine/selection";
import { app } from "./app";
import { changed } from "./editor";

const translate = (x: number, y: number): Affine => [1, 0, 0, 1, x, y];

export { dragTransform, dragXf, HANDLES, insideQuad, type Handle, type XformOp } from "../engine/xform";

// ----- The box -----

/**
 * What the move tool would move and where it is now: the floating pixels, or
 * else the selection's tight box (or the whole canvas for pixels with nothing
 * selected). Null when there is nothing to move.
 */
export function moveBox(doc: Doc, pixels: boolean): { box: Rect; m: Xf } | null {
  const f = doc.floating;
  if (f instanceof Floating) return { box: f.box, m: f.xf };
  if (!doc.selection) return pixels ? { box: { x: 0, y: 0, w: doc.width, h: doc.height }, m: IDENTITY } : null;
  const box = tightBounds(doc, doc.selection);
  return box ? { box, m: IDENTITY } : null;
}

/** The floating pixels (or selection), lifted now if they aren't yet. `copy` leaves the original in place. */
export function floatFor(doc: Doc, pixels: boolean, copy = false): Floating | null {
  const f = doc.floating;
  if (f instanceof Floating && f.pixels === pixels) return f;
  const box = moveBox(doc, pixels)?.box;
  const lifted = Floating.lift(doc, pixels, { copy, box });
  if (!lifted) return null;
  lifted.resample = app.transformResample;
  doc.floating = lifted;
  doc.touch();
  changed();
  return lifted;
}

/** Arrow keys: moves by whole pixels. */
export function nudge(doc: Doc, dx: number, dy: number) {
  const f = floatFor(doc, app.tool === "move-pixels");
  if (!f) return;
  f.setTransform(composeXf(translate(dx, dy), f.xf));
  changed();
}

// ----- Numeric entry -----

/** The transform as numbers: where the box's centre goes, its width and height (%), its turn and skew (degrees). */
export interface XfNumbers {
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
  skew: number;
}

const deg = 180 / Math.PI;

/** An affine transform taken apart: turn · skew (across) · scale, about the box's centre. */
export function xfNumbers(box: Rect, m: Affine): XfNumbers {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const [a, b, c, d, e, f] = m;
  const sx = Math.hypot(a, b);
  const th = Math.atan2(b, a);
  const cos = Math.cos(th);
  const sin = Math.sin(th);
  const sy = -sin * c + cos * d;
  const k = Math.atan((cos * c + sin * d) / (sy || 1e-12));
  return { x: a * cx + c * cy + e, y: b * cx + d * cy + f, w: sx * 100, h: sy * 100, angle: th * deg, skew: k * deg };
}

/** The numbers put back together into a transform. */
export function fromNumbers(box: Rect, n: XfNumbers): Affine {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const sx = n.w / 100 || 0.0001;
  const sy = n.h / 100 || 0.0001;
  const th = n.angle / deg;
  const tk = Math.tan(Math.max(-85, Math.min(85, n.skew)) / deg);
  const cos = Math.cos(th);
  const sin = Math.sin(th);
  const a = cos * sx;
  const b = sin * sx;
  const c = sy * (cos * tk - sin);
  const d = sy * (sin * tk + cos);
  return [a, b, c, d, n.x - (a * cx + c * cy), n.y - (b * cx + d * cy)];
}

/** Free transform (Ctrl+T): the move tool, with what's selected (or the layer) lifted and its handles out. */
export function freeTransform(doc: Doc | null) {
  if (!doc) return;
  app.tool = "move-pixels";
  // Warp has its own net, put on as the pixels are lifted.
  if (app.transformMode === "warp") app.transformMode = "scale";
  floatFor(doc, true);
  changed();
}
