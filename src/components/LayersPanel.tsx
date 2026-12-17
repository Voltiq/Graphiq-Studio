import { Fragment, useRef, useState } from "react";
import {
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  Blend,
  Contrast,
  CornerLeftDown,
  Grid3x3,
  PaintBucket,
  FolderPlus,
  Link2,
  Link2Off,
  Lock,
  LockOpen,
  Merge,
  Move,
  Paintbrush,
  PenTool,
  Plus,
  RectangleCircle,
  Shapes,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
} from "lucide-react";
import { BLEND_NAMES } from "../engine/blend";
import { clipBase, LABEL_COLORS, maskLayer, moveLayerTo, sealLastStep, setActive, setLayerProps, type Doc, type Layer, type LayerLock, type Place } from "../engine/document";
import { svgPath } from "../engine/paths";
import { ADJUST, type AdjustId } from "../engine/adjust";
import type { FillSpec } from "../engine/fills";
import { ADJUST_MENU, runAdjustment } from "../state/adjust";
import { icon } from "../lib/icons";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { openDialog } from "../state/dialogs";
import { canChange, changed, layerCommands, maskCommands, settle } from "../state/editor";
import { liveFilterCommands } from "../state/filter";
import { styleCommands } from "../state/style";
import { EFFECT_ICONS, EFFECT_NAMES } from "../engine/effects";
import { FILTER } from "../engine/filters";
import { beginText, TextSession } from "../state/text";
import { beginShape, ShapeSession } from "../state/shapes";
import { app, bump, useApp } from "../state/app";
import { blendOptions, blendProps, blendValue, LABEL_NAMES, type BlendChoice } from "./layerChoices";
import { Thumb } from "./Thumb";
import { IconButton } from "./ui/Button";
import { NumberField } from "./ui/Controls";
import { Menu, type MenuRequest } from "./ui/Menu";
import { Select } from "./ui/Select";

/** Where a dragged layer would land: above or below a row, or into a group at its top. */
interface Drop {
  id: number;
  where: "above" | "below" | "into";
}

/**
 * The Layers panel, top layer first, groups as folders that open and close:
 * thumbnail, name (double-click to rename), visibility, locks and colour
 * label, and the blend mode and opacity of the selected layer. Drag a row to
 * move the layer, onto a group to put it in; Ctrl+click and Shift+click pick
 * several layers to group or delete together.
 */
