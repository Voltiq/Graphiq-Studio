import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight, type LucideIcon } from "lucide-react";
import { cx } from "../../lib/utils";

export type MenuItem =
  | {
      type?: "item";
      label: string;
      icon?: LucideIcon;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      checked?: boolean;
      onSelect: () => void;
    }
  | { type: "submenu"; label: string; icon?: LucideIcon; disabled?: boolean; items: MenuItem[] }
  | { type: "separator" }
  | { type: "heading"; label: string };

export interface MenuRequest {
  items: MenuItem[];
  /** Pointer position for context menus. */
  x?: number;
  y?: number;
  /** Element to attach a dropdown to. */
  anchor?: HTMLElement;
  align?: "start" | "end";
  /** A submenu: the item it opens from, to sit beside. */
  beside?: HTMLElement;
}

type ActionItem = Extract<MenuItem, { onSelect: () => void }>;

function isAction(item: MenuItem): item is ActionItem {
  return (item.type === undefined || item.type === "item") && !("disabled" in item && item.disabled);
}

/** An item the keyboard can land on: an action or a submenu. */
function isStop(item: MenuItem): boolean {
  return isAction(item) || (item.type === "submenu" && !item.disabled);
}

/**
 * A menu: dropped from an anchor, at the pointer, or (`beside`) as a submenu. A submenu opens when its
 * item is pointed at, or with Right or Enter; Left or Escape goes back to the menu it came from.
 */
