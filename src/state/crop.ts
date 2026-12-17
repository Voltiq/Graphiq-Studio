/*
 * The crop tool. A box over the image, which can be turned: drag inside to
 * move it, a handle to size it (to the ratio picked in the option bar; Shift
 * keeps the box's own), outside to turn it (Shift: 15° steps). With
 * Straighten on, or Ctrl held, drag along something that should be level (or
 * upright) and the box turns to match. Turning a box that lies inside the
 * image shrinks it as needed to stay inside, so no empty corners come in.
 * Enter (or a double-click in the box) crops; Esc puts the box back.
 *
 * The box is in image pixels: its centre, size and angle (degrees,
 * clockwise).
 */

import { useSyncExternalStore } from "react";
import { mapPixels, reshape, type Doc } from "../engine/document";
import { T } from "../engine/context";
import { transformTiles } from "../engine/renderer";
import { affineTiles, type Resample } from "../engine/resample";
import { tightBounds } from "../engine/selection";
import { compose, type Affine } from "../engine/xform";
import { t } from "../lib/i18n";
import { activeDoc, app, bump } from "./app";
import { afterEdit, changed, settle } from "./editor";
import { fit } from "./viewport";

export interface CropBox {
  cx: number;
  cy: number;
  w: number;
  h: number;
  angle: number;
}

interface Session {
  docId: number;
  /** The image's size when the box was made: a new size (an undo, Image size) starts again. */
  size: [number, number];
  box: CropBox;
  /** Still the box it started as: dragging inside draws a new one. */
  fresh: boolean;
  /** The straighten line being drawn, in image pixels. */
  line: [number, number, number, number] | null;
}

let session: Session | null = null;
let rev = 0;
const listeners = new Set<() => void>();

function notify() {
  rev++;
  listeners.forEach((l) => l());
}

/** Re-renders the caller when the crop box changes. */
export function useCrop(): Session | null {
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => rev,
  );
  return session;
}

const rad = (deg: number) => (deg * Math.PI) / 180;

/** The point (u, v) of the box (0–1 each way, before turning) in image pixels. */
export function boxPoint(b: CropBox, u: number, v: number): [number, number] {
  const a = rad(b.angle);
  const x = (u - 0.5) * b.w;
  const y = (v - 0.5) * b.h;
  return [b.cx + x * Math.cos(a) - y * Math.sin(a), b.cy + x * Math.sin(a) + y * Math.cos(a)];
}

/** An image point in the box's own frame: offsets from its centre along its sides. */
function toLocal(b: CropBox, x: number, y: number): [number, number] {
  const a = rad(b.angle);
  const dx = x - b.cx;
  const dy = y - b.cy;
  return [dx * Math.cos(a) + dy * Math.sin(a), -dx * Math.sin(a) + dy * Math.cos(a)];
}

const fromLocal = (b: CropBox, lx: number, ly: number): [number, number] => {
  const a = rad(b.angle);
  return [b.cx + lx * Math.cos(a) - ly * Math.sin(a), b.cy + lx * Math.sin(a) + ly * Math.cos(a)];
};

/** The ratio the option bar asks for (width / height), or null for none. */
export function cropRatio(doc: Doc): number | null {
  const s = app.crop;
  let r: number | null = null;
  if (s.ratio === "original") r = doc.width / doc.height;
  else if (s.ratio === "custom") r = s.custom[0] / Math.max(1e-6, s.custom[1]);
  else if (s.ratio !== "free") {
    const [a, b] = s.ratio.split(":").map(Number);
    r = a / b;
  }
  if (r === null) return null;
  // Portrait turns a landscape ratio (and the other way round).
  return s.portrait === r > 1 ? 1 / r : r;
}

/** Whether every corner of the box lies in the image (to half a pixel). */
export function insideImage(doc: Doc, b: CropBox): boolean {
  return [0, 1].every((u) => [0, 1].every((v) => {
    const [x, y] = boxPoint(b, u, v);
    return x >= -0.5 && y >= -0.5 && x <= doc.width + 0.5 && y <= doc.height + 0.5;
  }));
}

