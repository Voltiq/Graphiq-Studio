/*
 * Warp: a bicubic Bézier patch over the move box. Sixteen control points, four by four (row by row,
 * top first), say where the box's points go: (u, v) across and down the box (0–1) lands on
 * Σ Bᵢ(u) Bⱼ(v) Pⱼᵢ. Pure arithmetic, no GPU.
 */

import type { Rect } from "./selection";
import { applyXf, type Xf } from "./xform";

export type Pt = [number, number];
/** Sixteen control points, row by row from the top left. */
export type Net = Pt[];

/** The cubic Bernstein weights at t. */
export function bern(t: number): [number, number, number, number] {
  const s = 1 - t;
  return [s * s * s, 3 * t * s * s, 3 * t * t * s, t * t * t];
}

/** Where (u, v) of the box goes. */
export function netPoint(net: Net, u: number, v: number): Pt {
  const bu = bern(u);
  const bv = bern(v);
  let x = 0;
  let y = 0;
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 4; i++) {
      const w = bu[i] * bv[j];
      x += w * net[j * 4 + i][0];
      y += w * net[j * 4 + i][1];
    }
  return [x, y];
}

/** The net that matches a transform of the box: exact for affine ones, close for perspective. */
export function netFromXf(box: Rect, x: Xf): Net {
  const net: Net = [];
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) net.push(applyXf(x, box.x + (i / 3) * box.w, box.y + (j / 3) * box.h));
  return net;
}

export const WARP_PRESETS = ["custom", "arc", "arch", "bulge", "flag", "wave", "fish", "rise", "inflate", "squeeze", "twist"] as const;
export type WarpPreset = (typeof WARP_PRESETS)[number];

export const WARP_NAMES: Record<WarpPreset, string> = {
  custom: "Custom",
  arc: "Arc",
  arch: "Arch",
  bulge: "Bulge",
  flag: "Flag",
  wave: "Wave",
  fish: "Fish",
  rise: "Rise",
  inflate: "Inflate",
  squeeze: "Squeeze",
  twist: "Twist",
};

// Control values along a side for a few curves: a hump (0 at the ends, 1 in the middle) and an S.
const HUMP = [0, 4 / 3, 4 / 3, 0];
const S = [0, 3.46, -3.46, 0];

/**
 * A preset's net for `box`, starting from `base` (the box as it is), bent by `bend` (-1 to 1).
 * Offsets are fractions of the box's height (or width, across).
 */
export function presetNet(kind: WarpPreset, bend: number, box: Rect, base: Net): Net {
  const net = base.map((p) => [...p] as Pt);
  const h = box.h;
  const w = box.w;
  const add = (i: number, j: number, dx: number, dy: number) => {
    net[j * 4 + i][0] += dx;
    net[j * 4 + i][1] += dy;
  };
  const b = bend;
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 4; i++) {
      const top = j === 0;
      const bottom = j === 3;
      const rowW = 1 - j / 3; // 1 at the top, 0 at the bottom
      switch (kind) {
        case "arc":
          // The whole shape bends up, the top more than the bottom.
          add(i, j, 0, -b * h * 0.5 * HUMP[i] * (0.5 + 0.5 * rowW));
          break;
        case "arch":
          add(i, j, 0, -b * h * 0.5 * HUMP[i]);
          break;
        case "bulge":
          if (top) add(i, j, 0, -b * h * 0.4 * HUMP[i]);
          if (bottom) add(i, j, 0, b * h * 0.4 * HUMP[i]);
          break;
        case "flag":
          add(i, j, 0, b * h * 0.15 * S[i]);
          break;
        case "wave":
          if (top) add(i, j, 0, b * h * 0.15 * S[i]);
          if (bottom) add(i, j, 0, -b * h * 0.15 * S[i]);
          break;
        case "fish": {
          const tail = [0, 0.5, 1.4, 0.6][i];
          if (top) add(i, j, 0, -b * h * 0.4 * tail);
          if (bottom) add(i, j, 0, b * h * 0.4 * tail);
          break;
        }
        case "rise":
          add(i, j, 0, b * h * 0.35 * [1, 1, -1, -1][i]);
          break;
        case "inflate":
          if (top) add(i, j, 0, -b * h * 0.3 * HUMP[i]);
          if (bottom) add(i, j, 0, b * h * 0.3 * HUMP[i]);
          if (i === 0) add(i, j, -b * w * 0.3 * HUMP[j], 0);
          if (i === 3) add(i, j, b * w * 0.3 * HUMP[j], 0);
          break;
        case "squeeze":
          if (i === 0) add(i, j, b * w * 0.25 * HUMP[j], 0);
          if (i === 3) add(i, j, -b * w * 0.25 * HUMP[j], 0);
          if (top) add(i, j, 0, -b * h * 0.2 * HUMP[i]);
          if (bottom) add(i, j, 0, b * h * 0.2 * HUMP[i]);
          break;
        case "twist": {
          // Inner points turn further than the corners, about the box's centre.
          const cx = box.x + w / 2;
          const cy = box.y + h / 2;
          const inner = (i === 1 || i === 2) && (j === 1 || j === 2) ? 1 : i === 1 || i === 2 || j === 1 || j === 2 ? 0.55 : 0.2;
          const a = (b * Math.PI * 0.5 * inner) / 1;
          const [px, py] = net[j * 4 + i];
          const dx = px - cx;
          const dy = py - cy;
          net[j * 4 + i] = [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)];
          break;
        }
        case "custom":
          break;
      }
    }
  return net;
}

