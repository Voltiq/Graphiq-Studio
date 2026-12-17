import { useMemo, useRef, useState } from "react";
import { adjustState } from "../state/adjust";
import { ADJUST } from "../engine/adjust";
import type { Doc } from "../engine/document";
import { readPixel } from "../engine/renderer";
import { curvesLut, curveTable, isStraight, straightCurves, type Channel, type CurvePoints, type Curves } from "../engine/tone";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { closeDialog } from "../state/dialogs";
import { imageAt } from "../state/viewport";
import { Modal } from "./Modal";
import { ChannelPicker, histogramPath, useHistogram, useLutPreview } from "./ToneParts";
import { Button } from "./ui/Button";
import { Checkbox, NumberField } from "./ui/Controls";

let lastCurves: Curves | null = null;

const MAX_POINTS = 16;
/** Points keep at least this far apart in input. */
const GAP = 2;
/** How near (in 0–255 units) a press must be to take a point. */
const HIT = 9;
/** Dragged this far past the edge, a point between the ends is removed when let go. */
const OFF = 14;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const curvePath = (points: CurvePoints) => {
  const table = curveTable(points);
  let d = "";
  for (let x = 0; x < 256; x++) d += `${x ? "L" : "M"}${x} ${(255 - table[x]).toFixed(2)}`;
  return d;
};

/** Where `points[i]` may go: between its neighbours, and on the graph. */
function place(points: CurvePoints, i: number, x: number, y: number): [number, number] {
  const lo = i > 0 ? points[i - 1][0] + GAP : 0;
  const hi = i < points.length - 1 ? points[i + 1][0] - GAP : 255;
  return [clamp(Math.round(x), lo, hi), clamp(Math.round(y), 0, 255)];
}

/** Adds a point at (x, y) unless one is already that close in input; returns the curve and the point's index. */
function addPoint(points: CurvePoints, x: number, y: number): [CurvePoints, number] {
  const near = points.findIndex((p) => Math.abs(p[0] - x) < GAP);
  if (near >= 0) return [points, near];
  if (points.length >= MAX_POINTS || x <= points[0][0] || x >= points[points.length - 1][0]) {
    // Outside the ends or full: take the nearest point instead.
    let best = 0;
    points.forEach((p, i) => Math.abs(p[0] - x) < Math.abs(points[best][0] - x) && (best = i));
    return [points, best];
  }
  const next = [...points, [Math.round(x), clamp(Math.round(y), 0, 255)] as [number, number]].sort((a, b) => a[0] - b[0]);
  return [next, next.findIndex((p) => p[0] === Math.round(x))];
}

/**
 * Curves: a curve through points for the composite and each channel, over the layer's histogram.
 * Press the graph to add a point and drag it; drag a point off the graph or press Delete to remove
 * it; arrows nudge the selected one. A click on the picture adds a point at that pixel's tone.
 */
