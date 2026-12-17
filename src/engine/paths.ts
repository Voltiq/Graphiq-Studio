/*
 * Vector paths, as the pen tool draws them: subpaths of anchors, each with a handle in and a handle
 * out (a handle on its anchor is no handle). Values never change in place: every edit makes new
 * objects, so a history step can keep the paths from before and after as they are.
 * Pure geometry, no GPU.
 */

import { applyAffine, type Affine } from "./xform";

export interface PathNode {
  x: number;
  y: number;
  /** The handle towards the previous anchor. */
  ix: number;
  iy: number;
  /** The handle towards the next anchor. */
  ox: number;
  oy: number;
  /** Handles kept in a line: moving one turns the other. */
  smooth: boolean;
}

export interface SubPath {
  nodes: PathNode[];
  closed: boolean;
}

export interface VectorPath {
  id: number;
  name: string;
  subs: SubPath[];
}

export type Pt = [number, number];

export const corner = (x: number, y: number): PathNode => ({ x, y, ix: x, iy: y, ox: x, oy: y, smooth: false });

export const hasIn = (n: PathNode) => n.ix !== n.x || n.iy !== n.y;
export const hasOut = (n: PathNode) => n.ox !== n.x || n.oy !== n.y;

/** The segments of a subpath, as cubic Béziers [from, handle, handle, to]. */
export function segments(s: SubPath): [Pt, Pt, Pt, Pt][] {
  const out: [Pt, Pt, Pt, Pt][] = [];
  const n = s.nodes.length;
  const count = s.closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const a = s.nodes[i];
    const b = s.nodes[(i + 1) % n];
    out.push([
      [a.x, a.y],
      [a.ox, a.oy],
      [b.ix, b.iy],
      [b.x, b.y],
    ]);
  }
  return out;
}

export function bezierAt([p0, p1, p2, p3]: [Pt, Pt, Pt, Pt], t: number): Pt {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return [a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]];
}

/** Points along a segment, close enough that no chord strays more than about `tol` from the curve. */
function flattenSegment(seg: [Pt, Pt, Pt, Pt], tol: number, out: Pt[]) {
  const [p0, p1, p2, p3] = seg;
  const straight = p1[0] === p0[0] && p1[1] === p0[1] && p2[0] === p3[0] && p2[1] === p3[1];
  if (straight) {
    out.push(p3);
    return;
  }
  // The control polygon bounds the curve's bend: the second differences give a safe step count.
  const dd = Math.max(
    Math.hypot(p0[0] - 2 * p1[0] + p2[0], p0[1] - 2 * p1[1] + p2[1]),
    Math.hypot(p1[0] - 2 * p2[0] + p3[0], p1[1] - 2 * p2[1] + p3[1]),
  );
  const n = Math.min(1000, Math.max(2, Math.ceil(Math.sqrt((0.75 * dd) / Math.max(tol, 0.01)))));
  for (let i = 1; i <= n; i++) out.push(bezierAt(seg, i / n));
}

/** Each subpath as a polyline (in image pixels), with whether it is closed. */
export function flatten(p: VectorPath, tol = 0.25): { points: Pt[]; closed: boolean }[] {
  return p.subs
    .filter((s) => s.nodes.length)
    .map((s) => {
      const points: Pt[] = [[s.nodes[0].x, s.nodes[0].y]];
      for (const seg of segments(s)) flattenSegment(seg, tol, points);
      return { points, closed: s.closed };
    });
}

/** The path for a 2D canvas, in image pixels. */
export function toPath2D(p: VectorPath): Path2D {
  const path = new Path2D();
  for (const s of p.subs) {
    if (!s.nodes.length) continue;
    path.moveTo(s.nodes[0].x, s.nodes[0].y);
    for (const [, a, b, c] of segments(s)) path.bezierCurveTo(a[0], a[1], b[0], b[1], c[0], c[1]);
    if (s.closed) path.closePath();
  }
  return path;
}

/** An SVG path, through `m` (image pixels to wherever it is drawn). */
export function svgPath(p: VectorPath, m: Affine): string {
  const f = (pt: Pt) => {
    const [x, y] = applyAffine(m, pt[0], pt[1]);
    return `${x.toFixed(1)} ${y.toFixed(1)}`;
  };
  let d = "";
  for (const s of p.subs) {
    if (!s.nodes.length) continue;
    d += `M${f([s.nodes[0].x, s.nodes[0].y])}`;
    for (const [, a, b, c] of segments(s)) d += `C${f(a)} ${f(b)} ${f(c)}`;
    if (s.closed) d += "Z";
  }
  return d;
}

