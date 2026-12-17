import { ArrowDown, ArrowUp, CornerLeftDown, Eye, EyeOff, ImageIcon, Layers, PaintBucket, PenTool, ScanEye, Shapes, SlidersHorizontal, Sparkles, SquareDashed, Type } from "lucide-react";
import { ADJUST } from "../engine/adjust";
import type { Doc, Layer } from "../engine/document";
import { EFFECT_ICONS, EFFECT_NAMES } from "../engine/effects";
import { FILTER } from "../engine/filters";
import { stackOf, stepOn, type StackStep } from "../engine/stack";
import { icon } from "../lib/icons";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { useApp } from "../state/app";
import { canMove, stackCommands } from "../state/stack";

type IconT = React.ComponentType<{ size?: number; "aria-hidden"?: boolean; className?: string }>;

/** A step's name, what it is, and its icon. */
function describe(layer: Layer, s: StackStep): { name: string; kind: string; Icon: IconT } {
  switch (s.kind) {
    case "content":
      if (layer.fill)
        return {
          name: layer.fill.kind === "solid" ? t("Colour fill") : layer.fill.kind === "gradient" ? t("Gradient fill") : t("Pattern fill"),
          kind: t("Fill"),
          Icon: PaintBucket,
        };
      if (layer.text) return { name: t("Text"), kind: t("Layer"), Icon: Type };
      if (layer.shape) return { name: t("Shape"), kind: t("Layer"), Icon: Shapes };
      return { name: t("Pixels"), kind: t("Layer"), Icon: ImageIcon };
    case "filter": {
      const f = layer.filters![s.index];
      return { name: t(FILTER[f.id].name), kind: t("Live filter"), Icon: icon(FILTER[f.id].icon) ?? SlidersHorizontal };
    }
    case "filterMask":
      return { name: t("Filter mask"), kind: t("Mask"), Icon: SquareDashed };
    case "mask":
      return { name: t("Layer mask"), kind: t("Mask"), Icon: SquareDashed };
    case "vmask":
      return { name: t("Vector mask"), kind: t("Mask"), Icon: PenTool };
    case "effect":
      return { name: t(EFFECT_NAMES[s.effect]), kind: t("Effect"), Icon: icon(EFFECT_ICONS[s.effect]) ?? Sparkles };
    case "clipped": {
      const l = s.layer;
      return { name: l.name, kind: l.adjust ? t(ADJUST[l.adjust.id].name) : t("Clipped layer"), Icon: l.adjust ? (icon(ADJUST[l.adjust.id].icon) ?? CornerLeftDown) : CornerLeftDown };
    }
  }
}

const editable = (layer: Layer, s: StackStep) => s.kind === "filter" || s.kind === "effect" || (s.kind === "content" && !!layer.fill) || (s.kind === "clipped" && !!(s.layer.fill || s.layer.adjust));

/**
 * The Edit stack: every non-destructive step on the active layer, in the order they apply. Each can be
 * switched off, moved where order counts, opened, or shown on its own (the layer alone, as it looks after
 * that step).
 */
export function StackList({ doc }: { doc: Doc }) {
  useApp();
  const layer = doc.active;
  if (!layer || layer.id < 0)
    return (
      <div className="stack-empty">
        <Layers size={20} aria-hidden="true" />
        <p>{t("Pick a layer to see the steps that make it.")}</p>
      </div>
    );
  const steps = stackOf(doc, layer);
  const solo = doc.solo?.layerId === layer.id ? doc.solo.step : -1;
  return (
    <div className="stack-panel">
      <div className="stack-layer">
        <span className="stack-layer-name">{layer.name}</span>
        <span className="panel-meta">{t("{0} steps", steps.length)}</span>
      </div>
      {steps.length <= 1 && (
        <p className="stack-hint">{t("Live filters, masks, effects and adjustment layers clipped to this layer show here, in the order they apply.")}</p>
      )}
      <ol className="stack-list" aria-label={t("Steps on “{0}”", layer.name)}>
        {steps.map((s, k) => {
          const { name, kind, Icon } = describe(layer, s);
          const on = stepOn(layer, s);
          const movable = s.kind === "filter" || s.kind === "clipped";
          return (
            <li
              key={`${s.kind}:${s.kind === "filter" ? s.index : s.kind === "effect" ? s.effect : s.kind === "clipped" ? s.layer.id : ""}`}
              className={cx("stack-row", !on && "is-off", solo === k && "is-solo", solo >= 0 && k > solo && "is-after")}
              onDoubleClick={(e) => {
                if (!(e.target as HTMLElement).closest("button") && editable(layer, s)) stackCommands.edit(doc, layer, s);
              }}
            >
              <span className="stack-num" aria-hidden="true">
                {k + 1}
              </span>
              <button type="button" className="layer-eye" aria-label={on ? t("Hide {0}", name) : t("Show {0}", name)} onClick={() => stackCommands.toggle(doc, layer, s)}>
                {on ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}
              </button>
              <Icon size={14} aria-hidden={true} className="stack-icon" />
              <span className="stack-name" data-tooltip={editable(layer, s) ? t("{0}: double-click to change", name) : undefined}>
                <span className="stack-title">{name}</span>
                <span className="stack-kind">{kind}</span>
              </span>
              {movable && (
                <span className="stack-move">
                  <button type="button" className="stack-btn" aria-label={t("Earlier")} data-tooltip={t("Earlier")} disabled={!canMove(doc, layer, s, -1)} onClick={() => stackCommands.move(doc, layer, s, -1)}>
                    <ArrowUp size={13} aria-hidden="true" />
                  </button>
                  <button type="button" className="stack-btn" aria-label={t("Later")} data-tooltip={t("Later")} disabled={!canMove(doc, layer, s, 1)} onClick={() => stackCommands.move(doc, layer, s, 1)}>
                    <ArrowDown size={13} aria-hidden="true" />
                  </button>
                </span>
              )}
              <button
                type="button"
                className={cx("stack-btn stack-solo", solo === k && "is-on")}
                aria-pressed={solo === k}
                aria-label={t("Show the layer up to {0} on its own", name)}
                data-tooltip={solo === k ? t("Show the whole image") : t("Solo: the layer alone, up to this step")}
                onClick={() => stackCommands.solo(doc, layer, k)}
              >
                <ScanEye size={14} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ol>
      {solo >= 0 && (
        <div className="stack-solo-note" role="status">
          <span>{t("Showing “{0}” alone, up to step {1}.", layer.name, solo + 1)}</span>
          <button type="button" className="stack-link" onClick={() => stackCommands.endSolo(doc)}>
            {t("Show all")}
          </button>
        </div>
      )}
    </div>
  );
}
