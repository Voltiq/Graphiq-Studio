/*
 * The perspective crop tool: four corners, each dragged onto a corner of something that should come
 * out square-on (a painting on a wall, a page, a façade). Enter straightens what's inside into a
 * rectangle as the new image. Drag a corner to move it, an edge to move both its corners, inside to
 * move them all. Its size comes from the edges' lengths unless typed in the option bar.
 */

import { useSyncExternalStore } from "react";
import { mapPixels, reshape, type Doc } from "../engine/document";
import { invertMat3, mulMat3, project, squareToQuad, warpTiles, type Mat3, type Resample } from "../engine/resample";
import { tightBounds } from "../engine/selection";
import { t } from "../lib/i18n";
import { activeDoc, app } from "./app";
import { afterEdit, changed, settle } from "./editor";
import { toast } from "../lib/toast";
import { fit } from "./viewport";

export type Quad = [[number, number], [number, number], [number, number], [number, number]];

interface Session {
  docId: number;
  size: [number, number];
  /** Top left, top right, bottom right, bottom left, in image pixels. */
  quad: Quad;
  /** The size typed in, or null to work it out from the edges. */
  w: number | null;
  h: number | null;
  fresh: boolean;
}

let session: Session | null = null;
let rev = 0;
const listeners = new Set<() => void>();

function notify() {
  rev++;
  listeners.forEach((l) => l());
}

export function usePerspective(): Session | null {
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => rev,
  );
  return session;
}

function startQuad(doc: Doc): Quad {
  const r = (doc.selection ? tightBounds(doc, doc.selection) : null) ?? { x: 0, y: 0, w: doc.width, h: doc.height };
  return [
    [r.x, r.y],
    [r.x + r.w, r.y],
    [r.x + r.w, r.y + r.h],
    [r.x, r.y + r.h],
  ];
}

const fresh = (doc: Doc): Session => ({ docId: doc.id, size: [doc.width, doc.height], quad: startQuad(doc), w: null, h: null, fresh: true });

export function perspectiveSession(doc: Doc | null = activeDoc()): Session | null {
  if (!doc || app.tool !== "perspective-crop") return null;
  if (session?.docId !== doc.id || session.size[0] !== doc.width || session.size[1] !== doc.height) session = fresh(doc);
  return session;
}

export function resetPerspective() {
  const doc = activeDoc();
  if (!doc || !session) return;
  session = fresh(doc);
  notify();
}

export function setPerspectiveSize(w: number | null, h: number | null) {
  if (!session) return;
  session.w = w;
  session.h = h;
  notify();
}

/** Whether the corners make a shape that can be straightened: no crossed edges, no dents. */
export function isConvex(q: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = q[i];
    const [bx, by] = q[(i + 1) % 4];
    const [cx, cy] = q[(i + 2) % 4];
    const z = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    if (Math.abs(z) < 1e-6) return false;
    if (sign === 0) sign = Math.sign(z);
    else if (Math.sign(z) !== sign) return false;
  }
  return true;
}

/** The corners in order round the shape from its top left, clockwise on screen. */
function ordered(q: Quad): Quad {
  const cx = q.reduce((s, p) => s + p[0], 0) / 4;
  const cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const byAngle = [...q].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  // Starting from the one nearest the top left.
  let first = 0;
  byAngle.forEach((p, i) => {
    if (p[0] + p[1] < byAngle[first][0] + byAngle[first][1]) first = i;
  });
  return [0, 1, 2, 3].map((i) => byAngle[(first + i) % 4]) as Quad;
}

/** The size the straightened image comes out at: the typed one, or the mean lengths of opposite edges. */
export function perspectiveSize(s: Session): [number, number] {
  const q = s.quad;
  const len = (a: [number, number], b: [number, number]) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const w = s.w ?? Math.max(1, Math.round((len(q[0], q[1]) + len(q[3], q[2])) / 2));
  const h = s.h ?? Math.max(1, Math.round((len(q[0], q[3]) + len(q[1], q[2])) / 2));
  return [w, h];
}

/** The point (u, v) of the straightened rectangle (0–1 each way) where it is in the image. */
export const quadPoint = (q: Quad, u: number, v: number) => project(squareToQuad(q), u, v);

