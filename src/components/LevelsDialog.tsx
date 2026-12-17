import { Pipette } from "lucide-react";
import { useMemo, useState } from "react";
import { adjustState } from "../state/adjust";
import { ADJUST } from "../engine/adjust";
import type { Doc } from "../engine/document";
import { readPixel } from "../engine/renderer";
import {
  autoLevels,
  gammaToInput,
  GAMMA_MAX,
  GAMMA_MIN,
  greyPointGammas,
  inputToGamma,
  levelsLut,
  neutralLevels,
  type Channel,
  type Levels,
  type LevelsChannel,
} from "../engine/tone";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { closeDialog } from "../state/dialogs";
import { imageAt } from "../state/viewport";
import { Modal } from "./Modal";
import { ChannelPicker, Handles, HistogramPlot, useHistogram, useLutPreview, type HandleKind } from "./ToneParts";
import { Button } from "./ui/Button";
import { Checkbox, NumberField } from "./ui/Controls";

let lastLevels: Levels | null = null;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Levels: for the composite and each channel, the input black, midtone (gamma) and white points over
 * the layer's histogram, and the output range. The eyedroppers set the black, grey and white points
 * from a pixel of the picture; Auto stretches each channel to its own range.
 */
export function LevelsDialog({ doc }: { doc: Doc }) {
  const [levels, setLevels] = useState<Levels>(() => structuredClone(adjustState<Levels>(doc, ADJUST.levels) ?? lastLevels ?? neutralLevels()));
  const [channel, setChannel] = useState<Channel>("rgb");
  const [preview, setPreview] = useState(true);
  const [picker, setPicker] = useState<HandleKind | null>(null);
  const hist = useHistogram(doc);
  const lut = useMemo(() => levelsLut(levels), [levels]);
  const apply = useLutPreview(doc, ADJUST.levels, lut, preview);

  const ch = levels[channel];
  const update = (patch: Partial<LevelsChannel>) => setLevels((l) => ({ ...l, [channel]: { ...l[channel], ...patch } }));

  const setInput = (i: number, v: number) => {
    if (i === 0) update({ inBlack: clamp(Math.round(v), 0, ch.inWhite - 2) });
    else if (i === 2) update({ inWhite: clamp(Math.round(v), ch.inBlack + 2, 255) });
    else update({ gamma: inputToGamma(ch, v) });
  };
  const setOutput = (i: number, v: number) => update(i === 0 ? { outBlack: clamp(Math.round(v), 0, 255) } : { outWhite: clamp(Math.round(v), 0, 255) });

  const pick = (e: React.PointerEvent) => {
    const at = imageAt(doc, e.clientX, e.clientY);
    // An adjustment layer's picker reads the picture.
    const layer = doc.target?.adjust ? null : (doc.target ?? null);
    if (!at || !doc.target || !picker) return;
    const px = readPixel(doc, at[0], at[1], layer);
    if (!px || !px[3]) return;
    setLevels((l) => {
      const next = { ...l };
      if (picker === "grey") {
        const g = greyPointGammas(l, [px[0], px[1], px[2]]);
        next.r = { ...l.r, gamma: g.r };
        next.g = { ...l.g, gamma: g.g };
        next.b = { ...l.b, gamma: g.b };
      } else {
        (["r", "g", "b"] as const).forEach((c, i) => {
          next[c] =
            picker === "black"
              ? { ...l[c], inBlack: clamp(px[i], 0, l[c].inWhite - 2) }
              : { ...l[c], inWhite: clamp(px[i], l[c].inBlack + 2, 255) };
        });
      }
      return next;
    });
  };

  const finish = (ok: boolean) => {
    if (ok) {
      lastLevels = structuredClone(levels);
      apply(structuredClone(levels));
    }
    closeDialog();
  };

  const pickers: { kind: HandleKind; label: string }[] = [
    { kind: "black", label: t("Set the black point from the picture") },
    { kind: "grey", label: t("Set the grey point from the picture") },
    { kind: "white", label: t("Set the white point from the picture") },
  ];

  return (
    <Modal
      title={t("Levels")}
      size="small"
      preview
      onOutsidePointer={picker ? pick : undefined}
      onClose={() => finish(false)}
      onSubmit={() => finish(true)}
      footer={
        <>
          <div className="modal-footer-start">
            <Checkbox checked={preview} onChange={setPreview}>
              {t("Preview")}
            </Checkbox>
          </div>
          <Button appearance="subtle" onClick={() => setLevels(neutralLevels())}>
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
      <div className="tone-top">
        <ChannelPicker value={channel} onChange={setChannel} />
      </div>

      <div className="form-field">
        <span className="form-label">{t("Input levels")}</span>
        <div className="tone-plot">
          <HistogramPlot hist={hist} channel={channel} />
        </div>
        <Handles
          values={[ch.inBlack, gammaToInput(ch), ch.inWhite]}
          kinds={["black", "grey", "white"]}
          labels={[t("Input black"), t("Midtones"), t("Input white")]}
          onChange={setInput}
        />
        <div className="tone-fields">
          <NumberField label={t("Input black")} value={ch.inBlack} min={0} max={ch.inWhite - 2} onChange={(v) => update({ inBlack: v })} width="4.25rem" />
          <NumberField
            label={t("Midtones")}
            value={ch.gamma}
            min={GAMMA_MIN}
            max={GAMMA_MAX}
            step={0.01}
            onChange={(v) => update({ gamma: v })}
            width="4.25rem"
          />
          <NumberField label={t("Input white")} value={ch.inWhite} min={ch.inBlack + 2} max={255} onChange={(v) => update({ inWhite: v })} width="4.25rem" />
        </div>
      </div>

      <div className="form-field">
        <span className="form-label">{t("Output levels")}</span>
        <div className={cx("tone-ramp", `is-${channel}`)} />
        <Handles values={[ch.outBlack, ch.outWhite]} kinds={["black", "white"]} labels={[t("Output black"), t("Output white")]} onChange={setOutput} />
        <div className="tone-fields">
          <NumberField label={t("Output black")} value={ch.outBlack} min={0} max={255} onChange={(v) => update({ outBlack: v })} width="4.25rem" />
          <NumberField label={t("Output white")} value={ch.outWhite} min={0} max={255} onChange={(v) => update({ outWhite: v })} width="4.25rem" />
        </div>
      </div>
      <div className="tone-actions">
        <Button appearance="subtle" disabled={!hist?.total} onClick={() => hist && setLevels((l) => autoLevels(hist, l))}>
          {t("Auto")}
        </Button>
        <div className="tone-tools">
          {pickers.map((p) => (
            <button
              key={p.kind}
              type="button"
              className={cx("icon-btn", "icon-btn-subtle", "tone-picker", `is-${p.kind}`, picker === p.kind && "is-selected")}
              aria-label={p.label}
              aria-pressed={picker === p.kind}
              data-tooltip={p.label}
              onClick={() => setPicker((k) => (k === p.kind ? null : p.kind))}
            >
              <Pipette size={16} aria-hidden="true" />
              <span className="tone-picker-dot" />
            </button>
          ))}
        </div>
      </div>
      {picker && <p className="opt-hint tone-hint">{t("Click the picture to set the point.")}</p>}
    </Modal>
  );
}
