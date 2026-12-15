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
import { selectCommands, selectEllipse, selectLasso, selectRect, selectWand } from "../state/select";
import type { SelectMode } from "../engine/selection";
import { invalidate, onViewChange, setView, stepAnimation, takeInvalidation, targetView, viewport, zoomStep } from "../state/viewport";

const CHECKER = {
  dark: { light: [0.2, 0.215, 0.24] as [number, number, number], dark: [0.15, 0.16, 0.18] as [number, number, number] },
  light: { light: [1, 1, 1] as [number, number, number], dark: [0.87, 0.88, 0.9] as [number, number, number] },
};

type Drag =
  | { kind: "pan"; x: number; y: number; vx: number; vy: number }
  | { kind: "paint"; session: StrokeSession; label: string; icon: string }
  | { kind: "pick"; target: "primary" | "secondary"; composite: boolean }
  | { kind: "marquee"; shape: "rect" | "ellipse"; x0: number; y0: number; x1: number; y1: number; square: boolean; mode: SelectMode }
  | { kind: "lasso"; points: [number, number][]; mode: SelectMode }
  | { kind: "polygon"; points: [number, number][]; mode: SelectMode; hover: [number, number] | null };

/** The selection mode for a click: Ctrl adds, Alt subtracts; with the right button Ctrl inverts and Alt intersects (Paint.NET). */
function modeFor(e: { ctrlKey: boolean; altKey: boolean; button: number }): SelectMode {
  const right = e.button === 2;
  if (e.ctrlKey) return right ? "xor" : "add";
  if (e.altKey) return right ? "intersect" : "subtract";
  return app.select.mode;
}

/** A marquee's rectangle in image pixels, squared when asked, with whole-pixel corners for the rectangle. */
function marqueeRect(g: Extract<Drag, { kind: "marquee" }>) {
  let dx = g.x1 - g.x0;
  let dy = g.y1 - g.y0;
  if (g.square) {
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * m;
    dy = Math.sign(dy || 1) * m;
  }
  let x = Math.min(g.x0, g.x0 + dx);
  let y = Math.min(g.y0, g.y0 + dy);
  let w = Math.abs(dx);
  let h = Math.abs(dy);
  if (g.shape === "rect") {
    const x2 = Math.round(x + w);
    const y2 = Math.round(y + h);
    x = Math.round(x);
    y = Math.round(y);
    w = x2 - x;
    h = y2 - y;
  }
  return { x, y, w, h };
}

/**
 * The canvas: draws the active document on the GPU every frame something
 * changed, and turns pointer input into strokes, picks, pans and zooms.
 */
