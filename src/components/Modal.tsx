import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { IconButton } from "./ui/Button";

/** Open dialogs, innermost last: only that one hears the keyboard. */
const open: object[] = [];

/**
 * A dialog in the Graphiq look. Escape or a click on the dimmed page closes
 * it; Tab and Shift+Tab stay inside; focus starts on `initialFocus` (or the
 * first control) and goes back where it was afterwards.
 */
export function Modal({
  title,
  size = "small",
  role = "dialog",
  onClose,
  footer,
  children,
  className,
  initialFocus,
  dismissible = true,
  onSubmit,
  preview = false,
  onOutsidePointer,
}: {
  title: ReactNode;
  size?: "small" | "medium" | "large";
  role?: "dialog" | "alertdialog";
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  initialFocus?: React.RefObject<HTMLElement | null>;
  /** A click on the dimmed page closes it (off for questions that need an answer). */
  dismissible?: boolean;
  /** Enter in a field confirms the dialog (after the field has taken its value), as OK does. */
  onSubmit?: () => void;
  /** The dialog previews its change on the canvas: no dimming, and it sits at the side out of the way. */
  preview?: boolean;
  /** A press outside the dialog (on the canvas, say), for dialogs that pick from the picture. */
  onOutsidePointer?: (e: React.PointerEvent) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const first = initialFocus?.current ?? el?.querySelector<HTMLElement>(".modal-body input, .modal-body button, .modal-footer button");
    first?.focus();
    const me = {};
    open.push(me);
    const onKey = (e: KeyboardEvent) => {
      if (open[open.length - 1] !== me) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        closeRef.current();
      } else if (e.key === "Enter" && !e.repeat && submitRef.current && el?.contains(e.target as Node)) {
        const target = e.target as HTMLElement;
        if (target.tagName !== "INPUT" || e.isComposing) return;
        // Let the field apply what was typed first; the next render's handler then sees it.
        window.setTimeout(() => submitRef.current?.(), 0);
      } else if (e.key === "Tab" && el) {
        const items = [...el.querySelectorAll<HTMLElement>("button, input, textarea, select, [tabindex]:not([tabindex='-1'])")].filter(
          (x) => !x.hasAttribute("disabled") && x.offsetParent !== null,
        );
        if (!items.length) return;
        const i = items.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey && (i <= 0)) {
          e.preventDefault();
          items[items.length - 1].focus();
        } else if (!e.shiftKey && i === items.length - 1) {
          e.preventDefault();
          items[0].focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      open.splice(open.indexOf(me), 1);
      before?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // On the page itself, so a dialog opened from inside another isn't clipped by it.
  return createPortal(
    <div
      className={cx("blanket", preview && "is-preview", onOutsidePointer && "is-picking")}
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (onOutsidePointer) onOutsidePointer(e);
        else if (dismissible && !preview) onClose();
      }}
    >
      <div ref={ref} className={cx("modal", `modal-${size}`, className)} role={role} aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
        <div className="modal-header">
          <h2 className="modal-title">{title}</h2>
          <IconButton icon={X} label={t("Close")} onClick={onClose} />
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