export function LayersPanel({ doc }: { doc: Doc }) {
  useApp();
  const active = doc.active;
  const rows = doc.panelRows();
  const [renaming, setRenaming] = useState<number | null>(null);
  const [dragging, setDragging] = useState<{ id: number; drop: Drop | null } | null>(null);
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const press = useRef<{ id: number; y: number; started: boolean } | null>(null);
  const lockedAll = !!active && doc.locked(active, "all");

  function props(p: Parameters<typeof setLayerProps>[2], label: string, merge = false) {
    if (!active) return;
    setLayerProps(doc, active, p, label, merge);
    changed();
  }

  function setLock(layer: Layer, key: keyof LayerLock) {
    const lock = { ...layer.lock, [key]: !layer.lock?.[key] };
    const on = lock[key];
    setLayerProps(doc, layer, { lock: lock.pixels || lock.position || lock.all ? lock : undefined }, on ? t("Lock layer") : t("Unlock layer"));
    changed();
  }

  /** The row and part of it the pointer is over, for the drop marker. */
  function dropAt(clientY: number, dragged: Layer): Drop | null {
    const items = [...(list.current?.querySelectorAll<HTMLElement>(".layer-row") ?? [])];
    for (let i = 0; i < items.length; i++) {
      const r = items[i].getBoundingClientRect();
      if (clientY > r.bottom && i < items.length - 1) continue;
      const row = rows[i];
      if (!row) return null;
      const f = (clientY - r.top) / r.height;
      // Not into itself or a group inside it.
      if (row.layer === dragged || isInside(dragged, row.layer)) return null;
      if (row.layer.children) return { id: row.layer.id, where: f < 0.25 ? "above" : f > 0.75 && row.layer.collapsed ? "below" : "into" };
      return { id: row.layer.id, where: f < 0.5 ? "above" : "below" };
    }
    return null;
  }

  function placeOf(drop: Drop): Place | null {
    const target = doc.layer(drop.id);
    if (!target) return null;
    if (drop.where === "into") return { list: target.children!, index: target.children!.length };
    const list = doc.siblingsOf(target);
    const i = list.indexOf(target);
    return { list, index: drop.where === "above" ? i + 1 : i };
  }

  /** A click on a row: selects it, or with Ctrl / Shift picks it along with others. */
  function pick(layer: Layer, e: { ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }) {
    if (e.ctrlKey || e.metaKey) {
      if (layer.id === doc.activeId) return;
      if (doc.picked.has(layer.id)) doc.picked.delete(layer.id);
      else {
        doc.picked.add(doc.activeId);
        doc.activeId = layer.id;
      }
      doc.picked.delete(layer.id);
      doc.touch();
      changed();
      return;
    }
    if (e.shiftKey && active) {
      const a = rows.findIndex((r) => r.layer === active);
      const b = rows.findIndex((r) => r.layer === layer);
      doc.picked.clear();
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) doc.picked.add(rows[i].layer.id);
      doc.picked.delete(layer.id);
      doc.activeId = layer.id;
      doc.touch();
      changed();
      return;
    }
    doc.picked.clear();
    if (doc.activeId !== layer.id) setActive(doc, layer.id);
    changed();
  }

  function rowMenu(layer: Layer, x: number, y: number) {
    const lock = layer.lock ?? {};
    setMenu({
      x,
      y,
      items: [
        { label: t("Layer properties…"), icon: SlidersHorizontal, shortcut: "F4", onSelect: () => openDialog({ kind: "layer-props", docId: doc.id, layerId: layer.id }) },
        { label: t("Duplicate layer"), icon: Copy, shortcut: "Ctrl+Shift+D", onSelect: layerCommands.duplicate },
        { label: t("Group layers"), icon: FolderPlus, onSelect: layerCommands.group },
        ...(layer.children ? [{ label: t("Ungroup layers"), icon: FolderOpen, onSelect: layerCommands.ungroup }] : []),
        { label: layer.children ? t("Merge group") : t("Merge layer down"), icon: Merge, shortcut: "Ctrl+M", onSelect: layerCommands.mergeDown },
        { type: "separator" },
        {
          label: layer.clip ? t("Release clipping mask") : t("Create clipping mask"),
          icon: CornerLeftDown,
          shortcut: "Ctrl+Alt+G",
          disabled: !layer.clip && doc.siblingsOf(layer).indexOf(layer) === 0,
          onSelect: layerCommands.clip,
        },
        ...(layer.children || layer.adjust
          ? []
          : [
              { label: t("Layer style…"), icon: Sparkles, onSelect: () => styleCommands.open(undefined, layer) },
              ...(layer.style
                ? [
                    { label: t("Copy layer style"), onSelect: () => styleCommands.copy(layer) },
                    { label: t("Clear layer style"), onSelect: () => styleCommands.clear(layer) },
                  ]
                : []),
              ...(styleCommands.hasCopy() ? [{ label: t("Paste layer style"), onSelect: () => styleCommands.paste(layer) }] : []),
            ]),
        ...(layer.mask
          ? [
              { label: layer.mask.enabled ? t("Turn mask off") : t("Turn mask on"), onSelect: maskCommands.toggle },
              { label: t("Invert mask"), onSelect: maskCommands.invert },
              { label: layer.mask.linked ? t("Unlink mask") : t("Link mask"), icon: layer.mask.linked ? Link2Off : Link2, onSelect: maskCommands.toggleLink },
              ...(layer.children ? [] : [{ label: t("Apply mask"), onSelect: maskCommands.apply }]),
              { label: t("Delete mask"), onSelect: maskCommands.remove },
            ]
          : [
              { label: t("Add mask"), icon: RectangleCircle, onSelect: () => maskCommands.add(false) },
              { label: t("Add mask that hides"), onSelect: () => maskCommands.add(true) },
            ]),
        ...(layer.vmask
          ? [
              { label: layer.vmask.enabled ? t("Turn vector mask off") : t("Turn vector mask on"), onSelect: maskCommands.toggleVector },
              { label: t("Delete vector mask"), onSelect: maskCommands.removeVector },
            ]
          : [{ label: t("Add vector mask from path"), icon: PenTool, disabled: doc.pathId === null, onSelect: maskCommands.addVector }]),
        { type: "separator" },
        { label: t("Lock pixels"), icon: Paintbrush, checked: !!lock.pixels, disabled: !!layer.children, onSelect: () => setLock(layer, "pixels") },
        { label: t("Lock position"), icon: Move, checked: !!lock.position, onSelect: () => setLock(layer, "position") },
        { label: t("Lock all"), icon: Lock, checked: !!lock.all, onSelect: () => setLock(layer, "all") },
        { type: "separator" },
        {
          type: "submenu",
          label: t("Colour label"),
          items: [
            { label: t("None"), checked: !layer.label, onSelect: () => (setLayerProps(doc, layer, { label: undefined }, t("Colour label")), changed()) },
            ...LABEL_COLORS.map((c) => ({
              label: t(LABEL_NAMES[c]),
              checked: layer.label === c,
              onSelect: () => (setLayerProps(doc, layer, { label: c }, t("Colour label")), changed()),
            })),
          ],
        },
        { type: "separator" },
        { label: layer.children ? t("Delete group") : t("Delete layer"), icon: Trash2, danger: true, onSelect: layerCommands.remove },
      ],
    });
  }

  return (
    <section className="panel layers-panel" aria-labelledby="h-layers">
      <div className="panel-head">
        <h2 className="panel-title" id="h-layers">
          {t("Layers")}
        </h2>
        <div className="panel-actions">
          <IconButton icon={Plus} label={t("Add new layer")} shortcut="Ctrl+Shift+N" spacing="compact" onClick={layerCommands.add} />
          <IconButton icon={FolderPlus} label={t("Group layers")} spacing="compact" onClick={layerCommands.group} />
          <IconButton
            icon={Contrast}
            label={t("New fill or adjustment layer")}
            spacing="compact"
            onClick={(e) =>
              setMenu({
                anchor: e.currentTarget,
                align: "end",
                items: [
                  { label: t("Colour fill"), icon: PaintBucket, onSelect: () => layerCommands.addFill("solid") },
                  { label: t("Gradient fill"), icon: Blend, onSelect: () => layerCommands.addFill("gradient") },
                  { label: t("Pattern fill"), icon: Grid3x3, onSelect: () => layerCommands.addFill("pattern") },
                  { type: "separator" as const },
                  ...ADJUST_MENU.map((id) =>
                    id === "-" ? { type: "separator" as const } : { label: t(ADJUST[id].name), icon: icon(ADJUST[id].icon), onSelect: () => layerCommands.addAdjustment(id) },
                  ),
                ],
              })
            }
          />
          <IconButton
            icon={RectangleCircle}
            label={t("Add mask (Alt: one that hides)")}
            spacing="compact"
            disabled={!active || !!active.mask}
            onClick={(e) => maskCommands.add(e.altKey)}
          />
          <IconButton icon={Copy} label={t("Duplicate layer")} shortcut="Ctrl+Shift+D" spacing="compact" onClick={layerCommands.duplicate} />
          <IconButton
            icon={Merge}
            label={active?.children ? t("Merge group") : t("Merge layer down")}
            shortcut="Ctrl+M"
            spacing="compact"
            disabled={!active || (!active.children && doc.siblingsOf(active).indexOf(active) <= 0)}
            onClick={layerCommands.mergeDown}
          />
          <IconButton
            icon={SlidersHorizontal}
            label={t("Layer properties…")}
            shortcut="F4"
            spacing="compact"
            onClick={() => active && openDialog({ kind: "layer-props", docId: doc.id, layerId: active.id })}
          />
          <IconButton
            icon={Trash2}
            label={t("Delete layer")}
            shortcut="Ctrl+Shift+Delete"
            spacing="compact"
            disabled={doc.layers.length < 2 && doc.layers[0] === active}
            onClick={layerCommands.remove}
          />
        </div>
      </div>

      {active && (
        <>
          <div className="layer-props-row">
            <Select<BlendChoice>
              label={t("Blend mode")}
              value={blendValue(active)}
              className="layer-blend"
              disabled={lockedAll}
              options={blendOptions(active)}
              onChange={(m) => props(blendProps(active, m), t("Blend mode"))}
            />
            <NumberField
              key={active.id}
              label={t("Layer opacity")}
              scrubLabel={t("Opacity")}
              value={Math.round(active.opacity * 100)}
              min={0}
              max={100}
              suffix="%"
              width="4.75rem"
              disabled={lockedAll}
              onChange={(v) => props({ opacity: v / 100 }, t("Layer opacity"), true)}
              onCommit={() => sealLastStep(doc)}
            />
          </div>
          <div className="layer-lock-row" role="group" aria-label={t("Lock")}>
            <span className="layer-lock-label">{t("Lock")}</span>
            <IconButton
              icon={Paintbrush}
              label={t("Lock pixels")}
              spacing="compact"
              selected={!!active.lock?.pixels}
              aria-pressed={!!active.lock?.pixels}
              disabled={!!active.children}
              onClick={() => setLock(active, "pixels")}
            />
            <IconButton icon={Move} label={t("Lock position")} spacing="compact" selected={!!active.lock?.position} aria-pressed={!!active.lock?.position} onClick={() => setLock(active, "position")} />
            <IconButton icon={active.lock?.all ? Lock : LockOpen} label={t("Lock all")} spacing="compact" selected={!!active.lock?.all} aria-pressed={!!active.lock?.all} onClick={() => setLock(active, "all")} />
          </div>
        </>
      )}

      <div
        ref={list}
        className={cx("layer-list", dragging && "is-dragging")}
        role="tree"
        aria-label={t("Layers")}
        aria-multiselectable="true"
        onPointerMove={(e) => {
          const p = press.current;
          if (!p) return;
          if (!p.started && Math.abs(e.clientY - p.y) > 4) {
            p.started = true;
            try {
              list.current!.setPointerCapture(e.pointerId);
            } catch {
              // Synthetic events.
            }
          }
          const dragged = doc.layer(p.id);
          if (p.started && dragged) setDragging({ id: p.id, drop: dropAt(e.clientY, dragged) });
        }}
        onPointerUp={() => {
          const p = press.current;
          press.current = null;
          if (p?.started && dragging?.drop) {
            const layer = doc.layer(dragging.id);
            const to = placeOf(dragging.drop);
            if (layer && to && canChange(doc, layer, "all")) {
              moveLayerTo(doc, layer, to);
              const into = dragging.drop.where === "into" ? doc.layer(dragging.drop.id) : null;
              if (into?.collapsed) into.collapsed = false;
              changed();
            }
          }
          setDragging(null);
        }}
      >
        {rows.map(({ layer, depth }) => (
          <Fragment key={layer.id}>
          <LayerRow
            doc={doc}
            layer={layer}
            depth={depth}
            selected={layer.id === active?.id}
            picked={doc.picked.has(layer.id)}
            renaming={renaming === layer.id}
            drop={dragging?.drop?.id === layer.id && dragging.id !== layer.id ? dragging.drop.where : null}
            lifted={dragging?.id === layer.id}
            onPress={(y, e, target) => {
              press.current = { id: layer.id, y, started: false };
              pick(layer, e);
              if (target && doc.activeId === layer.id) {
                doc.maskEditing = target === "mask" && !!layer.mask;
                doc.maskKind = "mask";
                doc.touch();
                changed();
              }
            }}
            onMenu={(x, y) => {
              if (!doc.picked.has(layer.id) && doc.activeId !== layer.id) pick(layer, { ctrlKey: false, shiftKey: false, metaKey: false });
              rowMenu(layer, x, y);
            }}
            onRename={(name) => {
              setRenaming(null);
              if (name && name !== layer.name) {
                setLayerProps(doc, layer, { name }, t("Rename layer"));
                changed();
              }
            }}
            onStartRename={() => setRenaming(layer.id)}
          />
          {!!layer.style && <EffectRows doc={doc} layer={layer} depth={depth} onMenu={(r) => setMenu(r)} />}
          {!!layer.filters?.length && <LiveFilterRows doc={doc} layer={layer} depth={depth} selected={layer.id === active?.id} onMenu={(r) => setMenu(r)} />}
          </Fragment>
        ))}
      </div>
      {menu && <Menu request={menu} onClose={() => setMenu(null)} />}
    </section>
  );
}

