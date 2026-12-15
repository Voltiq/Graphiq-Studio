import { Download, Redo2, Search, Settings, Undo2 } from "lucide-react";
import { t } from "../lib/i18n";
import { activeDoc, useApp } from "../state/app";
import { openDialog } from "../state/dialogs";
import { redo, undo } from "../state/editor";
import { MenuBar } from "./MenuBar";
import { Button, IconButton } from "./ui/Button";

/** Menus, the command search, undo / redo and Export, under the title bar. */
export function TopBar({ onSearch }: { onSearch: () => void }) {
  useApp();
  const doc = activeDoc();
  return (
    <header className="topbar">
      <MenuBar />
      <button type="button" className="field cmd" onClick={onSearch} aria-label={t("Search tools and commands")}>
        <Search size={15} aria-hidden="true" />
        <span className="cmd-placeholder">{t("Search tools and commands")}</span>
        <span className="kbd">Ctrl K</span>
      </button>
      <div className="topbar-actions">
        <IconButton icon={Undo2} label={t("Undo")} shortcut="Ctrl+Z" disabled={!doc?.history.canUndo} onClick={undo} />
        <IconButton icon={Redo2} label={t("Redo")} shortcut="Ctrl+Y" disabled={!doc?.history.canRedo} onClick={redo} />
        <IconButton icon={Settings} label={t("Settings")} shortcut="Alt+X" onClick={() => openDialog({ kind: "settings" })} />
        <span className="vsep" aria-hidden="true" />
        <Button appearance="primary" iconBefore={Download} disabled={!doc} shortcut="Ctrl+Shift+S" onClick={() => doc && openDialog({ kind: "export", docId: doc.id })}>
          {t("Export")}
        </Button>
      </div>
    </header>
  );
}