export function Viewport({ doc }: { doc: Doc }) {
  const host = useRef<HTMLDivElement>(null);
  const shadow = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const outline = useRef<SVGSVGElement>(null);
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
    let antsPhase = 0;
    let antsTimer = 0;
    const ANTS_MS = 60;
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
      // Marching ants: the dash moves a pixel every 60 ms while there is a selection. When nothing
      // else is happening the loop sleeps and a timer wakes it for the next step, rather than running every frame.
      const ants = !!d.selection && !app.quickMask;
      if (ants) {
        const phase = Math.floor(now / ANTS_MS);
        if (phase !== antsPhase) {
          antsPhase = phase;
          draw = true;
        }
        if (!raf && !antsTimer) {
          antsTimer = window.setTimeout(() => {
            antsTimer = 0;
            if (!raf) raf = requestAnimationFrame(frame);
          }, ANTS_MS - (now % ANTS_MS) + 1);
        }
      }
      if (!draw || !d.view) return;
      const theme = document.documentElement.dataset.theme === "light" ? CHECKER.light : CHECKER.dark;
      drawView(d, {
        width: viewport.width,
        height: viewport.height,
        dpr: viewport.dpr,
        checkerLight: theme.light,
        checkerDark: theme.dark,
        antsPhase,
        quickMask: app.quickMask,
      });
      drawOutline(d);
      placeShadow(d);
    };
    frames.wake = () => {
      idle = 0;
      if (!raf) raf = requestAnimationFrame(frame);
    };
    frames.wake();
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(antsTimer);
      frames.wake = () => {};
    };
  }, []);

  // Any change to the app (another tab, a layer shown or hidden, the theme) may change the picture.
  useEffect(() => frames.wake());

  useEffect(() => {
    invalidate();
    return onViewChange(() => placeShadow(activeDoc()));
  }, [doc]);

  const shadowKey = useRef("");
  function placeShadow(d: Doc | null) {
    const el = shadow.current;
    if (!el || !d?.view) return;
    // Only when the view moved: writing the same styles still costs a style pass.
    const key = `${Math.round(d.view.x)},${Math.round(d.view.y)},${d.view.zoom},${d.width},${d.height},${viewport.dpr}`;
    if (key === shadowKey.current) return;
    shadowKey.current = key;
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

  /** The shape being drawn by a selection tool, as a dashed outline over the canvas. */
  function drawOutline(d: Doc) {
    const el = outline.current;
    const g = drag.current;
    if (!el) return;
    if (!d.view || !g || (g.kind !== "marquee" && g.kind !== "lasso" && g.kind !== "polygon")) {
      if (el.classList.contains("is-drawing")) {
        el.classList.remove("is-drawing");
        el.querySelectorAll("path").forEach((p) => p.setAttribute("d", ""));
      }
      return;
    }
    const k = 1 / viewport.dpr;
    const v = d.view;
    const sx = (x: number) => ((v.x + x * v.zoom) * k).toFixed(1);
    const sy = (y: number) => ((v.y + y * v.zoom) * k).toFixed(1);
    let path = "";
    if (g.kind === "lasso" || g.kind === "polygon") {
      const pts = g.kind === "polygon" && g.hover ? [...g.points, g.hover] : g.points;
      path = pts.map(([x, y], i) => `${i ? "L" : "M"}${sx(x)} ${sy(y)}`).join("");
      if (pts.length > 2) path += "Z";
    } else {
      const r = marqueeRect(g);
      if (g.shape === "rect") path = `M${sx(r.x)} ${sy(r.y)}H${sx(r.x + r.w)}V${sy(r.y + r.h)}H${sx(r.x)}Z`;
      else {
        const rx = ((r.w / 2) * v.zoom * k).toFixed(1);
        const ry = ((r.h / 2) * v.zoom * k).toFixed(1);
        const cy = sy(r.y + r.h / 2);
        path = `M${sx(r.x)} ${cy}A${rx} ${ry} 0 1 0 ${sx(r.x + r.w)} ${cy}A${rx} ${ry} 0 1 0 ${sx(r.x)} ${cy}Z`;
      }
    }
    el.classList.add("is-drawing");
    el.querySelectorAll("path").forEach((p) => p.setAttribute("d", path));
  }

  function color(c: Rgba): [number, number, number, number] {
    return [c.r / 255, c.g / 255, c.b / 255, c.a];
  }

  /** Closes the polygon lasso into a selection (or drops it when it has too few corners). */
  function finishPolygon(apply: boolean) {
    const g = drag.current;
    const d = activeDoc();
    if (g?.kind !== "polygon") return;
    drag.current = null;
    if (d) {
      drawOutline(d);
      if (apply && g.points.length >= 3) selectLasso(d, g.points, g.mode);
    }
  }

  function onPointerDown(e: React.PointerEvent) {
    const d = activeDoc();
    if (!d?.view) return;
    const poly = drag.current;
    if (poly?.kind === "polygon") {
      if (e.button !== 0) return finishPolygon(e.button === 2);
      const [px, py] = toImage(d.view, ...local(e));
      const [fx, fy] = poly.points[0];
      // A double-click, or a click on the first corner, closes the shape.
      if (e.detail >= 2 || (poly.points.length > 2 && Math.hypot(px - fx, py - fy) * d.view.zoom < 8 * viewport.dpr)) return finishPolygon(true);
      poly.points.push([px, py]);
      drawOutline(d);
      return;
    }
    if (drag.current) return;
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
    if (tool === "magic-wand") {
      selectWand(d, ix, iy, modeFor(e), e.shiftKey || app.wand.global);
      return;
    }
    if (tool === "select-rect" || tool === "select-ellipse") {
      capture();
      drag.current = { kind: "marquee", shape: tool === "select-rect" ? "rect" : "ellipse", x0: ix, y0: iy, x1: ix, y1: iy, square: e.shiftKey, mode: modeFor(e) };
      drawOutline(d);
      return;
    }
    if (tool === "select-lasso" && app.select.lasso === "polygon" && e.button === 0) {
      drag.current = { kind: "polygon", points: [[ix, iy]], mode: modeFor(e), hover: null };
      drawOutline(d);
      return;
    }
    if (tool === "select-lasso") {
      capture();
      drag.current = { kind: "lasso", points: [[ix, iy]], mode: modeFor(e) };
      return;
    }
    const s = paintSettings(tool);
    const layer = d.active;
    if (!s || !layer) return;
    if (!layer.visible && !app.quickMask) {
      toast({ kind: "warning", title: t("The layer is hidden"), description: t("Show it to paint on it.") });
      return;
    }
    capture();
    const erase = tool === "eraser";
    const c = secondary ? app.secondary : app.primary;
    // Quick mask: painting selects, erasing (or the right button) deselects.
    const mask = app.quickMask;
    const mode = erase || (mask && secondary) ? 2 : 1;
    const session = new StrokeSession(d, layer.id, mode, color(c), s.opacity, {
      size: s.size,
      hardness: s.hardness,
      flow: s.flow,
      spacing: s.spacing,
      smoothing: s.smoothing,
      pressureSize: s.pressureSize,
      pressureFlow: s.pressureFlow,
      aliased: tool === "pencil",
    }, mask);
    const label = mask ? t("Quick mask") : tool === "eraser" ? t("Eraser") : tool === "pencil" ? t("Pencil") : t("Paintbrush");
    const icon = mask ? "square-dashed" : tool === "eraser" ? "eraser" : tool === "pencil" ? "pencil" : "brush";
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
    if (g.kind === "polygon") {
      g.hover = toImage(d.view, ...local(e));
      drawOutline(d);
      return;
    }
    if (g.kind === "marquee") {
      [g.x1, g.y1] = toImage(d.view, ...local(e));
      g.square = e.shiftKey;
      drawOutline(d);
      return;
    }
    const events = typeof e.nativeEvent.getCoalescedEvents === "function" ? e.nativeEvent.getCoalescedEvents() : [e.nativeEvent];
    for (const ev of events.length ? events : [e.nativeEvent]) {
      const [ix, iy] = toImage(d.view, ...local(ev));
      if (g.kind === "paint") g.session.add(ix, iy, pressureOf(ev));
      else if (g.kind === "lasso") {
        const last = g.points[g.points.length - 1];
        // A new point only once the pointer has moved a screen pixel.
        if (Math.hypot(ix - last[0], iy - last[1]) * d.view.zoom >= viewport.dpr) g.points.push([ix, iy]);
      } else pick(d, ix, iy);
    }
  }

  function onPointerUp() {
    const g = drag.current;
    if (g?.kind === "polygon") return;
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
    } else if (g.kind === "marquee") {
      drawOutline(d);
      const r = marqueeRect(g);
      // A click without a drag clears the selection (when replacing), like everywhere else.
      if (r.w * (d.view?.zoom ?? 1) < 2 || r.h * (d.view?.zoom ?? 1) < 2) {
        if (g.mode === "replace" && d.selection) selectCommands.none();
        return;
      }
      if (g.shape === "rect") selectRect(d, r, g.mode);
      else selectEllipse(d, r, g.mode);
    } else if (g.kind === "lasso") {
      drawOutline(d);
      if (g.points.length >= 3) selectLasso(d, g.points, g.mode);
      else if (g.mode === "replace" && d.selection) selectCommands.none();
    }
  }

  // While a polygon lasso is open, Enter closes it, Esc drops it and Backspace takes back the last corner.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const g = drag.current;
      if (g?.kind !== "polygon") return;
      if (e.key === "Enter") finishPolygon(true);
      else if (e.key === "Escape") finishPolygon(false);
      else if (e.key === "Backspace") {
        if (g.points.length > 1) g.points.pop();
        else return finishPolygon(false);
        const d = activeDoc();
        if (d) drawOutline(d);
      } else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // A tool change or another document drops an open polygon.
  useEffect(() => {
    if (drag.current?.kind === "polygon") finishPolygon(false);
  }, [app.tool, doc]);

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
      <svg ref={outline} className="select-outline" aria-hidden="true">
        <path className="select-outline-under" />
        <path className="select-outline-dash" />
      </svg>
    </div>
  );
}
