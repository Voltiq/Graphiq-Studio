import { ArrowLeftRight } from "lucide-react";
import { icon } from "../lib/icons";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { app, bump, useApp } from "../state/app";
import { TOOLS } from "../state/commands";
import { swapColors } from "./ColorPicker";

const GROUPS = [["move-pixels", "move-selection"], ["select-rect", "select-lasso", "select-ellipse", "magic-wand"], ["brush", "pencil", "eraser", "paint-bucket", "gradient"], ["picker"], ["pan", "zoom"]];

/** The tools, grouped, with the primary and secondary colour at the bottom. */
export function ToolRail() {
  const a = useApp();
  return (
    <aside className="rail" aria-label={t("Tools")}>
      {GROUPS.map((group, gi) => (
        <div key={gi} className="rail-group">
          {gi > 0 && <span className="rail-sep" aria-hidden="true" />}
          {group.map((id) => {
            const tool = TOOLS.find((x) => x.id === id)!;
            const Icon = icon(tool.icon)!;
            const on = a.tool === tool.id;
            return (
              <button
                key={id}
                type="button"
                className={cx("tool", on && "is-on")}
                aria-pressed={on}
                aria-label={t(tool.label)}
                data-tooltip={t(tool.label)}
                data-tooltip-kbd={tool.key}
                onClick={() => {
                  app.tool = tool.id;
                  bump();
                }}
              >
                <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
              </button>
            );
          })}
        </div>
      ))}
      <div className="rail-colors" role="group" aria-label={t("Primary and secondary colour")}>
        <button
          type="button"
          className="rail-swatch rail-swatch-back"
          style={{ background: `rgba(${a.secondary.r},${a.secondary.g},${a.secondary.b},${a.secondary.a})` }}
          aria-label={t("Secondary colour")}
          data-tooltip={t("Secondary colour")}
          onClick={() => ((app.activeColor = "secondary"), bump())}
        />
        <button
          type="button"
          className="rail-swatch rail-swatch-front"
          style={{ background: `rgba(${a.primary.r},${a.primary.g},${a.primary.b},${a.primary.a})` }}
          aria-label={t("Primary colour")}
          data-tooltip={t("Primary colour")}
          onClick={() => ((app.activeColor = "primary"), bump())}
        />
        <button type="button" className="rail-swap" aria-label={t("Swap colours")} data-tooltip={t("Swap colours")} data-tooltip-kbd="X" onClick={swapColors}>
          <ArrowLeftRight size={10} aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
