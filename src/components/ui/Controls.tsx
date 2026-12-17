import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cx } from "../../lib/utils";

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

function roundTo(v: number, step: number) {
  const decimals = Math.max(0, -Math.floor(Math.log10(step)));
  return Number((Math.round(v / step) * step).toFixed(decimals));
}

/**
 * A slider in the Graphiq look: an inset track that fills with the accent, a
 * thumb that swells under the pointer, and a value bubble while dragging.
 * `bipolar` fills outward from zero (exposure, contrast). Keys: arrows step
 * (Shift ×10), Page Up/Down ×10, Home/End; a double click resets to
 * `defaultValue`. `onCommit` fires once when a drag or key press ends.
 */
export function Slider({
  value,
  min,
  max,
  step = 1,
  onChange,
  onCommit,
  label,
  format,
  bipolar,
  defaultValue,
  disabled,
  className,
  gamma = 1,
  track,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  onCommit?: (v: number) => void;
  label: string;
  format?: (v: number) => string;
  bipolar?: boolean;
  defaultValue?: number;
  disabled?: boolean;
  className?: string;
  /** Above 1, gives the low end more room (brush sizes). */
  gamma?: number;
  /** A background drawn in the track instead of the fill (hue and colour ramps). */
  track?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const toFrac = (v: number) => Math.pow((clamp(v, min, max) - min) / (max - min || 1), 1 / gamma);
  const fromFrac = (f: number) => roundTo(min + Math.pow(clamp(f, 0, 1), gamma) * (max - min), step);
  const f = toFrac(value);
  const zero = bipolar ? toFrac(0) : 0;
  const text = format ? format(value) : String(value);

  function at(e: React.PointerEvent | PointerEvent) {
    const r = ref.current!.getBoundingClientRect();
    const thumb = 9;
    return fromFrac((e.clientX - r.left - thumb) / (r.width - thumb * 2));
  }

  function onPointerDown(e: React.PointerEvent) {
    if (disabled || e.button !== 0) return;
    e.preventDefault();
    ref.current!.focus();
    try {
      ref.current!.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic events can't be captured; the drag still works inside the slider.
    }
    setDragging(true);
    onChange(at(e));
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!dragging) return;
    onChange(at(e));
  }

  function onPointerUp(e: React.PointerEvent) {
    if (!dragging) return;
    setDragging(false);
    onCommit?.(at(e));
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (disabled) return;
    const big = e.shiftKey ? 10 : 1;
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") next = value + step * big;
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = value - step * big;
    else if (e.key === "PageUp") next = value + step * 10;
    else if (e.key === "PageDown") next = value - step * 10;
    else if (e.key === "Home") next = min;
    else if (e.key === "End") next = max;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    const v = roundTo(clamp(next, min, max), step);
    onChange(v);
    onCommit?.(v);
  }

  const lo = Math.min(f, zero);
  const hi = Math.max(f, zero);
  return (
    <div
      ref={ref}
      className={cx("slider", dragging && "is-dragging", bipolar && "is-bipolar", disabled && "is-disabled", className)}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={text}
      aria-disabled={disabled || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      onDoubleClick={() => {
        if (defaultValue === undefined || disabled) return;
        onChange(defaultValue);
        onCommit?.(defaultValue);
      }}
      style={{ "--f": f, "--lo": lo, "--hi": hi } as React.CSSProperties}
    >
      <div className="slider-track" style={track ? { background: track } : undefined}>
        {!track && <div className="slider-fill" />}
        {bipolar && <div className="slider-zero" />}
      </div>
      <div className="slider-thumb" />
      {dragging && <div className="slider-bubble">{text}</div>}
    </div>
  );
}

/**
 * A number in an inset field. Type a value (or a sum: "120*2", "50+8"), Enter
 * or leaving the field applies it, Escape puts it back; arrows step (Shift
 * ×10); dragging the label left and right scrubs it, as in Photoshop.
 */
export function NumberField({
  value,
  onChange,
  onCommit,
  min = -Infinity,
  max = Infinity,
  step = 1,
  label,
  prefix,
  suffix,
  className,
  disabled,
  width,
  scrubLabel,
}: {
  value: number;
  onChange: (v: number) => void;
  onCommit?: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  label: string;
  prefix?: ReactNode;
  suffix?: ReactNode;
  className?: string;
  disabled?: boolean;
  width?: string;
  /** Text before the field that scrubs the value when dragged. */
  scrubLabel?: string;
}) {
  const [text, setText] = useState(String(value));
  const [editing, setEditing] = useState(false);
  // Typed but not yet applied: leaving the field applies it; otherwise leaving changes nothing.
  const typed = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => {
    if (!editing) setText(String(value));
  }, [value, editing]);

  function apply(raw: string) {
    typed.current = false;
    const v = evaluate(raw);
    if (v === null) {
      setText(String(value));
      return;
    }
    const next = roundTo(clamp(v, min, max), step);
    setText(String(next));
    onChange(next);
    onCommit?.(next);
  }

  const scrub = useRef<{ x: number; v: number } | null>(null);
  const scrubber = scrubLabel ? (
    <label
      htmlFor={id}
      className="field-scrub"
      onPointerDown={(e) => {
        if (disabled || e.button !== 0) return;
        e.preventDefault();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Not capturable (synthetic event).
        }
        scrub.current = { x: e.clientX, v: value };
      }}
      onPointerMove={(e) => {
        if (!scrub.current) return;
        const dx = e.clientX - scrub.current.x;
        const per = e.shiftKey ? step * 10 : step;
        onChange(roundTo(clamp(scrub.current.v + Math.round(dx / 2) * per, min, max), step));
      }}
      onPointerUp={() => {
        if (scrub.current) onCommit?.(value);
        scrub.current = null;
      }}
    >
      {scrubLabel}
    </label>
  ) : null;

  return (
    <span className={cx("num-wrap", className)}>
      {scrubber}
      <span className={cx("field", "field-mono", disabled && "is-disabled")} style={width ? { width } : undefined}>
        {prefix && <span className="field-fix">{prefix}</span>}
        <input
          id={id}
          ref={input}
          value={text}
          disabled={disabled}
          aria-label={label}
          inputMode="decimal"
          spellCheck={false}
          onFocus={(e) => {
            setEditing(true);
            e.currentTarget.select();
          }}
          onBlur={() => {
            setEditing(false);
            if (typed.current) apply(text);
          }}
          onChange={(e) => {
            typed.current = true;
            setText(e.target.value);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              apply(text);
              input.current?.select();
            } else if (e.key === "Escape") {
              typed.current = false;
              setText(String(value));
              input.current?.blur();
            } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              const d = (e.key === "ArrowUp" ? 1 : -1) * step * (e.shiftKey ? 10 : 1);
              apply(String((evaluate(text) ?? value) + d));
            }
          }}
        />
        {suffix && <span className="field-fix">{suffix}</span>}
      </span>
    </span>
  );
}

