import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { StrokeSession } from "../engine/brush";
import { getGpu } from "../engine/context";
import { frames, type Doc } from "../engine/document";
import { drawView, processDirty, readPixel, visibleTiles } from "../engine/renderer";
import { toImage, zoomAbout } from "../engine/view";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { activeDoc, app, bump, paintSettings, rememberColor, type Rgba } from "../state/app";
import { afterEdit, changed } from "../state/editor";
import { pointer } from "../state/pointer";
import { invalidate, onViewChange, setView, stepAnimation, takeInvalidation, targetView, viewport, zoomStep } from "../state/viewport";

const CHECKER = {
  dark: { light: [0.2, 0.215, 0.24] as [number, number, number], dark: [0.15, 0.16, 0.18] as [number, number, number] },
  light: { light: [1, 1, 1] as [number, number, number], dark: [0.87, 0.88, 0.9] as [number, number, number] },
};

type Drag =
  | { kind: "pan"; x: number; y: number; vx: number; vy: number }
  | { kind: "paint"; session: StrokeSession; label: string; icon: string }
  | { kind: "pick"; target: "primary" | "secondary"; composite: boolean };

/**
 * The canvas: draws the active document on the GPU every frame something
 * changed, and turns pointer input into strokes, picks, pans and zooms.
 */
