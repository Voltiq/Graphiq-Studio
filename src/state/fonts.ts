/*
 * The fonts on this PC, for the text tool: listed once by Rust (from the font files themselves), with
 * the weights each family has. In a browser (the preview), a list of fonts Windows comes with.
 */

import { invoke } from "@tauri-apps/api/core";
import { IN_TAURI } from "../lib/api";
import { bump } from "./app";

export interface FontFamily {
  name: string;
  weights: number[];
  italic: boolean;
}

const WINDOWS_FONTS = ["Arial", "Bahnschrift", "Calibri", "Cambria", "Candara", "Comic Sans MS", "Consolas", "Constantia", "Corbel", "Courier New", "Ebrima", "Franklin Gothic Medium", "Gabriola", "Georgia", "Impact", "Ink Free", "Lucida Console", "Palatino Linotype", "Segoe Print", "Segoe Script", "Segoe UI", "Sitka Text", "Sylfaen", "Tahoma", "Times New Roman", "Trebuchet MS", "Verdana"];

export const fonts = { list: [] as FontFamily[], loading: false };

let started = false;

/** Starts listing the fonts (once); the list fills in when it's read. */
export function loadFonts() {
  if (started) return;
  started = true;
  if (!IN_TAURI) {
    fonts.list = WINDOWS_FONTS.map((name) => ({ name, weights: name === "Segoe UI" || name === "Arial" ? [300, 400, 600, 700] : [400, 700], italic: true }));
    return;
  }
  fonts.loading = true;
  invoke<FontFamily[]>("list_fonts")
    .then((list) => {
      fonts.list = list.length ? list : fonts.list;
    })
    .catch(() => {
      fonts.list = WINDOWS_FONTS.map((name) => ({ name, weights: [400, 700], italic: true }));
    })
    .finally(() => {
      fonts.loading = false;
      bump();
    });
}

export function familyOf(name: string): FontFamily | undefined {
  const n = name.toLowerCase();
  return fonts.list.find((f) => f.name.toLowerCase() === n);
}

export const WEIGHT_NAMES: Record<number, string> = {
  100: "Thin",
  200: "Extra light",
  300: "Light",
  400: "Regular",
  500: "Medium",
  600: "Semibold",
  700: "Bold",
  800: "Extra bold",
  900: "Black",
};
