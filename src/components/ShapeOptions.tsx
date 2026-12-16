import { ArrowBigRight, Circle, Hexagon, RectangleHorizontal, SquareRoundCorner, Star } from "lucide-react";
import { useEffect } from "react";
import type { LineCap } from "../engine/shapes";
import { t } from "../lib/i18n";
import { useApp } from "../state/app";
import { setShape, SHAPE_NAMES, shapeSession, shapeTool, type ShapeSettings } from "../state/shapes";
import { Checkbox, NumberField, Segmented } from "./ui/Controls";
import { Select } from "./ui/Select";

const KIND_ICONS = {
  rect: RectangleHorizontal,
  rounded: SquareRoundCorner,
  ellipse: Circle,
  polygon: Hexagon,
  star: Star,
  arrow: ArrowBigRight,
} as const;

const CAPS: { value: LineCap; label: string }[] = [
  { value: "none", label: "Flat" },
  { value: "round", label: "Round" },
  { value: "square", label: "Square" },
  { value: "arrow", label: "Arrow" },
];

const css = (c: [number, number, number, number] | null) => (c ? `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${c[3]})` : "transparent");

/** The shape and line tools' options. */
export function ShapeOptions({ line }: { line: boolean }) {
  const a = useApp();
  const s = shapeSession();
  const spec = s?.spec;
  const editing = !!spec && (spec.kind === "line") === line;
  const kind = editing && spec.kind !== "line" ? spec.kind : shapeTool.kind;

  // Colours chosen while a shape is being edited colour it: primary the fill (a line), secondary the stroke.
  const { primary: p, secondary: q } = a;
  useEffect(() => {
    const cur = shapeSession();
    if (!cur) return;
    const pc: [number, number, number, number] = [p.r, p.g, p.b, p.a];
    const qc: [number, number, number, number] = [q.r, q.g, q.b, q.a];
    const sp = cur.spec;
    if (sp.kind === "line") {
      if (sp.stroke && css(sp.stroke) !== css(pc)) cur.update({ stroke: pc });
    } else {
      const patch: Partial<typeof sp> = {};
      if (sp.fill && css(sp.fill) !== css(pc)) patch.fill = pc;
      if (sp.stroke && css(sp.stroke) !== css(qc)) patch.stroke = qc;
      if (Object.keys(patch).length) cur.update(patch);
    }
  }, [p.r, p.g, p.b, p.a, q.r, q.g, q.b, q.a]);

  const set = (patch: Partial<ShapeSettings>) => setShape(patch);
  const hint = s
    ? t("Drag the handles to resize, inside to move. Shift keeps the proportions, Alt resizes from the middle. Enter or Esc finishes.")
    : line
      ? t("Drag to draw a line in the primary colour. Shift keeps it to steps of 45°.")
      : t("Drag to draw: filled with the primary colour, outlined in the secondary. Shift draws a square or circle, Alt from the middle. A changes the shape.");

  if (line) {
    return (
      <div className="text-opts">
        <NumberField label={t("Width")} scrubLabel={t("Width")} value={editing ? spec.width : shapeTool.lineWidth} min={1} max={500} step={1} suffix="px" width="5rem" onChange={(lineWidth) => set({ lineWidth })} />
        <span className="opt-label">{t("Start")}</span>
        <Select<LineCap> className="cap-select" label={t("Start")} value={editing ? spec.startCap : shapeTool.startCap} options={CAPS.map((c) => ({ ...c, label: t(c.label) }))} onChange={(startCap) => set({ startCap })} />
        <span className="opt-label">{t("End")}</span>
        <Select<LineCap> className="cap-select" label={t("End")} value={editing ? spec.endCap : shapeTool.endCap} options={CAPS.map((c) => ({ ...c, label: t(c.label) }))} onChange={(endCap) => set({ endCap })} />
        <span className="opt-hint">{hint}</span>
      </div>
    );
  }

  const fill = editing ? !!spec.fill : shapeTool.fill;
  const stroke = editing ? !!spec.stroke : shapeTool.stroke;
  return (
    <div className="text-opts">
      <Segmented<ShapeSettings["kind"]>
        label={t("Shape")}
        size="compact"
        value={kind}
        onChange={(k) => set({ kind: k })}
        options={(Object.keys(KIND_ICONS) as ShapeSettings["kind"][]).map((k) => {
          const Icon = KIND_ICONS[k];
          return { value: k, label: <Icon size={15} aria-label={t(SHAPE_NAMES[k])} />, tooltip: t(SHAPE_NAMES[k]) };
        })}
      />
      <span className="vsep" aria-hidden="true" />
      <Checkbox checked={fill} onChange={(v) => set({ fill: v })}>
        <span className="shape-swatch" style={{ background: css(editing && spec.fill ? spec.fill : [p.r, p.g, p.b, p.a]) }} aria-hidden="true" />
        {t("Fill")}
      </Checkbox>
      <Checkbox checked={stroke} onChange={(v) => set({ stroke: v })}>
        <span className="shape-swatch" style={{ background: css(editing && spec.stroke ? spec.stroke : [q.r, q.g, q.b, q.a]) }} aria-hidden="true" />
        {t("Outline")}
      </Checkbox>
      <NumberField label={t("Outline width")} value={editing ? spec.width : shapeTool.width} min={1} max={500} step={1} suffix="px" width="4.75rem" disabled={!stroke} onChange={(width) => set({ width })} />
      {kind === "rounded" && <NumberField label={t("Corner radius")} scrubLabel={t("Radius")} value={editing ? spec.radius : shapeTool.radius} min={0} max={2000} step={1} suffix="px" width="5rem" onChange={(radius) => set({ radius })} />}
      {(kind === "polygon" || kind === "star") && (
        <NumberField label={kind === "star" ? t("Points") : t("Sides")} scrubLabel={kind === "star" ? t("Points") : t("Sides")} value={editing ? spec.sides : shapeTool.sides} min={3} max={64} step={1} width="4rem" onChange={(sides) => set({ sides })} />
      )}
      {kind === "star" && (
        <NumberField label={t("Inner radius")} scrubLabel={t("Inner")} value={Math.round((editing ? spec.inner : shapeTool.inner) * 100)} min={5} max={100} step={1} suffix="%" width="4.5rem" onChange={(v) => set({ inner: v / 100 })} />
      )}
      <span className="opt-hint">{hint}</span>
    </div>
  );
}
