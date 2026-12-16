/*
 * The viewport: its size, and changes to the view of the document in it,
 * animated where they jump (fit, zoom steps) and immediate where they follow
 * the pointer (pan, wheel). The canvas component draws whenever `invalidate`
 * has been called or a view animation is running.
 */

import { frames, type Doc, type View } from "../engine/document";
import { constrain, fitView, nextZoom, zoomAbout } from "../engine/view";

export const viewport = { width: 1, height: 1, dpr: 1 };

let needsDraw = true;
let anim: { doc: Doc; from: View; to: View; start: number; ms: number } | null = null;
const listeners = new Set<() => void>();

export function invalidate() {
  needsDraw = true;
  frames.wake();
}

/** True once per change: the canvas calls it each frame. */
export function takeInvalidation(): boolean {
  const v = needsDraw;
  needsDraw = false;
  return v;
}

/** Called when the zoom or position changes, for the status readouts. */
export function onViewChange(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

const ease = (t: number) => 1 - Math.pow(1 - t, 3);

/** Advances a running animation; true while one runs. */
export function stepAnimation(now: number): boolean {
  if (!anim) return false;
  const t = Math.min(1, (now - anim.start) / anim.ms);
  const k = ease(t);
  const { from, to } = anim;
  // Zoom eases in log space, so it feels even at every scale; the anchor point stays put.
  const zoom = Math.exp(Math.log(from.zoom) + (Math.log(to.zoom) - Math.log(from.zoom)) * k);
  const f = from.zoom === to.zoom ? k : (zoom - from.zoom) / (to.zoom - from.zoom);
  anim.doc.view = { zoom, x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f };
  needsDraw = true;
  listeners.forEach((l) => l());
  if (t >= 1) anim = null;
  return true;
}

export function setView(doc: Doc, v: View, animate = false) {
  const to = constrain(doc, v, viewport.width, viewport.height);
  if (animate && doc.view && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    anim = { doc, from: { ...doc.view }, to, start: performance.now(), ms: 220 };
  } else {
    anim = null;
    doc.view = to;
  }
  // Wakes the frame loop too: it sleeps when nothing changes.
  invalidate();
  listeners.forEach((l) => l());
}

/** The view the document will end up with (the animation's end, when one runs). */
export function targetView(doc: Doc): View | null {
  return anim && anim.doc === doc ? anim.to : doc.view;
}

export function fit(doc: Doc, animate = true) {
  setView(doc, fitView(doc, viewport.width, viewport.height, 28 * viewport.dpr), animate);
}

export function actualSize(doc: Doc) {
  const v = targetView(doc) ?? fitView(doc, viewport.width, viewport.height, 0);
  setView(doc, zoomAbout(v, 1, viewport.width / 2, viewport.height / 2), true);
}

export function zoomStep(doc: Doc, dir: 1 | -1, at?: [number, number]) {
  const v = targetView(doc);
  if (!v) return;
  const [x, y] = at ?? [viewport.width / 2, viewport.height / 2];
  setView(doc, zoomAbout(v, nextZoom(v.zoom, dir), x, y), true);
}

export function zoomTo(doc: Doc, zoom: number) {
  const v = targetView(doc);
  if (v) setView(doc, zoomAbout(v, zoom, viewport.width / 2, viewport.height / 2), true);
}

/** The image pixel under a point on the page, if the active canvas is there. */
export function imageAt(doc: Doc, clientX: number, clientY: number): [number, number] | null {
  const el = document.querySelector(".viewport");
  if (!el || !doc.view) return null;
  const r = el.getBoundingClientRect();
  if (clientX < r.left || clientY < r.top || clientX >= r.right || clientY >= r.bottom) return null;
  const sx = (clientX - r.left) * viewport.dpr;
  const sy = (clientY - r.top) * viewport.dpr;
  return [(sx - doc.view.x) / doc.view.zoom, (sy - doc.view.y) / doc.view.zoom];
}