/** A number, or a simple sum of numbers with + − × ÷ and brackets; null if it isn't one. */
export function evaluate(raw: string): number | null {
  const s = raw.replace(/,/g, ".").replace(/[×x]/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/\s+/g, "");
  if (!/^[\d.+\-*/()]+$/.test(s)) return null;
  let i = 0;
  const num = (): number | null => {
    if (s[i] === "(") {
      i++;
      const v = expr();
      if (s[i] !== ")") return null;
      i++;
      return v;
    }
    if (s[i] === "-") {
      i++;
      const v = num();
      return v === null ? null : -v;
    }
    const m = /^\d*\.?\d+|^\d+\.?/.exec(s.slice(i));
    if (!m) return null;
    i += m[0].length;
    return parseFloat(m[0]);
  };
  const term = (): number | null => {
    let v = num();
    while (v !== null && (s[i] === "*" || s[i] === "/")) {
      const op = s[i++];
      const r = num();
      if (r === null) return null;
      v = op === "*" ? v * r : r === 0 ? null : v / r;
    }
    return v;
  };
  const expr = (): number | null => {
    let v = term();
    while (v !== null && (s[i] === "+" || s[i] === "-")) {
      const op = s[i++];
      const r = term();
      if (r === null) return null;
      v = op === "+" ? v + r : v - r;
    }
    return v;
  };
  const v = expr();
  return v !== null && i === s.length && Number.isFinite(v) ? v : null;
}

/** A slider with its label and an editable value, on one line or two. */
export function SliderField({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  onCommit,
  unit,
  bipolar,
  defaultValue,
  gamma,
  layout = "stacked",
  display = (v) => v,
  parse = (v) => v,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  onCommit?: (v: number) => void;
  unit?: string;
  bipolar?: boolean;
  defaultValue?: number;
  gamma?: number;
  layout?: "stacked" | "inline";
  /** Shown value from the stored one (0–1 opacity shown as 0–100, say). */
  display?: (v: number) => number;
  parse?: (v: number) => number;
}) {
  const shown = display(value);
  const fmt = (v: number) => `${bipolar && v > 0 ? "+" : ""}${display(v)}${unit ?? ""}`;
  return (
    <div className={cx("slider-field", `slider-field-${layout}`)}>
      <span className="slider-field-label">{label}</span>
      <Slider
        value={value}
        min={min}
        max={max}
        step={step}
        label={label}
        onChange={onChange}
        onCommit={onCommit}
        format={fmt}
        bipolar={bipolar}
        defaultValue={defaultValue}
        gamma={gamma}
      />
      <NumberField
        value={shown}
        label={label}
        min={display(min)}
        max={display(max)}
        step={display(step) || step}
        onChange={(v) => onChange(parse(v))}
        onCommit={(v) => onCommit?.(parse(v))}
        suffix={unit}
        className="slider-field-num"
      />
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

export function Checkbox({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean }) {
  return (
    <label className={cx("check-row", disabled && "is-disabled")}>
      <span className="check-box-wrap">
        <input type="checkbox" className="check-box" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <svg className="check-tick" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m5 12 5 5 9-10" />
        </svg>
      </span>
      <span>{children}</span>
    </label>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "default",
}: {
  value: T;
  options: { value: T; label: ReactNode; tooltip?: string }[];
  onChange: (v: T) => void;
  label: string;
  size?: "default" | "compact";
}) {
  return (
    <div className={cx("segmented", size === "compact" && "segmented-compact")} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={cx("segment", o.value === value && "is-selected")}
          data-tooltip={o.tooltip}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
