import { ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Doc } from "../engine/document";
import { compositeHistogram } from "../engine/histogram";
import { readPixel } from "../engine/renderer";
import type { Selection } from "../engine/selection";
import type { Histogram } from "../engine/tone";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { usePointer } from "../state/pointer";
import { histogramPath } from "./ToneParts";
import { Select } from "./ui/Select";

type Mode = "rgb" | "luma" | "r" | "g" | "b";
const KEY = "graphiq-studio.histogram";

function load(): { open: boolean; mode: Mode } {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "");
    if (typeof v.open === "boolean" && ["rgb", "luma", "r", "g", "b"].includes(v.mode)) return v;
  } catch {
    // Nothing saved yet.
  }
  return { open: true, mode: "rgb" };
}

/** Once the picture has stayed the same this long, the histogram is counted again. */
const SETTLE_MS = 250;

const bins = (h: Histogram, m: Mode) => (m === "rgb" || m === "luma" ? h.luma : h[m]);

function stats(b: Uint32Array) {
  let n = 0;
  let sum = 0;
  let sq = 0;
  for (let v = 0; v < 256; v++) {
    n += b[v];
    sum += b[v] * v;
    sq += b[v] * v * v;
  }
  if (!n) return null;
  const mean = sum / n;
  let acc = 0;
  let median = 0;
  while (median < 255 && (acc += b[median]) < n / 2) median++;
  return { mean, median, sd: Math.sqrt(Math.max(0, sq / n - mean * mean)) };
}

/**
 * The picture's histogram as shown on the canvas (all layers, inside the selection, adjustments being
 * previewed included), counted again once the picture settles. Markers show the pixel under the pointer;
 * hovering the graph reads out a level.
 */
export function HistogramPanel({ doc }: { doc: Doc }) {
  const [view, setView] = useState(load);
  const [hist, setHist] = useState<Histogram | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const pointer = usePointer();
  const plot = useRef<SVGSVGElement>(null);

  useEffect(() => localStorage.setItem(KEY, JSON.stringify(view)), [view]);

  // Watches the composite: counts again when it has changed and then stayed put (not mid-drag).
  useEffect(() => {
    if (!view.open) return;
    let counted = -1;
    let countedSel: Selection | null | undefined;
    let pending = -1;
    setHist(null);
    const timer = window.setInterval(() => {
      const version = doc.compVersion;
      if (doc.dirty.size || (version === counted && doc.selection === countedSel)) return;
      if (version !== pending) {
        pending = version;
        return;
      }
      counted = version;
      countedSel = doc.selection;
      setHist(compositeHistogram(doc));
    }, SETTLE_MS);
    return () => window.clearInterval(timer);
  }, [doc, view.open]);

  // A pixel read waits for the GPU, so it happens when the pointer moves or the count is redone, never on
  // every render (the app renders for each step of a slider).
  const under = useMemo(
    () => (view.open && pointer.inside && !doc.dirty.size ? readPixel(doc, pointer.x, pointer.y, null) : null),
    [doc, view.open, pointer, hist],
  );
  const shown = hist && hist.total ? hist : null;
  const s = useMemo(() => (shown ? stats(bins(shown, view.mode)) : null), [shown, view.mode]);
  const paths = useMemo(() => {
    if (!shown) return [];
    if (view.mode === "rgb") return (["r", "g", "b"] as const).map((c) => ({ c, d: histogramPath(shown, c) }));
    return [{ c: view.mode, d: histogramPath(shown, view.mode === "luma" ? "rgb" : view.mode) }];
  }, [shown, view.mode]);

  const markers: { c: string; v: number }[] = [];
  if (under && under[3]) {
    const luma = Math.round(under[0] * 0.299 + under[1] * 0.587 + under[2] * 0.114);
    if (view.mode === "rgb") markers.push({ c: "r", v: under[0] }, { c: "g", v: under[1] }, { c: "b", v: under[2] });
    else markers.push({ c: view.mode, v: view.mode === "luma" ? luma : under[{ r: 0, g: 1, b: 2 }[view.mode]] });
  }

  const fmt = (n: number) => Math.round(n).toLocaleString();
  const scale = shown?.scale ?? 1;

  return (
    <section className={cx("panel", "histogram-panel", !view.open && "is-folded")} aria-labelledby="h-histogram">
      <div className="panel-head">
        <button type="button" className="panel-fold" aria-expanded={view.open} onClick={() => setView((v) => ({ ...v, open: !v.open }))}>
          <ChevronRight size={14} aria-hidden="true" />
          <h2 className="panel-title" id="h-histogram">
            {t("Histogram")}
          </h2>
        </button>
        {view.open && (
          <Select<Mode>
            className="histo-mode"
            label={t("Channel")}
            value={view.mode}
            onChange={(mode) => setView((v) => ({ ...v, mode }))}
            options={[
              { value: "rgb", label: t("Colours") },
              { value: "luma", label: t("Luminosity") },
              { value: "r", label: t("Red") },
              { value: "g", label: t("Green") },
              { value: "b", label: t("Blue") },
            ]}
          />
        )}
      </div>
      {view.open && (
        <div className="histo-body">
          <div className="tone-plot">
            <svg
              ref={plot}
              className={cx("histo-plot", `is-${view.mode}`)}
              viewBox="0 0 256 100"
              preserveAspectRatio="none"
              role="img"
              aria-label={t("Histogram")}
              onPointerMove={(e) => {
                const r = plot.current!.getBoundingClientRect();
                setHover(Math.min(255, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * 256))));
              }}
              onPointerLeave={() => setHover(null)}
            >
              {paths.map((p) => (
                <path key={p.c} className={`histo-fill is-${p.c}`} d={p.d} />
              ))}
              {markers.map((m) => (
                <line key={m.c} className={`histo-marker is-${m.c}`} x1={m.v + 0.5} x2={m.v + 0.5} y1={0} y2={100} />
              ))}
              {hover !== null && <line className="histo-hover" x1={hover + 0.5} x2={hover + 0.5} y1={0} y2={100} />}
            </svg>
          </div>
          <div className="histo-readout mono">
            {!shown ? (
              <span>{hist ? t("Nothing to count here.") : t("Counting…")}</span>
            ) : hover !== null ? (
              <span>
                {t("Level {0}", hover)} ·{" "}
                {view.mode === "rgb"
                  ? `R ${fmt(shown.r[hover] * scale)}  G ${fmt(shown.g[hover] * scale)}  B ${fmt(shown.b[hover] * scale)}`
                  : `${fmt(bins(shown, view.mode)[hover] * scale)} px (${((bins(shown, view.mode)[hover] / shown.total) * 100).toFixed(2)} %)`}
              </span>
            ) : (
              s && (
                <span>
                  {t("Mean {0}", s.mean.toFixed(1))} · {t("Median {0}", s.median)} · {t("Std dev {0}", s.sd.toFixed(1))} · {scale > 1 ? "≈ " : ""}
                  {fmt(shown.total * scale)} px
                </span>
              )
            )}
          </div>
          <div className="histo-readout mono">
            {under && under[3] ? (
              <span>
                <span className="histo-swatch" style={{ background: `rgb(${under[0]} ${under[1]} ${under[2]})` }} />
                {t("Under the pointer")}: R {under[0]} G {under[1]} B {under[2]}
              </span>
            ) : (
              <span className="histo-dim">{t("Point at the picture to mark its values.")}</span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
