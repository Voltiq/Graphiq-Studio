/*
 * The pen: pressure and tilt for brush strokes. Windows Ink comes with the pointer events; Wintab (for
 * tablets whose drivers don't give Ink, or have it off) comes from Rust as packets, joined here with
 * the pointer events by time. A pressure curve makes light touches count for more or less.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { IN_TAURI } from "../lib/api";
import { app, bump } from "./app";

export type PenInput = "ink" | "wintab";

interface Packet {
  pressure: number;
  tilt_x: number;
  tilt_y: number;
  buttons: number;
}

/** Wintab's state: whether it runs, and the tablet's name or why it doesn't. */
export const wintab = { on: false, starting: false, detail: "" };

let last: (Packet & { at: number }) | null = null;
let unlisten: (() => void) | null = null;

/** Starts or stops Wintab to match the setting. */
export async function applyPenInput() {
  if (!IN_TAURI) return;
  if (app.prefs.penInput !== "wintab") {
    if (wintab.on || unlisten) {
      unlisten?.();
      unlisten = null;
      await invoke("wintab_stop");
      wintab.on = false;
      wintab.detail = "";
      bump();
    }
    return;
  }
  if (wintab.on || wintab.starting) return;
  wintab.starting = true;
  bump();
  try {
    unlisten ??= await listen<Packet>("wintab-packet", (e) => {
      last = { ...e.payload, at: performance.now() };
    });
    const s = await invoke<{ on: boolean; detail: string }>("wintab_start");
    wintab.on = s.on;
    wintab.detail = s.detail;
  } catch (e) {
    wintab.on = false;
    wintab.detail = String(e);
  } finally {
    wintab.starting = false;
    bump();
  }
}

/** The app came to the front: Wintab's packets should come here again. */
export function penFocus() {
  if (IN_TAURI && wintab.on) void invoke("wintab_focus");
}

/** A Wintab packet from about when this event happened (packets come a few milliseconds apart). */
function fresh(): Packet | null {
  return wintab.on && last && performance.now() - last.at < 80 ? last : null;
}

/** Pressure 0–1 for a pointer event, through the curve: 1 for a mouse. */
export function penPressure(e: PointerEvent): number {
  let p: number;
  const w = fresh();
  if (w && (w.buttons & 1 || w.pressure > 0)) p = w.pressure;
  else if (e.pointerType === "mouse" || e.pressure === 0) return 1;
  else p = e.pressure;
  return curve(p, app.prefs.pressureCurve);
}

/** The pen's lean in degrees (across, down); null when it doesn't say. */
export function penTilt(e: PointerEvent): [number, number] | null {
  const w = fresh();
  if (w && (w.tilt_x || w.tilt_y)) return [w.tilt_x, w.tilt_y];
  return e.pointerType === "pen" && (e.tiltX || e.tiltY) ? [e.tiltX, e.tiltY] : null;
}

/**
 * The pressure curve: `soft` from −1 (light touches count for less: a firm pen) to 1 (they count for
 * more: a soft pen); 0 is straight.
 */
export function curve(p: number, soft: number): number {
  const x = Math.min(1, Math.max(0, p));
  return Math.pow(x, Math.pow(2, -soft * 1.5));
}