function isInside(group: Layer, layer: Layer): boolean {
  return !!group.children?.some((c) => c === layer || isInside(c, layer));
}

function LayerRow({
  doc,
  layer,
  depth,
  selected,
  picked,
  renaming,
  drop,
  lifted,
  onPress,
  onMenu,
  onRename,
  onStartRename,
}: {
  doc: Doc;
  layer: Layer;
  depth: number;
  selected: boolean;
  picked: boolean;
  renaming: boolean;
  drop: Drop["where"] | null;
  lifted: boolean;
  onPress: (y: number, e: { ctrlKey: boolean; shiftKey: boolean; metaKey: boolean }, target?: "mask" | "pixels") => void;
  onMenu: (x: number, y: number) => void;
  onRename: (name: string) => void;
  onStartRename: () => void;
}) {
  const group = !!layer.children;
  const locked = !!(layer.lock?.all || layer.lock?.pixels || layer.lock?.position);
  const list = doc.siblingsOf(layer);
  const at = list.indexOf(layer);
  const clipped = !!clipBase(list, at);
  // The base of a clipping mask: the layer above it is clipped to it.
  const clipFoot = !layer.clip && !!list[at + 1]?.clip;
  return (
    <div
      className={cx(
        "layer-row",
        group && "is-group",
        selected && "is-selected",
        picked && "is-picked",
        !layer.visible && "is-hidden",
        drop === "above" && "drop-before",
        drop === "below" && "drop-after",
        drop === "into" && "drop-into",
        lifted && "is-lifted",
        layer.label && `label-${layer.label}`,
        clipped && "is-clipped",
        clipFoot && "is-clip-base",
      )}
      style={{ paddingLeft: `calc(var(--space-050) + ${depth} * 1rem${clipped ? " + 1rem" : ""})` }}
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={selected || picked}
      aria-expanded={group ? !layer.collapsed : undefined}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest("button, input")) return;
        const thumb = (e.target as HTMLElement).closest(".layer-thumb-wrap");
        onPress(e.clientY, e, thumb ? (thumb.classList.contains("layer-mask-thumb") ? "mask" : "pixels") : undefined);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
      onDoubleClick={(e) => {
        // A text layer's thumbnail edits its text; another's opens its properties.
        const wrap = (e.target as HTMLElement).closest(".layer-thumb-wrap");
        if (wrap?.matches(".layer-mask-thumb, .layer-vmask-thumb")) return;
        if (wrap && layer.fill) {
          if (doc.activeId !== layer.id) setActive(doc, layer.id);
          openDialog({ kind: "fill", docId: doc.id, layerId: layer.id });
        } else if (wrap && layer.adjust) {
          if (doc.activeId !== layer.id) setActive(doc, layer.id);
          doc.maskEditing = false;
          runAdjustment(ADJUST[layer.adjust.id]);
        } else if (wrap && (layer.text || layer.shape)) editLiveLayer(doc, layer);
        else if (wrap) openDialog({ kind: "layer-props", docId: doc.id, layerId: layer.id });
        else if (!(e.target as HTMLElement).closest("button")) onStartRename();
      }}
    >
      {layer.label && <span className="layer-label-bar" aria-hidden="true" />}
      <button
        type="button"
        className="layer-eye"
        aria-label={layer.visible ? t("Hide layer") : t("Show layer")}
        data-tooltip={layer.visible ? t("Hide layer") : t("Show layer")}
        data-tooltip-kbd="Ctrl+,"
        onClick={() => {
          setLayerProps(doc, layer, { visible: !layer.visible }, layer.visible ? t("Hide layer") : t("Show layer"));
          changed();
        }}
      >
        {layer.visible ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />}
      </button>
      {group ? (
        <button
          type="button"
          className={cx("layer-fold", !layer.collapsed && "is-open")}
          aria-label={layer.collapsed ? t("Open group") : t("Close group")}
          onClick={() => {
            layer.collapsed = !layer.collapsed;
            // A layer in a group that closes can't stay selected out of sight.
            if (layer.collapsed && doc.active && isInside(layer, doc.active)) doc.activeId = layer.id;
            doc.touch();
            bump();
          }}
        >
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      ) : null}
      {clipped && (
        <span className="layer-clip-mark" data-tooltip={t("Clipped to the layer below (Ctrl+Alt+G to release)")}>
          <CornerLeftDown size={13} aria-hidden="true" />
        </span>
      )}
      <span className={cx("layer-thumb-wrap", (group || layer.adjust || layer.fill) && "is-folder", selected && !!(layer.mask || layer.filterMask) && !doc.maskEditing && "is-target")}>
        {layer.adjust ? (
          <AdjustMark id={layer.adjust.id} />
        ) : layer.fill ? (
          <FillMark spec={layer.fill} />
        ) : group ? (
          layer.collapsed ? (
            <Folder size={18} aria-hidden="true" />
          ) : (
            <FolderOpen size={18} aria-hidden="true" />
          )
        ) : (
          <Thumb doc={doc} layer={layer} rev={layer.rev} width={42} height={30} className="layer-thumb" />
        )}
        {layer.text && (
          <span className="layer-text-mark" data-tooltip={t("Text layer: double-click to edit")}>
            <Type size={11} aria-hidden="true" />
          </span>
        )}
        {layer.shape && (
          <span className="layer-text-mark" data-tooltip={t("Shape layer: double-click to edit")}>
            <Shapes size={11} aria-hidden="true" />
          </span>
        )}
      </span>
      {layer.mask && (
        <>
          <button
            type="button"
            className={cx("layer-link", !layer.mask.linked && "is-off")}
            aria-label={layer.mask.linked ? t("Unlink mask") : t("Link mask")}
            data-tooltip={layer.mask.linked ? t("Mask moves with the layer: click to unlink") : t("Mask stays put: click to link")}
            onClick={() => {
              if (doc.activeId !== layer.id) setActive(doc, layer.id);
              maskCommands.toggleLink();
            }}
          >
            {layer.mask.linked ? <Link2 size={12} aria-hidden="true" /> : <Link2Off size={12} aria-hidden="true" />}
          </button>
          <span
            className={cx("layer-thumb-wrap layer-mask-thumb", selected && doc.maskEditing && doc.maskKind === "mask" && "is-target", !layer.mask.enabled && "is-off")}
            data-tooltip={t("Mask: click to paint on it · Alt+click to see it · Shift+click to turn it off")}
            onPointerDown={(e) => {
              if (e.button !== 0 || !(e.altKey || e.shiftKey)) return;
              // Alt and Shift act on the mask; they don't pick layers.
              e.stopPropagation();
              if (doc.activeId !== layer.id) setActive(doc, layer.id);
              if (e.altKey) maskCommands.view();
              else maskCommands.toggle();
            }}
          >
            <Thumb doc={doc} layer={maskLayer(layer)} rev={layer.mask.rev} width={42} height={30} className="layer-thumb" />
          </span>
        </>
      )}
      {layer.vmask && <VectorMaskThumb doc={doc} layer={layer} />}
      {renaming ? (
        <input
          className="layer-rename"
          defaultValue={layer.name}
          autoFocus
          aria-label={t("Layer name")}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => onRename(e.currentTarget.value.trim())}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") onRename(layer.name);
          }}
        />
      ) : (
        <span className="layer-name" data-tooltip={layer.name} data-tooltip-overflow>
          {layer.name}
        </span>
      )}
      {group && !layer.passThrough && <span className="layer-badge">{t(BLEND_NAMES[layer.blend])}</span>}
      {!group && layer.blend !== "normal" && <span className="layer-badge">{t(BLEND_NAMES[layer.blend])}</span>}
      {layer.opacity < 1 && <span className="layer-badge layer-badge-mono">{Math.round(layer.opacity * 100)}%</span>}
      {locked && (
        <span className="layer-lock-mark" data-tooltip={lockText(layer.lock!)}>
          <Lock size={12} aria-label={lockText(layer.lock!)} />
        </span>
      )}
    </div>
  );
}

