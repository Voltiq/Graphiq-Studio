import { useEffect, useState } from "react";
import { ChevronRight, Pencil, Plus, Trash2 } from "lucide-react";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { useApp } from "../state/app";
import { allPresets, applyPreset, deletePreset, matchesPreset, presetTarget, renamePreset, savePreset } from "../state/brushes";
import { BrushStrokePreview } from "./BrushSettings";
import { IconButton } from "./ui/Button";
import { Menu, type MenuRequest } from "./ui/Menu";

const KEY = "graphiq.brushPanel";

/** Brush presets: click one to paint with it; save the brush as it is with +; your own can be renamed and deleted. */
export function BrushPanel() {
  const a = useApp();
  const [open, setOpen] = useState(() => localStorage.getItem(KEY) !== "folded");
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  useEffect(() => localStorage.setItem(KEY, open ? "open" : "folded"), [open]);
  const target = presetTarget(a.tool);
  const painting = a.tool === "brush" || a.tool === "eraser";
  const presets = allPresets();

  return (
    <section className={cx("panel", "brush-panel", !open && "is-folded")} aria-labelledby="h-brushes">
      <div className="panel-head">
        <button type="button" className="panel-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight size={14} aria-hidden="true" />
          <h2 className="panel-title" id="h-brushes">
            {t("Brushes")}
          </h2>
        </button>
        {open && (
          <IconButton
            icon={Plus}
            label={t("Save the brush as a preset")}
            appearance="subtle"
            spacing="compact"
            onClick={() => {
              savePreset(t("My brush"), painting ? a.tool : "brush");
              const own = allPresets().filter((p) => p.own);
              setRenaming(own[own.length - 1]?.id ?? null);
            }}
          />
        )}
      </div>
      {open && (
        <div className="brush-list" role="listbox" aria-label={t("Brush presets")}>
          {presets.map((p) => {
            const on = painting && matchesPreset(target, p);
            return (
              <div
                key={p.id}
                role="option"
                aria-selected={on}
                tabIndex={0}
                className={cx("brush-item", on && "is-on")}
                onClick={() => applyPreset(p)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    applyPreset(p);
                  }
                }}
                onContextMenu={(e) => {
                  if (!p.own) return;
                  e.preventDefault();
                  setMenu({
                    x: e.clientX,
                    y: e.clientY,
                    items: [
                      { label: t("Rename"), icon: Pencil, onSelect: () => setRenaming(p.id) },
                      { label: t("Delete preset"), icon: Trash2, danger: true, onSelect: () => deletePreset(p.id) },
                    ],
                  });
                }}
                data-tooltip={p.own ? t("Right-click to rename or delete") : undefined}
              >
                <BrushStrokePreview brush={{ ...p, size: Math.min(p.size, 40) }} />
                {renaming === p.id ? (
                  <input
                    className="brush-rename"
                    defaultValue={p.name}
                    aria-label={t("Preset name")}
                    autoFocus
                    onFocus={(e) => e.currentTarget.select()}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={(e) => {
                      const name = e.currentTarget.value.trim();
                      if (name) renamePreset(p.id, name);
                      setRenaming(null);
                    }}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") e.currentTarget.blur();
                      if (e.key === "Escape") {
                        e.currentTarget.value = p.name;
                        e.currentTarget.blur();
                      }
                    }}
                  />
                ) : (
                  <span className="brush-name">{p.own ? p.name : t(p.name)}</span>
                )}
              </div>
            );
          })}
        </div>
      )}
      {menu && <Menu request={menu} onClose={() => setMenu(null)} />}
    </section>
  );
}

