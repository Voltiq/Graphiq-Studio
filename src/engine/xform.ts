/*
 * 2D affine transforms, and what dragging the move tools' box does to one.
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

export type XformOp = { kind: "move" } | { kind: "scale"; hx: number; hy: number } | { kind: "rotate" };

/**
 * The transform a drag from `start` to `now` (image pixels) gives, starting
 * from `m0`. `box` is what is being moved, before any transform.
 */
export function dragTransform(op: XformOp, box: Rect, m0: Affine, start: [number, number], now: [number, number], keys: { shift: boolean; alt: boolean }): Affine {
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

