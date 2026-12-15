/*
 * The move tools' handles and what dragging them does. Move selected pixels
 * (M) lifts the selection's pixels off the layer; Move selection (M again)
 * moves only the outline. Drag inside the box to move, a handle to scale
 * (Shift keeps the ratio, Alt scales about the centre), outside the box or
 * with the right button to rotate (Shift: 15° steps). Arrows nudge a pixel,
 * Ctrl+arrows ten. Enter puts it down, Esc puts it back.
 */

import { compose, Floating, IDENTITY, type Affine } from "../engine/floating";
import type { Doc } from "../engine/document";
import { tightBounds, type Rect } from "../engine/selection";
import { app } from "./app";
import { changed } from "./editor";

const translate = (x: number, y: number): Affine => [1, 0, 0, 1, x, y];

export { dragTransform, HANDLES, insideQuad, type Handle, type XformOp } from "../engine/xform";

// ----- The box -----

/**
 * What the move tool would move and where it is now: the floating pixels, or
 * else the selection's tight box (or the whole canvas for pixels with nothing
 * selected). Null when there is nothing to move.
 */
export function moveBox(doc: Doc, pixels: boolean): { box: Rect; m: Affine } | null {
  const f = doc.floating;
  if (f instanceof Floating) return { box: f.box, m: f.m };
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
  doc.floating = lifted;
  doc.touch();
  changed();
  return lifted;
}

/** Arrow keys: moves by whole pixels. */
export function nudge(doc: Doc, dx: number, dy: number) {
  const f = floatFor(doc, app.tool === "move-pixels");
  if (!f) return;
  f.setTransform(compose(translate(dx, dy), f.m));
  changed();
}
