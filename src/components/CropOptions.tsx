import { Check, RectangleHorizontal, RectangleVertical, RotateCcw, Ruler } from "lucide-react";
import { t } from "../lib/i18n";
import { activeDoc, app, bump, useApp, type CropSettings } from "../state/app";
import { commitPerspective, isConvex, perspectiveSession, perspectiveSize, resetPerspective, setPerspectiveSize, usePerspective } from "../state/perspective";
import { applyRatio, commitCrop, cropSession, fitInside, insideImage, resetCrop, setCropBox, useCrop } from "../state/crop";
import { Button, IconButton } from "./ui/Button";
import { NumberField } from "./ui/Controls";
import { Select } from "./ui/Select";

const RATIOS: { value: string; label: string }[] = [
  { value: "free", label: "Free" },
  { value: "original", label: "Original ratio" },
  { value: "1:1", label: "1 : 1 (square)" },
  { value: "4:3", label: "4 : 3" },
  { value: "3:2", label: "3 : 2" },
  { value: "16:9", label: "16 : 9" },
  { value: "5:4", label: "5 : 4" },
  { value: "7:5", label: "7 : 5" },
  { value: "custom", label: "Custom" },
];

const OVERLAYS: { value: CropSettings["overlay"]; label: string }[] = [
  { value: "thirds", label: "Rule of thirds" },
  { value: "golden", label: "Golden ratio" },
  { value: "grid", label: "Grid" },
  { value: "diagonal", label: "Diagonals" },
  { value: "none", label: "None" },
];

/** The crop tool's options: ratio, guides, straighten, the box's size and angle, and Crop. */
export function CropOptions() {
  const a = useApp();
  useCrop();
  const doc = activeDoc();
  const s = cropSession(doc);
  if (!doc || !s) return null;
  const b = s.box;
  const set = (p: Partial<CropSettings>) => {
    Object.assign(app.crop, p);
    bump();
    applyRatio(doc);
  };
  const turnable = a.crop.ratio !== "free" && a.crop.ratio !== "1:1";
  const setAngle = (angle: number) => {
    const box = { ...b, angle: Math.max(-180, Math.min(180, angle)) };
    setCropBox(insideImage(doc, b) ? fitInside(doc, box) : box);
  };
  return (
    <>
      <Select
        label={t("Ratio")}
        value={a.crop.ratio}
        options={RATIOS.map((r) => ({ value: r.value, label: t(r.label) }))}
        onChange={(v) => set({ ratio: v })}
      />
      {a.crop.ratio === "custom" && (
        <>
          <NumberField label={t("Ratio width")} width="4rem" min={0.01} max={1000} step={0.1} value={a.crop.custom[0]} onChange={(v) => set({ custom: [v, a.crop.custom[1]] })} />
          <span className="opt-sep-text">:</span>
          <NumberField label={t("Ratio height")} width="4rem" min={0.01} max={1000} step={0.1} value={a.crop.custom[1]} onChange={(v) => set({ custom: [a.crop.custom[0], v] })} />
        </>
      )}
      <IconButton
        icon={a.crop.portrait ? RectangleVertical : RectangleHorizontal}
        label={a.crop.portrait ? t("Portrait: make it landscape") : t("Landscape: make it portrait")}
        disabled={!turnable}
        onClick={() => set({ portrait: !a.crop.portrait })}
      />
      <span className="vsep" aria-hidden="true" />
      <Select<CropSettings["overlay"]> label={t("Guides")} value={a.crop.overlay} options={OVERLAYS.map((o) => ({ value: o.value, label: t(o.label) }))} onChange={(v) => ((app.crop.overlay = v), bump())} />
      <IconButton icon={Ruler} label={t("Straighten: draw along something level (or hold Ctrl)")} selected={a.cropStraighten} onClick={() => ((app.cropStraighten = !app.cropStraighten), bump())} />
      <span className="vsep" aria-hidden="true" />
      <NumberField label={t("Crop width")} prefix="W" suffix="px" width="6.5rem" min={1} max={32000} value={Math.round(b.w)} onChange={(w) => setCropBox({ ...b, w })} />
      <NumberField label={t("Crop height")} prefix="H" suffix="px" width="6.5rem" min={1} max={32000} value={Math.round(b.h)} onChange={(h) => setCropBox({ ...b, h })} />
      <NumberField label={t("Crop angle")} suffix="°" width="5.5rem" min={-180} max={180} step={0.1} value={Math.round(b.angle * 10) / 10} onChange={setAngle} />
      <span className="vsep" aria-hidden="true" />
      <Button spacing="compact" appearance="primary" iconBefore={Check} shortcut="Enter" onClick={() => commitCrop(doc)}>
        {t("Crop")}
      </Button>
      <Button spacing="compact" iconBefore={RotateCcw} shortcut="Esc" disabled={s.fresh} onClick={resetCrop}>
        {t("Reset")}
      </Button>
    </>
  );
}

/** The perspective crop tool's options: the size it comes out at (worked out, or typed), and Crop. */
export function PerspectiveOptions() {
  usePerspective();
  const doc = activeDoc();
  const s = perspectiveSession(doc);
  if (!doc || !s) return null;
  const [w, h] = perspectiveSize(s);
  const typed = s.w !== null || s.h !== null;
  return (
    <>
      <span className="opt-hint">{t("Drag the corners onto something that should come out square-on")}</span>
      <span className="vsep" aria-hidden="true" />
      <NumberField label={t("Width")} prefix="W" suffix="px" width="6.5rem" min={1} max={32000} value={w} onChange={(v) => setPerspectiveSize(v, s.h ?? h)} />
      <NumberField label={t("Height")} prefix="H" suffix="px" width="6.5rem" min={1} max={32000} value={h} onChange={(v) => setPerspectiveSize(s.w ?? w, v)} />
      <Button spacing="compact" disabled={!typed} onClick={() => setPerspectiveSize(null, null)}>
        {t("From the edges")}
      </Button>
      <span className="vsep" aria-hidden="true" />
      <Button spacing="compact" appearance="primary" iconBefore={Check} shortcut="Enter" disabled={!isConvex(s.quad)} onClick={() => commitPerspective(doc)}>
        {t("Crop")}
      </Button>
      <Button spacing="compact" iconBefore={RotateCcw} shortcut="Esc" disabled={s.fresh} onClick={resetPerspective}>
        {t("Reset")}
      </Button>
    </>
  );
}
