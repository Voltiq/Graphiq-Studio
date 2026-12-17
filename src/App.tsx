import { RefineDialog } from "./components/RefineDialog";
import { ColorRangeDialog } from "./components/ColorRangeDialog";
import { CanvasSizeDialog, ImageSizeDialog, RotateImageDialog, RotateZoomDialog } from "./components/ResizeDialogs";
import { LiquifyDialog } from "./components/LiquifyDialog";
import { GradientEditor } from "./components/GradientEditor";
import { CurvesDialog } from "./components/CurvesDialog";
import { LevelsDialog } from "./components/LevelsDialog";
import { AdjustDialog } from "./components/AdjustDialog";
import { ADJUST } from "./engine/adjust";
import { FILTER } from "./engine/filters";
import { FilterDialog } from "./components/FilterDialog";
import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { ImageDown } from "lucide-react";
import { ColorPicker } from "./components/ColorPicker";
import { CommandPalette } from "./components/CommandPalette";
import { ExportDialog, LayerPropertiesDialog, NewImageDialog, QuestionDialog, ShortcutsDialog } from "./components/Dialogs";
import { FillDialog } from "./components/FillDialog";
import { LayerStyleDialog } from "./components/LayerStyleDialog";
import { BrushPanel } from "./components/BrushPanel";
import { applyPenInput, penFocus } from "./state/pen";
import { nextShapeKind } from "./state/shapes";
import { penKey } from "./state/paths";
import { cropKey } from "./state/crop";
import { perspectiveKey } from "./state/perspective";
import { HistogramPanel } from "./components/HistogramPanel";
import { HistoryPanel } from "./components/HistoryPanel";
import { LayersPanel } from "./components/LayersPanel";
import { Modal } from "./components/Modal";
import { OptionBar } from "./components/OptionBar";
import { applyAccent, SettingsDialog } from "./components/SettingsDialog";
import { Stage } from "./components/Stage";
import { TitleBar } from "./components/TitleBar";
import { Toasts } from "./components/Toasts";
import { ToolRail } from "./components/ToolRail";
import { TopBar } from "./components/TopBar";
import { UpdateDialog } from "./components/UpdateDialog";
import { REPO } from "./components/UpdatesSection";
import { Button } from "./components/ui/Button";
import { TooltipLayer } from "./components/ui/Tooltip";
import { IN_TAURI, IMAGE_EXTENSIONS, startupFiles } from "./lib/api";
import { t } from "./lib/i18n";
import { applyTheme, watchSystemTheme } from "./lib/theme";
import { toast } from "./lib/toast";
import { findUpdateQuietly, type Update } from "./lib/updates";
import { activeDoc, app, bump, useApp } from "./state/app";
import { buildCommands, comboOf, quit, toolKey, type Command } from "./state/commands";
import { closeDialog, dialogOpen, useDialogs } from "./state/dialogs";
import { openFiles } from "./state/editor";
import { invalidate } from "./state/viewport";

/** Typing in a field must not trigger tools or commands, except the few that make sense there. */
function typing(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.tagName !== "INPUT") return false;
  const type = (el as HTMLInputElement).type;
  return type !== "checkbox" && type !== "radio" && type !== "range" && type !== "button";
}

/** Keys the web view would otherwise act on: reload, print, find, caret browsing, zoom. */
const SWALLOW = new Set(["F5", "Ctrl+R", "Ctrl+Shift+R", "Ctrl+P", "Ctrl+F", "Ctrl+G", "Ctrl+H", "Ctrl+J", "Ctrl+U", "F7", "Ctrl+=", "Ctrl+-", "Ctrl+0", "Ctrl+Shift+I", "Ctrl+Shift+J", "Ctrl+Shift+C", "Alt+ArrowLeft", "Alt+ArrowRight", "F3"]);

const isImagePath = (p: string) => IMAGE_EXTENSIONS.includes(p.split(".").pop()?.toLowerCase() ?? "");

