/*
 * Warp, the move tools' fifth handle mode: the lifted pixels on a 4 × 4 Bézier net. Drag a control
 * point, or the surface itself (the points nearby follow), or pick a preset and bend it.
 */

import { useSyncExternalStore } from "react";
import type { Doc } from "../engine/document";
import { Floating } from "../engine/floating";
import { netFromXf, netPoint, presetNet, pullNet, surfaceAt, type Net, type Pt, type WarpPreset } from "../engine/warp";
import { applyXf, IDENTITY, type Xf } from "../engine/xform";
import { t } from "../lib/i18n";
import { app, bump } from "./app";
import { changed } from "./editor";
import { floatFor } from "./transform";

let rev = 0;
const listeners = new Set<() => void>();
function notify() {
  rev++;
  listeners.forEach((l) => l());
}

/** Re-renders the caller when the warp changes. */
export function useWarp() {
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => rev,
  );
}

/** Where the box was when the warp began: presets bend it from there. */
const bases = new WeakMap<Floating, Xf>();

/** The floating pixels on a warp net, lifted and put on one first if need be. */
export function startWarp(doc: Doc): Floating | null {
  const f = floatFor(doc, app.tool !== "move-selection");
  if (!f) return null;
  if (!f.warp) {
    bases.set(f, f.xf);
    f.label = t("Warp");
    f.setWarp(netFromXf(f.box, f.xf));
    if (app.warp.preset !== "custom") f.setWarp(preset(f, app.warp.preset, app.warp.bend));
    notify();
  }
  return f;
}

function preset(f: Floating, kind: WarpPreset, bend: number): Net {
  const base = bases.get(f) ?? IDENTITY;
  // Bent in the box's own frame, then put where the box was.
  return presetNet(kind, bend, f.box, netFromXf(f.box, IDENTITY)).map(([x, y]) => applyXf(base, x, y));
}

/** Picks a preset, or changes its bend (-1 to 1). */
export function setPreset(doc: Doc, kind: WarpPreset, bend: number) {
  app.warp.preset = kind;
  app.warp.bend = bend;
  bump();
  const f = startWarp(doc);
  if (!f || kind === "custom") return;
  f.setWarp(preset(f, kind, bend));
  notify();
}

/** The net back to the plain box (as it was when the warp began). */
export function resetWarp(doc: Doc) {
  const f = doc.floating instanceof Floating ? doc.floating : null;
  if (!f?.warp) return;
  app.warp.preset = "custom";
  bump();
  f.setWarp(netFromXf(f.box, bases.get(f) ?? IDENTITY));
  notify();
}

export type WarpDrag = { point: number; net0: Net; start: Pt; f: Floating } | { uv: Pt; net0: Net; start: Pt; f: Floating };

/** A press at image point (x, y): on a control point (within `slack` image pixels), or on the surface. */
export function warpDown(doc: Doc, x: number, y: number, slack: number): WarpDrag | null {
  const f = startWarp(doc);
  if (!f?.warp) return null;
  const net = f.warp;
  let best = -1;
  let bestD = slack;
  net.forEach(([px, py], i) => {
    const d = Math.hypot(px - x, py - y);
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  });
  if (best >= 0) return { point: best, net0: net, start: [x, y], f };
  const uv = surfaceAt(net, x, y, slack);
  return uv ? { uv, net0: net, start: [x, y], f } : null;
}

/** What a press at (x, y) would grab, for the cursor. */
export function warpHit(doc: Doc, x: number, y: number, slack: number): boolean {
  const f = doc.floating instanceof Floating ? doc.floating : null;
  if (!f?.warp) return false;
  return f.warp.some(([px, py]) => Math.hypot(px - x, py - y) <= slack) || !!surfaceAt(f.warp, x, y, slack);
}

export function warpMove(d: WarpDrag, x: number, y: number) {
  const dx = x - d.start[0];
  const dy = y - d.start[1];
  const net = "point" in d ? d.net0.map((p, i) => (i === d.point ? ([p[0] + dx, p[1] + dy] as Pt) : p)) : pullNet(d.net0, d.uv[0], d.uv[1], [dx, dy]);
  if (app.warp.preset !== "custom") {
    // Dragged by hand: a preset no longer.
    app.warp.preset = "custom";
    bump();
  }
  d.f.setWarp(net);
  notify();
}

/** The point of the surface under (u, v), for tests and the overlay. */
export const warpPoint = netPoint;

/** Edit ▸ Warp: the move tool, with what's selected (or the layer) lifted onto a warp net. */
export function warpCommand(doc: Doc | null) {
  if (!doc) return;
  const f = doc.floating instanceof Floating ? doc.floating : null;
  // Pixels already lifted and transformed: warped from where they are.
  app.tool = f && !f.pixels ? "move-selection" : "move-pixels";
  app.transformMode = "warp";
  startWarp(doc);
  changed();
}
