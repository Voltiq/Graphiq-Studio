import { useEffect, useRef } from "react";
import type { Doc, Layer } from "../engine/document";
import { thumbnail } from "../engine/renderer";

/**
 * Thumbnails are drawn one at a time, when the window is idle, and never while a button is held: a
 * thumbnail reads pixels back from the GPU, which stalls the frame (a drag would stutter every time).
 */
const queue = new Map<HTMLCanvasElement, () => void>();
let scheduled = false;
let held = 0;
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => (held = Date.now()), true);
  const up = () => {
    held = 0;
    if (queue.size) schedule();
  };
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", up, true);
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  const run = () => {
    scheduled = false;
    // Held (for less than a minute, in case a release was missed): wait for it.
    if (held && Date.now() - held < 60000) return;
    const next = queue.entries().next();
    if (next.done) return;
    const [canvas, draw] = next.value;
    queue.delete(canvas);
    draw();
    if (queue.size) schedule();
  };
  if ("requestIdleCallback" in window) requestIdleCallback(run, { timeout: 300 });
  else setTimeout(run, 30);
}

/** A small picture of a layer (or the whole image when `layer` is null), redrawn when it changes. */
export function Thumb({ doc, layer, rev, width, height, className }: { doc: Doc; layer: Layer | null; rev: number; width: number; height: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    queue.set(canvas, () => {
      if (!canvas.isConnected) return;
      const img = thumbnail(doc, layer, width, height);
      if (!img) return;
      canvas.width = img.width;
      canvas.height = img.height;
      canvas.getContext("2d")!.putImageData(img, 0, 0);
    });
    schedule();
    return () => {
      queue.delete(canvas);
    };
  }, [doc, layer, rev, width, height, doc.width, doc.height]);
  return <canvas ref={ref} className={className} style={{ aspectRatio: `${doc.width} / ${doc.height}` }} />;
}
