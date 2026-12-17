import { useMemo, useRef, useState } from "react";
import { Link2, Link2Off } from "lucide-react";
import { LABEL_COLORS, setLayerProps, type Doc, type Layer, type LayerLock, type LayerProps } from "../engine/document";
import { blendOptions, blendProps, blendValue, LABEL_NAMES, type BlendChoice } from "./layerChoices";
import { FORMAT_INFO, type ExportFormat } from "../engine/io";
import { pickSavePath } from "../lib/api";
import { t } from "../lib/i18n";
import { app, useApp } from "../state/app";
import { buildCommands, keyLabel, TOOLS } from "../state/commands";
import { closeDialog, type Question } from "../state/dialogs";
import { changed, exportTo, newDocument } from "../state/editor";
import { Modal } from "./Modal";
import { Thumb } from "./Thumb";
import { Button, IconButton } from "./ui/Button";
import { Checkbox, NumberField, Segmented, SliderField } from "./ui/Controls";
import { Shortcut } from "./ui/Feedback";
import { Select } from "./ui/Select";

/** A question with buttons, in the app's own dialog. */
export function QuestionDialog({ q }: { q: Question }) {
  const first = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      title={q.title}
      role="alertdialog"
      dismissible={false}
      initialFocus={first}
      onClose={() => q.resolve("cancel")}
      footer={
        <>
          {[...q.buttons].reverse().map((b) => (
            <Button key={b.id} ref={b.id === q.buttons[0].id ? first : undefined} appearance={b.appearance ?? "default"} onClick={() => q.resolve(b.id)}>
              {b.label}
            </Button>
          ))}
        </>
      }
    >
      <p className="dialog-text">{q.body}</p>
    </Modal>
  );
}

const PRESETS: { label: string; w: number; h: number }[] = [
  { label: "1920 × 1080 (Full HD)", w: 1920, h: 1080 },
  { label: "3840 × 2160 (4K)", w: 3840, h: 2160 },
  { label: "1080 × 1080 (square post)", w: 1080, h: 1080 },
  { label: "1080 × 1920 (story)", w: 1080, h: 1920 },
  { label: "2480 × 3508 (A4, 300 dpi)", w: 2480, h: 3508 },
  { label: "3000 × 2000 (3 : 2 photo)", w: 3000, h: 2000 },
  { label: "800 × 600", w: 800, h: 600 },
];

type Bg = "white" | "black" | "transparent" | "primary" | "secondary";

export function NewImageDialog() {
  useApp();
  const [w, setW] = useState(1920);
  const [h, setH] = useState(1080);
  const [linked, setLinked] = useState(false);
  const [bg, setBg] = useState<Bg>("white");
  const [name, setName] = useState("");
  const ratio = w / h;
  const create = () => {
    const c = bg === "primary" ? app.primary : bg === "secondary" ? app.secondary : null;
    const fill: [number, number, number, number] | null =
      bg === "white" ? [255, 255, 255, 255] : bg === "black" ? [0, 0, 0, 255] : c ? [c.r, c.g, c.b, Math.round(c.a * 255)] : null;
    closeDialog();
    newDocument(w, h, fill, name.trim() || undefined);
  };
  const mb = ((w * h * 4) / 1048576).toFixed(1);
  return (
    <Modal
      title={t("New image")}
      size="small"
      className="new-image-dialog"
      onClose={closeDialog}
      onSubmit={create}
      footer={
        <>
          <Button appearance="subtle" onClick={closeDialog}>
            {t("Cancel")}
          </Button>
          <Button appearance="primary" onClick={create}>
            {t("Create")}
          </Button>
        </>
      }
    >
      <label className="form-field">
        <span className="form-label">{t("Name")}</span>
        <span className="field">
          <input value={name} placeholder={t("Untitled")} onChange={(e) => setName(e.target.value)} />
        </span>
      </label>
      <div className="form-field">
        <span className="form-label">{t("Size")}</span>
        <Select
          label={t("Size")}
          value={PRESETS.find((p) => p.w === w && p.h === h)?.label ?? "custom"}
          options={[...PRESETS.map((p) => ({ value: p.label, label: p.label })), { value: "custom", label: t("Custom") }]}
          onChange={(v) => {
            const p = PRESETS.find((x) => x.label === v);
            if (p) {
              setW(p.w);
              setH(p.h);
            }
          }}
        />
        <div className="size-row">
          <NumberField label={t("Width")} prefix="W" suffix="px" min={1} max={30000} value={w} onChange={(v) => (setW(v), linked && setH(Math.max(1, Math.round(v / ratio))))} />
          <IconButton icon={linked ? Link2 : Link2Off} label={t("Keep proportions")} selected={linked} onClick={() => setLinked(!linked)} />
          <NumberField label={t("Height")} prefix="H" suffix="px" min={1} max={30000} value={h} onChange={(v) => (setH(v), linked && setW(Math.max(1, Math.round(v * ratio))))} />
        </div>
        <span className="form-help">{t("{0} MB per layer in memory", mb)}</span>
      </div>
      <div className="form-field">
        <span className="form-label">{t("Background")}</span>
        <Segmented<Bg>
          label={t("Background")}
          value={bg}
          onChange={setBg}
          options={[
            { value: "white", label: t("White") },
            { value: "black", label: t("Black") },
            { value: "transparent", label: t("Transparent") },
            { value: "primary", label: t("Primary") },
            { value: "secondary", label: t("Secondary") },
          ]}
        />
      </div>
    </Modal>
  );
}

