/* Toasts: short messages in the corner. A tiny store any module can post to. */

export interface Toast {
  id: number;
  kind: "success" | "error" | "warning" | "info";
  title: string;
  description?: string;
  action?: { label: string; run: () => void };
}

let next = 1;
let toasts: Toast[] = [];
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((f) => f());

export function toast(t: Omit<Toast, "id">) {
  const item = { ...t, id: next++ };
  toasts = [...toasts.slice(-3), item];
  emit();
  window.setTimeout(() => dismiss(item.id), t.kind === "error" || t.action ? 9000 : 5000);
}

export function dismiss(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

export function subscribeToasts(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const getToasts = () => toasts;
