import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Download, ExternalLink, RefreshCw } from "lucide-react";
import { errorText, IN_TAURI } from "../lib/api";
import { t } from "../lib/i18n";
import { findUpdate, installUpdate, type Update } from "../lib/updates";
import { app, bump, useApp } from "../state/app";
import { Row, Section } from "./SettingsDialog";
import { Button } from "./ui/Button";
import { Switch } from "./ui/Controls";

export const REPO = "https://github.com/Voltiq/Graphiq-Studio";

/** Settings › Updates and About. */
export function UpdatesSection() {
  const a = useApp();
  const [version, setVersion] = useState("");
  const [update, setUpdate] = useState<Update | null>(null);
  const [state, setState] = useState<"idle" | "checking" | "none" | "found" | "installing" | "failed">("idle");
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (IN_TAURI) getVersion().then(setVersion).catch(() => setVersion(""));
  }, []);

  async function check() {
    setState("checking");
    setNote(null);
    try {
      const found = await findUpdate();
      setUpdate(found);
      setState(found ? "found" : "none");
    } catch (e) {
      setState("failed");
      setNote(errorText(e));
    }
  }

  async function install() {
    if (!update) return;
    setState("installing");
    try {
      await installUpdate(update, (f) => setNote(f == null ? t("Downloading…") : t("Downloading… {0}%", Math.round(f * 100))));
    } catch (e) {
      setState("failed");
      setNote(errorText(e));
    }
  }

  return (
    <>
      <Section title={t("Updates")}>
        <Row
          label={
            state === "found" && update
              ? t("Graphiq Studio {0} is available", update.version)
              : state === "none"
                ? t("Graphiq Studio is up to date")
                : state === "installing"
                  ? t("Installing the update…")
                  : state === "failed"
                    ? t("Couldn't check for updates")
                    : t("Check for a new version")
          }
          hint={state === "found" ? t("It installs on its own, then Graphiq Studio starts again.") : (note ?? t("New versions come from the project's releases on GitHub, signed so only real ones install."))}
        >
          {state === "found" ? (
            <Button appearance="primary" iconBefore={Download} onClick={install}>
              {t("Install and restart")}
            </Button>
          ) : (
            <Button iconBefore={RefreshCw} loading={state === "checking" || state === "installing"} disabled={!IN_TAURI} onClick={check}>
              {t("Check now")}
            </Button>
          )}
        </Row>
        <Row label={t("Look for updates when Graphiq Studio starts")} hint={t("The only time Graphiq Studio goes online. Nothing about you or your images is sent.")}>
          <Switch
            checked={a.prefs.checkUpdates}
            label={t("Look for updates when Graphiq Studio starts")}
            onChange={(v) => {
              app.prefs.checkUpdates = v;
              bump();
            }}
          />
        </Row>
      </Section>
      <Section title={t("About")}>
        <Row label={t("Graphiq Studio {0}", version)} hint={t("Open source under the MIT license. Nothing leaves your PC except the update check.")}>
          <Button iconBefore={ExternalLink} onClick={() => void openUrl(REPO).catch(() => window.open(REPO))}>
            {t("Project on GitHub")}
          </Button>
        </Row>
      </Section>
    </>
  );
}