function useGlobalKeys(openPalette: () => void) {
  useEffect(() => {
    let keymap = new Map<string, Command>();
    let built = -1;
    const map = () => {
      // Labels are fixed at start; rebuild only when the command list could have changed (never, for now) or on first use.
      if (built < 0) {
        keymap = new Map();
        for (const c of buildCommands()) for (const k of c.keys ?? []) keymap.set(k, c);
        built = 1;
      }
      return keymap;
    };

    const down = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const combo = comboOf(e);
      if (combo === "Ctrl+K") {
        e.preventDefault();
        if (!dialogOpen()) openPalette();
        return;
      }
      if (dialogOpen() || document.querySelector(".palette, .menu")) return;
      if (typing(e)) return;

      // Space holds the pan tool, as everywhere.
      if (combo === "Space") {
        e.preventDefault();
        if (!e.repeat && app.springTool === null && app.tool !== "pan") {
          app.springTool = app.tool;
          app.tool = "pan";
          bump();
        }
        return;
      }

      // The pen tool's own keys: Enter and Esc finish a path, Delete and Backspace remove an anchor.
      if (app.tool === "pen" && penKey(combo)) {
        e.preventDefault();
        return;
      }
      // The crop tool's own keys: Enter crops, Esc puts the box back.
      if (cropKey(combo) || perspectiveKey(combo)) {
        e.preventDefault();
        return;
      }
      const cmd = map().get(combo);
      if (cmd) {
        e.preventDefault();
        if (!cmd.enabled || cmd.enabled()) cmd.run();
        return;
      }
      if (!e.ctrlKey && !e.altKey && !e.metaKey && /^[A-Z]$/.test(combo.replace("Shift+", ""))) {
        // A, with the shape tool: the next shape (Shift: the one before).
        if (e.key.toUpperCase() === "A" && app.tool === "shape") {
          e.preventDefault();
          nextShapeKind(e.shiftKey);
          return;
        }
        if (toolKey(e.key, e.shiftKey)) {
          e.preventDefault();
          return;
        }
      }
      if (SWALLOW.has(combo)) e.preventDefault();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space" && app.springTool !== null) {
        app.tool = app.springTool;
        app.springTool = null;
        bump();
      }
    };
    const blur = () => up(new KeyboardEvent("keyup", { code: "Space" }));
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    // The web view's own context menu has nothing for an image editor.
    const menu = (e: MouseEvent) => {
      if (!typing(e as unknown as KeyboardEvent)) e.preventDefault();
    };
    window.addEventListener("contextmenu", menu);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      window.removeEventListener("contextmenu", menu);
    };
  }, [openPalette]);
}

/** Files dropped on the window open as new tabs. Tauri reports paths; a browser gives File objects. */
function useFileDrop(): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (IN_TAURI) {
      let un: (() => void) | null = null;
      let live = true;
      import("@tauri-apps/api/webview").then(({ getCurrentWebview }) =>
        getCurrentWebview()
          .onDragDropEvent((e) => {
            const p = e.payload;
            if (p.type === "enter") setOver(p.paths.some(isImagePath));
            else if (p.type === "leave") setOver(false);
            else if (p.type === "drop") {
              setOver(false);
              const paths = p.paths.filter(isImagePath);
              if (paths.length) void openFiles(paths);
              else if (p.paths.length) toast({ kind: "warning", title: t("Graphiq Studio can't open that kind of file"), description: t("It opens PNG, JPEG, WebP, BMP, GIF, AVIF and ICO images.") });
            }
          })
          .then((f) => (live ? (un = f) : f())),
      );
      return () => {
        live = false;
        un?.();
      };
    }
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      if (--depth <= 0) {
        depth = 0;
        setOver(false);
      }
    };
    const overFn = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/") || isImagePath(f.name));
      if (files.length) void openFiles(files);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", overFn);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", overFn);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return over;
}

/** Files given on the command line, and those a second launch hands over. */
function useStartupFiles() {
  useEffect(() => {
    startupFiles().then((paths) => {
      if (paths.length) void openFiles(paths);
    });
    if (!IN_TAURI) return;
    let un: (() => void) | null = null;
    let live = true;
    import("@tauri-apps/api/event").then(({ listen }) =>
      listen<string[]>("open-files", (e) => void openFiles(e.payload)).then((f) => (live ? (un = f) : f())),
    );
    return () => {
      live = false;
      un?.();
    };
  }, []);
}

