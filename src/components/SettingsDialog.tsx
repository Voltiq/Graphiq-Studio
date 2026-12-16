import { useState, type ReactNode } from "react";
import { applyPenInput, curve, wintab, type PenInput } from "../state/pen";
import { Monitor, Moon, Sun } from "lucide-react";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { app, bump, useApp, type ThemeChoice } from "../state/app";
import { closeDialog } from "../state/dialogs";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";
import { Segmented, Slider } from "./ui/Controls";
import { UpdatesSection } from "./UpdatesSection";

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="settings-section">
      <h3 className="settings-heading">{title}</h3>
      {children}
    </section>
  );
}

export function Row({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-text">
        <div className="settings-label">{label}</div>
        {hint && <div className="settings-hint">{hint}</div>}
      </div>
      <div className="settings-control">{children}</div>
    </div>
  );
}

export const ACCENTS = ["#6457f0", "#2563eb", "#0e7c64", "#c2336a", "#d9733f", "#7c5cf0"];

/** Applies the accent colour to the whole interface. */
export function applyAccent(hex: string) {
  document.documentElement.style.setProperty("--accent", hex);
}

/** The pressure curve, drawn small: pressure across, what it counts for up. */
function PressureCurve({ soft }: { soft: number }) {
  const pts: string[] = [];
  for (let i = 0; i <= 24; i++) {
    const x = i / 24;
    pts.push(`${(x * 30 + 1).toFixed(2)},${(31 - curve(x, soft) * 30).toFixed(2)}`);
  }
  return (
    <svg className="pressure-curve" viewBox="0 0 32 32" aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="3" />
      <polyline points={pts.join(" ")} />
    </svg>
  );
}

export function SettingsDialog({ section = "general" }: { section?: "general" | "updates" }) {
  const a = useApp();
  const [tab, setTab] = useState(section);
  const set = (patch: Partial<typeof app.prefs>) => {
    Object.assign(app.prefs, patch);
    bump();
  };
  return (
    <Modal title={t("Settings")} size="medium" onClose={closeDialog} footer={<Button appearance="primary" onClick={closeDialog}>{t("Done")}</Button>}>
      <Segmented
        label={t("Settings")}
        value={tab}
        onChange={setTab}
        options={[
          { value: "general", label: t("General") },
          { value: "updates", label: t("Updates and about") },
        ]}
      />
      {tab === "general" ? (
        <>
          <Section title={t("Appearance")}>
            <Row label={t("Theme")} hint={t("Graphite is dark, Porcelain is light.")}>
              <Segmented<ThemeChoice>
                label={t("Theme")}
                value={a.prefs.theme}
                onChange={(theme) => set({ theme })}
                options={[
                  { value: "dark", label: <><Moon size={14} aria-hidden="true" />{t("Graphite")}</> },
                  { value: "light", label: <><Sun size={14} aria-hidden="true" />{t("Porcelain")}</> },
                  { value: "system", label: <><Monitor size={14} aria-hidden="true" />{t("Windows")}</> },
                ]}
              />
            </Row>
            <Row label={t("Accent colour")} hint={t("Used for the selected tool, sliders and buttons.")}>
              <div className="accent-row" role="radiogroup" aria-label={t("Accent colour")}>
                {ACCENTS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    role="radio"
                    aria-checked={a.prefs.accent === c}
                    aria-label={c}
                    className={cx("accent-dot", a.prefs.accent === c && "is-on")}
                    style={{ background: c }}
                    onClick={() => set({ accent: c })}
                  />
                ))}
              </div>
            </Row>
          </Section>
          <Section title={t("Pen")}>
            <Row
              label={t("Pen input")}
              hint={
                a.prefs.penInput === "wintab"
                  ? wintab.starting
                    ? t("Starting Wintab…")
                    : wintab.on
                      ? t("Wintab is on{0}.", wintab.detail ? `: ${wintab.detail}` : "")
                      : t("Wintab isn't running: {0}", wintab.detail || t("no tablet answered."))
                  : t("Windows Ink suits most pens. Choose Wintab if your tablet's pressure doesn't work.")
              }
            >
              <Segmented<PenInput>
                label={t("Pen input")}
                value={a.prefs.penInput}
                onChange={(penInput) => {
                  set({ penInput });
                  void applyPenInput();
                }}
                options={[
                  { value: "ink", label: t("Windows Ink") },
                  { value: "wintab", label: t("Wintab") },
                ]}
              />
            </Row>
            <Row label={t("Pressure")} hint={t("Soft makes light touches count for more; firm, for less.")}>
              <div className="pressure-row">
                <span>{t("Firm")}</span>
                <Slider
                  className="pressure-slider"
                  label={t("Pressure curve")}
                  value={Math.round(a.prefs.pressureCurve * 100)}
                  min={-100}
                  max={100}
                  bipolar
                  defaultValue={0}
                  format={(v) => (v === 0 ? t("Straight") : v > 0 ? t("Softer {0}%", v) : t("Firmer {0}%", -v))}
                  onChange={(v) => set({ pressureCurve: v / 100 })}
                />
                <span>{t("Soft")}</span>
                <PressureCurve soft={a.prefs.pressureCurve} />
              </div>
            </Row>
          </Section>
          <Section title={t("Performance")}>
            <Row
              label={t("Graphics memory for undo")}
              hint={t("Older undo steps move from the graphics card to memory beyond this. About {0} MB now.", Math.round((a.prefs.gpuTileBudget * 512 * 512 * 4) / 1048576))}
            >
              <Segmented
                label={t("Graphics memory for undo")}
                value={String(a.prefs.gpuTileBudget)}
                onChange={(v) => set({ gpuTileBudget: Number(v) })}
                options={[
                  { value: "1500", label: "1.5 GB" },
                  { value: "3000", label: "3 GB" },
                  { value: "6000", label: "6 GB" },
                ]}
              />
            </Row>
          </Section>
        </>
      ) : (
        <UpdatesSection />
      )}
    </Modal>
  );
}