export function ExportDialog({ doc }: { doc: Doc }) {
  const [format, setFormat] = useState<ExportFormat>("png");
  const [quality, setQuality] = useState(90);
  const [busy, setBusy] = useState(false);
  const info = FORMAT_INFO[format];
  const run = async () => {
    const path = await pickSavePath(t("Export image"), `${doc.name}.${info.ext}`, [{ name: info.name, extensions: format === "jpeg" ? ["jpg", "jpeg"] : [info.ext] }]);
    if (!path) return;
    setBusy(true);
    const ok = await exportTo(doc, path, format, quality / 100);
    setBusy(false);
    if (ok) closeDialog();
  };
  return (
    <Modal
      title={t("Export image")}
      size="small"
      onClose={closeDialog}
      onSubmit={() => void run()}
      footer={
        <>
          <Button appearance="subtle" onClick={closeDialog}>
            {t("Cancel")}
          </Button>
          <Button appearance="primary" loading={busy} onClick={run}>
            {t("Export…")}
          </Button>
        </>
      }
    >
      <div className="export-preview">
        <Thumb doc={doc} layer={null} rev={doc.rev} width={340} height={150} className="export-thumb" />
      </div>
      <div className="form-field">
        <span className="form-label">{t("Format")}</span>
        <Segmented<ExportFormat>
          label={t("Format")}
          value={format}
          onChange={setFormat}
          options={(["png", "jpeg", "webp"] as ExportFormat[]).map((f) => ({ value: f, label: FORMAT_INFO[f].name }))}
        />
      </div>
      {info.lossy && <SliderField label={t("Quality")} value={quality} min={10} max={100} unit="%" defaultValue={90} onChange={setQuality} />}
      <p className="form-help">
        {doc.width} × {doc.height} px · {info.alpha ? t("keeps transparency") : t("transparent areas become white")}
      </p>
    </Modal>
  );
}