/** The box shrunk about its centre (keeping its shape) as far as needed for it to lie in the image. */
export function fitInside(doc: Doc, b: CropBox): CropBox {
  const cx = Math.min(doc.width, Math.max(0, b.cx));
  const cy = Math.min(doc.height, Math.max(0, b.cy));
  let s = 1;
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const [x, y] = boxPoint({ ...b, cx: 0, cy: 0 }, u, v);
    if (x > 1e-9) s = Math.min(s, (doc.width - cx) / x);
    if (x < -1e-9) s = Math.min(s, cx / -x);
    if (y > 1e-9) s = Math.min(s, (doc.height - cy) / y);
    if (y < -1e-9) s = Math.min(s, cy / -y);
  }
  s = Math.max(0, s);
  return { cx, cy, w: Math.max(1, b.w * s), h: Math.max(1, b.h * s), angle: b.angle };
}

/** The box to start with: round what's selected, or the whole image. */
function startBox(doc: Doc): CropBox {
  const r = doc.selection ? tightBounds(doc, doc.selection) : null;
  const box = r ?? { x: 0, y: 0, w: doc.width, h: doc.height };
  return { cx: box.x + box.w / 2, cy: box.y + box.h / 2, w: box.w, h: box.h, angle: 0 };
}

const fresh = (doc: Doc): Session => ({ docId: doc.id, size: [doc.width, doc.height], box: startBox(doc), fresh: true, line: null });

/** The crop box of the active image, made when the crop tool first needs it. */
export function cropSession(doc: Doc | null = activeDoc()): Session | null {
  if (!doc || app.tool !== "crop") return null;
  // Made as it's read (during a render too): nothing to tell anyone.
  if (session?.docId !== doc.id || session.size[0] !== doc.width || session.size[1] !== doc.height) session = fresh(doc);
  return session;
}

export function setCropBox(box: CropBox, fresh = false) {
  if (!session) return;
  session.box = box;
  session.fresh = fresh;
  notify();
}

/** Back to the box it started as (the selection's, or the whole image). */
export function resetCrop() {
  const doc = activeDoc();
  if (!doc || !session) return;
  session = fresh(doc);
  notify();
}

/** Drops the box (the tool was put down, or the image changed size). */
export function endCrop() {
  if (!session) return;
  session = null;
  notify();
}

/** Applies a ratio picked in the option bar to the box: the same area round the same centre. */
export function applyRatio(doc: Doc) {
  const s = cropSession(doc);
  if (!s) return;
  const r = cropRatio(doc);
  if (r === null) return notify();
  const area = s.box.w * s.box.h;
  const w = Math.sqrt(area * r);
  let box = { ...s.box, w, h: w / r };
  if (insideImage(doc, s.box)) box = fitInside(doc, box);
  setCropBox(box);
}

// ----- Dragging -----

export type CropOp =
  | { kind: "draw" }
  | { kind: "move" }
  | { kind: "rotate" }
  | { kind: "straighten" }
  | { kind: "size"; u: number; v: number };

export interface CropDrag {
  op: CropOp;
  box0: CropBox;
  start: [number, number];
  inside0: boolean;
}

/** The eight handles: their place on the box (u, v). */
export const CROP_HANDLES: [number, number][] = [
  [0, 0],
  [0.5, 0],
  [1, 0],
  [1, 0.5],
  [1, 1],
  [0.5, 1],
  [0, 1],
  [0, 0.5],
];

/** What a press at image point (x, y) does, `slack` image pixels being a handle's reach. */
export function cropHit(b: CropBox, x: number, y: number, slack: number): CropOp {
  for (const [u, v] of CROP_HANDLES) {
    const [hx, hy] = boxPoint(b, u, v);
    if (Math.hypot(x - hx, y - hy) <= slack) return { kind: "size", u, v };
  }
  const [lx, ly] = toLocal(b, x, y);
  return Math.abs(lx) <= b.w / 2 && Math.abs(ly) <= b.h / 2 ? { kind: "move" } : { kind: "rotate" };
}

