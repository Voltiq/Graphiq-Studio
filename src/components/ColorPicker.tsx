import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, Plus } from "lucide-react";
import { hsvToRgb, rgbToHsv, type Hsv } from "../lib/color";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { app, bump, hexToRgb, rememberColor, rgbToHex, useApp, type Rgba } from "../state/app";
import { NumberField, Segmented } from "./ui/Controls";

function css({ r, g, b, a }: Rgba) {
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/** Drags inside an element, reporting 0–1 positions; Ctrl / Alt / Shift are passed along. */
function useDrag(onMove: (fx: number, fy: number, e: PointerEvent | React.PointerEvent) => void, onEnd?: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const report = (e: PointerEvent | React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    onMove(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)), e);
  };
  return {
    ref,
    onPointerDown: (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging.current = true;
      try {
        ref.current!.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events: no capture.
      }
      report(e);
    },
    onPointerMove: (e: React.PointerEvent) => dragging.current && report(e),
    onPointerUp: () => {
      if (dragging.current) onEnd?.();
      dragging.current = false;
    },
  };
}

/**
 * The colour panel: primary and secondary colour, a saturation / brightness
 * square, hue and opacity strips, hex, RGB or HSV fields, and recent colours.
 * As in Paint.NET, Ctrl while dragging in the square changes only the hue
 * strip's partner (keeps saturation and brightness), X swaps, and a right
 * click on a swatch sets the colour not being edited.
 */
