import { useRef, useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { icon } from "../lib/icons";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { app, bump, useApp, type ToolId } from "../state/app";
import { TOOLS } from "../state/commands";
import { swapColors } from "./ColorPicker";
import { Menu, type MenuRequest } from "./ui/Menu";

/**
 * The rail's slots, grouped: each slot shows one of its tools (the one in use, or the one used last),
 * and a slot with more than one opens a flyout of the rest (right click, a long press, or its corner).
 */
const GROUPS: ToolId[][][] = [
  [["move-pixels", "move-selection"], ["crop", "perspective-crop"]],
  [["select-rect", "select-ellipse"], ["select-lasso"], ["magic-wand"]],
  [["brush", "pencil"], ["eraser"], ["paint-bucket", "gradient"]],
  [["clone"], ["spot-heal", "heal", "patch", "red-eye"], ["recolor"], ["dodge", "burn", "sponge"], ["smudge", "blur-brush", "sharpen-brush"]],
  [["text"], ["shape", "line"], ["pen"]],
  [["picker"]],
  [["pan"], ["zoom"]],
];

/** The tool each slot showed last. */
const shown = new Map<ToolId[], ToolId>();

function Slot({ tools, onFlyout }: { tools: ToolId[]; onFlyout: (tools: ToolId[], el: HTMLElement) => void }) {
  const a = useApp();
  const inSlot = tools.includes(a.tool);
  if (inSlot) shown.set(tools, a.tool);
  const id = inSlot ? a.tool : (shown.get(tools) ?? tools[0]);
  const tool = TOOLS.find((x) => x.id === id)!;
  const Icon = icon(tool.icon)!;
  const many = tools.length > 1;
  const hold = useRef(0);
  const stopHold = () => {
    if (hold.current <= 0) return;
    window.clearTimeout(hold.current);
    hold.current = 0;
  };
  const open = (el: HTMLElement) => {
    window.clearTimeout(hold.current);
    hold.current = 0;
    onFlyout(tools, el);
  };
  return (
    <button
      type="button"
      className={cx("tool", inSlot && "is-on", many && "has-more")}
      aria-pressed={inSlot}
      aria-label={t(tool.label)}
      aria-haspopup={many ? "menu" : undefined}
      data-tooltip={t(tool.label)}
      data-tooltip-kbd={tool.key || undefined}
      onClick={() => {
        if (hold.current === -1) return void (hold.current = 0);
        app.tool = tool.id;
        bump();
      }}
      onPointerDown={(e) => {
        if (!many || e.button !== 0) return;
        const el = e.currentTarget;
        // A long press opens the flyout (and the click that follows is ignored).
        hold.current = window.setTimeout(() => {
          open(el);
          hold.current = -1;
        }, 380);
      }}
      onPointerUp={stopHold}
      onPointerLeave={stopHold}
      onContextMenu={(e) => {
        e.preventDefault();
        if (many) open(e.currentTarget);
      }}
      onKeyDown={(e) => {
        if (many && (e.key === "ArrowRight" || (e.key === "ArrowDown" && e.altKey))) {
          e.preventDefault();
          open(e.currentTarget);
        }
      }}
    >
      <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}

/** The tools, in slots, with the primary and secondary colour at the bottom. */
export function ToolRail() {
  const a = useApp();
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const flyout = (tools: ToolId[], el: HTMLElement) =>
    setMenu({
      beside: el,
      items: tools.map((id) => {
        const tool = TOOLS.find((x) => x.id === id)!;
        return {
          label: t(tool.label),
          icon: icon(tool.icon),
          shortcut: tool.key,
          checked: a.tool === id,
          onSelect: () => {
            app.tool = id;
            bump();
          },
        };
      }),
    });
  return (
    <aside className="rail" aria-label={t("Tools")}>
      {GROUPS.map((group, gi) => (
        <div key={gi} className="rail-group">
          {gi > 0 && <span className="rail-sep" aria-hidden="true" />}
          {group.map((tools) => (
            <Slot key={tools[0]} tools={tools} onFlyout={flyout} />
          ))}
        </div>
      ))}
      {menu && <Menu request={menu} onClose={() => setMenu(null)} />}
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
