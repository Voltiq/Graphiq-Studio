import { useEffect, useRef, useState } from "react";
import type { Doc, Layer } from "../engine/document";
import { PATTERN_NAMES, PATTERNS, type FillKind, type FillSpec, type PatternKind, type Rgb } from "../engine/fills";
import { GRADIENT_KINDS, GRADIENT_PRESETS, resolveStops, type GradientKind, type Rgba4 } from "../engine/gradient";
import { t } from "../lib/i18n";
import { app, rgbToHex } from "../state/app";
import { closeDialog } from "../state/dialogs";
import { changed, commitFill, defaultFill } from "../state/editor";
import { HexField, kindIcon } from "./GradientEditor";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";
import { Checkbox, Segmented, SliderField } from "./ui/Controls";
import { Select } from "./ui/Select";

const SHAPE_LABELS: Record<GradientKind, string> = {
  linear: "Linear",
  radial: "Radial",
  angle: "Angle",
  reflected: "Reflected",
  diamond: "Diamond",
  conical: "Conical",
};

const rgbOf = (c: { r: number; g: number; b: number }): Rgb => [c.r, c.g, c.b];
const hexOf = (c: Rgb) => rgbToHex({ r: c[0], g: c[1], b: c[2], a: 1 });
const cssStops = (stops: { at: number; c: Rgba4 }[]) =>
  `linear-gradient(to right, ${stops.map((s) => `rgba(${s.c[0]}, ${s.c[1]}, ${s.c[2]}, ${s.c[3]}) ${(s.at * 100).toFixed(1)}%`).join(", ")})`;

/** A colour: its swatch, its hex value, and the primary and secondary colours to take. */
export function ColourRow({ label, value, onChange }: { label: string; value: Rgb; onChange: (c: Rgb) => void }) {
  const hex = hexOf(value);
  return (
    <div className="form-field">
      <span className="form-label">{label}</span>
      <div className="grad-color-row">
        <span className="grad-swatch" style={{ background: hex }} aria-hidden="true" />
        <HexField key={hex} value={hex} onChange={onChange} />
        <Button appearance="subtle" onClick={() => onChange(rgbOf(app.primary))}>
          {t("Primary")}
        </Button>
        <Button appearance="subtle" onClick={() => onChange(rgbOf(app.secondary))}>
          {t("Secondary")}
        </Button>
      </div>
    </div>
  );
}

type GradientSpec = Extract<FillSpec, { kind: "gradient" }>;

/** A gradient's colours (from presets), shape, angle, scale and direction. */
export function GradientFields({ spec, onChange }: { spec: GradientSpec; onChange: (s: GradientSpec) => void }) {
  const setSpec = onChange;
  return (
    <>
      <div className="form-field">
        <span className="form-label">{t("Colours")}</span>
        <div className="grad-presets">
          <button
            type="button"
            className="grad-preset"
            style={{ ["--grad" as string]: cssStops(resolveStops(app.gradient.stops, rgbOf(app.primary), rgbOf(app.secondary))) }}
            aria-label={t("The gradient tool's")}
            data-tooltip={t("The gradient tool's")}
            onClick={() => setSpec({ ...spec, stops: resolveStops(app.gradient.stops, rgbOf(app.primary), rgbOf(app.secondary)) })}
          />
          {GRADIENT_PRESETS.map((p) => {
            const stops = resolveStops(p.stops, rgbOf(app.primary), rgbOf(app.secondary));
            return (
              <button
                key={p.label}
                type="button"
                className="grad-preset"
                style={{ ["--grad" as string]: cssStops(stops) }}
                aria-label={t(p.label)}
                data-tooltip={t(p.label)}
                onClick={() => setSpec({ ...spec, stops })}
              />
            );
          })}
        </div>
        <div className="fill-strip" style={{ ["--grad" as string]: cssStops(spec.stops) }} aria-hidden="true" />
      </div>
      <div className="form-field">
        <span className="form-label">{t("Shape")}</span>
        <Segmented
          label={t("Shape")}
          value={spec.shape}
          onChange={(shape) => setSpec({ ...spec, shape })}
          options={GRADIENT_KINDS.map((k) => ({ value: k, label: <img className="grad-kind" src={kindIcon(k)} alt="" />, tooltip: t(SHAPE_LABELS[k]) }))}
        />
      </div>
      <SliderField label={t("Angle")} value={spec.angle} min={-180} max={180} unit="°" defaultValue={90} bipolar onChange={(angle) => setSpec({ ...spec, angle })} />
      <SliderField label={t("Scale")} value={spec.scale} min={10} max={300} unit="%" defaultValue={100} onChange={(scale) => setSpec({ ...spec, scale })} />
      <Checkbox checked={spec.reverse} onChange={(reverse) => setSpec({ ...spec, reverse })}>
        {t("Reverse")}
      </Checkbox>
    </>
  );
}

/**
 * A fill layer's settings: a solid colour, a gradient or a pattern, shown on
 * the canvas as they change. OK makes them one history step; Cancel puts back
 * what was there.
 */
export function FillDialog({ doc, layer }: { doc: Doc; layer: Layer }) {
  const before = useRef(layer.fill!);
  const [spec, setSpec] = useState<FillSpec>(layer.fill!);
  const done = useRef(false);

  useEffect(() => {
    doc.previewing = true;
    return () => {
      doc.previewing = false;
      // Closed without OK: as it was.
      if (!done.current) {
        layer.fill = before.current;
        doc.markAllDirty();
        changed();
      }
    };
  }, [doc, layer]);

  useEffect(() => {
    layer.fill = spec;
    doc.markAllDirty();
    changed();
  }, [doc, layer, spec]);

  const finish = (ok: boolean) => {
    if (ok) {
      done.current = true;
      layer.fill = before.current;
      commitFill(doc, layer, spec);
    }
    closeDialog();
  };

  const kind = (k: FillKind) => setSpec(spec.kind === k ? spec : defaultFill(k));

  return (
    <Modal
      title={t("Fill layer")}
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
      <div className="form-field">
        <Segmented
          label={t("Fill with")}
          value={spec.kind}
          onChange={kind}
          options={[
            { value: "solid", label: t("Colour") },
            { value: "gradient", label: t("Gradient") },
            { value: "pattern", label: t("Pattern") },
          ]}
        />
      </div>
      {spec.kind === "solid" && <ColourRow label={t("Colour")} value={spec.color} onChange={(color) => setSpec({ ...spec, color })} />}
      {spec.kind === "gradient" && <GradientFields spec={spec} onChange={setSpec} />}
      {spec.kind === "pattern" && (
        <>
          <div className="form-field">
            <span className="form-label">{t("Pattern")}</span>
            <Select
              label={t("Pattern")}
              value={spec.pattern}
              options={PATTERNS.map((p) => ({ value: p, label: t(PATTERN_NAMES[p]) }))}
              onChange={(pattern: PatternKind) => setSpec({ ...spec, pattern })}
            />
          </div>
          <SliderField label={t("Size")} value={spec.size} min={4} max={1000} unit="px" defaultValue={64} gamma={2} onChange={(size) => setSpec({ ...spec, size })} />
          <SliderField label={t("Angle")} value={spec.angle} min={-180} max={180} unit="°" defaultValue={0} bipolar onChange={(angle) => setSpec({ ...spec, angle })} />
          <ColourRow label={t("Colour")} value={spec.fg} onChange={(fg) => setSpec({ ...spec, fg })} />
          <ColourRow label={t("Behind it")} value={spec.bg} onChange={(bg) => setSpec({ ...spec, bg })} />
        </>
      )}
    </Modal>
  );
}