export function CurvesDialog({ doc }: { doc: Doc }) {
  const [curves, setCurves] = useState<Curves>(() => structuredClone(adjustState<Curves>(doc, ADJUST.curves) ?? lastCurves ?? straightCurves()));
  const [channel, setChannel] = useState<Channel>("rgb");
  const [selected, setSelected] = useState<number | null>(null);
  const [preview, setPreview] = useState(true);
  const hist = useHistogram(doc);
  const lut = useMemo(() => curvesLut(curves), [curves]);
  const apply = useLutPreview(doc, ADJUST.curves, lut, preview);
  const graph = useRef<SVGSVGElement>(null);
  const drag = useRef<{ i: number; off: boolean } | null>(null);

  const points = curves[channel];
  const sel = selected !== null && selected < points.length ? selected : null;
  const setPoints = (p: CurvePoints) => setCurves((c) => ({ ...c, [channel]: p }));
  const histPath = useMemo(() => histogramPath(hist, channel, 256, 256), [hist, channel]);
  const others = (["r", "g", "b"] as const).filter((c) => channel === "rgb" && !isStraight(curves[c]));

  const at = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = graph.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 255, 255 - ((e.clientY - r.top) / r.height) * 255];
  };

  const movePoint = (i: number, x: number, y: number) => {
    const next = points.map((p) => [...p]) as CurvePoints;
    next[i] = place(points, i, x, y);
    setPoints(next);
  };

  const removePoint = (i: number) => {
    if (i <= 0 || i >= points.length - 1) return;
    setPoints(points.filter((_, j) => j !== i));
    setSelected(null);
  };

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    graph.current?.focus();
    const [x, y] = at(e);
    let hit = -1;
    let best = HIT;
    points.forEach((p, i) => {
      const d = Math.hypot(p[0] - x, p[1] - y);
      if (d <= best) {
        best = d;
        hit = i;
      }
    });
    let next = points;
    if (hit < 0) {
      [next, hit] = addPoint(points, x, y);
      if (next !== points) setPoints(next);
    }
    setSelected(hit);
    drag.current = { i: hit, off: false };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Not capturable (synthetic event).
    }
  };

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    const [x, y] = at(e);
    d.off = d.i > 0 && d.i < points.length - 1 && (x < -OFF || x > 255 + OFF || y < -OFF || y > 255 + OFF);
    movePoint(d.i, x, y);
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.off) removePoint(d.i);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (sel === null) return;
    const step = e.shiftKey ? 10 : 1;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[e.key]) {
      e.preventDefault();
      e.stopPropagation();
      movePoint(sel, points[sel][0] + moves[e.key][0], points[sel][1] + moves[e.key][1]);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      removePoint(sel);
    }
  };

  const pick = (e: React.PointerEvent) => {
    const pos = imageAt(doc, e.clientX, e.clientY);
    const layer = doc.target?.adjust ? null : (doc.target ?? null);
    if (!pos || !doc.target) return;
    const px = readPixel(doc, pos[0], pos[1], layer);
    if (!px || !px[3]) return;
    const v = channel === "rgb" ? Math.round(px[0] * 0.299 + px[1] * 0.587 + px[2] * 0.114) : px[{ r: 0, g: 1, b: 2 }[channel]];
    const [next, i] = addPoint(points, v, curveTable(points)[v]);
    if (next !== points) setPoints(next);
    setSelected(i);
  };

  const finish = (ok: boolean) => {
    if (ok) {
      lastCurves = structuredClone(curves);
      apply(structuredClone(curves));
    }
    closeDialog();
  };

  return (
    <Modal
      title={t("Curves")}
      size="small"
      preview
      onOutsidePointer={pick}
      onClose={() => finish(false)}
      onSubmit={() => finish(true)}
      footer={
        <>
          <div className="modal-footer-start">
            <Checkbox checked={preview} onChange={setPreview}>
              {t("Preview")}
            </Checkbox>
          </div>
          <Button
            appearance="subtle"
            onClick={() => {
              setCurves(straightCurves());
              setSelected(null);
            }}
          >
            {t("Reset")}
          </Button>
          <Button appearance="subtle" onClick={() => finish(false)}>
            {t("Cancel")}
          </Button>
          <Button appearance="primary" onClick={() => finish(true)}>
            {t("OK")}
          </Button>
        </>
      }
    >
      <div className="tone-top">
        <ChannelPicker
          value={channel}
          onChange={(c) => {
            setChannel(c);
            setSelected(null);
          }}
        />
      </div>
      <svg
        ref={graph}
        className={cx("curve-graph", `is-${channel}`)}
        viewBox="0 0 255 255"
        tabIndex={0}
        role="application"
        aria-label={t("Curve")}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onKeyDown={onKey}
      >
        <path className="curve-hist" d={histPath} />
        {[64, 128, 191].map((v) => (
          <g key={v} className="curve-grid">
            <line x1={v} y1={0} x2={v} y2={255} />
            <line x1={0} y1={v} x2={255} y2={v} />
          </g>
        ))}
        <line className="curve-base" x1={0} y1={255} x2={255} y2={0} />
        {others.map((c) => (
          <path key={c} className={cx("curve-line", "is-faint", `is-${c}`)} d={curvePath(curves[c])} />
        ))}
        <path className={cx("curve-line", `is-${channel}`)} d={curvePath(points)} />
        {points.map((p, i) => (
          <rect key={i} className={cx("curve-point", i === sel && "is-selected")} x={p[0] - 3.5} y={255 - p[1] - 3.5} width={7} height={7} />
        ))}
      </svg>
      <div className="tone-fields curve-fields">
        <NumberField
          label={t("Input")}
          scrubLabel={t("Input")}
          value={sel !== null ? points[sel][0] : 0}
          disabled={sel === null}
          min={0}
          max={255}
          onChange={(v) => sel !== null && movePoint(sel, v, points[sel][1])}
          width="4.25rem"
        />
        <NumberField
          label={t("Output")}
          scrubLabel={t("Output")}
          value={sel !== null ? points[sel][1] : 0}
          disabled={sel === null}
          min={0}
          max={255}
          onChange={(v) => sel !== null && movePoint(sel, points[sel][0], v)}
          width="4.25rem"
        />
      </div>
      <p className="opt-hint tone-hint">{t("Click the graph to add a point, drag it off to remove it. Click the picture to add a point for its tone.")}</p>
    </Modal>
  );
}