/** The box round the curves (anchors and the curves' own extent, within `tol`). */
export function pathBounds(p: VectorPath): { x: number; y: number; w: number; h: number } | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const { points } of flatten(p, 0.5))
    for (const [x, y] of points) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  return x1 < x0 ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function isEmptyPath(p: VectorPath): boolean {
  return !p.subs.some((s) => s.nodes.length > 1);
}

export function transformPath(p: VectorPath, m: Affine | ((x: number, y: number) => [number, number])): VectorPath {
  const t = typeof m === "function" ? m : (x: number, y: number) => applyAffine(m, x, y);
  return {
    ...p,
    subs: p.subs.map((s) => ({
      ...s,
      nodes: s.nodes.map((n) => {
        const [x, y] = t(n.x, n.y);
        const [ix, iy] = t(n.ix, n.iy);
        const [ox, oy] = t(n.ox, n.oy);
        return { x, y, ix, iy, ox, oy, smooth: n.smooth };
      }),
    })),
  };
}

// ----- Finding what's under the pointer -----

export type NodePart = "anchor" | "in" | "out";
export interface NodeHit {
  sub: number;
  node: number;
  part: NodePart;
}

/**
 * The anchor or handle within `r` of (x, y), nearest first; handles only where `handles` says they are
 * shown. Anchors win over handles lying on them.
 */
export function hitNode(p: VectorPath, x: number, y: number, r: number, handles: (sub: number, node: number) => boolean = () => true): NodeHit | null {
  let best: NodeHit | null = null;
  let bestD = r;
  p.subs.forEach((s, si) =>
    s.nodes.forEach((n, ni) => {
      const cands: [NodePart, number, number][] = [["anchor", n.x, n.y]];
      if (handles(si, ni)) {
        if (hasIn(n)) cands.push(["in", n.ix, n.iy]);
        if (hasOut(n)) cands.push(["out", n.ox, n.oy]);
      }
      for (const [part, hx, hy] of cands) {
        // Anchors count as a little nearer, so a handle pulled out only slightly doesn't hide them.
        const d = Math.hypot(hx - x, hy - y) - (part === "anchor" ? r * 0.25 : 0);
        if (d <= bestD) {
          bestD = d;
          best = { sub: si, node: ni, part };
        }
      }
    }),
  );
  return best;
}

/** The point on a segment within `r` of (x, y): which subpath and segment, and where along it (0–1). */
export function hitSegment(p: VectorPath, x: number, y: number, r: number): { sub: number; seg: number; t: number } | null {
  let best: { sub: number; seg: number; t: number } | null = null;
  let bestD = r;
  p.subs.forEach((s, si) =>
    segments(s).forEach((seg, gi) => {
      const N = 48;
      let prev = seg[0];
      for (let i = 1; i <= N; i++) {
        const cur = bezierAt(seg, i / N);
        // Nearest point on this chord.
        const dx = cur[0] - prev[0];
        const dy = cur[1] - prev[1];
        const len2 = dx * dx + dy * dy || 1e-12;
        const k = Math.max(0, Math.min(1, ((x - prev[0]) * dx + (y - prev[1]) * dy) / len2));
        const d = Math.hypot(prev[0] + dx * k - x, prev[1] + dy * k - y);
        if (d < bestD) {
          bestD = d;
          best = { sub: si, seg: gi, t: (i - 1 + k) / N };
        }
        prev = cur;
      }
    }),
  );
  return best;
}

// ----- Edits (each returns a new path) -----

function withSub(p: VectorPath, si: number, f: (s: SubPath) => SubPath | null): VectorPath {
  const subs: SubPath[] = [];
  p.subs.forEach((s, i) => {
    const next = i === si ? f(s) : s;
    if (next) subs.push(next);
  });
  return { ...p, subs };
}

export function withNode(p: VectorPath, si: number, ni: number, f: (n: PathNode) => PathNode): VectorPath {
  return withSub(p, si, (s) => ({ ...s, nodes: s.nodes.map((n, i) => (i === ni ? f(n) : n)) }));
}