export function LayerPropertiesDialog({ doc, layer }: { doc: Doc; layer: Layer }) {
  useApp();
  const pick = (l: Layer): LayerProps => ({ name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, passThrough: l.passThrough, label: l.label, lock: l.lock });
  const original = useMemo(() => pick(layer), [layer]);
  const [name, setName] = useState(layer.name);
  // Changes show live; Cancel puts the layer back, OK makes them one undo step.
  const preview = (p: LayerProps) => {
    Object.assign(layer, p);
    doc.markLayerDirty(layer);
    changed();
  };
  const cancel = () => {
    preview(original);
    closeDialog();
  };
  const ok = () => {
    const now = { ...pick(layer), name: name.trim() || original.name };
    Object.assign(layer, original);
    setLayerProps(doc, layer, now, t("Layer properties"));
    changed();
    closeDialog();
  };
  const lock = layer.lock ?? {};
  const setLock = (k: keyof LayerLock, v: boolean) => {
    const next = { ...lock, [k]: v };
    preview({ lock: next.pixels || next.position || next.all ? next : undefined });
  };
  return (
    <Modal
      title={layer.children ? t("Group properties") : t("Layer properties")}
      size="small"
      onClose={cancel}
      onSubmit={ok}
      footer={
        <>
          <Button appearance="subtle" onClick={cancel}>
            {t("Cancel")}
          </Button>
          <Button appearance="primary" onClick={ok}>
            {t("OK")}
          </Button>
        </>
      }
    >
      <label className="form-field">
        <span className="form-label">{t("Name")}</span>
        <span className="field">
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </span>
      </label>
      <Checkbox checked={layer.visible} onChange={(v) => preview({ visible: v })}>
        {t("Visible")}
      </Checkbox>
      <div className="form-field">
        <span className="form-label">{t("Blend mode")}</span>
        <Select<BlendChoice> label={t("Blend mode")} value={blendValue(layer)} options={blendOptions(layer)} onChange={(m) => preview(blendProps(layer, m))} />
      </div>
      <SliderField
        label={t("Opacity")}
        value={layer.opacity}
        min={0}
        max={1}
        step={0.01}
        unit="%"
        defaultValue={1}
        display={(v) => Math.round(v * 100)}
        parse={(v) => v / 100}
        onChange={(v) => preview({ opacity: v })}
      />
      <div className="form-field">
        <span className="form-label">{t("Colour label")}</span>
        <div className="label-swatches" role="radiogroup" aria-label={t("Colour label")}>
          <button type="button" role="radio" aria-checked={!layer.label} className="label-swatch is-none" aria-label={t("None")} data-tooltip={t("None")} onClick={() => preview({ label: undefined })} />
          {LABEL_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={layer.label === c}
              className={`label-swatch label-${c}`}
              aria-label={t(LABEL_NAMES[c])}
              data-tooltip={t(LABEL_NAMES[c])}
              onClick={() => preview({ label: c })}
            />
          ))}
        </div>
      </div>
      <div className="form-field">
        <span className="form-label">{t("Lock")}</span>
        {!layer.children && (
          <Checkbox checked={!!lock.pixels} onChange={(v) => setLock("pixels", v)}>
            {t("Pixels")}
          </Checkbox>
        )}
        <Checkbox checked={!!lock.position} onChange={(v) => setLock("position", v)}>
          {t("Position")}
        </Checkbox>
        <Checkbox checked={!!lock.all} onChange={(v) => setLock("all", v)}>
          {t("All")}
        </Checkbox>
      </div>
    </Modal>
  );
}

export function ShortcutsDialog() {
  const commands = useMemo(() => buildCommands().filter((c) => c.keys?.length && !/^view\.tab\d/.test(c.id)), []);
  return (
    <Modal title={t("Keyboard shortcuts")} size="large" onClose={closeDialog}>
      <p className="dialog-text">{t("Graphiq Studio uses Paint.NET's shortcuts. Hold Space to pan with any tool; Ctrl + wheel zooms.")}</p>
      <div className="shortcut-grid">
        <section>
          <h3 className="settings-heading">{t("Tools")}</h3>
          {TOOLS.map((tool) => (
            <div key={tool.id} className="shortcut-row">
              <span>{t(tool.label)}</span>
              <Shortcut keys={tool.key} />
            </div>
          ))}
        </section>
        <section>
          <h3 className="settings-heading">{t("Commands")}</h3>
          {commands.map((c) => (
            <div key={c.id} className="shortcut-row">
              <span>{c.label.replace(/…$/, "")}</span>
              <Shortcut keys={keyLabel(c.keys![0])} />
            </div>
          ))}
        </section>
      </div>
    </Modal>
  );
}