export function ColorPicker() {
  const a = useApp();
  const which = a.activeColor;
  const color = a[which];
  const [hsv, setHsv] = useState<Hsv>(() => rgbToHsv(color.r, color.g, color.b));
  const [mode, setMode] = useState<"rgb" | "hsv">("rgb");
  const [hexText, setHexText] = useState(rgbToHex(color));

  // Follow outside changes (picker tool, swap) without losing the hue of greys.
  useEffect(() => {
    const [r, g, b] = hsvToRgb(hsv.h, hsv.s, hsv.v);
    if (r !== color.r || g !== color.g || b !== color.b) {
      const next = rgbToHsv(color.r, color.g, color.b);
      setHsv((h) => ({ h: next.s === 0 || next.v === 0 ? h.h : next.h, s: next.v === 0 ? h.s : next.s, v: next.v }));
    }
    setHexText(rgbToHex(color));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [color.r, color.g, color.b, which]);

  function setColor(c: Partial<Rgba>, target = which) {
    app[target] = { ...app[target], ...c };
    bump();
  }

  function setFromHsv(next: Hsv) {
    setHsv(next);
    const [r, g, b] = hsvToRgb(next.h, next.s, next.v);
    setColor({ r, g, b });
  }

  const commit = () => {
    rememberColor(app[which]);
    bump();
  };

  const sv = useDrag((fx, fy) => setFromHsv({ ...hsv, s: fx, v: 1 - fy }), commit);
  const hue = useDrag((fx) => setFromHsv({ ...hsv, h: Math.min(359.9, fx * 360) }), commit);
  const alpha = useDrag((fx) => setColor({ a: Math.round(fx * 100) / 100 }), commit);
  const pure = `hsl(${hsv.h} 100% 50%)`;
  const opaque = { ...color, a: 1 };

  return (
    <div className="colorpicker">
      <div className="cp-top">
        <div className="cp-wells" role="group" aria-label={t("Primary and secondary colour")}>
          <button
            type="button"
            className={cx("cp-well", "cp-well-secondary", which === "secondary" && "is-active")}
            style={{ "--c": css(a.secondary) } as React.CSSProperties}
            aria-label={t("Secondary colour")}
            data-tooltip={t("Secondary colour")}
            data-tooltip-kbd="C"
            onClick={() => ((app.activeColor = "secondary"), bump())}
          />
          <button
            type="button"
            className={cx("cp-well", "cp-well-primary", which === "primary" && "is-active")}
            style={{ "--c": css(a.primary) } as React.CSSProperties}
            aria-label={t("Primary colour")}
            data-tooltip={t("Primary colour")}
            data-tooltip-kbd="C"
            onClick={() => ((app.activeColor = "primary"), bump())}
          />
          <button type="button" className="cp-swap" aria-label={t("Swap colours")} data-tooltip={t("Swap colours")} data-tooltip-kbd="X" onClick={swapColors}>
            <ArrowLeftRight size={12} aria-hidden="true" />
          </button>
        </div>
        <Segmented
          size="compact"
          label={t("Colour fields")}
          value={mode}
          onChange={setMode}
          options={[
            { value: "rgb", label: "RGB" },
            { value: "hsv", label: "HSV" },
          ]}
        />
      </div>

      <div
        {...sv}
        className="cp-sv"
        role="slider"
        aria-label={t("Saturation and brightness")}
        aria-valuetext={rgbToHex(color)}
        style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${pure})` }}
      >
        <span className="cp-knob" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: css(opaque) }} />
      </div>
      <div {...hue} className="cp-strip cp-hue" role="slider" aria-label={t("Hue")} aria-valuenow={Math.round(hsv.h)} aria-valuemin={0} aria-valuemax={360}>
        <span className="cp-knob" style={{ left: `${(hsv.h / 360) * 100}%`, background: pure }} />
      </div>
      <div
        {...alpha}
        className="cp-strip cp-alpha"
        role="slider"
        aria-label={t("Opacity")}
        aria-valuenow={Math.round(color.a * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        style={{ "--c": css(opaque) } as React.CSSProperties}
      >
        <span className="cp-knob" style={{ left: `${color.a * 100}%`, background: css(color) }} />
      </div>

      <div className="cp-fields">
        <span className="cp-preview" style={{ background: css(color) }} />
        <span className="field field-mono cp-hex">
          <span className="field-fix">#</span>
          <input
            value={hexText.replace("#", "")}
            maxLength={6}
            aria-label={t("Hex colour")}
            spellCheck={false}
            onChange={(e) => {
              setHexText(e.target.value);
              const c = hexToRgb(e.target.value);
              if (c && e.target.value.length === 6) setColor({ r: c.r, g: c.g, b: c.b });
            }}
            onBlur={() => {
              const c = hexToRgb(hexText);
              if (c) setColor({ r: c.r, g: c.g, b: c.b });
              setHexText(rgbToHex(app[which]));
              commit();
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
          />
        </span>
        <NumberField value={Math.round(color.a * 100)} min={0} max={100} label={t("Opacity")} suffix="%" width="4.75rem" onChange={(v) => setColor({ a: v / 100 })} onCommit={commit} />
      </div>
      <div className="cp-channels">
        {mode === "rgb"
          ? (["r", "g", "b"] as const).map((k) => (
              <NumberField key={k} value={color[k]} min={0} max={255} label={k.toUpperCase()} scrubLabel={k.toUpperCase()} onChange={(v) => setColor({ [k]: v })} onCommit={commit} />
            ))
          : (
              <>
                <NumberField value={Math.round(hsv.h)} min={0} max={359} label="H" scrubLabel="H" suffix="°" onChange={(v) => setFromHsv({ ...hsv, h: v })} onCommit={commit} />
                <NumberField value={Math.round(hsv.s * 100)} min={0} max={100} label="S" scrubLabel="S" suffix="%" onChange={(v) => setFromHsv({ ...hsv, s: v / 100 })} onCommit={commit} />
                <NumberField value={Math.round(hsv.v * 100)} min={0} max={100} label="V" scrubLabel="V" suffix="%" onChange={(v) => setFromHsv({ ...hsv, v: v / 100 })} onCommit={commit} />
              </>
            )}
      </div>

      <div className="cp-recent" role="group" aria-label={t("Recent colours")}>
        {a.recentColors.map((hex) => (
          <button
            key={hex}
            type="button"
            className="cp-swatch"
            style={{ background: hex }}
            aria-label={hex}
            data-tooltip={t("{0} · right-click for the other colour", hex.toUpperCase())}
            onClick={() => {
              const c = hexToRgb(hex)!;
              setColor({ r: c.r, g: c.g, b: c.b });
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              const c = hexToRgb(hex)!;
              setColor({ r: c.r, g: c.g, b: c.b }, which === "primary" ? "secondary" : "primary");
            }}
          />
        ))}
        <button type="button" className="cp-swatch cp-swatch-add" aria-label={t("Keep this colour")} data-tooltip={t("Keep this colour")} onClick={commit}>
          <Plus size={13} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function swapColors() {
  const p = app.primary;
  app.primary = app.secondary;
  app.secondary = p;
  bump();
}