/**
 * A layer's live filters, under its row: their mask (click to paint on it, Shift+click to turn it
 * off), then each filter, the last to run on top. Double-click one to change it.
 */
function LiveFilterRows({ doc, layer, depth, selected, onMenu }: { doc: Doc; layer: Layer; depth: number; selected: boolean; onMenu: (r: MenuRequest) => void }) {
  const filters = layer.filters!;
  const m = layer.filterMask;
  const indent = { paddingLeft: `calc(var(--space-050) + ${depth} * 1rem + 2.25rem)` };
  const editingMask = selected && doc.maskEditing && doc.maskKind === "filters";
  return (
    <div className={cx("live-filters", !layer.visible && "is-hidden")} role="group" aria-label={t("Live filters on “{0}”", layer.name)}>
      <div className="live-filter-head" style={indent}>
        {m && (
          <span
            className={cx("layer-thumb-wrap layer-mask-thumb live-filter-mask", editingMask && "is-target", !m.enabled && "is-off")}
            data-tooltip={t("Filter mask: click to paint on it · Shift+click to turn it off")}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              if (e.shiftKey) liveFilterCommands.toggleMask(doc, layer);
              else liveFilterCommands.editMask(doc, layer, !editingMask);
            }}
          >
            <Thumb doc={doc} layer={maskLayer(layer, "filters")} rev={m.rev} width={42} height={30} className="layer-thumb" />
          </span>
        )}
        <span className="live-filter-title">{t("Live filters")}</span>
      </div>
      {filters
        .map((f, i) => ({ f, i }))
        .reverse()
        .map(({ f, i }) => {
          const Icon = icon(FILTER[f.id].icon) ?? SlidersHorizontal;
          const name = t(FILTER[f.id].name);
          return (
            <div
              key={i}
              className={cx("live-filter-row", !f.enabled && "is-off")}
              style={indent}
              onDoubleClick={(e) => {
                if (!(e.target as HTMLElement).closest("button")) liveFilterCommands.edit(doc, layer, i);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                onMenu({
                  x: e.clientX,
                  y: e.clientY,
                  items: [
                    { label: t("Change {0}…", name), icon: SlidersHorizontal, onSelect: () => liveFilterCommands.edit(doc, layer, i) },
                    { label: f.enabled ? t("Hide filter") : t("Show filter"), onSelect: () => liveFilterCommands.toggle(doc, layer, i) },
                    { label: t("Run later"), disabled: i === filters.length - 1, onSelect: () => liveFilterCommands.move(doc, layer, i, 1) },
                    { label: t("Run earlier"), disabled: i === 0, onSelect: () => liveFilterCommands.move(doc, layer, i, -1) },
                    { type: "separator" },
                    { label: t("Delete filter"), icon: Trash2, onSelect: () => liveFilterCommands.remove(doc, layer, i) },
                    { label: t("Delete all live filters"), onSelect: () => liveFilterCommands.clear(doc, layer) },
                    { label: t("Rasterize layer"), onSelect: () => (setActive(doc, layer.id), layerCommands.rasterize()) },
                  ],
                });
              }}
            >
              <button
                type="button"
                className="layer-eye"
                aria-label={f.enabled ? t("Hide {0}", name) : t("Show {0}", name)}
                onClick={() => liveFilterCommands.toggle(doc, layer, i)}
              >
                {f.enabled ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}
              </button>
              <Icon size={14} aria-hidden="true" className="live-filter-icon" />
              <span className="layer-name" data-tooltip={t("{0}: double-click to change", name)}>
                {name}
              </span>
              {f.blend !== "normal" && <span className="layer-badge">{t(BLEND_NAMES[f.blend])}</span>}
              {f.opacity < 1 && <span className="layer-badge layer-badge-mono">{Math.round(f.opacity * 100)}%</span>}
            </div>
          );
        })}
    </div>
  );
}

