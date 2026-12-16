import { Brush, PaintBucket, PenTool, Plus, SquareDashed, Trash2 } from "lucide-react";
import { useState } from "react";
import type { Doc } from "../engine/document";
import { svgPath } from "../engine/paths";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { useApp } from "../state/app";
import { activePath, pathCommands, selectPath } from "../state/paths";
import { IconButton } from "./ui/Button";

/** The buttons for the active path, at the head of the panel. */
export function PathActions({ doc }: { doc: Doc }) {
  useApp();
  const p = activePath(doc);
  return (
    <div className="panel-actions">
      <IconButton icon={Plus} label={t("New path")} spacing="compact" onClick={pathCommands.newPath} />
      <IconButton icon={SquareDashed} label={t("Path to selection")} shortcut="Ctrl+Enter" spacing="compact" disabled={!p} onClick={() => pathCommands.toSelection()} />
      <IconButton icon={PaintBucket} label={t("Fill path with the primary colour")} spacing="compact" disabled={!p} onClick={pathCommands.fill} />
      <IconButton icon={Brush} label={t("Stroke path with the paintbrush")} spacing="compact" disabled={!p} onClick={pathCommands.stroke} />
      <IconButton icon={Trash2} label={t("Delete path")} spacing="compact" disabled={!p} onClick={pathCommands.deletePath} />
    </div>
  );
}

/** The document's paths: click one to show and edit it, click the empty space to put it away. */
export function PathsList({ doc }: { doc: Doc }) {
  useApp();
  const [renaming, setRenaming] = useState<number | null>(null);
  if (!doc.paths.length) {
    return (
      <div className="paths-empty">
        <PenTool size={18} aria-hidden="true" />
        <p>{t("Draw with the Pen tool (P) to make a path.")}</p>
      </div>
    );
  }
  // Thumbnails show each path in the image's frame.
  const k = 40 / Math.max(doc.width, doc.height);
  const tw = Math.max(1, doc.width * k);
  const th = Math.max(1, doc.height * k);
  return (
    <div
      className="history-list paths-list"
      role="listbox"
      aria-label={t("Paths")}
      onClick={(e) => {
        if (e.target === e.currentTarget) selectPath(doc, null);
      }}
    >
      {doc.paths.map((p) => (
        <div
          key={p.id}
          role="option"
          tabIndex={0}
          aria-selected={doc.pathId === p.id}
          className={cx("history-row path-row", doc.pathId === p.id && "is-current")}
          onClick={() => selectPath(doc, p.id)}
          onDoubleClick={() => setRenaming(p.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              selectPath(doc, p.id);
            } else if (e.key === "F2") setRenaming(p.id);
          }}
        >
          <svg className="path-thumb" width={tw} height={th} viewBox={`0 0 ${tw} ${th}`} aria-hidden="true">
            <path d={svgPath(p, [k, 0, 0, k, 0, 0])} />
          </svg>
          {renaming === p.id ? (
            <input
              className="path-rename"
              defaultValue={p.name}
              aria-label={t("Path name")}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                pathCommands.renamePath(doc, p.id, e.currentTarget.value);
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
            <span className="path-name">{p.name}</span>
          )}
        </div>
      ))}
    </div>
  );
}