// ----- Dragging -----

export type PerspectiveOp = { kind: "corner"; i: number } | { kind: "edge"; i: number } | { kind: "move" } | { kind: "none" };

export interface PerspectiveDrag {
  op: PerspectiveOp;
  quad0: Quad;
  start: [number, number];
}

function inside(q: Quad, x: number, y: number): boolean {
  let s = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = q[i];
    const [bx, by] = q[(i + 1) % 4];
    const z = Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax));
    if (z === 0) continue;
    if (s === 0) s = z;
    else if (z !== s) return false;
  }
  return true;
}

export function perspectiveHit(q: Quad, x: number, y: number, slack: number): PerspectiveOp {
  for (let i = 0; i < 4; i++) if (Math.hypot(x - q[i][0], y - q[i][1]) <= slack) return { kind: "corner", i };
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    if (Math.hypot(x - (a[0] + b[0]) / 2, y - (a[1] + b[1]) / 2) <= slack) return { kind: "edge", i };
  }
  return inside(q, x, y) ? { kind: "move" } : { kind: "none" };
}

export function perspectiveDown(doc: Doc, x: number, y: number, slack: number): PerspectiveDrag | null {
  const s = perspectiveSession(doc);
  if (!s) return null;
  return { op: perspectiveHit(s.quad, x, y, slack), quad0: s.quad, start: [x, y] };
}

export function perspectiveMove(doc: Doc, d: PerspectiveDrag, x: number, y: number) {
  const s = perspectiveSession(doc);
  if (!s || d.op.kind === "none") return;
  const dx = x - d.start[0];
  const dy = y - d.start[1];
  const q = d.quad0.map((p) => [...p]) as Quad;
  if (d.op.kind === "corner") q[d.op.i] = [d.quad0[d.op.i][0] + dx, d.quad0[d.op.i][1] + dy];
  else if (d.op.kind === "edge") {
    for (const i of [d.op.i, (d.op.i + 1) % 4]) q[i] = [d.quad0[i][0] + dx, d.quad0[i][1] + dy];
  } else for (const p of q) (p[0] += dx), (p[1] += dy);
  s.quad = q;
  s.fresh = false;
  notify();
}

export function perspectiveUp(doc: Doc) {
  const s = perspectiveSession(doc);
  // A shape dragged inside out is put back in order, so its top left stays its top left.
  if (s && isConvex(ordered(s.quad)) && !isConvex(s.quad)) {
    s.quad = ordered(s.quad);
    notify();
  }
}

// ----- Cropping -----

function method(): Resample {
  return (localStorage.getItem("graphiq-studio.resample") as Resample | null) ?? "auto";
}

/** Straightens what's inside the corners into the new image: one history step. */
export function commitPerspective(doc: Doc | null = activeDoc()) {
  const s = perspectiveSession(doc);
  if (!doc || !s) return;
  if (!isConvex(s.quad)) {
    toast({ kind: "warning", title: t("The corners cross"), description: t("Drag them into a four-sided shape first.") });
    return;
  }
  settle(doc);
  const [w, h] = perspectiveSize(s);
  // Output pixel (x, y) comes from the image point the rectangle's (x / w, y / h) lands on.
  const inv: Mat3 = mulMat3(squareToQuad(s.quad), [1 / w, 0, 0, 0, 1 / h, 0, 0, 0, 1]);
  const fwd = invertMat3(inv);
  const W = doc.width;
  const H = doc.height;
  const layers = doc.layers.map((l) => mapPixels(l, (k) => warpTiles(k.tiles, W, H, inv, w, h, method())));
  reshape(doc, w, h, layers, t("Perspective crop"), "scan-box", null, (x, y) => project(fwd, x, y));
  session = fresh(doc);
  notify();
  fit(doc, true);
  afterEdit();
  changed();
}

export function perspectiveKey(combo: string): boolean {
  if (app.tool !== "perspective-crop" || !perspectiveSession()) return false;
  if (combo === "Enter") {
    commitPerspective();
    return true;
  }
  if (combo === "Escape") {
    resetPerspective();
    return true;
  }
  return false;
}
