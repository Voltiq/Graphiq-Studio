import { AlignCenter, AlignLeft, AlignRight, Bold, ChevronDown, Italic, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { layoutText, type TextAlign } from "../engine/text";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { bump, useApp } from "../state/app";
import { familyOf, fonts, loadFonts, WEIGHT_NAMES } from "../state/fonts";
import { textSession, textTool, type TextStyle } from "../state/text";
import { IconButton } from "./ui/Button";
import { NumberField } from "./ui/Controls";
import { Popover } from "./ui/Popover";
import { Select } from "./ui/Select";

/** Changes the look of the text being typed (and of the next text). */
function setStyle(patch: Partial<TextStyle>) {
  const s = textSession();
  if (s) s.setStyle(patch);
  else {
    Object.assign(textTool.style, patch);
    try {
      localStorage.setItem("graphiq-studio.text", JSON.stringify(textTool.style));
    } catch {
      // No storage.
    }
    bump();
  }
}

/** The look shown: the text being typed, else the tool's. */
function shownStyle(): TextStyle {
  return textSession()?.spec ?? textTool.style;
}

/** Keeps the caret in the text when a button is pressed. */
const keepFocus = (e: React.MouseEvent) => {
  if ((e.target as HTMLElement).closest("button")) e.preventDefault();
};

export function TextOptions() {
  useApp();
  useEffect(loadFonts, []);
  const st = shownStyle();
  const fam = familyOf(st.font);
  const weights = fam?.weights.length ? fam.weights : [400, 700];
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const bold = st.weight >= 600;
  const boldWeight = weights.find((w) => w >= 600) ?? 700;
  const regular = weights.includes(400) ? 400 : weights[0];
  return (
    <div className="text-opts" onMouseDown={keepFocus}>
      <button type="button" className="font-button" aria-haspopup="dialog" aria-expanded={!!anchor} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)} style={{ fontFamily: `"${st.font}"` }}>
        <span>{st.font}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {anchor && (
        <FontList
          anchor={anchor}
          current={st.font}
          onPick={(font) => {
            const f = familyOf(font);
            // Keep the weight when the new font has it; else the nearest it has.
            const w = f?.weights.length ? f.weights.reduce((a, b) => (Math.abs(b - st.weight) < Math.abs(a - st.weight) ? b : a)) : st.weight;
            setStyle({ font, weight: w });
            setAnchor(null);
            // Back to typing.
            requestAnimationFrame(() => (document.querySelector(".text-editor") as HTMLElement | null)?.focus({ preventScroll: true }));
          }}
          onClose={() => setAnchor(null)}
        />
      )}
      <Select<number>
        className="weight-select"
        label={t("Weight")}
        value={weights.includes(st.weight) ? st.weight : weights[0]}
        options={weights.map((w) => ({ value: w, label: t(WEIGHT_NAMES[w] ?? String(w)) }))}
        onChange={(weight) => setStyle({ weight })}
      />
      <NumberField label={t("Size")} value={st.size} min={1} max={2000} step={0.5} suffix="px" width="5.5rem" onChange={(size) => setStyle({ size })} />
      <span className="vsep" aria-hidden="true" />
      <IconButton icon={Bold} label={t("Bold")} selected={bold} onClick={() => setStyle({ weight: bold ? regular : boldWeight })} />
      <IconButton icon={Italic} label={t("Italic")} selected={st.italic} onClick={() => setStyle({ italic: !st.italic })} />
      <span className="vsep" aria-hidden="true" />
      {(
        [
          ["left", AlignLeft, t("Align left")],
          ["center", AlignCenter, t("Centre")],
          ["right", AlignRight, t("Align right")],
        ] as const
      ).map(([align, Icon, label]) => (
        <IconButton key={align} icon={Icon} label={label} selected={st.align === align} onClick={() => alignTo(align)} />
      ))}
      <span className="vsep" aria-hidden="true" />
      <NumberField label={t("Tracking")} scrubLabel={t("Tracking")} value={st.tracking} min={-200} max={1000} step={5} width="4.5rem" onChange={(tracking) => setStyle({ tracking })} />
      <NumberField label={t("Leading")} scrubLabel={t("Leading")} value={Math.round(st.leading * 100)} min={50} max={400} step={5} suffix="%" width="4.75rem" onChange={(v) => setStyle({ leading: v / 100 })} />
      <span className="opt-hint">{textSession() ? t("Ctrl+drag moves the text. Esc or Ctrl+Enter finishes.") : t("Click to type, or click text to edit it. The colour is the primary colour.")}</span>
    </div>
  );
}

/** Changes the alignment without moving the text: the point it aligns to moves along its box. */
function alignTo(align: TextAlign) {
  const s = textSession();
  if (!s || s.spec.align === align) return setStyle({ align });
  const l = layoutText(s.spec);
  const x = align === "left" ? l.left : align === "center" ? l.left + l.width / 2 : l.left + l.width;
  s.setStyle({ align });
  s.update({ x: Math.round(x) });
}

/** The fonts on this PC, each name in its own font, with a search. */
function FontList({ anchor, current, onPick, onClose }: { anchor: HTMLElement; current: string; onPick: (font: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n ? fonts.list.filter((f) => f.name.toLowerCase().includes(n)) : fonts.list;
  }, [q, fonts.list]);
  useEffect(() => {
    const i = shown.findIndex((f) => f.name === current);
    setActive(Math.max(0, i));
    // Start at the current font.
    requestAnimationFrame(() => list.current?.querySelector(".is-current")?.scrollIntoView({ block: "center" }));
  }, [shown]);
  useEffect(() => {
    list.current?.querySelector(".is-active")?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <Popover anchor={anchor} onClose={onClose} label={t("Fonts")} className="font-pop">
      <div className="font-search">
        <Search size={14} aria-hidden="true" />
        <input
          autoFocus
          type="text"
          value={q}
          placeholder={t("Search {0} fonts", fonts.list.length)}
          aria-label={t("Search fonts")}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setActive((i) => Math.max(0, Math.min(shown.length - 1, i + (e.key === "ArrowDown" ? 1 : -1))));
            } else if (e.key === "Enter" && shown[active]) {
              e.preventDefault();
              onPick(shown[active].name);
            }
          }}
        />
      </div>
      <div ref={list} className="font-list" role="listbox" aria-label={t("Fonts")}>
        {fonts.loading && !fonts.list.length && <div className="font-empty">{t("Reading the fonts on this PC…")}</div>}
        {!fonts.loading && !shown.length && <div className="font-empty">{t("No font is called that.")}</div>}
        {shown.map((f, i) => (
          <button
            key={f.name}
            type="button"
            role="option"
            aria-selected={f.name === current}
            className={cx("font-item", f.name === current && "is-current", i === active && "is-active")}
            style={{ fontFamily: `"${f.name}"` }}
            onMouseEnter={() => setActive(i)}
            onClick={() => onPick(f.name)}
          >
            {f.name}
          </button>
        ))}
      </div>
    </Popover>
  );
}
