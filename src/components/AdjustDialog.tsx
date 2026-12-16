import { useEffect, useMemo, useRef, useState } from "react";
import { AdjustPreview, defaults, type AdjustDef, type Params } from "../engine/adjust";
import type { Doc } from "../engine/document";
import { t } from "../lib/i18n";
import { applyAdjustment, colourContext, lastParams } from "../state/adjust";
import { closeDialog } from "../state/dialogs";
import { changed } from "../state/editor";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";
import { Checkbox, Segmented, SliderField } from "./ui/Controls";
import { Select } from "./ui/Select";

/** A table that maps a value to a colour, as a CSS gradient. */
const lutGradient = (lut: Uint8Array) => {
  const stops: string[] = [];
  for (let i = 0; i <= 256; i += 32) {
    const j = Math.min(255, i) * 4;
    stops.push(`rgb(${lut[j]} ${lut[j + 1]} ${lut[j + 2]}) ${(Math.min(255, i) / 255) * 100}%`);
  }
  return `linear-gradient(90deg, ${stops.join(", ")})`;
};

/**
 * Any adjustment with values: a slider (or checkbox) for each, the change on
 * the canvas as they move, Preview off to see the original, Reset for the
 * defaults. OK makes it one history step on the active layer.
 */
export function AdjustDialog({ doc, def }: { doc: Doc; def: AdjustDef }) {
  const [values, setValues] = useState<Params>(() => ({ ...defaults(def), ...lastParams[def.id] }));
  const [preview, setPreview] = useState(true);
  const [group, setGroup] = useState(def.defaultGroup ?? def.groups?.[0]?.key ?? "");
  const live = useRef<AdjustPreview | null>(null);
  const valuesRef = useRef(values);
  valuesRef.current = values;
  const lut = useMemo(() => def.lutFrom?.(values, colourContext()) ?? null, [def, values]);
  const lutRef = useRef(lut);
  lutRef.current = lut;

  useEffect(() => {
    const layer = doc.active;
    if (!layer) return;
    const p = new AdjustPreview(doc, layer, def, valuesRef.current, lutRef.current);
    live.current = p;
    changed();
    return () => {
      p.dispose();
      live.current = null;
      changed();
    };
  }, [doc, def]);

  useEffect(() => {
    live.current?.set(values, preview, lut);
    changed();
  }, [values, preview, lut]);

  const finish = (apply: boolean) => {
    if (apply) {
      lastParams[def.id] = { ...valuesRef.current };
      // The preview stands down first, so the step is made from the layer's own tiles.
      live.current?.dispose();
      live.current = null;
      applyAdjustment(def, valuesRef.current, lutRef.current);
    }
    closeDialog();
  };

  const set = (key: string, v: number) => setValues((old) => ({ ...old, [key]: v }));

  return (
    <Modal
      title={t(def.name)}
      size="small"
      preview
      onClose={() => finish(false)}
      onSubmit={() => finish(true)}
      footer={
        <>
          <div className="modal-footer-start">
            <Checkbox checked={preview} onChange={setPreview}>
              {t("Preview")}
            </Checkbox>
          </div>
          <Button appearance="subtle" onClick={() => setValues(defaults(def))}>
            {t("Reset")}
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
      <div className="adjust-fields">
        {def.groups && (
          <div className="form-field adjust-choice">
            <span className="form-label">{t(def.groupLabel ?? "Range")}</span>
            {def.groups.length <= 3 ? (
              <Segmented
                label={t(def.groupLabel ?? "Range")}
                value={group}
                onChange={setGroup}
                options={def.groups.map((g) => ({ value: g.key, label: t(g.label) }))}
              />
            ) : (
              <Select
                label={t(def.groupLabel ?? "Range")}
                value={group}
                onChange={setGroup}
                options={def.groups.map((g) => ({ value: g.key, label: t(g.label) }))}
              />
            )}
          </div>
        )}
        {[...def.params.filter((p) => p.group === group), ...def.params.filter((p) => !p.group)].map((p) =>
          p.options ? (
            <div key={p.key} className="form-field adjust-choice">
              <span className="form-label">{t(p.label)}</span>
              <Select<number> label={t(p.label)} value={values[p.key]} onChange={(v) => set(p.key, v)} options={p.options.map((o) => ({ value: o.value, label: t(o.label) }))} />
              {lut && def.lutFrom && <div className="gradient-strip" style={{ background: lutGradient(lut) }} />}
            </div>
          ) : p.check ? (
            <Checkbox key={p.key} checked={values[p.key] > 0.5} onChange={(v) => set(p.key, v ? 1 : 0)}>
              {t(p.label)}
            </Checkbox>
          ) : (
            <SliderField
              key={p.key}
              label={t(p.label)}
              value={values[p.key]}
              min={p.min}
              max={p.max}
              step={p.step ?? 1}
              unit={p.unit}
              bipolar={p.bipolar}
              defaultValue={p.default}
              onChange={(v) => set(p.key, v)}
            />
          ),
        )}
      </div>
    </Modal>
  );
}
