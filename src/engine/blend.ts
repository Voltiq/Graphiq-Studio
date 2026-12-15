/*
 * Blend modes, in Photoshop's order and groups. The number is what the
 * compositing shader switches on, so it must never change for a mode that
 * exists (project files store the name, not the number).
 */

export type BlendMode =
  | "normal" | "dissolve"
  | "darken" | "multiply" | "color-burn" | "linear-burn" | "darker-color"
  | "lighten" | "screen" | "color-dodge" | "linear-dodge" | "lighter-color"
  | "overlay" | "soft-light" | "hard-light" | "vivid-light" | "linear-light" | "pin-light" | "hard-mix"
  | "difference" | "exclusion" | "subtract" | "divide"
  | "hue" | "saturation" | "color" | "luminosity";

export const BLEND_GROUPS: BlendMode[][] = [
  ["normal", "dissolve"],
  ["darken", "multiply", "color-burn", "linear-burn", "darker-color"],
  ["lighten", "screen", "color-dodge", "linear-dodge", "lighter-color"],
  ["overlay", "soft-light", "hard-light", "vivid-light", "linear-light", "pin-light", "hard-mix"],
  ["difference", "exclusion", "subtract", "divide"],
  ["hue", "saturation", "color", "luminosity"],
];

export const BLEND_MODES: BlendMode[] = BLEND_GROUPS.flat();

export const BLEND_INDEX: Record<BlendMode, number> = Object.fromEntries(BLEND_MODES.map((m, i) => [m, i])) as Record<BlendMode, number>;

/** English names; the interface passes them through t(). */
export const BLEND_NAMES: Record<BlendMode, string> = {
  normal: "Normal",
  dissolve: "Dissolve",
  darken: "Darken",
  multiply: "Multiply",
  "color-burn": "Colour burn",
  "linear-burn": "Linear burn",
  "darker-color": "Darker colour",
  lighten: "Lighten",
  screen: "Screen",
  "color-dodge": "Colour dodge",
  "linear-dodge": "Linear dodge (add)",
  "lighter-color": "Lighter colour",
  overlay: "Overlay",
  "soft-light": "Soft light",
  "hard-light": "Hard light",
  "vivid-light": "Vivid light",
  "linear-light": "Linear light",
  "pin-light": "Pin light",
  "hard-mix": "Hard mix",
  difference: "Difference",
  exclusion: "Exclusion",
  subtract: "Subtract",
  divide: "Divide",
  hue: "Hue",
  saturation: "Saturation",
  color: "Colour",
  luminosity: "Luminosity",
};

export function isBlendMode(s: unknown): s is BlendMode {
  return typeof s === "string" && s in BLEND_INDEX;
}
