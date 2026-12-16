import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cx } from "../../lib/utils";

/**
 * A panel dropped from an anchor (below it, or above when there's no room), for settings that don't fit
 * in a bar. Escape or a press outside it closes it; menus it opens count as inside.
 */
export function Popover({ anchor, onClose, label, className, children }: { anchor: HTMLElement; onClose: () => void; label: string; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current;
      if (!el) return;
      const r = anchor.getBoundingClientRect();
      const { width, height } = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const below = vh - r.bottom - 12;
      const above = r.top - 12;
      const down = below >= Math.min(height, 360) || below >= above;
      const maxHeight = Math.max(160, down ? below : above);
      const h = Math.min(height, maxHeight);
      setPos({
        left: Math.max(8, Math.min(r.left, vw - width - 8)),
        top: down ? r.bottom + 6 : r.top - 6 - h,
        maxHeight,
      });
    };
    place();
    const ro = new ResizeObserver(place);
    if (ref.current) ro.observe(ref.current);
    return () => ro.disconnect();
  }, [anchor]);

  useEffect(() => {
    const inside = (t: EventTarget | null) => !!(t as Element | null)?.closest?.(".popover, .menu") || anchor.contains(t as Node);
    const onDown = (e: PointerEvent) => {
      if (!inside(e.target)) onCloseRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".menu")) {
        e.stopPropagation();
        onCloseRef.current();
        anchor.focus();
      }
    };
    const onBlur = () => onCloseRef.current();
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [anchor]);

  return createPortal(
    <div
      ref={ref}
      className={cx("popover", className)}
      role="dialog"
      aria-label={label}
      style={pos ? { left: pos.left, top: pos.top, maxHeight: pos.maxHeight } : { left: -9999, top: 0 }}
    >
      {children}
    </div>,
    document.body,
  );
}
