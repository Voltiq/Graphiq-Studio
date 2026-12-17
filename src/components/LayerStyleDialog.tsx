import { useEffect, useRef, useState } from "react";
import { BLEND_MODES, BLEND_NAMES, type BlendMode } from "../engine/blend";
import type { Doc, EffectKind, Layer, LayerEffect, LayerStyle } from "../engine/document";
import { defaultEffect, EFFECT_KINDS, EFFECT_NAMES, MAX_EFFECT_SIZE } from "../engine/effects";
import { t } from "../lib/i18n";
import { closeDialog } from "../state/dialogs";
import { changed, commitStyle } from "../state/editor";
import { ColourRow, GradientFields } from "./FillDialog";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";
import { Checkbox, Segmented, SliderField } from "./ui/Controls";
import { Select } from "./ui/Select";

const blendOptions = BLEND_MODES.map((m) => ({ value: m, label: t(BLEND_NAMES[m]) }));

/** The style with `kind` replaced by `e` (added at its place in the list when it's new). */
function withEffect(style: LayerStyle, e: LayerEffect): LayerStyle {
  const has = style.effects.some((x) => x.kind === e.kind);
  const effects = has ? style.effects.map((x) => (x.kind === e.kind ? e : x)) : [...style.effects, e];
  effects.sort((a, b) => EFFECT_KINDS.indexOf(a.kind) - EFFECT_KINDS.indexOf(b.kind));
  return { ...style, effects };
}

/**
 * A layer's effects (Photoshop's Layer Style): each kind ticked on or off on the left, the chosen
 * one's settings on the right, shown on the canvas as they change. OK makes them one step.
 */
export function LayerStyleDialog({ doc, layer, focus }: { doc: Doc; layer: Layer; focus?: EffectKind }) {
  const before = useRef(layer.style);
  const [style, setStyle] = useState<LayerStyle>(() => {
    const s = layer.style ?? { effects: [], fill: 1 };
    // Opened for one kind: it's switched on.
    if (focus && !s.effects.some((e) => e.kind === focus && e.enabled)) {
      const e = s.effects.find((x) => x.kind === focus) ?? defaultEffect(focus);
      return withEffect({ ...s, hidden: false }, { ...e, enabled: true });
    }
    return s;
  });
  const [sel, setSel] = useState<EffectKind | "blending">(focus ?? style.effects[0]?.kind ?? "blending");
  const done = useRef(false);

  useEffect(() => {
    doc.previewing = true;
    return () => {
      doc.previewing = false;
      if (!done.current) {
        layer.style = before.current;
        doc.markAllDirty();
        changed();
      }
    };
  }, [doc, layer]);

  useEffect(() => {
    layer.style = style;
    doc.markAllDirty();
    changed();
  }, [doc, layer, style]);

  const finish = (ok: boolean) => {
    if (ok) {
      done.current = true;
      layer.style = before.current;
      // Effects switched off and left at their starting values are dropped.
      const effects = style.effects.filter((e) => e.enabled || before.current?.effects.some((b) => b.kind === e.kind));
      // The previewed style itself where nothing was dropped: its tiles are made already.
      commitStyle(doc, layer, effects.length === style.effects.length ? style : { ...style, effects });
    }
    closeDialog();
  };

  const effect = (k: EffectKind) => style.effects.find((e) => e.kind === k);
  const put = (e: LayerEffect) => setStyle(withEffect(style, e));
  const toggle = (k: EffectKind, on: boolean) => {
    put({ ...(effect(k) ?? defaultEffect(k)), enabled: on });
    if (on) setSel(k);
  };
  const cur = sel === "blending" ? null : (effect(sel) ?? defaultEffect(sel));
  const set = (change: Partial<LayerEffect>) => cur && put({ ...cur, ...change, enabled: true });

  return (
    <Modal
      title={t("Layer style")}
      size="medium"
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
      <div className="style-dialog">
        <div className="style-list" role="listbox" aria-label={t("Effects")}>
          <button type="button" role="option" aria-selected={sel === "blending"} className="style-item style-item-plain" onClick={() => setSel("blending")}>
            {t("Blending")}
          </button>
          {EFFECT_KINDS.map((k) => (
            <div key={k} role="option" aria-selected={sel === k} className="style-item">
              <Checkbox checked={!!effect(k)?.enabled} onChange={(on) => toggle(k, on)}>
                <span className="visually-hidden">{t(EFFECT_NAMES[k])}</span>
              </Checkbox>
              <button type="button" className="style-item-name" onClick={() => (effect(k)?.enabled ? setSel(k) : toggle(k, true))}>
                {t(EFFECT_NAMES[k])}
              </button>
            </div>
          ))}
        </div>
        <div className="style-pane">
          {sel === "blending" || !cur ? (
            <>
              <SliderField
                label={t("Fill opacity")}
                value={Math.round(style.fill * 100)}
                min={0}
                max={100}
                unit="%"
                defaultValue={100}
                onChange={(v) => setStyle({ ...style, fill: v / 100 })}
              />
              <p className="settings-hint">{t("Fades the layer's own pixels and leaves its effects as they are.")}</p>
              <Checkbox checked={!style.hidden} onChange={(on) => setStyle({ ...style, hidden: !on })}>
                {t("Show effects")}
              </Checkbox>
            </>
          ) : (
            <EffectFields e={cur} set={set} />
          )}
        </div>
      </div>
    </Modal>
  );
}

