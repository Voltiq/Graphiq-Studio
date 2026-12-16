import { useRef, useState } from "react";
import { Copy, Eye, EyeOff, Merge, Plus, SlidersHorizontal, Shapes, Trash2, Type } from "lucide-react";
import { BLEND_MODES, BLEND_NAMES, type BlendMode } from "../engine/blend";
import { moveLayer, sealLastStep, setActive, setLayerProps, type Doc, type Layer } from "../engine/document";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { openDialog } from "../state/dialogs";
import { changed, layerCommands, settle } from "../state/editor";
import { beginText, TextSession } from "../state/text";
import { beginShape, ShapeSession } from "../state/shapes";
import { app, bump, useApp } from "../state/app";
import { Thumb } from "./Thumb";
import { IconButton } from "./ui/Button";
import { NumberField } from "./ui/Controls";
import { Select } from "./ui/Select";

/**
 * The Layers panel, top layer first: thumbnail, name (double-click to
 * rename), visibility, and the blend mode and opacity of the selected layer.
 * Drag a row to move the layer.
 */
export function LayersPanel({ doc }: { doc: Doc }) {
  useApp();
  const active = doc.active;
  const rows = [...doc.layers].reverse();
  const [renaming, setRenaming] = useState<number | null>(null);
  const [dragging, setDragging] = useState<{ id: number; over: number } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const press = useRef<{ id: number; y: number; started: boolean } | null>(null);

  function props(p: Parameters<typeof setLayerProps>[2], label: string, merge = false) {
    if (!active) return;
    setLayerProps(doc, active, p, label, merge);
    changed();
  }

  /** Row index (top first) the pointer is over, for the drop line. */
  function slotAt(clientY: number): number {
    const items = [...(list.current?.querySelectorAll<HTMLElement>(".layer-row") ?? [])];
    for (let i = 0; i < items.length; i++) {
      const r = items[i].getBoundingClientRect();
      if (clientY < r.top + r.height / 2) return i;
    }
    return items.length;
  }

  return (
    <section className="panel layers-panel" aria-labelledby="h-layers">
      <div className="panel-head">
        <h2 className="panel-title" id="h-layers">
          {t("Layers")}
        </h2>
        <div className="panel-actions">
          <IconButton icon={Plus} label={t("Add new layer")} shortcut="Ctrl+Shift+N" spacing="compact" onClick={layerCommands.add} />
          <IconButton icon={Copy} label={t("Duplicate layer")} shortcut="Ctrl+Shift+D" spacing="compact" onClick={layerCommands.duplicate} />
          <IconButton icon={Merge} label={t("Merge layer down")} shortcut="Ctrl+M" spacing="compact" disabled={doc.layers.indexOf(active!) <= 0} onClick={layerCommands.mergeDown} />
          <IconButton
            icon={SlidersHorizontal}
            label={t("Layer properties…")}
            shortcut="F4"
            spacing="compact"
            onClick={() => active && openDialog({ kind: "layer-props", docId: doc.id, layerId: active.id })}
          />
          <IconButton icon={Trash2} label={t("Delete layer")} shortcut="Ctrl+Shift+Delete" spacing="compact" disabled={doc.layers.length < 2} onClick={layerCommands.remove} />
        </div>
      </div>

      {active && (
        <div className="layer-props-row">
          <Select<BlendMode>
            label={t("Blend mode")}
            value={active.blend}
            className="layer-blend"
            options={BLEND_MODES.map((m) => ({ value: m, label: t(BLEND_NAMES[m]) }))}
            onChange={(m) => props({ blend: m }, t("Blend mode"))}
          />
          <NumberField
            label={t("Layer opacity")}
            scrubLabel={t("Opacity")}
            value={Math.round(active.opacity * 100)}
            min={0}
            max={100}
            suffix="%"
            width="4.75rem"
            onChange={(v) => props({ opacity: v / 100 }, t("Layer opacity"), true)}
            onCommit={() => sealLastStep(doc)}
          />
        </div>
      )}

      <div
        ref={list}
        className={cx("layer-list", dragging && "is-dragging")}
        role="listbox"
        aria-label={t("Layers")}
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
          if (p.started) setDragging({ id: p.id, over: slotAt(e.clientY) });
        }}
        onPointerUp={() => {
          const p = press.current;
          press.current = null;
          if (p?.started && dragging) {
            const layer = doc.layer(dragging.id);
            if (layer) {
              // Slots count from the top; the stack counts from the bottom.
              const from = doc.layers.indexOf(layer);
              let to = doc.layers.length - dragging.over;
              if (to > from) to -= 1;
              moveLayer(doc, layer, to);
              changed();
            }
          }
          setDragging(null);
        }}
      >
        {rows.map((layer, i) => (
          <LayerRow
            key={layer.id}
            doc={doc}
            layer={layer}
            selected={layer.id === active?.id}
            renaming={renaming === layer.id}
            dropBefore={dragging?.over === i && dragging.id !== layer.id}
            dropAfter={i === rows.length - 1 && dragging?.over === rows.length}
            lifted={dragging?.id === layer.id}
            onPress={(y) => {
              press.current = { id: layer.id, y, started: false };
              if (doc.activeId !== layer.id) {
                setActive(doc, layer.id);
                changed();
              }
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
        ))}
      </div>
    </section>
  );
}

function LayerRow({
  doc,
  layer,
  selected,
  renaming,
  dropBefore,
  dropAfter,
  lifted,
  onPress,
  onRename,
  onStartRename,
}: {
  doc: Doc;
  layer: Layer;
  selected: boolean;
  renaming: boolean;
  dropBefore: boolean;
  dropAfter: boolean;
  lifted: boolean;
  onPress: (y: number) => void;
  onRename: (name: string) => void;
  onStartRename: () => void;
}) {
  return (
    <div
      className={cx("layer-row", selected && "is-selected", !layer.visible && "is-hidden", dropBefore && "drop-before", dropAfter && "drop-after", lifted && "is-lifted")}
      role="option"
      aria-selected={selected}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest("button, input")) return;
        onPress(e.clientY);
      }}
      onDoubleClick={(e) => {
        // A text layer's thumbnail edits its text; another's opens its properties.
        if ((e.target as HTMLElement).closest(".layer-thumb-wrap") && (layer.text || layer.shape)) editLiveLayer(doc, layer);
        else if ((e.target as HTMLElement).closest(".layer-thumb")) openDialog({ kind: "layer-props", docId: doc.id, layerId: layer.id });
        else if (!(e.target as HTMLElement).closest("button")) onStartRename();
      }}
    >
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
      <span className="layer-thumb-wrap">
        <Thumb doc={doc} layer={layer} rev={layer.rev} width={42} height={30} className="layer-thumb" />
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
      {layer.blend !== "normal" && <span className="layer-badge">{t(BLEND_NAMES[layer.blend])}</span>}
      {layer.opacity < 1 && <span className="layer-badge layer-badge-mono">{Math.round(layer.opacity * 100)}%</span>}
    </div>
  );
}

/** Switches to the text or shape tool, editing a text or shape layer. */
function editLiveLayer(doc: Doc, layer: Layer) {
  settle(doc);
  if (layer.text) {
    app.tool = "text";
    beginText(TextSession.edit(doc, layer));
  } else if (layer.shape) {
    app.tool = layer.shape.kind === "line" ? "line" : "shape";
    beginShape(ShapeSession.edit(doc, layer));
  }
  bump();
}
