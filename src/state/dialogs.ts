/*
 * Which dialog is open. One at a time (questions can open over another), held
 * in a tiny store so commands anywhere can open them.
 */

import { useSyncExternalStore } from "react";

export type Dialog =
  | { kind: "new" }
  | { kind: "export"; docId: number }
  | { kind: "layer-props"; docId: number; layerId: number }
  | { kind: "fill"; docId: number; layerId: number }
  | { kind: "style"; docId: number; layerId: number; focus?: import("../engine/document").EffectKind }
  | { kind: "settings"; section?: "general" | "updates" }
  | { kind: "shortcuts" }
  | { kind: "about" }
  | { kind: "gradient" }
  | { kind: "refine"; docId: number; op: import("../engine/refine").RefineOp }
  | { kind: "color-range"; docId: number }
  | { kind: "image-size"; docId: number }
  | { kind: "canvas-size"; docId: number }
  | { kind: "rotate-image"; docId: number }
  | { kind: "rotate-zoom"; docId: number }
  | { kind: "liquify"; docId: number }
  | { kind: "adjust"; docId: number; id: import("../engine/adjust").AdjustId }
  /** `live`: changing a layer's live filter. */
  | { kind: "filter"; docId: number; id: import("../engine/filter").FilterId; live?: { layerId: number; index: number } };

export interface Question {
  title: string;
  body: string;
  /** Buttons, the first is the default; `danger` paints it red. */
  buttons: { id: string; label: string; appearance?: "primary" | "danger" | "default" | "subtle" }[];
  resolve: (id: string) => void;
}

let dialog: Dialog | null = null;
let question: Question | null = null;
let rev = 0;
const listeners = new Set<() => void>();
const emit = () => {
  rev++;
  listeners.forEach((l) => l());
};

export function openDialog(d: Dialog) {
  dialog = d;
  emit();
}

export function closeDialog() {
  dialog = null;
  emit();
}

/** Asks a question in the app's own dialog; resolves to the button chosen ("cancel" for Escape). */
export function ask(q: Omit<Question, "resolve">): Promise<string> {
  return new Promise((resolve) => {
    question = {
      ...q,
      resolve: (id) => {
        question = null;
        emit();
        resolve(id);
      },
    };
    emit();
  });
}

export function useDialogs() {
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => rev,
  );
  return { dialog, question };
}

export function dialogOpen() {
  return dialog !== null || question !== null;
}