/** A layer's effects under it: all of them shown or hidden at once, and each on its own. */
function EffectRows({ doc, layer, depth, onMenu }: { doc: Doc; layer: Layer; depth: number; onMenu: (r: MenuRequest) => void }) {
  const s = layer.style!;
  const indent = { paddingLeft: `calc(var(--space-050) + ${depth} * 1rem + 2.25rem)` };
  const menu = (e: React.MouseEvent, kind?: (typeof s.effects)[number]["kind"]) => {
    e.preventDefault();
    const effect = kind && s.effects.find((x) => x.kind === kind);
    const name = kind ? t(EFFECT_NAMES[kind]) : "";
    onMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: kind ? t("Change {0}…", name) : t("Layer style…"), icon: Sparkles, onSelect: () => styleCommands.open(kind, layer) },
        ...(effect
          ? [
              { label: effect.enabled ? t("Hide effect") : t("Show effect"), onSelect: () => styleCommands.toggle(kind, layer) },
              { label: t("Delete effect"), icon: Trash2, onSelect: () => styleCommands.remove(kind!, layer) },
            ]
          : [{ label: s.hidden ? t("Show effects") : t("Hide effects"), onSelect: () => styleCommands.toggle(undefined, layer) }]),
        { type: "separator" },
        { label: t("Copy layer style"), icon: Copy, onSelect: () => styleCommands.copy(layer) },
        { label: t("Clear layer style"), onSelect: () => styleCommands.clear(layer) },
        { label: t("Rasterize layer"), onSelect: () => (setActive(doc, layer.id), layerCommands.rasterize()) },
      ],
    });
  };
  return (
    <div className={cx("live-filters", (!layer.visible || s.hidden) && "is-hidden")} role="group" aria-label={t("Effects on “{0}”", layer.name)}>
      <div className="live-filter-head layer-effects-head" style={indent} onDoubleClick={() => styleCommands.open(undefined, layer)} onContextMenu={(e) => menu(e)}>
        <button type="button" className="layer-eye" aria-label={s.hidden ? t("Show effects") : t("Hide effects")} onClick={() => styleCommands.toggle(undefined, layer)}>
          {s.hidden ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
        </button>
        <span className="live-filter-title" data-tooltip={t("Effects: double-click to change")}>
          {t("Effects")}
        </span>
        {s.fill < 1 && <span className="layer-badge layer-badge-mono">{t("Fill {0}%", Math.round(s.fill * 100))}</span>}
      </div>
      {s.effects.map((e) => {
        const Icon = icon(EFFECT_ICONS[e.kind]) ?? Sparkles;
        const name = t(EFFECT_NAMES[e.kind]);
        return (
          <div
            key={e.kind}
            className={cx("live-filter-row", (!e.enabled || s.hidden) && "is-off")}
            style={indent}
            onDoubleClick={(ev) => {
              if (!(ev.target as HTMLElement).closest("button")) styleCommands.open(e.kind, layer);
            }}
            onContextMenu={(ev) => menu(ev, e.kind)}
          >
            <button type="button" className="layer-eye" aria-label={e.enabled ? t("Hide {0}", name) : t("Show {0}", name)} onClick={() => styleCommands.toggle(e.kind, layer)}>
              {e.enabled ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}
            </button>
            <Icon size={14} aria-hidden="true" className="live-filter-icon" />
            <span className="layer-name" data-tooltip={t("{0}: double-click to change", name)}>
              {name}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** A fill layer's colour, gradient or pattern, as its thumbnail. */
function FillMark({ spec }: { spec: FillSpec }) {
  const css = (c: [number, number, number]) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
  const background =
    spec.kind === "solid"
      ? css(spec.color)
      : spec.kind === "gradient"
        ? `linear-gradient(${90 - spec.angle}deg, ${(spec.reverse ? [...spec.stops].reverse().map((s) => ({ ...s, at: 1 - s.at })) : spec.stops).map((s) => `rgba(${s.c[0]}, ${s.c[1]}, ${s.c[2]}, ${s.c[3]}) ${(s.at * 100).toFixed(0)}%`).join(", ")})`
        : `repeating-conic-gradient(${css(spec.fg)} 0 25%, ${css(spec.bg)} 0 50%) 0 0 / 10px 10px`;
  return <span className="layer-fill-mark" style={{ background }} data-tooltip={t("Fill layer: double-click to change")} />;
}

/** An adjustment layer's kind, as its icon. */
function AdjustMark({ id }: { id: AdjustId }) {
  const Icon = icon(ADJUST[id].icon) ?? Contrast;
  return (
    <span className="layer-adjust-mark" data-tooltip={t("{0}: double-click to change", t(ADJUST[id].name))}>
      <Icon size={17} aria-hidden="true" />
    </span>
  );
}

/** A vector mask's path, drawn small. */
function VectorMaskThumb({ doc, layer }: { doc: Doc; layer: Layer }) {
  const path = doc.paths.find((p) => p.id === layer.vmask!.pathId);
  const k = Math.min(42 / doc.width, 30 / doc.height);
  const w = Math.max(1, Math.round(doc.width * k));
  const h = Math.max(1, Math.round(doc.height * k));
  return (
    <span
      className={cx("layer-thumb-wrap layer-vmask-thumb", !layer.vmask!.enabled && "is-off", !path && "is-missing")}
      data-tooltip={path ? t("Vector mask: “{0}”. Edit the path with the Pen.", path.name) : t("Vector mask: its path was deleted")}
    >
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
        {path && <path d={svgPath(path, [k, 0, 0, k, 0, 0])} />}
      </svg>
    </span>
  );
}

function lockText(k: LayerLock): string {
  if (k.all) return t("Locked");
  return [k.pixels && t("Pixels locked"), k.position && t("Position locked")].filter(Boolean).join(" · ");
}

/** Switches to the text or shape tool, editing a text or shape layer. */
function editLiveLayer(doc: Doc, layer: Layer) {
  settle(doc);
  if (!canChange(doc, layer, "pixels")) return;
  if (layer.text) {
    app.tool = "text";
    beginText(TextSession.edit(doc, layer));
  } else if (layer.shape) {
    app.tool = layer.shape.kind === "line" ? "line" : "shape";
    beginShape(ShapeSession.edit(doc, layer));
  }
  bump();
}