/**
 * The net with the surface point at (u, v) moved by `d`: each control point moves in proportion to
 * its weight there, by as little as it takes (the least-squares answer).
 */
export function pullNet(net0: Net, u: number, v: number, d: Pt): Net {
  const bu = bern(u);
  const bv = bern(v);
  let sum = 0;
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) sum += (bu[i] * bv[j]) ** 2;
  return net0.map((p, k) => {
    const w = (bu[k % 4] * bv[Math.floor(k / 4)]) / (sum || 1);
    return [p[0] + w * d[0], p[1] + w * d[1]];
  });
}

/** The (u, v) of the box that lands on (x, y), or null when no point of the patch is within `slack`. */
export function surfaceAt(net: Net, x: number, y: number, slack: number): Pt | null {
  // The nearest of a grid of samples, then a few Newton steps.
  let best: Pt = [0.5, 0.5];
  let bestD = Infinity;
  const n = 24;
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      const p = netPoint(net, i / n, j / n);
      const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = [i / n, j / n];
      }
    }
  let [u, v] = best;
  const e = 1e-4;
  for (let k = 0; k < 8; k++) {
    const p = netPoint(net, u, v);
    const pu = netPoint(net, u + e, v);
    const pv = netPoint(net, u, v + e);
    const a = (pu[0] - p[0]) / e;
    const b = (pv[0] - p[0]) / e;
    const c = (pu[1] - p[1]) / e;
    const dd = (pv[1] - p[1]) / e;
    const det = a * dd - b * c;
    if (Math.abs(det) < 1e-12) break;
    const rx = x - p[0];
    const ry = y - p[1];
    u = Math.min(1, Math.max(0, u + (dd * rx - b * ry) / det));
    v = Math.min(1, Math.max(0, v + (-c * rx + a * ry) / det));
  }
  const p = netPoint(net, u, v);
  return Math.hypot(p[0] - x, p[1] - y) <= slack ? [u, v] : null;
}

/** The box around the patch over u0–u1, v0–v1 (sampled), grown by `pad`. */
export function patchBounds(net: Net, u0: number, v0: number, u1: number, v1: number, pad: number): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const n = 8;
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      const [x, y] = netPoint(net, u0 + ((u1 - u0) * i) / n, v0 + ((v1 - v0) * j) / n);
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
}

/** The control points of the curve along v = const (or u = const, `across` false), for drawing it. */
export function isoCurve(net: Net, t: number, across: boolean): [Pt, Pt, Pt, Pt] {
  const bt = bern(t);
  const out: Pt[] = [];
  for (let k = 0; k < 4; k++) {
    let x = 0;
    let y = 0;
    for (let m = 0; m < 4; m++) {
      const p = across ? net[m * 4 + k] : net[k * 4 + m];
      x += bt[m] * p[0];
      y += bt[m] * p[1];
    }
    out.push([x, y]);
  }
  return out as [Pt, Pt, Pt, Pt];
}