export function Viewport({ doc }: { doc: Doc }) {
  const host = useRef<HTMLDivElement>(null);
  const shadow = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [glError, setGlError] = useState<string | null>(null);

  // Put the shared canvas into this viewport and keep its size in step.
  useLayoutEffect(() => {
    let gpu;
    try {
      gpu = getGpu();
    } catch (e) {
      setGlError(String((e as Error).message));
      return;
    }
    const el = host.current!;
    el.prepend(gpu.canvas);
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const r = el.getBoundingClientRect();
      const w = Math.max(1, Math.round(r.width * dpr));
      const h = Math.max(1, Math.round(r.height * dpr));
      const d = activeDoc();
      // Keep the image centred where it was as the window resizes.
      if (d?.view && viewport.width > 1) {
        d.view = { ...d.view, x: d.view.x + (w - viewport.width) / 2, y: d.view.y + (h - viewport.height) / 2 };
      }
      viewport.width = w;
      viewport.height = h;
      viewport.dpr = dpr;
      gpu.canvas.width = w;
      gpu.canvas.height = h;
      gpu.canvas.style.width = `${r.width}px`;
      gpu.canvas.style.height = `${r.height}px`;
      invalidate();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    return () => ro.disconnect();
  }, []);

  // The frame loop. It runs while there is something to draw and sleeps after a few idle frames, so an
  // open image costs no CPU; new dirty tiles, view changes and app changes wake it.
  useEffect(() => {
    let raf = 0;
    let idle = 0;
    const frame = (now: number) => {
      raf = 0;
      const d = activeDoc();
      if (!d) return;
      const animating = stepAnimation(now);
      let draw = takeInvalidation() || animating;
      if (d.dirty.size) {
        processDirty(d, visibleTiles(d, viewport.width, viewport.height));
        draw = true;
      }
      idle = draw || d.dirty.size ? 0 : idle + 1;
      if (idle < 30) raf = requestAnimationFrame(frame);
      if (!draw || !d.view) return;
      const theme = document.documentElement.dataset.theme === "light" ? CHECKER.light : CHECKER.dark;
      drawView(d, { width: viewport.width, height: viewport.height, dpr: viewport.dpr, checkerLight: theme.light, checkerDark: theme.dark });
      placeShadow(d);
    };
    frames.wake = () => {
      idle = 0;
      if (!raf) raf = requestAnimationFrame(frame);
    };
    frames.wake();
    return () => {
      cancelAnimationFrame(raf);
      frames.wake = () => {};
    };
  }, []);

  // Any change to the app (another tab, a layer shown or hidden, the theme) may change the picture.
  useEffect(() => frames.wake());

  useEffect(() => {
    invalidate();
    return onViewChange(() => placeShadow(activeDoc()));
  }, [doc]);

  function placeShadow(d: Doc | null) {
    const el = shadow.current;
    if (!el || !d?.view) return;
    const k = 1 / viewport.dpr;
    el.style.transform = `translate(${Math.round(d.view.x) * k}px, ${Math.round(d.view.y) * k}px)`;
    el.style.width = `${d.width * d.view.zoom * k}px`;
    el.style.height = `${d.height * d.view.zoom * k}px`;
  }

  /** Device-pixel position of an event in the viewport. */
  function local(e: { clientX: number; clientY: number }): [number, number] {
    const r = host.current!.getBoundingClientRect();
    return [(e.clientX - r.left) * viewport.dpr, (e.clientY - r.top) * viewport.dpr];
  }

  function moveCursor(e: React.PointerEvent | PointerEvent) {
    const el = cursor.current;
    const d = activeDoc();
    if (!el || !d?.view) return;
    const [sx, sy] = local(e);
    const [ix, iy] = toImage(d.view, sx, sy);
    pointer.set(ix, iy, true);
    const s = paintSettings();
    if (!s) {
      el.style.display = "none";
      return;
    }
    const size = Math.max(1, (s.size * d.view.zoom) / viewport.dpr);
    el.style.display = "block";
    el.style.width = el.style.height = `${size}px`;
    el.style.transform = `translate(${sx / viewport.dpr - size / 2}px, ${sy / viewport.dpr - size / 2}px)`;
    el.classList.toggle("is-tiny", size < 6);
  }

  function color(c: Rgba): [number, number, number, number] {
    return [c.r / 255, c.g / 255, c.b / 255, c.a];
  }

  function onPointerDown(e: React.PointerEvent) {
    const d = activeDoc();
    if (!d?.view || drag.current) return;
    host.current!.focus({ preventScroll: true });
    const tool = app.tool;
    const [sx, sy] = local(e);
    const [ix, iy] = toImage(d.view, sx, sy);
    const capture = () => {
      try {
        host.current!.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointer: no capture.
      }
    };

    if (e.button === 1 || tool === "pan") {
      e.preventDefault();
      capture();
      drag.current = { kind: "pan", x: e.clientX, y: e.clientY, vx: d.view.x, vy: d.view.y };
      host.current!.classList.add("is-grabbing");
      return;
    }
    if (e.button !== 0 && e.button !== 2) return;
    const secondary = e.button === 2;

    if (tool === "zoom") {
      zoomStep(d, secondary || e.altKey ? -1 : 1, [sx, sy]);
      return;
    }
    if (tool === "picker") {
      capture();
      drag.current = { kind: "pick", target: secondary ? "secondary" : "primary", composite: e.ctrlKey };
      pick(d, ix, iy);
      return;
    }
    const s = paintSettings(tool);
    const layer = d.active;
    if (!s || !layer) return;
    if (!layer.visible) {
      toast({ kind: "warning", title: t("The layer is hidden"), description: t("Show it to paint on it.") });
      return;
    }
    capture();
    const erase = tool === "eraser";
    const c = secondary ? app.secondary : app.primary;
    const session = new StrokeSession(d, layer.id, erase ? 2 : 1, color(c), erase ? s.opacity : s.opacity, {
      size: s.size,
      hardness: s.hardness,
      flow: s.flow,
      spacing: s.spacing,
      smoothing: s.smoothing,
      pressureSize: s.pressureSize,
      pressureFlow: s.pressureFlow,
      aliased: tool === "pencil",
    });
    const label = tool === "eraser" ? t("Eraser") : tool === "pencil" ? t("Pencil") : t("Paintbrush");
    const icon = tool === "eraser" ? "eraser" : tool === "pencil" ? "pencil" : "brush";
    drag.current = { kind: "paint", session, label, icon };
    session.add(ix, iy, pressureOf(e.nativeEvent));
  }

  function pressureOf(e: PointerEvent) {
    return e.pointerType === "mouse" || e.pressure === 0 ? 1 : e.pressure;
  }

  function pick(d: Doc, ix: number, iy: number) {
    const g = drag.current;
    if (g?.kind !== "pick") return;
    const px = readPixel(d, ix, iy, g.composite ? null : d.active ?? null);
    if (!px) return;
    app[g.target] = { r: px[0], g: px[1], b: px[2], a: Math.round((px[3] / 255) * 100) / 100 };
    bump();
  }

  function onPointerMove(e: React.PointerEvent) {
    moveCursor(e);
    const g = drag.current;
    const d = activeDoc();
    if (!g || !d?.view) return;
    if (g.kind === "pan") {
      const k = viewport.dpr;
      setView(d, { zoom: d.view.zoom, x: g.vx + (e.clientX - g.x) * k, y: g.vy + (e.clientY - g.y) * k });
      return;
    }
    const events = typeof e.nativeEvent.getCoalescedEvents === "function" ? e.nativeEvent.getCoalescedEvents() : [e.nativeEvent];
    for (const ev of events.length ? events : [e.nativeEvent]) {
      const [ix, iy] = toImage(d.view, ...local(ev));
      if (g.kind === "paint") g.session.add(ix, iy, pressureOf(ev));
      else pick(d, ix, iy);
    }
  }

  function onPointerUp() {
    const g = drag.current;
    drag.current = null;
    host.current?.classList.remove("is-grabbing");
    const d = activeDoc();
    if (!g || !d) return;
    if (g.kind === "paint") {
      g.session.end(g.label, g.icon);
      d.touch();
      afterEdit();
      changed();
    } else if (g.kind === "pick") {
      rememberColor(app[g.target]);
      bump();
    }
  }

  // Wheel: scroll, Shift+wheel sideways, Ctrl+wheel (and touchpad pinch) zooms about the pointer.
  useEffect(() => {
    const el = host.current!;
    const onWheel = (e: WheelEvent) => {
      const d = activeDoc();
      if (!d?.view) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
      const v = targetView(d) ?? d.view;
      if (e.ctrlKey || e.metaKey) {
        const [sx, sy] = local(e);
        const factor = Math.exp(-e.deltaY * unit * 0.0022);
        setView(d, zoomAbout(d.view, v.zoom * factor, sx, sy));
      } else {
        const dx = (e.shiftKey ? e.deltaY : e.deltaX) * unit * viewport.dpr;
        const dy = (e.shiftKey ? 0 : e.deltaY) * unit * viewport.dpr;
        setView(d, { zoom: d.view.zoom, x: d.view.x - dx, y: d.view.y - dy });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const tool = app.tool;
  // Switching to a tool without a brush (Space for pan, say) hides the brush outline at once.
  useEffect(() => {
    if (!paintSettings(tool) && cursor.current) cursor.current.style.display = "none";
  }, [tool]);
  if (glError) {
    return (
      <div className="viewport viewport-error">
        <p>{glError}</p>
      </div>
    );
  }
  return (
    <div
      ref={host}
      className={`viewport tool-${tool}`}
      tabIndex={-1}
      role="application"
      aria-label={t("Canvas: {0}", doc.name)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => {
        if (cursor.current) cursor.current.style.display = "none";
        pointer.set(0, 0, false);
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div ref={shadow} className="art-shadow" aria-hidden="true" />
      <div ref={cursor} className="brush-cursor" aria-hidden="true" />
    </div>
  );
}
