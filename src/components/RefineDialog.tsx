import { useEffect, useRef, useState } from "react";
import { putSelection, selectionStep, type Doc } from "../engine/document";
import { MAX_RADIUS, refine, type RefineOp } from "../engine/refine";
import type { Selection } from "../engine/selection";
import { t } from "../lib/i18n";
import { closeDialog } from "../state/dialogs";
import { afterEdit, changed } from "../state/editor";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";
import { SliderField } from "./ui/Controls";

export const REFINE_NAMES: Record<RefineOp, string> = {
  feather: "Feather selection",
  smooth: "Smooth selection",
  expand: "Expand selection",
  contract: "Contract selection",
  border: "Border selection",
};

const DEFAULTS: Record<RefineOp, number> = { feather: 10, smooth: 4, expand: 10, contract: 10, border: 8 };
const last: Partial<Record<RefineOp, number>> = {};

/**
 * Feather, smooth, expand, contract or border the selection by a radius, with
 * the result shown on the canvas as the value changes. OK makes it one step.
 */
export function RefineDialog({ doc, op }: { doc: Doc; op: RefineOp }) {
  const original = useRef<Selection | null>(doc.selection);
  const [radius, setRadius] = useState(last[op] ?? DEFAULTS[op]);
  const result = useRef<Selection | null>(null);
  /** The radius `result` was made with. */
  const resultRadius = useRef<number | null>(null);
  const radiusRef = useRef(radius);
  radiusRef.current = radius;

  /** Shows the selection refined by `r` (and keeps it, for OK). */
  const show = (r: number) => {
    const sel = original.current;
    if (!sel) return;
    const next = refine(doc, sel, op, r);
    if (result.current && result.current !== sel) result.current.release();
    result.current = next && next !== sel ? next.retain() : next;
    resultRadius.current = r;
    putSelection(doc, next);
    changed();
  };

  // Hold the original while previews come and go.
  useEffect(() => {
    const sel = original.current;
    sel?.retain();
    return () => sel?.release();
  }, []);

  // The preview, a moment after the value settles (a big selection takes a few frames).
  useEffect(() => {
    const timer = window.setTimeout(() => show(radius), 60);
    return () => window.clearTimeout(timer);
  }, [radius, doc, op]);

  const finish = (apply: boolean) => {
    const sel = original.current;
    // OK before the preview caught up with the last value: make it now.
    if (apply && resultRadius.current !== radiusRef.current) show(radiusRef.current);
    const next = result.current;
    putSelection(doc, sel);
    if (apply && next !== sel) {
      last[op] = radius;
      selectionStep(doc, next, t(REFINE_NAMES[op]));
      afterEdit();
    }
    if (next && next !== sel) next.release();
    result.current = null;
    changed();
    closeDialog();
  };

  return (
    <Modal
      title={t(REFINE_NAMES[op])}
      size="small"
      preview
      onClose={() => finish(false)}
      onSubmit={() => finish(true)}
      footer={
        <>
          <Button appearance="subtle" onClick={() => finish(false)}>
            {t("Cancel")}
          </Button>
          <Button appearance="primary" onClick={() => finish(true)}>
            {t("OK")}
          </Button>
        </>
      }
    >
      <SliderField
        label={op === "border" ? t("Width") : t("Radius")}
        value={radius}
        min={op === "border" ? 1 : 0}
        max={MAX_RADIUS[op]}
        gamma={2.2}
        unit="px"
        defaultValue={DEFAULTS[op]}
        onChange={(v) => setRadius(Math.round(v))}
      />
    </Modal>
  );
}
