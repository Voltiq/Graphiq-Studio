import type { Doc } from "../engine/document";
import { Floating } from "../engine/floating";
import { RESAMPLE_NAMES, type Resample } from "../engine/resample";
import { isAffine } from "../engine/xform";
import { t } from "../lib/i18n";
import { app, bump, useApp, type TransformMode } from "../state/app";
import { changed } from "../state/editor";
import { fromNumbers, xfNumbers, type XfNumbers } from "../state/transform";
import { NumberField, Segmented } from "./ui/Controls";
import { Button } from "./ui/Button";
import { RotateCcw } from "lucide-react";
import { WARP_NAMES, WARP_PRESETS, type WarpPreset } from "../engine/warp";
import { resetWarp, setPreset, startWarp, useWarp } from "../state/warp";
import { toast } from "../lib/toast";
import { Select } from "./ui/Select";

const MODES: { value: TransformMode; label: string; tooltip: string }[] = [
  { value: "scale", label: "Scale", tooltip: "Handles scale; outside the box turns it" },
  { value: "skew", label: "Skew", tooltip: "Handles slide along the sides (Ctrl+Shift+drag a side)" },
  { value: "distort", label: "Distort", tooltip: "Handles go anywhere (Ctrl+drag)" },
  { value: "perspective", label: "Perspective", tooltip: "A corner and its neighbour move apart or together (Ctrl+Alt+Shift+drag a corner)" },
  { value: "warp", label: "Warp", tooltip: "Bend the pixels on a net: drag its points or the surface, or pick a preset" },
];

const RESAMPLES: Resample[] = ["bicubic", "lanczos", "bilinear", "nearest", "auto"];

/** The move tools' transform: what the handles do, the numbers, and how pixels are resampled. */
export function TransformOptions({ doc }: { doc: Doc }) {
  const a = useApp();
  useWarp();
  const f = doc.floating instanceof Floating ? doc.floating : null;
  const warping = a.transformMode === "warp";
  const pickMode = (v: TransformMode) => {
    if (f?.warp && v !== "warp") {
      toast({ kind: "info", title: t("Apply or cancel the warp first"), description: t("A warp can't be scaled or distorted further until it's put down.") });
      return;
    }
    app.transformMode = v;
    bump();
    if (v === "warp" && f) {
      startWarp(doc);
      changed();
    }
  };
  const x = f?.xf;
  const n = f && x && isAffine(x) ? xfNumbers(f.box, x) : null;
  const set = (p: Partial<XfNumbers>) => {
    if (!f || !n) return;
    f.setTransform(fromNumbers(f.box, { ...n, ...p }));
    changed();
  };
  const r1 = (v: number) => Math.round(v * 10) / 10;
  return (
    <>
      <Segmented<TransformMode>
        size="compact"
        label={t("What the handles do")}
        value={a.transformMode}
        options={MODES.map((m) => ({ value: m.value, label: t(m.label), tooltip: t(m.tooltip) }))}
        onChange={pickMode}
      />
      {warping && (
        <>
          <span className="vsep" aria-hidden="true" />
          <Select<WarpPreset>
            label={t("Warp preset")}
            value={a.warp.preset}
            options={WARP_PRESETS.map((p) => ({ value: p, label: t(WARP_NAMES[p]) }))}
            onChange={(p) => (setPreset(doc, p, a.warp.bend), changed())}
          />
          <NumberField
            label={t("Bend")}
            prefix={t("Bend")}
            suffix="%"
            width="6.5rem"
            min={-100}
            max={100}
            step={1}
            disabled={a.warp.preset === "custom"}
            value={Math.round(a.warp.bend * 100)}
            onChange={(v) => (setPreset(doc, a.warp.preset, v / 100), changed())}
          />
          <Button spacing="compact" iconBefore={RotateCcw} disabled={!f?.warp} onClick={() => (resetWarp(doc), changed())}>
            {t("Reset warp")}
          </Button>
        </>
      )}
      {f && (
        <>
          <span className="vsep" aria-hidden="true" />
          {warping ? null : n ? (
            <>
              <NumberField label={t("Centre across")} prefix="X" suffix="px" width="6rem" step={1} value={r1(n.x)} onChange={(v) => set({ x: v })} />
              <NumberField label={t("Centre down")} prefix="Y" suffix="px" width="6rem" step={1} value={r1(n.y)} onChange={(v) => set({ y: v })} />
              <NumberField label={t("Width")} prefix="W" suffix="%" width="5.5rem" min={-10000} max={10000} step={1} value={r1(n.w)} onChange={(v) => set({ w: v })} />
              <NumberField label={t("Height")} prefix="H" suffix="%" width="5.5rem" min={-10000} max={10000} step={1} value={r1(n.h)} onChange={(v) => set({ h: v })} />
              <NumberField label={t("Angle")} prefix="∠" suffix="°" width="5.5rem" min={-180} max={180} step={0.1} value={r1(n.angle)} onChange={(v) => set({ angle: v })} />
              <NumberField label={t("Skew")} prefix="⧄" suffix="°" width="5.5rem" min={-85} max={85} step={0.1} value={r1(n.skew)} onChange={(v) => set({ skew: v })} />
            </>
          ) : (
            <span className="opt-hint">{t("Distorted: drag the handles, or Cancel to start again.")}</span>
          )}
          {f.pixels && (
            <Select<Resample>
              label={t("Resampling")}
              value={a.transformResample}
              options={RESAMPLES.map((r) => ({ value: r, label: t(RESAMPLE_NAMES[r]) }))}
              onChange={(v) => {
                app.transformResample = v;
                f.resample = v;
                localStorage.setItem("graphiq-studio.transformResample", v);
                bump();
              }}
            />
          )}
        </>
      )}
    </>
  );
}