/** The cursor for an operation on a box turned `angle` degrees. */
export function cropCursor(op: CropOp, angle: number): string {
  if (op.kind === "move") return "move";
  if (op.kind === "rotate") return "rotate";
  if (op.kind !== "size") return "";
  // The handle's direction from the centre, turned with the box, picks one of four resize cursors.
  const dir = (Math.atan2(op.v - 0.5, op.u - 0.5) * 180) / Math.PI + angle;
  const k = Math.round((((dir % 180) + 180) % 180) / 45) % 4;
  return ["ew", "nwse", "ns", "nesw"][k];
}

export function cropDown(doc: Doc, x: number, y: number, slack: number, straighten: boolean): CropDrag | null {
  const s = cropSession(doc);
  if (!s) return null;
  let op = straighten ? ({ kind: "straighten" } as const) : cropHit(s.box, x, y, slack);
  // A box not touched yet: dragging inside it draws a new one.
  if (op.kind === "move" && s.fresh) op = { kind: "draw" };
  return { op, box0: s.box, start: [x, y], inside0: insideImage(doc, s.box) };
}

export function cropMove(doc: Doc, d: CropDrag, x: number, y: number, mods: { shift: boolean; alt: boolean }) {
  const s = cropSession(doc);
  if (!s) return;
  const b0 = d.box0;
  const ratio = cropRatio(doc);
  switch (d.op.kind) {
    case "draw": {
      let w = x - d.start[0];
      let h = y - d.start[1];
      const r = ratio ?? (mods.shift ? 1 : null);
      if (r !== null) {
        if (Math.abs(w) / r > Math.abs(h)) h = Math.sign(h || 1) * (Math.abs(w) / r);
        else w = Math.sign(w || 1) * Math.abs(h) * r;
      }
      if (Math.abs(w) < 1 || Math.abs(h) < 1) return;
      setCropBox({ cx: d.start[0] + w / 2, cy: d.start[1] + h / 2, w: Math.abs(w), h: Math.abs(h), angle: 0 });
      return;
    }
    case "move": {
      setCropBox({ ...b0, cx: b0.cx + x - d.start[0], cy: b0.cy + y - d.start[1] });
      return;
    }
    case "rotate": {
      const a0 = Math.atan2(d.start[1] - b0.cy, d.start[0] - b0.cx);
      const a1 = Math.atan2(y - b0.cy, x - b0.cx);
      let angle = b0.angle + ((a1 - a0) * 180) / Math.PI;
      angle = ((((angle + 180) % 360) + 360) % 360) - 180;
      if (mods.shift) angle = Math.round(angle / 15) * 15;
      const box = { ...b0, angle };
      setCropBox(d.inside0 ? fitInside(doc, box) : box);
      return;
    }
    case "straighten": {
      s.line = [d.start[0], d.start[1], x, y];
      notify();
      return;
    }
    case "size": {
      const { u, v } = d.op;
      const [lx, ly] = toLocal(b0, x, y);
      // The opposite side or corner stays where it is.
      const ax = (0.5 - u) * b0.w;
      const ay = (0.5 - v) * b0.h;
      const sx = u === 0.5 ? 0 : u > 0.5 ? 1 : -1;
      const sy = v === 0.5 ? 0 : v > 0.5 ? 1 : -1;
      let w = sx ? Math.max(1, (lx - ax) * sx) : b0.w;
      let h = sy ? Math.max(1, (ly - ay) * sy) : b0.h;
      const r = ratio ?? (mods.shift ? b0.w / b0.h : null);
      if (r !== null) {
        if (sx && sy) {
          if (w / r > h) h = w / r;
          else w = h * r;
        } else if (sx) h = w / r;
        else w = h * r;
      }
      // Alt sizes about the centre.
      if (mods.alt) {
        if (sx) w = Math.max(1, Math.abs(lx) * 2);
        if (sy) h = Math.max(1, Math.abs(ly) * 2);
        if (r !== null) {
          if (sx && (!sy || w / r > h)) h = w / r;
          else w = h * r;
        }
        setCropBox({ ...b0, w, h });
        return;
      }
      const cxl = sx ? ax + (sx * w) / 2 : 0;
      const cyl = sy ? ay + (sy * h) / 2 : 0;
      const [cx, cy] = fromLocal(b0, cxl, cyl);
      setCropBox({ cx, cy, w, h, angle: b0.angle });
      return;
    }
  }
}