export function Menu({ request, onClose, onBack, focus = true }: { request: MenuRequest; onClose: () => void; onBack?: () => void; focus?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const items = useRef<(HTMLDivElement | null)[]>([]);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [active, setActive] = useState(() => (focus ? request.items.findIndex(isStop) : -1));
  const [sub, setSub] = useState<{ index: number; focus: boolean } | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left: number;
    let top: number;
    if (request.beside) {
      const r = request.beside.getBoundingClientRect();
      left = r.right + 2;
      top = r.top - 5;
      if (left + width > vw - 8) left = r.left - width - 2;
      if (top + height > vh - 8) top = Math.max(8, vh - height - 8);
    } else if (request.anchor) {
      const r = request.anchor.getBoundingClientRect();
      left = request.align === "end" ? r.right - width : r.left;
      top = r.bottom + 4;
      if (top + height > vh - 8) top = r.top - height - 4;
    } else {
      left = request.x ?? 0;
      top = request.y ?? 0;
      if (left + width > vw - 8) left = left - width;
      if (top + height > vh - 8) top = Math.max(8, vh - height - 8);
    }
    setPos({
      left: Math.max(8, Math.min(left, vw - width - 8)),
      top: Math.max(8, top),
    });
    if (focus) el.focus();
  }, [request]);

  useEffect(() => {
    // Anything in a menu (this one, its submenu or the one it came from) counts as inside.
    const inMenu = (t: EventTarget | null) => !!(t as Element | null)?.closest?.(".menu");
    const onDown = (e: PointerEvent) => {
      if (!inMenu(e.target)) onCloseRef.current();
    };
    const onBlur = () => onCloseRef.current();
    const onScroll = (e: Event) => {
      if (!inMenu(e.target)) onCloseRef.current();
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onBlur);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onBlur);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, []);

  function move(delta: number) {
    const items = request.items;
    let i = active;
    for (let step = 0; step < items.length; step++) {
      i = (i + delta + items.length) % items.length;
      if (isStop(items[i])) {
        setActive(i);
        setSub(null);
        return;
      }
    }
  }

  function activate(i: number) {
    const item = request.items[i];
    if (item?.type === "submenu" && !item.disabled) {
      setSub({ index: i, focus: true });
      return;
    }
    if (!item || !isAction(item)) return;
    onClose();
    // Let the menu unmount before the action opens dialogs or moves focus.
    requestAnimationFrame(() => item.onSelect());
  }

  function onKeyDown(e: React.KeyboardEvent) {
    e.stopPropagation();
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        move(1);
        break;
      case "ArrowUp":
        e.preventDefault();
        move(-1);
        break;
      case "ArrowRight":
        if (request.items[active]?.type === "submenu") {
          e.preventDefault();
          activate(active);
        }
        break;
      case "ArrowLeft":
        if (onBack) {
          e.preventDefault();
          onBack();
        }
        break;
      case "Home":
        e.preventDefault();
        setActive(request.items.findIndex(isStop));
        break;
      case "End": {
        e.preventDefault();
        const reversed = [...request.items].reverse().findIndex(isStop);
        if (reversed >= 0) setActive(request.items.length - 1 - reversed);
        break;
      }
      case "Enter":
      case " ":
        e.preventDefault();
        activate(active);
        break;
      case "Escape":
        e.preventDefault();
        if (onBack) onBack();
        else onClose();
        break;
      case "Tab":
        e.preventDefault();
        onClose();
        break;
      default:
        if (e.key.length === 1) {
          const letter = e.key.toLowerCase();
          const start = active + 1;
          const items = request.items;
          for (let step = 0; step < items.length; step++) {
            const i = (start + step) % items.length;
            const it = items[i];
            if (isStop(it) && "label" in it && it.label.toLowerCase().startsWith(letter)) {
              setActive(i);
              break;
            }
          }
        }
    }
  }

  const open = sub !== null ? request.items[sub.index] : null;
  const subRequest = useMemo(
    () => (open?.type === "submenu" && items.current[sub!.index] ? { items: open.items, beside: items.current[sub!.index]! } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, sub?.index],
  );

  return createPortal(
    <>
    <div
      ref={ref}
      className={cx("menu", onBack && "is-sub")}
      role="menu"
      tabIndex={-1}
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {request.items.map((item, i) => {
        if (item.type === "separator") return <div key={i} className="menu-separator" role="separator" />;
        if (item.type === "heading")
          return (
            <div key={i} className="menu-heading" role="presentation">
              {item.label}
            </div>
          );
        if (item.type === "submenu") {
          const Icon = item.icon;
          return (
            <div
              key={i}
              ref={(el) => {
                items.current[i] = el;
              }}
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={sub?.index === i}
              aria-disabled={item.disabled || undefined}
              className={cx("menu-item", "has-sub", item.disabled && "is-disabled", (i === active || sub?.index === i) && "is-active")}
              onPointerMove={() => {
                if (item.disabled) return;
                setActive(i);
                if (sub?.index !== i) setSub({ index: i, focus: false });
              }}
              onClick={() => activate(i)}
            >
              <span className="menu-item-icon">{Icon && <Icon size={16} aria-hidden="true" />}</span>
              <span className="menu-item-label">{item.label}</span>
              <ChevronRight className="menu-item-more" size={14} aria-hidden="true" />
            </div>
          );
        }
        const Icon = item.icon;
        return (
          <div
            key={i}
            role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={item.checked}
            aria-disabled={item.disabled || undefined}
            className={cx(
              "menu-item",
              item.danger && "is-danger",
              item.disabled && "is-disabled",
              i === active && "is-active",
            )}
            onPointerMove={() => {
              if (item.disabled) return;
              setActive(i);
              if (sub) {
                setSub(null);
                ref.current?.focus();
              }
            }}
            onClick={() => activate(i)}
          >
            <span className="menu-item-icon">
              {item.checked !== undefined ? (
                item.checked && <Check size={16} aria-hidden="true" />
              ) : (
                Icon && <Icon size={16} aria-hidden="true" />
              )}
            </span>
            <span className="menu-item-label">{item.label}</span>
            {item.shortcut && <span className="menu-item-shortcut">{item.shortcut}</span>}
          </div>
        );
      })}
    </div>
    {subRequest && (
      <Menu
        key={sub!.index}
        request={subRequest}
        onClose={onClose}
        onBack={() => {
          setSub(null);
          ref.current?.focus();
        }}
        focus={sub!.focus}
      />
    )}
    </>,
    document.body,
  );
}
