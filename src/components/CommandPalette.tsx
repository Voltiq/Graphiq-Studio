import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CornerDownLeft, Search } from "lucide-react";
import { icon } from "../lib/icons";
import { t } from "../lib/i18n";
import { cx, revealInList } from "../lib/utils";
import { app, bump } from "../state/app";
import { buildCommands, keyLabel, TOOLS } from "../state/commands";

interface Entry {
  id: string;
  label: string;
  hint: string;
  icon?: string;
  keys?: string;
  run: () => void;
}

/** How well `query` matches `text`: every letter in order, contiguous runs and word starts count more. -1 when it doesn't. */
export function score(query: string, text: string): number {
  const q = query.toLowerCase();
  const s = text.toLowerCase();
  if (!q) return 0;
  const direct = s.indexOf(q);
  if (direct >= 0) return 1000 - direct * 2 - s.length * 0.1 + (direct === 0 || s[direct - 1] === " " ? 200 : 0);
  let si = 0;
  let total = 0;
  let run = 0;
  for (const ch of q) {
    const found = s.indexOf(ch, si);
    if (found < 0) return -1;
    run = found === si ? run + 1 : 0;
    total += 10 + run * 5 + (found === 0 || s[found - 1] === " " ? 15 : 0);
    si = found + 1;
  }
  return total - s.length * 0.1;
}

const RECENT_KEY = "graphiq-studio.recentCommands";

/** Ctrl+K: every command and tool, found by typing. Recent ones come first. */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const recent: string[] = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    } catch {
      return [];
    }
  }, []);
  const entries = useMemo<Entry[]>(() => {
    const cmds = buildCommands()
      .filter((c) => !c.enabled || c.enabled())
      .map((c) => ({ id: c.id, label: c.label.replace(/…$/, ""), hint: t("Command"), icon: c.icon, keys: c.keys?.[0] && keyLabel(c.keys[0]), run: c.run }));
    const tools = TOOLS.map((tool) => ({
      id: `tool.${tool.id}`,
      label: t(tool.label),
      hint: t("Tool"),
      icon: tool.icon,
      keys: tool.key,
      run: () => {
        app.tool = tool.id;
        bump();
      },
    }));
    return [...tools, ...cmds];
  }, []);

  const shown = useMemo(() => {
    if (!query.trim()) {
      const r = recent.map((id) => entries.find((e) => e.id === id)).filter(Boolean) as Entry[];
      return [...r, ...entries.filter((e) => !recent.includes(e.id))].slice(0, 60);
    }
    return entries
      .map((e) => ({ e, s: score(query.trim(), e.label) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 60)
      .map((x) => x.e);
  }, [query, entries, recent]);

  useEffect(() => input.current?.focus(), []);
  useEffect(() => setActive(0), [query]);

  const run = (e: Entry | undefined) => {
    if (!e) return;
    onClose();
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify([e.id, ...recent.filter((r) => r !== e.id)].slice(0, 8)));
    } catch {
      // Not remembered.
    }
    requestAnimationFrame(() => e.run());
  };

  return createPortal(
    <div className="palette-blanket" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-label={t("Find a command")}>
        <div className="palette-search">
          <Search size={16} aria-hidden="true" />
          <input
            ref={input}
            value={query}
            placeholder={t("Search tools and commands")}
            aria-label={t("Search tools and commands")}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") onClose();
              else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(shown.length - 1, a + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(0, a - 1));
              } else if (e.key === "Enter") run(shown[active]);
            }}
          />
        </div>
        <div className="palette-list" id="palette-list" role="listbox">
          {shown.length === 0 && <div className="palette-empty">{t("Nothing matches “{0}”.", query)}</div>}
          {shown.map((e, i) => {
            const Icon = icon(e.icon);
            return (
              <div
                key={e.id}
                role="option"
                aria-selected={i === active}
                className={cx("palette-item", i === active && "is-active")}
                ref={(el) => {
                  if (i === active && el) revealInList(el.parentElement, el);
                }}
                onPointerMove={() => setActive(i)}
                onClick={() => run(e)}
              >
                <span className="palette-icon">{Icon && <Icon size={15} aria-hidden="true" />}</span>
                <span className="palette-label">{e.label}</span>
                <span className="palette-hint">{e.hint}</span>
                {e.keys && <span className="palette-keys">{e.keys}</span>}
                {i === active && <CornerDownLeft size={13} className="palette-enter" aria-hidden="true" />}
              </div>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
