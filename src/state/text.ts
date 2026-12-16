/*
 * Editing a text layer on the canvas. A session holds the layer as it was, redraws it on every change
 * (without history, so typing is quick), and on commit puts the whole edit in the history as one
 * step: a new text layer, or the text's old look and new look. Cancelling puts the layer back.
 */

import { addLayerStep, commit as commitStep, newLayer, nextLayerName, type Doc, type Layer } from "../engine/document";
import type { Step } from "../engine/history";
import { DEFAULT_TEXT, renderText, type TextSpec } from "../engine/text";
import type { Tile } from "../engine/tile";
import { t } from "../lib/i18n";
import { app, bump } from "./app";
import { invalidate } from "./viewport";

type Tiles = (Tile | null)[];

const retainAll = (tiles: Tiles) => tiles.map((x) => x?.retain() ?? null);
const releaseAll = (tiles: Tiles) => tiles.forEach((x) => x?.release());

/** The text tool's settings: the look new text starts with (and the option bar edits). */
export const TEXT_KEY = "graphiq-studio.text";

export type TextStyle = Omit<TextSpec, "text" | "x" | "y" | "color">;

function savedStyle(): TextStyle {
  try {
    const raw = localStorage.getItem(TEXT_KEY);
    if (raw) return { ...DEFAULT_TEXT, ...JSON.parse(raw) };
  } catch {
    // Defaults.
  }
  return { ...DEFAULT_TEXT };
}

export const textTool = { style: savedStyle() };

function saveStyle() {
  try {
    localStorage.setItem(TEXT_KEY, JSON.stringify(textTool.style));
  } catch {
    // No storage: the settings last until the app closes.
  }
}

/** Puts the text layer's tiles and spec in place, and asks for a redraw. */
function show(doc: Doc, layer: Layer, tiles: Tiles, text: TextSpec | undefined) {
  doc.markLayerDirty(layer);
  layer.tiles = tiles;
  layer.text = text;
  layer.rev++;
  doc.markLayerDirty(layer);
  doc.touch();
}

/** The step from one look of a text layer to another. Holds its own reference to both sets of tiles. */
function textStep(doc: Doc, layer: Layer, before: Tiles, beforeText: TextSpec | undefined, beforeName: string, after: Tiles, afterText: TextSpec): Step {
  const afterName = layer.name;
  const put = (tiles: Tiles, text: TextSpec | undefined, name: string) => {
    const l = doc.layer(layer.id) ?? layer;
    const old = l.tiles;
    l.name = name;
    show(doc, l, retainAll(tiles), text);
    releaseAll(old);
  };
  return {
    label: t("Edit text"),
    icon: "type",
    undo: () => put(before, beforeText, beforeName),
    redo: () => put(after, afterText, afterName),
    dispose: () => {
      releaseAll(before);
      releaseAll(after);
    },
  };
}

export class TextSession {
  /** Bumps on every change, for the editor on the canvas. */
  rev = 0;
  private readonly before: Tiles;
  private readonly beforeText: TextSpec | undefined;
  private readonly index: number;
  private readonly prevActive: number;
  private readonly followsName: boolean;
  private readonly beforeName: string;

  private constructor(
    readonly doc: Doc,
    readonly layer: Layer,
    readonly isNew: boolean,
  ) {
    this.prevActive = doc.activeId;
    if (isNew) {
      this.index = doc.layers.indexOf(doc.active!) + 1;
      doc.layers.splice(this.index, 0, layer);
      this.before = layer.tiles;
    } else {
      this.index = doc.layers.indexOf(layer);
      // The session keeps the layer's old tiles; the layer gets a reference of its own.
      this.before = layer.tiles;
      layer.tiles = retainAll(layer.tiles);
    }
    this.beforeText = layer.text;
    this.followsName = isNew || layer.name === nameFor(layer.text?.text ?? "");
    this.beforeName = layer.name;
    doc.activeId = layer.id;
  }

  get spec(): TextSpec {
    return this.layer.text!;
  }

  /** Starts new text with its first line's top-left (for left-aligned text) at (x, y). */
  static create(doc: Doc, x: number, y: number): TextSession {
    const layer = newLayer(doc, nextLayerName(doc, t("Text")));
    const c = app.primary;
    layer.text = { ...textTool.style, text: "", x: Math.round(x), y: Math.round(y), color: [c.r, c.g, c.b, c.a] };
    return new TextSession(doc, layer, true);
  }

  static edit(doc: Doc, layer: Layer): TextSession | null {
    return layer.text ? new TextSession(doc, layer, false) : null;
  }

  /** Changes the text or its look, and redraws it. */
  update(patch: Partial<TextSpec>) {
    const spec = { ...this.spec, ...patch };
    const old = this.layer.tiles;
    show(this.doc, this.layer, renderText(this.doc, spec), spec);
    releaseAll(old);
    // The name follows what the text says (unless it was renamed).
    if (this.followsName && patch.text !== undefined) this.layer.name = nameFor(spec.text) || (this.isNew ? nextLayerName(this.doc, t("Text")) : this.layer.name);
    this.rev++;
    invalidate();
    bump();
  }

  /** The look the option bar shows, written back to the tool's settings for the next text. */
  setStyle(patch: Partial<TextStyle & { color: TextSpec["color"] }>) {
    const { color, ...style } = patch;
    Object.assign(textTool.style, style);
    saveStyle();
    this.update(patch);
  }

  /** Puts the edit in the history (or, for empty new text, drops the layer). */
  commit() {
    if (session !== this) return;
    session = null;
    const { doc, layer } = this;
    if (!this.spec.text.trim()) {
      // Empty text: new text goes away; emptied text goes back to what it said.
      this.revert();
      return;
    }
    if (this.isNew) {
      doc.layers.splice(doc.layers.indexOf(layer), 1);
      doc.activeId = this.prevActive;
      const step = addLayerStep(doc, layer, this.index, t("Text"));
      step.icon = "type";
      commitStep(doc, step);
    } else if (this.changed()) {
      commitStep(doc, textStep(doc, layer, this.before, this.beforeText, this.beforeName, retainAll(layer.tiles), this.spec));
    } else {
      releaseAll(this.before);
    }
    invalidate();
    bump();
  }

  /** Puts the layer back as it was. */
  cancel() {
    if (session !== this) return;
    session = null;
    this.revert();
  }

  private revert() {
    const { doc, layer } = this;
    if (this.isNew) {
      doc.markLayerDirty(layer);
      doc.layers.splice(doc.layers.indexOf(layer), 1);
      releaseAll(layer.tiles);
      layer.tiles = layer.tiles.map(() => null);
      doc.activeId = this.prevActive;
      doc.touch();
    } else {
      const old = layer.tiles;
      layer.name = this.beforeName;
      show(doc, layer, this.before, this.beforeText);
      releaseAll(old);
    }
    invalidate();
    bump();
  }

  private changed(): boolean {
    const a = this.beforeText;
    const b = this.spec;
    return !a || (Object.keys(b) as (keyof TextSpec)[]).some((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  }
}

/** A layer name from what the text says: its first line, cut short. */
function nameFor(text: string): string {
  const line = text.trim().split("\n")[0].trim();
  return line.length > 32 ? `${line.slice(0, 31)}…` : line;
}

let session: TextSession | null = null;

export function textSession(): TextSession | null {
  return session;
}

export function beginText(s: TextSession | null): TextSession | null {
  session?.commit();
  session = s;
  bump();
  return s;
}

/** Commits the text being edited, if any (anything else that changes the document does this first). */
export function settleText(cancel = false) {
  if (cancel) session?.cancel();
  else session?.commit();
}
