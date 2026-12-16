import { useEffect, useMemo, useRef, useState } from "react";
import { icon } from "../lib/icons";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { useApp } from "../state/app";
import { buildCommands, keyLabel, MENUS, type Command, type MenuEntry } from "../state/commands";
import { Menu, type MenuItem } from "./ui/Menu";

/** Alt + this letter opens the menu, as in Paint.NET (Alt+F, Alt+E, Alt+V, Alt+I, Alt+L, Alt+H). */
const ACCESS: Record<string, string> = { file: "F", edit: "E", view: "V", image: "I", layers: "L", adjustments: "A", effects: "C", help: "H" };

export function commandMenuItems(ids: MenuEntry[], commands: Map<string, Command>): MenuItem[] {
  return ids.map((id): MenuItem => {
    if (typeof id !== "string") return { type: "submenu", label: t(id.label), icon: icon(id.icon), items: commandMenuItems(id.items, commands) };
    if (id === "-") return { type: "separator" };
    const c = commands.get(id)!;
    return {
      label: c.label,
      icon: icon(c.icon),
      shortcut: c.keys?.[0] ? keyLabel(c.keys[0]) : undefined,
      disabled: c.enabled ? !c.enabled() : false,
      checked: c.checked?.(),
      onSelect: c.run,
    };
  });
}

/**
 * The menu bar. Click a menu to open it; while one is open, moving over
 * another opens that one instead, and Left / Right step between them.
 */
export function MenuBar() {
  useApp();
  const [open, setOpen] = useState<string | null>(null);
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({});
  const commands = useMemo(() => new Map(buildCommands().map((c) => [c.id, c])), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.shiftKey) return;
      const menu = Object.entries(ACCESS).find(([, k]) => e.key.toUpperCase() === k);
      if (!menu) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(menu[0]);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      // Left in a submenu goes back to its menu; Right on a submenu's item opens it.
      const focused = document.activeElement?.closest(".menu");
      if (e.key === "ArrowLeft" && focused?.classList.contains("is-sub")) return;
      if (e.key === "ArrowRight" && focused?.querySelector(":scope > .menu-item.is-active.has-sub")) return;
      const i = MENUS.findIndex((m) => m.id === open);
      const j = (i + (e.key === "ArrowRight" ? 1 : -1) + MENUS.length) % MENUS.length;
      e.preventDefault();
      e.stopPropagation();
      setOpen(MENUS[j].id);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  const current = MENUS.find((m) => m.id === open);
  return (
    <nav className="menubar" aria-label={t("Main menu")}>
      {MENUS.map((m) => (
        <button
          key={m.id}
          ref={(el) => {
            buttons.current[m.id] = el;
          }}
          type="button"
          className={cx("menubar-item", open === m.id && "is-open")}
          aria-haspopup="menu"
          aria-expanded={open === m.id}
          onPointerDown={(e) => {
            e.preventDefault();
            setOpen(open === m.id ? null : m.id);
          }}
          onPointerEnter={() => open && open !== m.id && setOpen(m.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
              e.preventDefault();
              setOpen(m.id);
            }
          }}
        >
          {t(m.label)}
        </button>
      ))}
      {current && buttons.current[current.id] && (
        <Menu
          key={current.id}
          request={{ items: commandMenuItems(current.items, commands), anchor: buttons.current[current.id]!, align: "start" }}
          onClose={() => setOpen(null)}
        />
      )}
    </nav>
  );
}
