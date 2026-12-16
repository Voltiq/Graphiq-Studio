import { ImageIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import type { Doc } from "../engine/document";
import { icon } from "../lib/icons";
import { t } from "../lib/i18n";
import { cx, revealInList } from "../lib/utils";
import { useApp } from "../state/app";
import { goToHistory } from "../state/editor";

/** Every step since the image was opened; click one to go back to it, the steps after it dim until you do something new. */
export function HistoryPanel({ doc }: { doc: Doc }) {
  useApp();
  const h = doc.history;
  const listRef = useRef<HTMLDivElement>(null);
  // Only the list scrolls, and only when the current step changes: scrolling it into view the browser's
  // way moved every panel round it too, on any change anywhere.
  useLayoutEffect(() => {
    revealInList(listRef.current, listRef.current?.querySelector<HTMLElement>(".is-current"));
  }, [h.index, h.steps.length, doc]);
  return (
    <section className="panel history-panel" aria-labelledby="h-history">
      <div className="panel-head">
        <h2 className="panel-title" id="h-history">
          {t("History")}
        </h2>
        <span className="panel-meta">{t("{0} steps", h.steps.length)}</span>
      </div>
      <div className="history-list" ref={listRef} role="listbox" aria-label={t("History")}>
        <HistoryRow label={t("Opened")} Icon={ImageIcon} current={h.index === 0} future={false} onClick={() => goToHistory(doc, 0)} />
        {h.steps.map((s, i) => (
          <HistoryRow key={i} label={t(s.label)} Icon={icon(s.icon) ?? ImageIcon} current={h.index === i + 1} future={i >= h.index} onClick={() => goToHistory(doc, i + 1)} />
        ))}
      </div>
    </section>
  );
}

function HistoryRow({ label, Icon, current, future, onClick }: { label: string; Icon: React.ComponentType<{ size?: number }>; current: boolean; future: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={current}
      className={cx("history-row", current && "is-current", future && "is-future")}
      onClick={onClick}
    >
      <Icon size={14} />
      <span>{label}</span>
    </button>
  );
}
