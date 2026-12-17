import { useRef, useState } from "react";
import { ArrowLeftRight, Trash2 } from "lucide-react";
import { colorAt, GRADIENT_PRESETS, MAX_STOPS, resolveStops, stopRgb, type GradientKind, type GradientStop, type Rgba4 } from "../engine/gradient";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { app, bump, hexToRgb, rgbToHex, useApp } from "../state/app";
import { closeDialog } from "../state/dialogs";
import { Modal } from "./Modal";
import { Button, IconButton } from "./ui/Button";
import { NumberField, Segmented, SliderField } from "./ui/Controls";

const rgb = (c: { r: number; g: number; b: number }): [number, number, number] => [c.r, c.g, c.b];
const cssColor = (c: Rgba4) => `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${c[3]})`;

/** The stops as a CSS gradient from left to right, with the current colours. */
export function gradientCss(stops: GradientStop[]): string {
  const r = resolveStops(stops, rgb(app.primary), rgb(app.secondary));
  return `linear-gradient(to right, ${r.map((s) => `${cssColor(s.c)} ${(s.at * 100).toFixed(1)}%`).join(", ")})`;
}

const kindIcons = new Map<GradientKind, string>();

/** A small picture of each kind of gradient, dark to light, for the option bar. */
export function kindIcon(kind: GradientKind): string {
  const hit = kindIcons.get(kind);
  if (hit) return hit;
  const n = 32;
  const c = document.createElement("canvas");
  c.width = c.height = n;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(n, n);
  // From the centre to the right edge, as the tool draws it from a drag.
  const [ax, ay] = kind === "linear" ? [4, n / 2] : [n / 2, n / 2];
  const len = kind === "linear" ? n - 8 : n / 2 - 2;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const along = (x + 0.5 - ax) / len;
      const across = (y + 0.5 - ay) / len;
      let v: number;
      if (kind === "linear") v = along;
      else if (kind === "radial") v = Math.hypot(along, across);
      else if (kind === "angle") v = (((Math.atan2(across, along) / (2 * Math.PI)) % 1) + 1) % 1;
      else if (kind === "reflected") v = Math.abs(along);
      else if (kind === "diamond") v = Math.abs(along) + Math.abs(across);
      else v = Math.abs(Math.atan2(across, along)) / Math.PI;
      const g = Math.round(40 + Math.min(1, Math.max(0, v)) * 200);
      const i = (y * n + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = g;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const url = c.toDataURL();
  kindIcons.set(kind, url);
  return url;
}

/** A hex colour typed in; takes effect on six digits, Enter or leaving the field. */
export function HexField({ value, onChange }: { value: string; onChange: (c: [number, number, number]) => void }) {
  const [text, setText] = useState(value.replace("#", ""));
  const take = (v: string) => {
    const c = hexToRgb(v);
    if (c) onChange(rgb(c));
  };
  return (
    <span className="field field-mono grad-hex">
      <span className="field-fix">#</span>
      <input
        value={text}
        maxLength={6}
        aria-label={t("Hex colour")}
        spellCheck={false}
        onChange={(e) => {
          setText(e.target.value);
          if (e.target.value.length === 6) take(e.target.value);
        }}
        onBlur={() => take(text)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />
    </span>
  );
}

/**
 * Edits the gradient tool's colour stops: presets, a strip to click (adds a stop) with markers to drag
 * (and to drag off, which removes one), and the picked stop's colour, opacity and place.
 */
export function GradientEditor() {
  const a = useApp();
  const stops = a.gradient.stops;
  const [sel, setSel] = useState(0);
  const strip = useRef<HTMLDivElement>(null);
  const before = useRef(stops.map((s) => ({ ...s })));
  const cur = stops[Math.min(sel, stops.length - 1)];
  const resolved = resolveStops(stops, rgb(a.primary), rgb(a.secondary));

  const set = (next: GradientStop[]) => {
    app.gradient = { ...app.gradient, stops: next };
    bump();
  };
  const patch = (p: Partial<GradientStop>) => set(stops.map((s, i) => (i === sel ? { ...s, ...p } : s)));

  const fracAt = (clientX: number) => {
    const r = strip.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / r.width));
  };

  function addAt(e: React.PointerEvent) {
    if (e.button !== 0 || stops.length >= MAX_STOPS) return;
    const at = Math.round(fracAt(e.clientX) * 1000) / 1000;
    const c = colorAt(resolved, at);
    set([...stops, { at, color: [Math.round(c[0]), Math.round(c[1]), Math.round(c[2])], alpha: Math.round(c[3] * 100) / 100 }]);
    setSel(stops.length);
  }

  function dragStop(e: React.PointerEvent, i: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setSel(i);
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const start = stops.map((s) => ({ ...s }));
    const move = (ev: PointerEvent) => {
      const r = strip.current!.getBoundingClientRect();
      // Dragged well below the strip: the stop goes (while more than two are left).
      const off = ev.clientY - r.bottom > 40 && start.length > 2;
      const next = start.map((s, j) => (j === i ? { ...s, at: Math.round(fracAt(ev.clientX) * 1000) / 1000 } : s));
      el.classList.toggle("is-leaving", off);
      set(off ? next.filter((_, j) => j !== i) : next);
    };
    const up = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.classList.remove("is-leaving");
      const r = strip.current!.getBoundingClientRect();
      if (ev.clientY - r.bottom > 40 && start.length > 2) setSel(0);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  }

  const which = cur.color === "primary" || cur.color === "secondary" ? cur.color : "custom";
  const curRgb = stopRgb(cur, rgb(a.primary), rgb(a.secondary));
  const hex = rgbToHex({ r: curRgb[0], g: curRgb[1], b: curRgb[2], a: 1 });

  return (
    <Modal
      title={t("Gradient")}
      size="small"
      onClose={() => {
        set(before.current);
        closeDialog();
      }}
      onSubmit={closeDialog}
      footer={
        <>
          <Button
            appearance="subtle"
            onClick={() => {
              set(before.current);
              closeDialog();
            }}
          >
            {t("Cancel")}
          </Button>
          <Button appearance="primary" onClick={closeDialog}>
            {t("OK")}
          </Button>
        </>
      }
    >
      <div className="form-field">
        <span className="form-label">{t("Presets")}</span>
        <div className="grad-presets">
          {GRADIENT_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className="grad-preset"
              style={{ ["--grad" as string]: gradientCss(p.stops) }}
              aria-label={t(p.label)}
              data-tooltip={t(p.label)}
              onClick={() => {
                set(p.stops.map((s) => ({ ...s })));
                setSel(0);
              }}
            />
          ))}
        </div>
      </div>
      <div className="form-field">
        <div className="grad-head">
          <span className="form-label">{t("Stops")}</span>
          <span className="grad-head-tools">
            <IconButton
                icon={ArrowLeftRight}
                label={t("Reverse the stops")}
                onClick={() => {
                  set(stops.map((s) => ({ ...s, at: Math.round((1 - s.at) * 1000) / 1000 })));
                }}
              />
              <IconButton
                icon={Trash2}
                label={t("Remove the stop")}
                disabled={stops.length <= 2}
                onClick={() => {
                  set(stops.filter((_, j) => j !== sel));
                  setSel(0);
                }}
              />
          </span>
        </div>
        <div className="grad-edit">
          <div
            ref={strip}
            className="grad-strip"
            style={{ ["--grad" as string]: gradientCss(stops) }}
            onPointerDown={addAt}
            data-tooltip={stops.length < MAX_STOPS ? t("Click to add a stop") : undefined}
          />
          <div className="grad-stops">
            {stops.map((s, i) => (
              <button
                key={i}
                type="button"
                className={cx("grad-stop", i === sel && "is-selected")}
                style={{ left: `${s.at * 100}%`, ["--stop" as string]: cssColor([...stopRgb(s, rgb(a.primary), rgb(a.secondary)), s.alpha]) }}
                aria-label={t("Stop {0}", String(i + 1))}
                onPointerDown={(e) => dragStop(e, i)}
                onClick={() => setSel(i)}
                onKeyDown={(e) => {
                  if ((e.key === "Delete" || e.key === "Backspace") && stops.length > 2) {
                    set(stops.filter((_, j) => j !== i));
                    setSel(0);
                  } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                    const d = (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 0.1 : 0.01);
                    set(stops.map((x, j) => (j === i ? { ...x, at: Math.min(1, Math.max(0, Math.round((x.at + d) * 1000) / 1000)) } : x)));
                  } else return;
                  e.preventDefault();
                }}
              />
            ))}
          </div>
          <span className="grad-hint">{t("Drag a stop to move it, or down off the strip to remove it.")}</span>
        </div>
      </div>
      <div className="grad-stop-props">
        <div className="form-field">
          <span className="form-label">{t("Colour")}</span>
          <div className="grad-color-row">
            <Segmented
              size="compact"
              label={t("Stop colour")}
              value={which}
              onChange={(v) => patch({ color: v === "custom" ? curRgb : v })}
              options={[
                { value: "primary", label: t("Primary") },
                { value: "secondary", label: t("Secondary") },
                { value: "custom", label: t("Fixed") },
              ]}
            />
            <span className="grad-swatch" style={{ background: hex }} aria-hidden="true" />
            <HexField key={`${sel}-${hex}`} value={hex} onChange={(c) => patch({ color: c })} />
          </div>
        </div>
        <SliderField layout="inline" label={t("Opacity")} value={Math.round(cur.alpha * 100)} min={0} max={100} unit="%" defaultValue={100} onChange={(v) => patch({ alpha: v / 100 })} />
        <div className="slider-field slider-field-inline">
          <span className="slider-field-label">{t("Location")}</span>
          <NumberField label={t("Location")} value={Math.round(cur.at * 1000) / 10} min={0} max={100} step={0.1} suffix="%" width="6rem" onChange={(v) => patch({ at: v / 100 })} />
        </div>
      </div>
    </Modal>
  );
}
