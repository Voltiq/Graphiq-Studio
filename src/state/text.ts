/*
 * Editing a text layer on the canvas: a live-layer session (see live.ts) whose description is the
 * text and its look, and whose name follows what it says.
 */

import type { Doc, Layer } from "../engine/document";
import { DEFAULT_TEXT, renderText, type TextSpec } from "../engine/text";
import { t } from "../lib/i18n";
import { app } from "./app";
import { beginLive, liveSession, LiveSession, settleLive, type Tiles } from "./live";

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

export function saveTextStyle() {
  try {
    localStorage.setItem(TEXT_KEY, JSON.stringify(textTool.style));
  } catch {
    // No storage: the settings last until the app closes.
  }
}

/** A layer name from what the text says: its first line, cut short. */
function nameFor(text: string): string {
  const line = text.trim().split("\n")[0].trim();
  return line.length > 32 ? `${line.slice(0, 31)}…` : line;
}

export class TextSession extends LiveSession<"text"> {
  private readonly followsName: boolean;

  private constructor(doc: Doc, layer: Layer, isNew: boolean) {
    super(doc, layer, isNew, "text");
    this.followsName = isNew || layer.name === nameFor(layer.text?.text ?? "");
  }

  /** Starts new text with its first line's top-left (for left-aligned text) at (x, y). */
  static create(doc: Doc, x: number, y: number): TextSession {
    const layer = LiveSession.blank(doc, t("Text"));
    const c = app.primary;
    layer.text = { ...textTool.style, text: "", x: Math.round(x), y: Math.round(y), color: [c.r, c.g, c.b, c.a] };
    return new TextSession(doc, layer, true);
  }

  static edit(doc: Doc, layer: Layer): TextSession | null {
    return layer.text ? new TextSession(doc, layer, false) : null;
  }

  protected render(spec: TextSpec): Tiles {
    return renderText(this.doc, spec);
  }

  protected isEmpty() {
    return !this.spec.text.trim();
  }

  protected labels() {
    return { add: t("Text"), edit: t("Edit text"), icon: "type" };
  }

  protected changed(patch: Partial<TextSpec>) {
    // The name follows what the text says (unless it was renamed).
    if (this.followsName && patch.text !== undefined) this.layer.name = nameFor(this.spec.text) || this.layer.name;
  }

  /** The look the option bar shows, written back to the tool's settings for the next text. */
  setStyle(patch: Partial<TextStyle & { color: TextSpec["color"] }>) {
    const { color: _color, ...style } = patch;
    Object.assign(textTool.style, style);
    saveTextStyle();
    this.update(patch);
  }
}

export function textSession(): TextSession | null {
  const s = liveSession();
  return s instanceof TextSession ? s : null;
}

export function beginText(s: TextSession | null): TextSession | null {
  return beginLive(s);
}

/** Commits the text being edited, if any. */
export function settleText(cancel = false) {
  if (textSession()) settleLive(cancel);
}
