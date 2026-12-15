/* Where the pointer is over the image, for the status bar: its own small store, so moving the mouse never re-renders the app. */

import { useSyncExternalStore } from "react";

let state = { x: 0, y: 0, inside: false };
const listeners = new Set<() => void>();

export const pointer = {
  set(x: number, y: number, inside: boolean) {
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    if (fx === state.x && fy === state.y && inside === state.inside) return;
    state = { x: fx, y: fy, inside };
    listeners.forEach((l) => l());
  },
};

export function usePointer() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    () => state,
  );
}
