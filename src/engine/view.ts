/*
 * View maths: fitting, zoom steps and zooming about a point. A view is the
 * zoom (device pixels per image pixel) and the image's top-left corner on the
 * viewport, in device pixels.
 */

import type { Doc, View } from "./document";

/** Zoom levels the keys and buttons step through, as in Photoshop. */
export const ZOOM_STEPS = [
  1 / 32, 1 / 24, 1 / 16, 1 / 12, 1 / 8, 1 / 6, 1 / 4, 1 / 3, 1 / 2, 2 / 3, 1, 1.5, 2, 3, 4, 5, 6, 7, 8, 12, 16, 24, 32, 48, 64,
];
export const MIN_ZOOM = ZOOM_STEPS[0];
export const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];

export function clampZoom(z: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

export function nextZoom(z: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOM_STEPS.find((s) => s > z * 1.001) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find((s) => s < z / 1.001) ?? MIN_ZOOM;
}

/** The whole image in the viewport with a margin, never above 100 % unless `upscale`. */
export function fitView(doc: Doc, width: number, height: number, margin: number, upscale = false): View {
  const zoom = clampZoom(Math.min((width - margin * 2) / doc.width, (height - margin * 2) / doc.height, upscale ? Infinity : 1));
  return { zoom, x: (width - doc.width * zoom) / 2, y: (height - doc.height * zoom) / 2 };
}

/** The view zoomed to `zoom`, keeping the image point under (sx, sy) where it is. */
export function zoomAbout(v: View, zoom: number, sx: number, sy: number): View {
  zoom = clampZoom(zoom);
  const ix = (sx - v.x) / v.zoom;
  const iy = (sy - v.y) / v.zoom;
  return { zoom, x: sx - ix * zoom, y: sy - iy * zoom };
}

/** Image coordinates of a viewport point. */
export function toImage(v: View, sx: number, sy: number): [number, number] {
  return [(sx - v.x) / v.zoom, (sy - v.y) / v.zoom];
}

/** Keeps at least `keep` device pixels of the image on screen, so it can't be lost off the edge. */
export function constrain(doc: Doc, v: View, width: number, height: number, keep = 64): View {
  const w = doc.width * v.zoom;
  const h = doc.height * v.zoom;
  const k = Math.min(keep, w, h);
  return { zoom: v.zoom, x: Math.min(width - k, Math.max(k - w, v.x)), y: Math.min(height - k, Math.max(k - h, v.y)) };
}

export function formatZoom(z: number): string {
  const pct = Math.round(z * 1000) / 10;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
}
