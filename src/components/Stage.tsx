import { useEffect, useState } from "react";
import { FilePlus, FolderOpen, ImagePlus, Minus, Plus, X } from "lucide-react";
import { formatZoom } from "../engine/view";
import { pickImages } from "../lib/api";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { activeDoc, useApp } from "../state/app";
import { openDialog } from "../state/dialogs";
import { closeDoc, openFiles, selectDoc } from "../state/editor";
import { usePointer } from "../state/pointer";
import { fit, onViewChange, zoomStep } from "../state/viewport";
import { Button, IconButton } from "./ui/Button";
import { Viewport } from "./Viewport";

/** The document tabs, the canvas and its floating controls. */
export function Stage() {
  const a = useApp();
  const doc = activeDoc();
  return (
    <main className="stage" aria-label={t("Canvas")}>
      {a.docs.length > 0 && (
        <div className="tabs" role="tablist" aria-label={t("Open images")}>
          {a.docs.map((d) => (
            <div
              key={d.id}
              role="tab"
              tabIndex={0}
              aria-selected={d.id === a.activeDocId}
              className={cx("tab", d.id === a.activeDocId && "is-on")}
              onPointerDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  void closeDoc(d);
                } else if (e.button === 0 && !(e.target as HTMLElement).closest("button")) selectDoc(d.id);
              }}
              onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && selectDoc(d.id)}
              data-tooltip={`${d.name} · ${d.width} × ${d.height} px`}
            >
              {d.modified && <span className="tab-dot" aria-label={t("Unsaved changes")} />}
              <span className="tab-name">{d.name}</span>
              <button type="button" className="tab-close" aria-label={t("Close {0}", d.name)} onClick={() => void closeDoc(d)}>
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          ))}
          <IconButton icon={Plus} label={t("New image")} shortcut="Ctrl+N" spacing="compact" onClick={() => openDialog({ kind: "new" })} />
        </div>
      )}
      {doc ? (
        <div className="stage-body">
          <Viewport doc={doc} />
          <Hud />
        </div>
      ) : (
        <Welcome />
      )}
    </main>
  );
}

/** Zoom controls and the image's size, floating over the canvas. */
function Hud() {
  const doc = activeDoc();
  const [, setTick] = useState(0);
  const p = usePointer();
  useEffect(() => onViewChange(() => setTick((n) => n + 1)), []);
  if (!doc) return null;
  return (
    <>
      <div className="chip glass hud-info">
        <span>
          {doc.width} × {doc.height} px
        </span>
        <span className="chip-dot" aria-hidden="true">·</span>
        <span>{t("8-bit RGBA")}</span>
        {p.inside && (
          <>
            <span className="chip-dot" aria-hidden="true">·</span>
            <span className="hud-pos">
              {p.x}, {p.y}
            </span>
          </>
        )}
      </div>
      <div className="hud glass" role="group" aria-label={t("Zoom")}>
        <IconButton icon={Minus} label={t("Zoom out")} shortcut="Ctrl+-" spacing="compact" onClick={() => zoomStep(doc, -1)} />
        <output className="hud-zoom">{doc.view ? formatZoom(doc.view.zoom) : "—"}</output>
        <IconButton icon={Plus} label={t("Zoom in")} shortcut="Ctrl++" spacing="compact" onClick={() => zoomStep(doc, 1)} />
        <span className="vsep" aria-hidden="true" />
        <Button spacing="compact" className="hud-fit" shortcut="Ctrl+B" tooltip={t("Zoom to window")} onClick={() => fit(doc)}>
          {t("Fit")}
        </Button>
      </div>
    </>
  );
}

function Welcome() {
  return (
    <div className="welcome">
      <div className="welcome-card">
        <span className="welcome-mark" aria-hidden="true">
          <ImagePlus size={26} strokeWidth={1.6} />
        </span>
        <h1 className="welcome-title">{t("Start with a picture")}</h1>
        <p className="welcome-text">{t("Open a photo, drop one here, or start from a blank canvas. Everything stays on this PC.")}</p>
        <div className="welcome-actions">
          <Button appearance="primary" iconBefore={FolderOpen} shortcut="Ctrl+O" onClick={async () => openFiles(await pickImages(t("Open images"), t("Images")))}>
            {t("Open…")}
          </Button>
          <Button iconBefore={FilePlus} shortcut="Ctrl+N" onClick={() => openDialog({ kind: "new" })}>
            {t("New image")}
          </Button>
        </div>
      </div>
    </div>
  );
}
