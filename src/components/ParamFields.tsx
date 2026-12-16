import type { ParamSpec, Params } from "../engine/adjust";
import { t } from "../lib/i18n";
import { Checkbox, Segmented, SliderField } from "./ui/Controls";
import { Select } from "./ui/Select";

export interface ParamOwner {
  params: ParamSpec[];
  groups?: { key: string; label: string }[];
  groupLabel?: string;
}

/**
 * The fields for an adjustment's or filter's values: the group picker when it has groups (segmented for
 * three or fewer), then the picked group's values and the ones that belong to no group. A value with
 * options is a list, a check value a checkbox, the rest sliders.
 */
export function ParamFields({
  def,
  values,
  set,
  group,
  setGroup,
  strip,
}: {
  def: ParamOwner;
  values: Params;
  set: (key: string, v: number) => void;
  group: string;
  setGroup: (g: string) => void;
  /** A CSS background shown under a list (the gradient a gradient map uses). */
  strip?: string;
}) {
  return (
    <div className="adjust-fields">
      {def.groups && (
        <div className="form-field adjust-choice">
          <span className="form-label">{t(def.groupLabel ?? "Range")}</span>
          {def.groups.length <= 3 ? (
            <Segmented label={t(def.groupLabel ?? "Range")} value={group} onChange={setGroup} options={def.groups.map((g) => ({ value: g.key, label: t(g.label) }))} />
          ) : (
            <Select label={t(def.groupLabel ?? "Range")} value={group} onChange={setGroup} options={def.groups.map((g) => ({ value: g.key, label: t(g.label) }))} />
          )}
        </div>
      )}
      {[...def.params.filter((p) => p.group === group), ...def.params.filter((p) => !p.group)].map((p) =>
        p.options ? (
          <div key={p.key} className="form-field adjust-choice">
            <span className="form-label">{t(p.label)}</span>
            <Select<number> label={t(p.label)} value={values[p.key]} onChange={(v) => set(p.key, v)} options={p.options.map((o) => ({ value: o.value, label: t(o.label) }))} />
            {strip && <div className="gradient-strip" style={{ background: strip }} />}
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
  );
}