/** The angle that makes a line from (x0, y0) to (x1, y1) level, or upright when it's nearer that (degrees). */
export function straightenAngle(x0: number, y0: number, x1: number, y1: number): number {
  let a = (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;
  // Nearest of level (0, ±180) or upright (±90).
  a = ((a % 90) + 90) % 90;
  return a > 45 ? a - 90 : a;
}

export function cropUp(doc: Doc, d: CropDrag) {
  const s = cropSession(doc);
  if (!s) return;
  if (d.op.kind === "straighten") {
    const line = s.line;
    s.line = null;
    if (!line || Math.hypot(line[2] - line[0], line[3] - line[1]) < 4) return notify();
    const angle = straightenAngle(...line);
    // The whole image, or the box as it is, turned to match and kept inside the image.
    const base = s.fresh ? { cx: doc.width / 2, cy: doc.height / 2, w: doc.width, h: doc.height, angle: 0 } : s.box;
    const box = { ...base, angle };
    setCropBox(s.fresh || insideImage(doc, s.box) ? fitInside(doc, box) : box);
    return;
  }
  if (d.op.kind === "draw" && s.fresh) notify();
}

// ----- Cropping -----

/** The resampling crops use when the box is turned: the one last picked (Image size, Rotate). */
function method(): Resample {
  const v = localStorage.getItem("graphiq-studio.resample") as Resample | null;
  return v ?? "auto";
}

/** Crops the image to the box: one history step. Turned, the image is resampled. */
export function commitCrop(doc: Doc | null = activeDoc()) {
  const s = cropSession(doc);
  if (!doc || !s) return;
  settle(doc);
  const b = s.box;
  const w = Math.max(1, Math.round(b.w));
  const h = Math.max(1, Math.round(b.h));
  const angle = Math.abs(b.angle) < 0.005 ? 0 : b.angle;
  let m: Affine;
  let layers;
  if (angle === 0) {
    // Upright: whole pixels, nothing resampled.
    const x0 = Math.round(b.cx - b.w / 2);
    const y0 = Math.round(b.cy - b.h / 2);
    if (x0 === 0 && y0 === 0 && w === doc.width && h === doc.height) return;
    m = [1, 0, 0, 1, -x0, -y0];
    const cols = Math.ceil(w / T);
    const rows = Math.ceil(h / T);
    layers = doc.layers.map((l) => mapPixels(l, (k) => transformTiles(doc, k, m, cols, rows)));
  } else {
    const a = -rad(angle);
    const rot: Affine = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
    m = compose([1, 0, 0, 1, w / 2, h / 2], compose(rot, [1, 0, 0, 1, -b.cx, -b.cy]));
    const W = doc.width;
    const H = doc.height;
    layers = doc.layers.map((l) => mapPixels(l, (k) => affineTiles(k.tiles, W, H, m, w, h, method())));
  }
  reshape(doc, w, h, layers, t("Crop"), "crop", null, m);
  session = fresh(doc);
  notify();
  fit(doc, true);
  afterEdit();
  changed();
}

/** Enter and Esc while the crop tool is in use. */
export function cropKey(combo: string): boolean {
  if (app.tool !== "crop" || !cropSession()) return false;
  if (combo === "Enter") {
    commitCrop();
    return true;
  }
  if (combo === "Escape") {
    resetCrop();
    bump();
    return true;
  }
  return false;
}