/** Moves an anchor, its handles with it. */
export function moveAnchor(n: PathNode, x: number, y: number): PathNode {
  const dx = x - n.x;
  const dy = y - n.y;
  return { ...n, x, y, ix: n.ix + dx, iy: n.iy + dy, ox: n.ox + dx, oy: n.oy + dy };
}

/**
 * Moves one handle. A smooth anchor turns its other handle to stay in line (keeping that handle's
 * length), unless `free`, which makes it a corner.
 */
export function moveHandle(n: PathNode, part: "in" | "out", x: number, y: number, free: boolean): PathNode {
  const next = part === "in" ? { ...n, ix: x, iy: y } : { ...n, ox: x, oy: y };
  if (free) return { ...next, smooth: false };
  if (!n.smooth) return next;
  const [ox, oy] = part === "in" ? [n.ox, n.oy] : [n.ix, n.iy];
  const len = Math.hypot(ox - n.x, oy - n.y);
  const dx = x - n.x;
  const dy = y - n.y;
  const d = Math.hypot(dx, dy);
  if (!len || !d) return next;
  const mx = n.x - (dx / d) * len;
  const my = n.y - (dy / d) * len;
  return part === "in" ? { ...next, ox: mx, oy: my } : { ...next, ix: mx, iy: my };
}

/** Pulls both handles out from an anchor, mirrored: the out handle to (x, y). Only the out handle if `oneSide`. */
export function pullHandles(n: PathNode, x: number, y: number, oneSide = false): PathNode {
  if (oneSide) return { ...n, ox: x, oy: y, smooth: false };
  return { ...n, ox: x, oy: y, ix: 2 * n.x - x, iy: 2 * n.y - y, smooth: x !== n.x || y !== n.y };
}

/** Adds an anchor at `t` along a segment, without changing the curve's shape. */
export function insertNode(p: VectorPath, si: number, gi: number, t: number): VectorPath {
  return withSub(p, si, (s) => {
    const n = s.nodes.length;
    const a = s.nodes[gi];
    const bi = (gi + 1) % n;
    const b = s.nodes[bi];
    const [p0, p1, p2, p3] = segments(s)[gi];
    const lerp = (u: Pt, v: Pt): Pt => [u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t];
    const q0 = lerp(p0, p1);
    const q1 = lerp(p1, p2);
    const q2 = lerp(p2, p3);
    const r0 = lerp(q0, q1);
    const r1 = lerp(q1, q2);
    const m = lerp(r0, r1);
    const straight = !hasOut(a) && !hasIn(b);
    const mid: PathNode = straight ? corner(m[0], m[1]) : { x: m[0], y: m[1], ix: r0[0], iy: r0[1], ox: r1[0], oy: r1[1], smooth: true };
    const nodes = s.nodes.map((node, i) => {
      if (straight) return node;
      if (i === gi) return { ...node, ox: q0[0], oy: q0[1] };
      if (i === bi) return { ...node, ix: q2[0], iy: q2[1] };
      return node;
    });
    nodes.splice(gi + 1, 0, mid);
    return { ...s, nodes };
  });
}

/** Removes an anchor; a subpath left with no anchors goes too, and a closed one with one anchor opens. */
export function deleteNode(p: VectorPath, si: number, ni: number): VectorPath {
  return withSub(p, si, (s) => {
    const nodes = s.nodes.filter((_, i) => i !== ni);
    if (!nodes.length) return null;
    return { nodes, closed: s.closed && nodes.length > 1 };
  });
}

/** The same subpath drawn the other way round (so its first anchor becomes its last). */
export function reverseSub(s: SubPath): SubPath {
  return { ...s, nodes: [...s.nodes].reverse().map((n) => ({ ...n, ix: n.ox, iy: n.oy, ox: n.ix, oy: n.iy })) };
}

/** A smooth anchor made a corner (handles gone), or a corner's handles set by `pull` next. */
export function toCorner(n: PathNode): PathNode {
  return { ...n, ix: n.x, iy: n.y, ox: n.x, oy: n.y, smooth: false };
}

/** The point at 45° steps from (x0, y0) nearest to (x, y), for Shift. */
export function snap45(x0: number, y0: number, x: number, y: number): Pt {
  const dx = x - x0;
  const dy = y - y0;
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const len = Math.hypot(dx, dy) * Math.cos(Math.atan2(dy, dx) - a);
  return [x0 + Math.cos(a) * len, y0 + Math.sin(a) * len];
}
