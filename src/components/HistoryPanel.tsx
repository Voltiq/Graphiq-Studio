import { ImageIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Doc } from "../engine/document";
import { icon } from "../lib/icons";
import { t } from "../lib/i18n";
import { cx, revealInList } from "../lib/utils";
import { useApp } from "../state/app";
import { goToHistory } from "../state/editor";
import { PathActions, PathsList } from "./PathsPanel";
import { StackList } from "./StackPanel";
import { stackCommands } from "../state/stack";

const TAB_KEY = "graphiq-studio.historyTab";
type Tab = "history" | "paths" | "stack";
const TABS: Tab[] = ["history", "paths", "stack"];

/**
 * History and Paths, as tabs of one panel. History: every step since the image was opened; click one
 * to go back to it, the steps after it dim until you do something new. Picking the Pen shows Paths.
 */
export function HistoryPanel({ doc }: { doc: Doc }) {
  const a = useApp();
  const [tab, setTabState] = useState<Tab>(() => {
    const saved = localStorage.getItem(TAB_KEY) as Tab | null;
    return saved && TABS.includes(saved) ? saved : "history";
  });
  const setTab = (next: Tab) => {
    setTabState(next);
    localStorage.setItem(TAB_KEY, next);
    // A solo view belongs to the Edit stack: leaving it shows the whole image again.
    if (next !== "stack") stackCommands.endSolo(doc);
  };
  useEffect(() => {
    if (a.tool === "pen") setTab("paths");
  }, [a.tool]);
  const h = doc.history;
  const listRef = useRef<HTMLDivElement>(null);
  // Only the list scrolls, and only when the current step changes: scrolling it into view the browser's
  // way moved every panel round it too, on any change anywhere.
  useLayoutEffect(() => {
    if (tab === "history") revealInList(listRef.current, listRef.current?.querySelector<HTMLElement>(".is-current"));
  }, [h.index, h.steps.length, doc, tab]);
  const tabs: [Tab, string][] = [
    ["history", t("History")],
    ["paths", t("Paths")],
    ["stack", t("Edit stack")],
  ];
  return (
    <section className="panel history-panel" aria-label={tab === "history" ? t("History") : tab === "paths" ? t("Paths") : t("Edit stack")}>
      <div className="panel-head">
        <div className="panel-tabs" role="tablist" aria-label={t("History, paths and the edit stack")}>
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`tabpanel-${id}`}
              className={cx("panel-tab", tab === id && "is-current")}
              onClick={() => setTab(id)}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                  e.preventDefault();
                  const next = TABS[(TABS.indexOf(id) + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
                  setTab(next);
                  document.getElementById(`tab-${next}`)?.focus();
                }
              }}
              tabIndex={tab === id ? 0 : -1}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === "history" ? <span className="panel-meta">{t("{0} steps", h.steps.length)}</span> : tab === "paths" ? <PathActions doc={doc} /> : null}
      </div>
      {tab === "stack" ? (
        <div className="tabpanel" id="tabpanel-stack" role="tabpanel" aria-labelledby="tab-stack">
          <StackList doc={doc} />
        </div>
      ) : tab === "paths" ? (
        <div className="tabpanel" id="tabpanel-paths" role="tabpanel" aria-labelledby="tab-paths">
          <PathsList doc={doc} />
        </div>
      ) : (
      <div className="history-list" id="tabpanel-history" role="listbox" aria-labelledby="tab-history" ref={listRef}>
        <HistoryRow label={t("Opened")} Icon={ImageIcon} current={h.index === 0} future={false} onClick={() => goToHistory(doc, 0)} />
        {h.steps.map((s, i) => (
          <HistoryRow key={i} label={t(s.label)} Icon={icon(s.icon) ?? ImageIcon} current={h.index === i + 1} future={i >= h.index} onClick={() => goToHistory(doc, i + 1)} />
        ))}
      </div>
      )}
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