function BlendRow({ label = t("Blend mode"), value, onChange }: { label?: string; value: BlendMode; onChange: (b: BlendMode) => void }) {
  return (
    <div className="form-field">
      <span className="form-label">{label}</span>
      <Select<BlendMode> label={label} value={value} options={blendOptions} onChange={onChange} />
    </div>
  );
}

const pct = (v: number) => Math.round(v * 100);

function EffectFields({ e, set }: { e: LayerEffect; set: (c: Partial<LayerEffect>) => void }) {
  const opacity = (key: "opacity" | "shadowOpacity" = "opacity", label = t("Opacity")) => (
    <SliderField label={label} value={pct(e[key])} min={0} max={100} unit="%" defaultValue={pct(defaultEffect(e.kind)[key])} onChange={(v) => set({ [key]: v / 100 })} />
  );
  const size = (min = 0) => <SliderField label={t("Size")} value={e.size} min={min} max={MAX_EFFECT_SIZE} unit="px" gamma={2} defaultValue={defaultEffect(e.kind).size} onChange={(size) => set({ size })} />;
  const angle = <SliderField label={t("Angle")} value={e.angle} min={-180} max={180} unit="°" bipolar defaultValue={120} onChange={(angle) => set({ angle })} />;
  const spread = (label: string) => <SliderField label={label} value={pct(e.spread)} min={0} max={100} unit="%" defaultValue={0} onChange={(v) => set({ spread: v / 100 })} />;
  const colour = <ColourRow label={t("Colour")} value={e.colour} onChange={(colour) => set({ colour })} />;
  switch (e.kind) {
    case "dropShadow":
    case "innerShadow":
      return (
        <>
          <BlendRow value={e.blend} onChange={(blend) => set({ blend })} />
          {colour}
          {opacity()}
          {angle}
          <SliderField label={t("Distance")} value={e.distance} min={0} max={MAX_EFFECT_SIZE} unit="px" gamma={2} defaultValue={5} onChange={(distance) => set({ distance })} />
          {spread(e.kind === "dropShadow" ? t("Spread") : t("Choke"))}
          {size()}
        </>
      );
    case "outerGlow":
    case "innerGlow":
      return (
        <>
          <BlendRow value={e.blend} onChange={(blend) => set({ blend })} />
          {colour}
          {opacity()}
          {e.kind === "innerGlow" && (
            <div className="form-field">
              <Segmented
                label={t("Source")}
                value={e.source}
                onChange={(source) => set({ source })}
                options={[
                  { value: "edge", label: t("Edge") },
                  { value: "centre", label: t("Centre") },
                ]}
              />
            </div>
          )}
          {spread(e.kind === "outerGlow" ? t("Spread") : t("Choke"))}
          {size()}
        </>
      );
    case "stroke":
      return (
        <>
          {size(1)}
          <div className="form-field">
            <Segmented
              label={t("Position")}
              value={e.position}
              onChange={(position) => set({ position })}
              options={[
                { value: "outside", label: t("Outside") },
                { value: "inside", label: t("Inside") },
                { value: "centre", label: t("Centre") },
              ]}
            />
          </div>
          <BlendRow value={e.blend} onChange={(blend) => set({ blend })} />
          {opacity()}
          {colour}
        </>
      );
    case "bevel":
      return (
        <>
          <div className="form-field">
            <span className="form-label">{t("Style")}</span>
            <Select<LayerEffect["style"]>
              label={t("Style")}
              value={e.style}
              options={[
                { value: "inner", label: t("Inner bevel") },
                { value: "outer", label: t("Outer bevel") },
                { value: "emboss", label: t("Emboss") },
                { value: "pillow", label: t("Pillow emboss") },
              ]}
              onChange={(style) => set({ style })}
            />
          </div>
          <SliderField label={t("Depth")} value={Math.round(e.depth * 100)} min={1} max={1000} unit="%" gamma={2} defaultValue={100} onChange={(v) => set({ depth: v / 100 })} />
          <div className="form-field">
            <Segmented
              label={t("Direction")}
              value={e.up ? "up" : "down"}
              onChange={(d) => set({ up: d === "up" })}
              options={[
                { value: "up", label: t("Up") },
                { value: "down", label: t("Down") },
              ]}
            />
          </div>
          {size()}
          <SliderField label={t("Soften")} value={e.soften} min={0} max={16} unit="px" defaultValue={0} onChange={(soften) => set({ soften })} />
          {angle}
          <SliderField label={t("Altitude")} value={e.altitude} min={0} max={90} unit="°" defaultValue={30} onChange={(altitude) => set({ altitude })} />
          <BlendRow label={t("Highlight")} value={e.blend} onChange={(blend) => set({ blend })} />
          <ColourRow label={t("Highlight colour")} value={e.colour} onChange={(colour) => set({ colour })} />
          {opacity("opacity", t("Highlight opacity"))}
          <BlendRow label={t("Shadow")} value={e.shadowBlend} onChange={(shadowBlend) => set({ shadowBlend })} />
          <ColourRow label={t("Shadow colour")} value={e.shadowColour} onChange={(shadowColour) => set({ shadowColour })} />
          {opacity("shadowOpacity", t("Shadow opacity"))}
        </>
      );
    case "colourOverlay":
      return (
        <>
          <BlendRow value={e.blend} onChange={(blend) => set({ blend })} />
          {colour}
          {opacity()}
        </>
      );
    case "gradientOverlay":
      return (
        <>
          <BlendRow value={e.blend} onChange={(blend) => set({ blend })} />
          {opacity()}
          {e.gradient?.kind === "gradient" && <GradientFields spec={e.gradient} onChange={(gradient) => set({ gradient })} />}
        </>
      );
  }
}
