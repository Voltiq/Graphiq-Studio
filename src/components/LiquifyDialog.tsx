import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Expand, MoveRight, RotateCcw, RotateCw, Shrink, Snowflake, SunSnow, Undo2, type LucideIcon } from "lucide-react";
import type { Doc } from "../engine/document";
import { Liquify, type LiquifyTool } from "../engine/liquify";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { closeDialog } from "../state/dialogs";
import { applyLiquify } from "../state/liquify";
import { imageAt, onViewChange, setView, viewport, zoomStep } from "../state/viewport";
import { Modal } from "./Modal";
import { Button, IconButton } from "./ui/Button";
import { Checkbox, SliderField } from "./ui/Controls";

const TOOLS: { id: LiquifyTool; label: string; icon: LucideIcon; key: string }[] = [
  { id: "push", label: "Push", icon: MoveRight, key: "W" },
  { id: "twirl", label: "Twirl clockwise", icon: RotateCw, key: "C" },
  { id: "twirl-left", label: "Twirl anticlockwise", icon: RotateCcw, key: "Alt+C" },
  { id: "pucker", label: "Pucker", icon: Shrink, key: "S" },
  { id: "bloat", label: "Bloat", icon: Expand, key: "B" },
  { id: "reconstruct", label: "Reconstruct", icon: Undo2, key: "R" },
  { id: "freeze", label: "Freeze", icon: Snowflake, key: "F" },
  { id: "thaw", label: "Thaw", icon: SunSnow, key: "D" },
];

/** Tools that keep working while the pointer is held still. */
const HOLDS: LiquifyTool[] = ["twirl", "twirl-left", "pucker", "bloat", "reconstruct", "freeze", "thaw"];

/**
 * Liquify: brushes that push, twirl, pucker and bloat the layer's pixels, Reconstruct to put them
 * back, and a freeze mask to keep the brush off. Paint on the canvas while the dialog is open; the
 * wheel zooms, Space+drag pans, [ and ] size the brush.
 */
