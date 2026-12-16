/*
 * Text layers: what a text layer says and how it looks (its spec), laid out in lines and drawn into the
 * layer's tiles. The layer keeps the spec, so the text stays editable; anything that changes its pixels
 * some other way (a brush, a filter) turns it into an ordinary layer.
 *
 * Lines are laid out the way CSS lays out a textarea with the same font, size, letter-spacing and
 * line-height (half the leading above each line, half below), so the editing caret sits on the text.
 */

import type { Doc } from "./document";
import { tilesFromSource } from "./renderer";
import type { Tile } from "./tile";

export type TextAlign = "left" | "center" | "right";

export interface TextSpec {
  text: string;
  /** A font family on this PC. */
  font: string;
  /** In image pixels. */
  size: number;
  /** 100–900. */
  weight: number;
  italic: boolean;
  /** Thousandths of the size, added after each letter. */
  tracking: number;
  /** Line height as a multiple of the size. */
  leading: number;
  align: TextAlign;
  /** Straight RGB, 0–255, and opacity 0–1. */
  color: [number, number, number, number];
  /** The point the lines align to (their left end, middle or right end), and the top of the first line. */
  x: number;
  y: number;
}

export interface TextLayout {
  lines: { text: string; width: number }[];
  lineHeight: number;
  /** From a line's top to its baseline. */
  baseline: number;
  /** The text's box in image pixels (lines only, without overhangs). */
  left: number;
  top: number;
  width: number;
  height: number;
}

let measurer: OffscreenCanvasRenderingContext2D | null = null;

function context(w = 1, h = 1): OffscreenCanvasRenderingContext2D {
  const c = new OffscreenCanvas(w, h);
  return c.getContext("2d")!;
}

/** The CSS font for a spec. Family names are quoted, so names with spaces or digits work. */
export function fontString(s: Pick<TextSpec, "font" | "size" | "weight" | "italic">): string {
  return `${s.italic ? "italic " : ""}${s.weight} ${s.size}px "${s.font.replace(/"/g, "")}", sans-serif`;
}

function style(ctx: OffscreenCanvasRenderingContext2D, s: TextSpec) {
  ctx.font = fontString(s);
  ctx.letterSpacing = `${(s.tracking / 1000) * s.size}px`;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
}

export function layoutText(s: TextSpec): TextLayout {
  measurer ??= context();
  style(measurer, s);
  const m = measurer.measureText("Hg");
  const ascent = m.fontBoundingBoxAscent ?? s.size * 0.8;
  const descent = m.fontBoundingBoxDescent ?? s.size * 0.2;
  const lineHeight = s.size * s.leading;
  const baseline = (lineHeight - (ascent + descent)) / 2 + ascent;
  const lines = s.text.split("\n").map((text) => ({ text, width: measurer!.measureText(text).width }));
  const width = Math.max(0, ...lines.map((l) => l.width));
  const left = s.align === "left" ? s.x : s.align === "center" ? s.x - width / 2 : s.x - width;
  return { lines, lineHeight, baseline, left, top: s.y, width, height: lines.length * lineHeight };
}

/** Where a line starts, for the alignment. */
function lineX(s: TextSpec, width: number): number {
  return s.align === "left" ? s.x : s.align === "center" ? s.x - width / 2 : s.x - width;
}

/** The text drawn into tiles of its own (null where it has nothing). */
export function renderText(doc: Doc, s: TextSpec): (Tile | null)[] {
  const lay = layoutText(s);
  // Room for letters that reach past their advance (italics, swashes, accents above capitals).
  const pad = Math.ceil(s.size * 0.6) + 2;
  const ox = Math.floor(lay.left) - pad;
  const oy = Math.floor(lay.top) - pad;
  const w = Math.ceil(lay.width) + pad * 2 + 2;
  const h = Math.ceil(lay.height) + pad * 2 + 2;
  // Only the part over the image is drawn.
  const cx0 = Math.max(ox, 0);
  const cy0 = Math.max(oy, 0);
  const cw = Math.min(ox + w, doc.width) - cx0;
  const ch = Math.min(oy + h, doc.height) - cy0;
  if (cw <= 0 || ch <= 0 || !s.text.trim()) return new Array(doc.tileCount).fill(null);
  const ctx = context(cw, ch);
  style(ctx, s);
  const [r, g, b, a] = s.color;
  ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a})`;
  lay.lines.forEach((line, i) => {
    if (line.text) ctx.fillText(line.text, lineX(s, line.width) - cx0, s.y + i * lay.lineHeight + lay.baseline - cy0);
  });
  return tilesFromSource(doc, ctx.canvas, cw, ch, cx0, cy0);
}

/** Whether an image point is on the text's box (with a little slack around it). */
export function hitsText(s: TextSpec, x: number, y: number, slack = 0): boolean {
  const l = layoutText(s);
  const w = Math.max(l.width, s.size * 0.5);
  const left = s.align === "left" ? l.left : s.align === "center" ? s.x - w / 2 : s.x - w;
  return x >= left - slack && x <= left + w + slack && y >= l.top - slack && y <= l.top + l.height + slack;
}

export const DEFAULT_TEXT: Omit<TextSpec, "text" | "x" | "y" | "color"> = {
  font: "Segoe UI",
  size: 72,
  weight: 400,
  italic: false,
  tracking: 0,
  leading: 1.2,
  align: "left",
};
