import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { fontString, layoutText } from "../engine/text";
import { t } from "../lib/i18n";
import { activeDoc, useApp } from "../state/app";
import { settleText, textSession } from "../state/text";
import { onViewChange, viewport } from "../state/viewport";

/**
 * Typing on the canvas: a textarea laid over the text with the same font, size, spacing and line
 * height, scaled with the view. Its letters are invisible (the layer below shows the real text, redrawn
 * on every key); it gives the caret, the selection, the keys, the IME and undo while typing.
 */
export function TextEditor() {
  const a = useApp();
  const s = textSession();
  const doc = activeDoc();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [, setTick] = useState(0);
  useEffect(() => onViewChange(() => setTick((n) => n + 1)), []);

  // Leaving the text tool or the document puts the text down.
  useEffect(() => {
    if (s && (a.tool !== "text" || s.doc !== doc)) settleText();
  }, [a.tool, doc, s]);

  // A colour chosen while typing colours the text.
  const { r, g, b, a: alpha } = a.primary;
  useEffect(() => {
    const cur = textSession();
    if (!cur) return;
    const c = cur.spec.color;
    if (c[0] !== r || c[1] !== g || c[2] !== b || c[3] !== alpha) cur.update({ color: [r, g, b, alpha] });
  }, [r, g, b, alpha]);

  // A new edit starts with the caret at the end of the text.
  useEffect(() => {
    const el = ref.current;
    if (!s || !el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [s]);

  // The textarea never scrolls: it's always as big as its text.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) {
      el.scrollLeft = 0;
      el.scrollTop = 0;
    }
  });

  if (!s || s.doc !== doc || !doc.view) return null;
  const spec = s.spec;
  const lay = layoutText(spec);
  const k = doc.view.zoom / viewport.dpr;
  // Room for the caret past either end of the longest line.
  const pad = Math.max(2, spec.size * 0.25);
  const left = doc.view.x / viewport.dpr + (lay.left - pad) * k;
  const top = doc.view.y / viewport.dpr + lay.top * k;
  const height = Math.max(lay.height, lay.lineHeight);
  return (
    <>
    <div className="text-frame" aria-hidden="true" style={{ left, top, width: (lay.width + pad * 2) * k, height: height * k }} />
    <textarea
      ref={ref}
      className="text-editor"
      aria-label={t("Text")}
      spellCheck={false}
      wrap="off"
      value={spec.text}
      style={{
        left,
        top,
        width: Math.max(1, lay.width),
        height,
        padding: `0 ${pad}px`,
        transform: `scale(${k})`,
        font: fontString(spec),
        letterSpacing: `${(spec.tracking / 1000) * spec.size}px`,
        lineHeight: `${lay.lineHeight}px`,
        textAlign: spec.align,
      }}
      onChange={(e) => s.update({ text: e.target.value })}
      onKeyDown={(e) => {
        // Escape or Ctrl+Enter puts the text down; the keys stay out of the app's shortcuts.
        if (e.key === "Escape" || (e.key === "Enter" && e.ctrlKey)) {
          e.preventDefault();
          settleText();
          (document.querySelector(".viewport") as HTMLElement | null)?.focus({ preventScroll: true });
        }
        e.stopPropagation();
      }}
      onPointerDown={(e) => e.stopPropagation()}
    />
    </>
  );
}