/** Closing the window asks about unsaved images first. */
function useCloseGuard() {
  useEffect(() => {
    if (!IN_TAURI) {
      const before = (e: BeforeUnloadEvent) => {
        if (app.docs.some((d) => d.modified)) e.preventDefault();
      };
      window.addEventListener("beforeunload", before);
      return () => window.removeEventListener("beforeunload", before);
    }
    let un: (() => void) | null = null;
    let live = true;
    import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
      getCurrentWindow()
        .onCloseRequested((e) => {
          e.preventDefault();
          void quit();
        })
        .then((f) => (live ? (un = f) : f())),
    );
    return () => {
      live = false;
      un?.();
    };
  }, []);
}

function useUpdateCheck(): [Update | null, () => void] {
  const [offered, setOffered] = useState<Update | null>(null);
  useEffect(() => {
    if (!IN_TAURI || import.meta.env.DEV) return;
    const asked = new Set<string>();
    const look = () => {
      if (!app.prefs.checkUpdates) return;
      findUpdateQuietly().then((u) => {
        if (!u || asked.has(u.version)) return;
        asked.add(u.version);
        setOffered(u);
      });
    };
    const first = window.setTimeout(look, 4000);
    const every = window.setInterval(look, 6 * 3600 * 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, []);
  return [offered, () => setOffered(null)];
}

function AboutDialog() {
  const [version, setVersion] = useState("");
  useEffect(() => {
    if (IN_TAURI) getVersion().then(setVersion).catch(() => {});
  }, []);
  return (
    <Modal title={t("About Graphiq Studio")} onClose={closeDialog} footer={<Button appearance="primary" onClick={closeDialog}>{t("Close")}</Button>}>
      <div className="about">
        <img src="/app-icon.svg" alt="" className="about-icon" />
        <div>
          <div className="about-name">
            Graphiq <span>Studio</span> {version && <span className="about-version">{version}</span>}
          </div>
          <p className="dialog-text">{t("A photo editor for Windows. Layers, blend modes and a GPU canvas, fully offline: nothing leaves your PC except the update check.")}</p>
          <p className="dialog-text">
            {t("Open source under the MIT license.")}{" "}
            <a
              href={REPO}
              className="link-button"
              onClick={(e) => {
                if (!IN_TAURI) return;
                e.preventDefault();
                import("@tauri-apps/plugin-opener").then((o) => o.openUrl(REPO)).catch(() => {});
              }}
            >
              {t("Source on GitHub")}
            </a>
          </p>
        </div>
      </div>
    </Modal>
  );
}

function DialogHost() {
  const { dialog, question } = useDialogs();
  useApp();
  let body: React.ReactNode = null;
  if (dialog) {
    const doc = "docId" in dialog ? app.docs.find((d) => d.id === dialog.docId) : null;
    switch (dialog.kind) {
      case "new":
        body = <NewImageDialog />;
        break;
      case "export":
        body = doc ? <ExportDialog doc={doc} /> : null;
        break;
      case "fill": {
        const layer = doc?.layer(dialog.layerId);
        body = doc && layer?.fill ? <FillDialog doc={doc} layer={layer} /> : null;
        break;
      }
      case "style": {
        const layer = doc?.layer(dialog.layerId);
        body = doc && layer ? <LayerStyleDialog key={`${dialog.layerId}:${dialog.focus ?? ""}`} doc={doc} layer={layer} focus={dialog.focus} /> : null;
        break;
      }
      case "layer-props": {
        const layer = doc?.layer(dialog.layerId);
        body = doc && layer ? <LayerPropertiesDialog doc={doc} layer={layer} /> : null;
        break;
      }
      case "settings":
        body = <SettingsDialog section={dialog.section} />;
        break;
      case "shortcuts":
        body = <ShortcutsDialog />;
        break;
      case "about":
        body = <AboutDialog />;
        break;
      case "gradient":
        body = <GradientEditor />;
        break;
      case "color-range":
        body = doc ? <ColorRangeDialog doc={doc} /> : null;
        break;
      case "image-size":
        body = doc ? <ImageSizeDialog doc={doc} /> : null;
        break;
      case "canvas-size":
        body = doc ? <CanvasSizeDialog doc={doc} /> : null;
        break;
      case "rotate-image":
        body = doc ? <RotateImageDialog doc={doc} /> : null;
        break;
      case "rotate-zoom":
        body = doc?.active ? <RotateZoomDialog doc={doc} /> : null;
        break;
      case "liquify":
        body = doc?.target ? <LiquifyDialog doc={doc} /> : null;
        break;
      case "refine":
        body = doc?.selection ? <RefineDialog doc={doc} op={dialog.op} /> : null;
        break;
      case "adjust":
        body = !doc?.active ? null : ADJUST[dialog.id].dialog === "levels" ? (
          <LevelsDialog doc={doc} />
        ) : ADJUST[dialog.id].dialog === "curves" ? (
          <CurvesDialog doc={doc} />
        ) : (
          <AdjustDialog key={dialog.id} doc={doc} def={ADJUST[dialog.id]} />
        );
        break;
      case "filter":
        body = doc?.active ? <FilterDialog key={`${dialog.id}:${dialog.live?.layerId}:${dialog.live?.index}`} doc={doc} def={FILTER[dialog.id]} live={dialog.live} /> : null;
        break;
    }
  }
  return (
    <>
      {body}
      {question && <QuestionDialog q={question} />}
    </>
  );
}

export default function App() {
  const a = useApp();
  const doc = activeDoc();
  const [palette, setPalette] = useState(false);
  const openPalette = useRef(() => setPalette(true)).current;
  const dropping = useFileDrop();
  const [offered, dismissUpdate] = useUpdateCheck();
  // Wintab, when the pen setting asks for it; its packets come here again whenever the app is in front.
  useEffect(() => {
    void applyPenInput();
    window.addEventListener("focus", penFocus);
    return () => window.removeEventListener("focus", penFocus);
  }, []);
  useGlobalKeys(openPalette);
  useStartupFiles();
  useCloseGuard();

  // Theme and accent follow Settings; "Windows" follows the system as it changes.
  useEffect(() => {
    // The checkerboard's colours follow the theme, so the canvas redraws too.
    void applyTheme(a.prefs.theme).then(invalidate);
    if (a.prefs.theme !== "system") return;
    return watchSystemTheme(() => void applyTheme("system").then(invalidate));
  }, [a.prefs.theme]);
  useEffect(() => applyAccent(a.prefs.accent), [a.prefs.accent]);

  useEffect(() => {
    document.title = doc ? `${doc.name}${doc.modified ? " •" : ""} — Graphiq Studio` : "Graphiq Studio";
  }, [doc, doc?.name, doc?.modified]);

  return (
    <div className="app">
      <TitleBar location={doc ? `${doc.name}${doc.modified ? " •" : ""}` : null} />
      <TopBar onSearch={() => setPalette(true)} />
      <OptionBar />
      <div className="work">
        <ToolRail />
        <Stage />
        <aside className="dock-col" aria-label={t("Panels")}>
          <section className="panel color-panel" aria-labelledby="h-color">
            <div className="panel-head">
              <h2 className="panel-title" id="h-color">
                {t("Colour")}
              </h2>
            </div>
            <ColorPicker />
          </section>
          <BrushPanel />
          {doc ? (
            <>
              <HistogramPanel key={doc.id} doc={doc} />
              <LayersPanel doc={doc} />
              <HistoryPanel doc={doc} />
            </>
          ) : (
            <section className="panel panel-empty">
              <p>{t("Layers and history appear here once an image is open.")}</p>
            </section>
          )}
        </aside>
      </div>
      {dropping && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-card">
            <ImageDown size={28} />
            <span>{t("Drop to open")}</span>
          </div>
        </div>
      )}
      <DialogHost />
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
      {offered && (
        <UpdateDialog
          update={offered}
          onQuiet={() => {
            app.prefs.checkUpdates = false;
            bump();
          }}
          onClose={dismissUpdate}
        />
      )}
      <TooltipLayer />
      <Toasts />
    </div>
  );
}

