import { useEffect, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { BrushShape } from "../engine/dynamics";
import { imageTips, isCustomTip } from "../engine/tips";
import { drawBrushPreview, drawTip, inkOf, type PreviewBrush } from "../lib/brushPreview";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { activeDoc, bump, useApp, type BrushSettings as Settings } from "../state/app";
import { defineTipFromSelection, deleteTip, savePreset } from "../state/brushes";
import { Button } from "./ui/Button";
import { Checkbox, Segmented, SliderField } from "./ui/Controls";
import { Menu, type MenuRequest } from "./ui/Menu";
import { Popover } from "./ui/Popover";

/** A canvas showing the brush's stroke, drawn again when the brush changes. */
export function BrushStrokePreview({ brush, className }: { brush: PreviewBrush; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const key = JSON.stringify(brush);
  useEffect(() => {
    const c = ref.current;
    if (c) drawBrushPreview(c, brush, inkOf(c));
    // The key stands for the brush.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return <canvas ref={ref} className={cx("brush-preview", className)} aria-hidden="true" />;
}

/** A canvas showing the tip alone. */
export function TipThumb({ shape, hardness, className }: { shape: BrushShape; hardness: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const key = `${shape.tip}|${shape.angle}|${shape.roundness}|${hardness}`;
  useEffect(() => {
    const c = ref.current;
    if (c) drawTip(c, shape, hardness, inkOf(c));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return <canvas ref={ref} className={cx("tip-thumb", className)} aria-hidden="true" />;
}

const pct = (v: number) => Math.round(v * 100);

/** The brush's tip and dynamics, in a popover from the option bar. */
export function BrushSettingsPopover({ s, anchor, onClose }: { s: Settings; anchor: HTMLElement; onClose: () => void }) {
  useApp();
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const shape = s.shape;
  const set = (patch: Partial<BrushShape>) => {
    s.shape = { ...s.shape, ...patch };
    bump();
  };
  const tips: { id: string; name: string }[] = [{ id: "round", name: t("Round") }, { id: "square", name: t("Square") }, ...imageTips().map((x) => ({ id: x.id, name: isCustomTip(x.id) ? x.name : t(x.name) }))];
  const doc = activeDoc();

  return (
    <Popover anchor={anchor} onClose={onClose} label={t("Brush settings")} className="brush-pop">
      <BrushStrokePreview brush={s} className="brush-pop-preview" />
      <div className="brush-pop-body">
        <section className="brush-sec">
          <h3 className="brush-sec-title">{t("Tip")}</h3>
          <div className="tip-grid" role="radiogroup" aria-label={t("Brush tip")}>
            {tips.map((tip) => (
              <button
                key={tip.id}
                type="button"
                role="radio"
                aria-checked={shape.tip === tip.id}
                aria-label={tip.name}
                data-tooltip={tip.name}
                className={cx("tip-choice", shape.tip === tip.id && "is-on")}
                onClick={() => set({ tip: tip.id })}
                onContextMenu={(e) => {
                  if (!isCustomTip(tip.id)) return;
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, items: [{ label: t("Delete tip"), icon: Trash2, danger: true, onSelect: () => deleteTip(tip.id) }] });
                }}
              >
                <TipThumb shape={{ ...shape, tip: tip.id, angle: 0, roundness: 1 }} hardness={s.hardness} />
              </button>
            ))}
            <button
              type="button"
              className="tip-choice tip-add"
              aria-label={t("Make a tip from the selection")}
              data-tooltip={t("Make a tip from the selection (dark pixels paint)")}
              disabled={!doc}
              onClick={() => doc && defineTipFromSelection(doc)}
            >
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>
          <SliderField layout="inline" label={t("Angle")} value={shape.angle} min={-180} max={180} unit="°" bipolar defaultValue={0} onChange={(v) => set({ angle: v })} />
          <div className="brush-row">
            <span className="brush-row-label">{t("Angle follows")}</span>
            <Segmented
              size="compact"
              label={t("Angle follows")}
              value={shape.angleMode}
              onChange={(angleMode) => set({ angleMode })}
              options={[
                { value: "fixed", label: t("Fixed") },
                { value: "direction", label: t("Stroke"), tooltip: t("The tip turns with the stroke's direction") },
                { value: "tilt", label: t("Pen tilt"), tooltip: t("The tip turns the way the pen leans") },
              ]}
            />
          </div>
          <SliderField layout="inline" label={t("Roundness")} value={pct(shape.roundness)} min={5} max={100} unit="%" defaultValue={100} onChange={(v) => set({ roundness: v / 100 })} />
          <SliderField
            layout="inline"
            label={t("Spacing")}
            value={pct(s.spacing)}
            min={1}
            max={200}
            unit="%"
            gamma={2}
            defaultValue={12}
            onChange={(v) => {
              s.spacing = v / 100;
              bump();
            }}
          />
        </section>
        <section className="brush-sec">
          <h3 className="brush-sec-title">{t("Scatter and jitter")}</h3>
          <SliderField layout="inline" label={t("Scatter")} value={pct(shape.scatter)} min={0} max={200} unit="%" defaultValue={0} onChange={(v) => set({ scatter: v / 100 })} />
          <SliderField layout="inline" label={t("Size jitter")} value={pct(shape.sizeJitter)} min={0} max={100} unit="%" defaultValue={0} onChange={(v) => set({ sizeJitter: v / 100 })} />
          <SliderField layout="inline" label={t("Angle jitter")} value={pct(shape.angleJitter)} min={0} max={100} unit="%" defaultValue={0} onChange={(v) => set({ angleJitter: v / 100 })} />
          <SliderField layout="inline" label={t("Hue jitter")} value={pct(shape.hueJitter)} min={0} max={100} unit="%" defaultValue={0} onChange={(v) => set({ hueJitter: v / 100 })} />
          <SliderField layout="inline" label={t("Brightness jitter")} value={pct(shape.brightJitter)} min={0} max={100} unit="%" defaultValue={0} onChange={(v) => set({ brightJitter: v / 100 })} />
        </section>
        <section className="brush-sec">
          <h3 className="brush-sec-title">{t("Texture")}</h3>
          <SliderField layout="inline" label={t("Grain")} value={pct(shape.grain)} min={0} max={100} unit="%" defaultValue={0} onChange={(v) => set({ grain: v / 100 })} />
          <SliderField layout="inline" label={t("Grain size")} value={shape.grainScale} min={2} max={100} unit="px" gamma={1.6} defaultValue={24} onChange={(v) => set({ grainScale: v })} />
          <SliderField layout="inline" label={t("Dual brush")} value={shape.dual} min={0} max={100} unit="px" gamma={1.6} defaultValue={0} display={(v) => v} onChange={(v) => set({ dual: v })} />
          <Checkbox checked={shape.wet} onChange={(wet) => set({ wet })}>
            {t("Wet edges")}
          </Checkbox>
        </section>
      </div>
      <div className="brush-pop-foot">
        <Button
          spacing="compact"
          onClick={() => {
            savePreset(t("My brush"));
            onClose();
          }}
        >
          {t("Save as preset")}
        </Button>
      </div>
      {menu && <Menu request={menu} onClose={() => setMenu(null)} />}
    </Popover>
  );
}
