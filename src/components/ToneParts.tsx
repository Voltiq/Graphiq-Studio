/* What the Levels and Curves dialogs share: the canvas preview, the histogram, the channel switch, triangle handles. */

import { useEffect, useMemo, useRef, useState } from "react";
import type { AdjustDef } from "../engine/adjust";
import type { Doc } from "../engine/document";
import { layerHistogram } from "../engine/histogram";
import { binHeights, channelBins, type Channel, type Histogram, type Lut } from "../engine/tone";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { finishAdjust, previewAdjust, type LivePreview } from "../state/adjust";
import { changed } from "../state/editor";
import { Segmented } from "./ui/Controls";

/** Shows `lut` on the canvas while the dialog is open; returns what OK calls to make it a history step. */
export function useLutPreview(doc: Doc, def: AdjustDef, lut: Lut, on: boolean): (state?: unknown) => void {
  const live = useRef<LivePreview | null>(null);
  const lutRef = useRef(lut);
  lutRef.current = lut;

  useEffect(() => {
    const p = previewAdjust(doc, def, {}, lutRef.current);
    if (!p) return;
    live.current = p;
    changed();
    return () => {
      p.dispose();
      live.current = null;
      changed();
    };
  }, [doc, def]);

  useEffect(() => {
    live.current?.set({}, on, lut);
    changed();
  }, [lut, on]);

  return (state?: unknown) => {
    // The preview stands down first, so the step is made from the layer's own tiles.
    live.current?.dispose();
    live.current = null;
    finishAdjust(def, {}, lutRef.current, state);
  };
}

/** The active layer's histogram (inside the selection), worked out just after the dialog shows. */
export function useHistogram(doc: Doc): Histogram | null {
  const [hist, setHist] = useState<Histogram | null>(null);
  useEffect(() => {
    const layer = doc.active;
    // An adjustment layer has no pixels: its dialog shows nothing behind the controls.
    if (!layer || layer.adjust) return;
    const timer = window.setTimeout(() => setHist(layerHistogram(doc, layer)), 0);
    return () => window.clearTimeout(timer);
  }, [doc]);
  return hist;
}

/** The histogram as a filled path in a box `w` wide and `h` high (0 at the bottom). */
export function histogramPath(hist: Histogram | null, channel: Channel, w = 256, h = 100): string {
  if (!hist || !hist.total) return "";
  const heights = binHeights(channelBins(hist, channel));
  const sx = w / 256;
  let d = `M0 ${h}`;
  heights.forEach((v, i) => {
    const y = (h - v * h).toFixed(1);
    d += `L${(i * sx).toFixed(2)} ${y}L${((i + 1) * sx).toFixed(2)} ${y}`;
  });
  return `${d}L${w} ${h}Z`;
}

export function HistogramPlot({ hist, channel }: { hist: Histogram | null; channel: Channel }) {
  const d = useMemo(() => histogramPath(hist, channel), [hist, channel]);
  return (
    <svg className={cx("histogram", `is-${channel}`)} viewBox="0 0 256 100" preserveAspectRatio="none" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export function ChannelPicker({ value, onChange }: { value: Channel; onChange: (c: Channel) => void }) {
  return (
    <Segmented<Channel>
      label={t("Channel")}
      size="compact"
      value={value}
      onChange={onChange}
      options={[
        { value: "rgb", label: "RGB" },
        { value: "r", label: t("Red") },
        { value: "g", label: t("Green") },
        { value: "b", label: t("Blue") },
      ]}
    />
  );
}

export type HandleKind = "black" | "grey" | "white";

/**
 * Triangle handles along a 0–255 track, as under a Levels histogram. A press on the track takes the
 * nearest handle to the pointer; arrows move the focused one (Shift by 10).
 */
export function Handles({
  values,
  kinds,
  labels,
  onChange,
}: {
  values: number[];
  kinds: HandleKind[];
  labels: string[];
  onChange: (i: number, v: number) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef<number | null>(null);
  const at = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    return Math.min(255, Math.max(0, ((clientX - r.left) / r.width) * 255));
  };
  return (
    <div
      ref={track}
      className="tone-handles"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const v = at(e.clientX);
        let best = 0;
        values.forEach((x, i) => {
          // On a tie (handles on top of each other), the one that can move that way.
          const d = Math.abs(x - v);
          const bd = Math.abs(values[best] - v);
          if (d < bd || (d === bd && v > x)) best = i;
        });
        dragging.current = best;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Not capturable (synthetic event).
        }
        (e.currentTarget.children[best] as HTMLElement | undefined)?.focus();
        onChange(best, v);
      }}
      onPointerMove={(e) => {
        if (dragging.current !== null) onChange(dragging.current, at(e.clientX));
      }}
      onPointerUp={() => (dragging.current = null)}
      onPointerCancel={() => (dragging.current = null)}
    >
      {values.map((v, i) => (
        <span
          key={i}
          role="slider"
          tabIndex={0}
          aria-label={labels[i]}
          aria-valuemin={0}
          aria-valuemax={255}
          aria-valuenow={Math.round(v)}
          className={cx("tone-handle", `is-${kinds[i]}`)}
          style={{ left: `${(v / 255) * 100}%` }}
          onKeyDown={(e) => {
            const d = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : 0;
            if (!d) return;
            e.preventDefault();
            e.stopPropagation();
            onChange(i, v + d * (e.shiftKey ? 10 : 1));
          }}
        >
          <svg viewBox="0 0 12 10" aria-hidden="true">
            <path d="M6 0.8L11.2 9.2H0.8Z" />
          </svg>
        </span>
      ))}
    </div>
  );
}
