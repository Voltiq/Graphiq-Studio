/*
 * Choices the Layers panel and the Layer properties dialog share: the blend
 * modes (a group adds Pass through) and the colour labels.
 */

import { BLEND_MODES, BLEND_NAMES, type BlendMode } from "../engine/blend";
import type { LabelColor, Layer, LayerProps } from "../engine/document";
import { t } from "../lib/i18n";

export type BlendChoice = BlendMode | "pass-through";

export function blendOptions(layer: Layer): { value: BlendChoice; label: string }[] {
  const modes = BLEND_MODES.map((m) => ({ value: m as BlendChoice, label: t(BLEND_NAMES[m]) }));
  return layer.children ? [{ value: "pass-through", label: t("Pass through") }, ...modes] : modes;
}

export const blendValue = (layer: Layer): BlendChoice => (layer.children && layer.passThrough ? "pass-through" : layer.blend);

/** The properties a blend choice sets. */
export function blendProps(layer: Layer, v: BlendChoice): LayerProps {
  if (v === "pass-through") return { passThrough: true };
  return layer.children ? { passThrough: false, blend: v } : { blend: v };
}

export const LABEL_NAMES: Record<LabelColor, string> = {
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  blue: "Blue",
  violet: "Violet",
  grey: "Grey",
};
