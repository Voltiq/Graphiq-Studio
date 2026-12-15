import { useMemo, useRef, useState } from "react";
import { CloudDownload, Sparkles, TriangleAlert } from "lucide-react";
import { marked } from "marked";
import { errorText } from "../lib/api";
import { t } from "../lib/i18n";
import { installUpdate, notesText, skipVersion, type Update } from "../lib/updates";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";
import { ProgressBar } from "./ui/Feedback";

/** The release notes as HTML. They come from this project's own signed release, written in CHANGELOG.md. */
export function releaseNotes(body: string | undefined): string {
  const text = notesText(body);
  return text ? (marked.parse(text, { gfm: true, async: false }) as string) : "";
}

/** Asked when a newer version is out, the way Inq, Logiq and Atomiq Studio ask. */
export function UpdateDialog({
  update,
  onQuiet,
  onClose,
}: {
  update: Update;
  /** The user ticked that the question shouldn't come any more. */
  onQuiet: () => void;
  onClose: () => void;
}) {
  const [quiet, setQuiet] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const notes = useMemo(() => releaseNotes(update.body), [update.body]);
  const installRef = useRef<HTMLButtonElement>(null);

  const leave = (skip: boolean) => {
    if (installing) return;
    if (skip) skipVersion(update.version);
    if (quiet) onQuiet();
    onClose();
  };

  const install = async () => {
    if (quiet) onQuiet();
    setInstalling(true);
    setProgress(null);
    setError(null);
    try {
      await installUpdate(update, setProgress);
    } catch (e) {
      setInstalling(false);
      setError(errorText(e));
    }
  };

  return (
    <Modal
      title={
        <span className="update-title">
          <Sparkles size={18} aria-hidden="true" />
          {t("Graphiq Studio {0} is available", update.version)}
        </span>
      }
      size="medium"
      className="update-dialog"
      dismissible={false}
      initialFocus={installRef}
      onClose={() => leave(false)}
      footer={
        <>
          <Button appearance="subtle" className="footer-start" disabled={installing} onClick={() => leave(true)}>
            {t("Skip this version")}
          </Button>
          <Button disabled={installing} onClick={() => leave(false)}>
            {t("Later")}
          </Button>
          <Button ref={installRef} appearance="primary" iconBefore={CloudDownload} loading={installing} onClick={() => void install()}>
            {t("Update now")}
          </Button>
        </>
      }
    >
      <p className="dialog-text">
        {t("You have version {0}. The update downloads, installs on its own, and Graphiq Studio starts again where you left it.", update.currentVersion)}
      </p>
      {notes && (
        <div className="update-notes" tabIndex={0} aria-label={t("What's new")} dangerouslySetInnerHTML={{ __html: notes }} />
      )}
      {installing ? (
        <div className="update-progress">
          <ProgressBar value={progress ?? 0} indeterminate={progress == null} label={t("Downloading the update")} />
          <span>{progress == null ? t("Downloading…") : t("Downloading… {0}%", Math.round(progress * 100))}</span>
        </div>
      ) : (
        <label className="check-row">
          <input type="checkbox" checked={quiet} onChange={(e) => setQuiet(e.target.checked)} />
          {t("Don't ask again; tell me in a notice instead")}
        </label>
      )}
      {error && (
        <p className="update-warning" role="alert">
          <TriangleAlert size={15} aria-hidden="true" />
          {t("Couldn't install the update: {0}", error)}
        </p>
      )}
    </Modal>
  );
}