export function LiquifyDialog({ doc }: { doc: Doc }) {
  const [tool, setTool] = useState<LiquifyTool>("push");
  const [size, setSize] = useState(() => Math.max(10, Math.round(Math.min(doc.width, doc.height) / 8)));
  const [pressure, setPressure] = useState(50);
  const [rate, setRate] = useState(50);
  const [showFrozen, setShowFrozen] = useState(true);
  const liq = useRef<Liquify | null>(null);
  const done = useRef(false);
  const ring = useRef<HTMLDivElement>(null);
  const opts = useRef({ tool, size, pressure, rate });
  opts.current = { tool, size, pressure, rate };

  useEffect(() => {
    const layer = doc.target;
    if (!layer) return closeDialog();
    try {
      liq.current = new Liquify(doc, layer);
    } catch (e) {
      toast({ kind: "error", title: t("Liquify can't start"), description: e instanceof Error ? e.message : String(e) });
      closeDialog();
    }
    return () => {
      if (!done.current) liq.current?.dispose();
      liq.current = null;
    };
  }, [doc]);

  // The brush outline follows the pointer over the canvas, at the brush's size on screen.
  const placeRing = (cx: number, cy: number) => {
    const el = ring.current;
    const v = doc.view;
    if (!el || !v) return;
    const d = (opts.current.size * v.zoom) / viewport.dpr;
    const over = !!imageAt(doc, cx, cy) && !(document.elementFromPoint(cx, cy) as HTMLElement | null)?.closest(".modal");
    el.style.display = over ? "" : "none";
    el.style.width = el.style.height = `${d}px`;
    el.style.transform = `translate(${cx - d / 2}px, ${cy - d / 2}px)`;
  };
  const last = useRef<[number, number]>([-1e4, -1e4]);
  useEffect(() => {
    const blanket = document.querySelector<HTMLElement>(".blanket.is-picking");
    if (!blanket) return;
    const move = (e: PointerEvent) => {
      last.current = [e.clientX, e.clientY];
      placeRing(e.clientX, e.clientY);
    };
    const wheel = (e: WheelEvent) => {
      const el = document.querySelector(".viewport");
      if (!el) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomStep(doc, e.deltaY < 0 ? 1 : -1, [(e.clientX - r.left) * viewport.dpr, (e.clientY - r.top) * viewport.dpr]);
    };
    blanket.addEventListener("pointermove", move);
    blanket.addEventListener("wheel", wheel, { passive: false });
    const off = onViewChange(() => placeRing(...last.current));
    return () => {
      blanket.removeEventListener("pointermove", move);
      blanket.removeEventListener("wheel", wheel);
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => placeRing(...last.current), [size]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keys: the tools' letters, [ and ] for the size, Space held to pan.
  const space = useRef(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === "INPUT") return;
      if (e.key === " ") {
        space.current = true;
        e.preventDefault();
        return;
      }
      if (e.key === "[" || e.key === "]") {
        setSize((s) => Math.max(2, Math.min(4000, Math.round(s * (e.key === "]" ? 1.15 : 1 / 1.15)))));
        e.preventDefault();
        return;
      }
      const combo = (e.altKey ? "Alt+" : "") + e.key.toUpperCase();
      const hit = TOOLS.find((x) => x.key === combo);
      if (hit && !e.ctrlKey) {
        setTool(hit.id);
        e.preventDefault();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== " ") return;
      space.current = false;
      // Not a press of whichever button has the focus.
      if ((e.target as HTMLElement).tagName !== "INPUT") e.preventDefault();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  const stroke = (e: React.PointerEvent) => {
    const l = liq.current;
    const v = doc.view;
    if (!l || !v || e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // The pointer has gone already.
    }
    // Space held: pan instead.
    if (space.current) {
      const start = [e.clientX, e.clientY];
      const v0 = { ...v };
      const pan = (m: PointerEvent) => setView(doc, { ...v0, x: v0.x + (m.clientX - start[0]) * viewport.dpr, y: v0.y + (m.clientY - start[1]) * viewport.dpr });
      const end = () => {
        el.removeEventListener("pointermove", pan);
        el.removeEventListener("pointerup", end);
      };
      el.addEventListener("pointermove", pan);
      el.addEventListener("pointerup", end);
      return;
    }
    const at = imageAt(doc, e.clientX, e.clientY);
    if (!at) return;
    let prev = at;
    const pressureOf = (p: PointerEvent | React.PointerEvent) => (opts.current.pressure / 100) * (p.pointerType === "pen" ? Math.max(0.05, p.pressure) : 1);
    let pr = pressureOf(e);
    const amount = () => {
      const r = opts.current.rate / 100;
      const k = opts.current.tool;
      return k === "twirl" || k === "twirl-left" ? 0.3 * r : k === "pucker" || k === "bloat" ? 0.12 * r : 0.25 * r;
    };
    const dabAt = (x: number, y: number, delta: [number, number]) => l.dab(opts.current.tool, x, y, opts.current.size / 2, pr, delta, amount());
    if (opts.current.tool !== "push") dabAt(at[0], at[1], [0, 0]);
    // Held still, the tools that work over time keep going.
    const timer = HOLDS.includes(opts.current.tool) ? window.setInterval(() => dabAt(prev[0], prev[1], [0, 0]), 40) : 0;
    const move = (m: PointerEvent) => {
      const p = imageAt(doc, m.clientX, m.clientY);
      if (!p) return;
      pr = pressureOf(m);
      const dx = p[0] - prev[0];
      const dy = p[1] - prev[1];
      const dist = Math.hypot(dx, dy);
      const spacing = Math.max(1, opts.current.size * 0.08);
      if (dist < spacing) return;
      const n = Math.ceil(dist / spacing);
      for (let i = 1; i <= n; i++) dabAt(prev[0] + (dx * i) / n, prev[1] + (dy * i) / n, [dx / n, dy / n]);
      prev = p;
    };
    const end = () => {
      window.clearInterval(timer);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  };

  const finish = (apply: boolean) => {
    const l = liq.current;
    if (apply && l) {
      done.current = true;
      applyLiquify(l);
    }
    closeDialog();
  };

  return (
    <Modal title={t("Liquify")} size="small" preview className="liquify-dialog" onOutsidePointer={stroke} onClose={() => finish(false)} onSubmit={() => finish(true)}
      footer={
        <>
          <Button appearance="subtle" onClick={() => liq.current?.restoreAll()}>
            {t("Restore all")}
          </Button>
          <Button appearance="subtle" onClick={() => finish(false)}>
            {t("Cancel")}
          </Button>
          <Button appearance="primary" onClick={() => finish(true)}>
            {t("OK")}
          </Button>
        </>
      }
    >
      <div className="liquify-tools" role="toolbar" aria-label={t("Liquify tools")}>
        {TOOLS.map((x) => (
          <IconButton key={x.id} icon={x.icon} label={t(x.label)} shortcut={x.key} selected={tool === x.id} onClick={() => setTool(x.id)} />
        ))}
      </div>
      <SliderField label={t("Size")} value={size} min={2} max={4000} gamma={2.5} unit=" px" onChange={(v) => setSize(Math.round(v))} />
      <SliderField label={t("Pressure")} value={pressure} min={1} max={100} unit="%" onChange={setPressure} />
      <SliderField label={t("Rate")} value={rate} min={1} max={100} unit="%" onChange={setRate} />
      <div className="liquify-row">
        <Checkbox checked={showFrozen} onChange={(v) => (setShowFrozen(v), liq.current?.setShowFrozen(v))}>
          {t("Show frozen areas")}
        </Checkbox>
        <Button spacing="compact" appearance="subtle" onClick={() => liq.current?.thawAll()}>
          {t("Thaw all")}
        </Button>
      </div>
      <p className="liquify-hint">{t("Paint on the canvas. The wheel zooms, Space+drag pans, [ and ] size the brush.")}</p>
      {createPortal(<div ref={ring} className="liquify-ring" style={{ display: "none" }} aria-hidden="true" />, document.body)}
    </Modal>
  );
}
