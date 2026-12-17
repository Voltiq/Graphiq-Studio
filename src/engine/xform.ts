/*
 * 2D affine and projective transforms, and what dragging the move tools' box does to one.
 * Pure arithmetic, no GPU.
 */

import type { Rect } from "./selection";

/** A 2D affine transform [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f. */
export type Affine = [number, number, number, number, number, number];

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

export const applyAffine = (m: Affine, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** `a` after `b`. */
export function compose(a: Affine, b: Affine): Affine {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

export function invertAffine(m: Affine): Affine {
  const det = m[0] * m[3] - m[1] * m[2] || 1e-12;
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

/** True when the transform moves whole pixels onto whole pixels (moves, flips, quarter turns): no resampling needed. */
export function isExact(m: Affine): boolean {
  const unit = (v: number) => Math.abs(v) < 1e-9 || Math.abs(Math.abs(v) - 1) < 1e-9;
  const whole = (v: number) => Math.abs(v - Math.round(v)) < 1e-6;
  return m.slice(0, 4).every(unit) && Math.abs(Math.abs(m[0] * m[3] - m[1] * m[2]) - 1) < 1e-9 && whole(m[4]) && whole(m[5]);
}

const translate = (x: number, y: number): Affine => [1, 0, 0, 1, x, y];

export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

/** Each handle and where it sits on the box (0–1 across, 0–1 down). */
export const HANDLES: [Handle, number, number][] = [
  ["nw", 0, 0],
  ["n", 0.5, 0],
  ["ne", 1, 0],
  ["e", 1, 0.5],
  ["se", 1, 1],
  ["s", 0.5, 1],
  ["sw", 0, 1],
  ["w", 0, 0.5],
];

/** What dragging the box does without changing its shape's kind: move, scale, rotate. */
export type BoxOp = { kind: "move" } | { kind: "scale"; hx: number; hy: number } | { kind: "rotate" };

export type XformOp =
  | BoxOp
  /** A corner anywhere (`corner`: 0 top left, then clockwise). */
  | { kind: "distort"; corner: number }
  /** A side anywhere: both its corners (`side`: 0 top, then clockwise). */
  | { kind: "distort-side"; side: number }
  /** A side slid along itself. */
  | { kind: "skew"; side: number }
  /** A corner slid along one of its sides. */
  | { kind: "skew-corner"; corner: number }
  /** A corner slid along one of its sides, its neighbour on that side the other way. */
  | { kind: "perspective"; corner: number };

/** The corner (0 top left, then clockwise) a handle sits on, or -1 for a side's handle. */
export const cornerOf = (hx: number, hy: number) => (hx === 0.5 || hy === 0.5 ? -1 : hy === 0 ? (hx === 0 ? 0 : 1) : hx === 1 ? 2 : 3);
/** The side (0 top, then clockwise) a side's handle sits on. */
export const sideOf = (hx: number, hy: number) => (hy === 0 ? 0 : hx === 1 ? 1 : hy === 1 ? 2 : 3);

/**
 * The transform a drag from `start` to `now` (image pixels) gives, starting
 * from `m0`. `box` is what is being moved, before any transform.
 */
export function dragTransform(op: BoxOp, box: Rect, m0: Affine, start: [number, number], now: [number, number], keys: { shift: boolean; alt: boolean }): Affine {
  if (op.kind === "move") {
    let dx = now[0] - start[0];
    let dy = now[1] - start[1];
    // Shift: straight across or straight down.
    if (keys.shift) {
      if (Math.abs(dx) > Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    // Whole pixels while nothing else has changed, so the pixels move without resampling.
    if (isExact(m0)) {
      dx = Math.round(dx);
      dy = Math.round(dy);
    }
    return compose(translate(dx, dy), m0);
  }
  if (op.kind === "rotate") {
    const c = applyAffine(m0, box.x + box.w / 2, box.y + box.h / 2);
    let angle = Math.atan2(now[1] - c[1], now[0] - c[0]) - Math.atan2(start[1] - c[1], start[0] - c[0]);
    if (keys.shift) {
      const base = Math.atan2(m0[1], m0[0]);
      const step = Math.PI / 12;
      angle = Math.round((base + angle) / step) * step - base;
    }
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    // Exactly a quarter turn stays exact.
    const snap = (v: number) => (Math.abs(v) < 1e-9 ? 0 : Math.abs(Math.abs(v) - 1) < 1e-9 ? Math.sign(v) : v);
    const r: Affine = [snap(cos), snap(sin), -snap(sin), snap(cos), 0, 0];
    return compose(translate(c[0], c[1]), compose(r, compose(translate(-c[0], -c[1]), m0)));
  }
  // Scale, in the box's own frame.
  const inv = invertAffine(m0);
  const q = applyAffine(inv, now[0], now[1]);
  const hx = box.x + op.hx * box.w;
  const hy = box.y + op.hy * box.h;
  const ax = keys.alt ? box.x + box.w / 2 : box.x + (1 - op.hx) * box.w;
  const ay = keys.alt ? box.y + box.h / 2 : box.y + (1 - op.hy) * box.h;
  const across = op.hx !== 0.5;
  const down = op.hy !== 0.5;
  let sx = across && hx !== ax ? (q[0] - ax) / (hx - ax) : 1;
  let sy = down && hy !== ay ? (q[1] - ay) / (hy - ay) : 1;
  if (keys.shift) {
    // Keep the ratio: the larger change wins (an edge handle scales both ways alike).
    const s = !across ? sy : !down ? sx : Math.abs(sx) > Math.abs(sy) ? sx : sy;
    sx = (across ? Math.sign(sx) || 1 : 1) * Math.abs(s);
    sy = (down ? Math.sign(sy) || 1 : 1) * Math.abs(s);
  }
  // Never flat: at least a pixel.
  const min = 1 / Math.max(box.w, box.h, 1);
  if (Math.abs(sx) < min) sx = Math.sign(sx) * min || min;
  if (Math.abs(sy) < min) sy = Math.sign(sy) * min || min;
  const s: Affine = [sx, 0, 0, sy, ax - sx * ax, ay - sy * ay];
  return compose(m0, s);
}

/** Is the point inside the convex quad `pts` (in order)? */
export function insideQuad(pts: [number, number][], x: number, y: number): boolean {
  let sign = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    const cross = (x1 - x0) * (y - y0) - (y1 - y0) * (x - x0);
    if (cross === 0) continue;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}


// ----- Projective transforms -----

/** A 3 × 3 matrix, by rows: (x, y, 1) -> (X, Y, W), the point being (X / W, Y / W). */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export function project(m: Mat3, x: number, y: number): [number, number] {
  const w = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}

export function mulMat3(a: Mat3, b: Mat3): Mat3 {
  const o = new Array(9).fill(0) as Mat3;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
}

export function invertMat3(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C || 1e-12;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

/** The transform taking the unit square's corners (0,0), (1,0), (1,1), (0,1) to `quad`'s, in that order. */
export function squareToQuad(quad: [number, number][]): Mat3 {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = quad;
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  let g = 0;
  let h = 0;
  if (Math.abs(sx) > 1e-9 || Math.abs(sy) > 1e-9) {
    const den = dx1 * dy2 - dx2 * dy1 || 1e-12;
    g = (sx * dy2 - dx2 * sy) / den;
    h = (dx1 * sy - sx * dy1) / den;
  }
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

/** A transform the move tools use: affine (six numbers) or projective (nine). */
export type Xf = Affine | Mat3;

export const isAffine = (x: Xf): x is Affine => x.length === 6;

export const toMat3 = (x: Xf): Mat3 => (isAffine(x) ? [x[0], x[2], x[4], x[1], x[3], x[5], 0, 0, 1] : x);

/** Back to six numbers when it has no perspective in it. */
export function simplify(m: Mat3): Xf {
  if (Math.abs(m[6]) > 1e-12 || Math.abs(m[7]) > 1e-12) return m;
  const k = m[8];
  return [m[0] / k, m[3] / k, m[1] / k, m[4] / k, m[2] / k, m[5] / k];
}

export const applyXf = (x: Xf, px: number, py: number): [number, number] => (isAffine(x) ? applyAffine(x, px, py) : project(x, px, py));

export const sameXf = (a: Xf, b: Xf) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);

/** `a` after `b`, either kind. */
export const composeXf = (a: Xf, b: Xf): Xf => (isAffine(a) && isAffine(b) ? compose(a, b) : simplify(mulMat3(toMat3(a), toMat3(b))));

export const invertXf = (x: Xf): Xf => (isAffine(x) ? invertAffine(x) : invertMat3(x));

/** For a shader's mat3 (column by column): the view's zoom `z` and offset (ox, oy) after the transform. */
export function glMat3(x: Xf, z = 1, ox = 0, oy = 0): number[] {
  const m = toMat3(x);
  const r0 = [z * m[0] + ox * m[6], z * m[1] + ox * m[7], z * m[2] + ox * m[8]];
  const r1 = [z * m[3] + oy * m[6], z * m[4] + oy * m[7], z * m[5] + oy * m[8]];
  const r2 = [m[6], m[7], m[8]];
  return [r0[0], r1[0], r2[0], r0[1], r1[1], r2[1], r0[2], r1[2], r2[2]];
}

/** The transform taking `box` to the four corners `quad` (top left, top right, bottom right, bottom left). */
export function boxToQuad(box: Rect, quad: [number, number][]): Xf {
  return simplify(mulMat3(squareToQuad(quad), [1 / box.w, 0, -box.x / box.w, 0, 1 / box.h, -box.y / box.h, 0, 0, 1]));
}

/** Where `box`'s corners go through `x`: top left, top right, bottom right, bottom left. */
export const quadOf = (box: Rect, x: Xf): [number, number][] =>
  [
    [box.x, box.y],
    [box.x + box.w, box.y],
    [box.x + box.w, box.y + box.h],
    [box.x, box.y + box.h],
  ].map(([px, py]) => applyXf(x, px, py));

/** Four corners that make a shape with no crossed edges and no dents. */
export function convexQuad(q: [number, number][]): boolean {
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

// ----- Dragging, with perspective -----

const sub = (a: [number, number], b: [number, number]): [number, number] => [a[0] - b[0], a[1] - b[1]];
const dot = (a: [number, number], b: [number, number]) => a[0] * b[0] + a[1] * b[1];
const unit = (v: [number, number]): [number, number] => {
  const l = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / l, v[1] / l];
};

/**
 * dragTransform for either kind of transform and for the corner ops (skew, distort, perspective).
 * Returns null when the drag would cross or dent the box: the caller keeps what it has.
 */
export function dragXf(op: XformOp, box: Rect, x0: Xf, start: [number, number], now: [number, number], keys: { shift: boolean; alt: boolean }): Xf | null {
  if (op.kind === "move" || op.kind === "rotate" || op.kind === "scale") {
    if (isAffine(x0)) return dragTransform(op, box, x0, start, now, keys);
    if (op.kind === "move") return composeXf(dragTransform(op, box, IDENTITY, start, now, keys), x0);
    if (op.kind === "rotate") {
      // About where the box's centre is now.
      const c = applyXf(x0, box.x + box.w / 2, box.y + box.h / 2);
      const r = dragTransform(op, { x: c[0] - 0.5, y: c[1] - 0.5, w: 1, h: 1 }, IDENTITY, start, now, keys);
      return composeXf(r, x0);
    }
    // Scale in the box's own frame, through the perspective.
    const inv = invertXf(x0);
    const s = dragTransform(op, box, IDENTITY, applyXf(inv, ...start), applyXf(inv, ...now), keys);
    const out = composeXf(x0, s);
    return convexQuad(quadOf(box, out)) ? out : null;
  }
  const q0 = quadOf(box, x0);
  const q = q0.map((p) => [...p] as [number, number]);
  const d = sub(now, start);
  if (op.kind === "distort") q[op.corner] = [q0[op.corner][0] + d[0], q0[op.corner][1] + d[1]];
  else if (op.kind === "distort-side" || op.kind === "skew") {
    const [i, j] = [op.side, (op.side + 1) % 4];
    let m = d;
    if (op.kind === "skew") {
      // Only along the side.
      const u = unit(sub(q0[j], q0[i]));
      const t = dot(d, u);
      m = [u[0] * t, u[1] * t];
    }
    for (const k of [i, j]) q[k] = [q0[k][0] + m[0], q0[k][1] + m[1]];
  } else {
    // Along whichever of the corner's two sides the drag follows more closely.
    const i = op.corner;
    const sides = [(i + 1) % 4, (i + 3) % 4].map((j) => ({ j, u: unit(sub(q0[i], q0[j])) }));
    const best = Math.abs(dot(d, sides[0].u)) >= Math.abs(dot(d, sides[1].u)) ? sides[0] : sides[1];
    const t = dot(d, best.u);
    q[i] = [q0[i][0] + best.u[0] * t, q0[i][1] + best.u[1] * t];
    if (op.kind === "perspective") q[best.j] = [q0[best.j][0] - best.u[0] * t, q0[best.j][1] - best.u[1] * t];
  }
  if (!convexQuad(q)) return null;
  return boxToQuad(box, q);
}
