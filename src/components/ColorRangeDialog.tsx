import { useEffect, useRef, useState } from "react";
import { colorRange } from "../engine/colorrange";
import { putSelection, selectionStep, type Doc } from "../engine/document";
import { flushImage, readPixel } from "../engine/renderer";
import { combine, type SelectMode, type Selection } from "../engine/selection";
import { t } from "../lib/i18n";
import { app, rgbToHex } from "../state/app";
import { closeDialog } from "../state/dialogs";
import { afterEdit, changed } from "../state/editor";
import { imageAt } from "../state/viewport";
import { Modal } from "./Modal";
import { Button } from "./ui/Button";
import { Segmented, SliderField } from "./ui/Controls";

const saved = { fuzziness: 0.25, sampleImage: true };

/**
 * Selects every pixel close to a colour, softly, previewed on the canvas.
 * The colour starts as the primary colour; a click on the canvas picks another.
 */
export function ColorRangeDialog({ doc }: { doc: Doc }) {
  const original = useRef<Selection | null>(doc.selection);
  const [color, setColor] = useState(() => ({ r: app.primary.r, g: app.primary.g, b: app.primary.b }));
  const [fuzziness, setFuzziness] = useState(saved.fuzziness);
  const [sampleImage, setSampleImage] = useState(saved.sampleImage);
  const [mode, setMode] = useState<SelectMode>(doc.selection ? app.select.mode : "replace");
  const result = useRef<Selection | null>(null);
  const made = useRef("");
  const settings = `${color.r},${color.g},${color.b},${fuzziness},${sampleImage},${mode}`;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => {
    const sel = original.current;
    sel?.retain();
    return () => sel?.release();
  }, []);

  const show = () => {
    const layer = doc.active;
    let source: (idx: number) => WebGLTexture | null;
    if (sampleImage || !layer) {
      flushImage(doc);
      source = (idx) => doc.comp[idx];
    } else source = (idx) => layer.tiles[idx]?.tex() ?? null;
    const range = colorRange(doc, source, [color.r / 255, color.g / 255, color.b / 255], fuzziness);
    const next = range ? combine(doc, original.current, range.tiles, range.bounds, mode) : mode === "replace" || mode === "intersect" ? null : original.current;
    if (result.current && result.current !== original.current) result.current.release();
    result.current = next && next !== original.current ? next.retain() : next;
    made.current = settingsRef.current;
    putSelection(doc, next);
    changed();
  };

  useEffect(() => {
    const timer = window.setTimeout(show, 30);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);

  const finish = (apply: boolean) => {
    if (apply && made.current !== settingsRef.current) show();
    const sel = original.current;
    const next = result.current;
    putSelection(doc, sel);
    if (apply) {
      saved.fuzziness = fuzziness;
      saved.sampleImage = sampleImage;
      selectionStep(doc, next, t("Colour range"), "pipette");
      afterEdit();
    }
    if (next && next !== sel) next.release();
    result.current = null;
    changed();
    closeDialog();
  };

  const pick = (e: React.PointerEvent) => {
    const at = imageAt(doc, e.clientX, e.clientY);
    if (!at) return;
    const px = readPixel(doc, at[0], at[1], sampleImage ? null : (doc.active ?? null));
    if (px) setColor({ r: px[0], g: px[1], b: px[2] });
  };

  return (
    <Modal
      title={t("Colour range")}
      size="small"
      preview
      onOutsidePointer={pick}
      onClose={() => finish(false)}
      onSubmit={() => finish(true)}
      footer={
        <>
          <Button appearance="subtle" onClick={() => finish(false)}>
            {t("Cancel")}
          </Button>
          <Button appearance="primary" onClick={() => finish(true)}>
            {t("OK")}
          </Button>
        </>
      }
    >
      <div className="form-field">
        <span className="form-label">{t("Colour")}</span>
        <div className="range-color">
          <span className="range-swatch" style={{ background: `rgb(${color.r},${color.g},${color.b})` }} />
          <span className="mono">{rgbToHex({ ...color, a: 1 })}</span>
          <span className="opt-hint">{t("Click the picture to pick another.")}</span>
        </div>
      </div>
      <SliderField
        label={t("Fuzziness")}
        value={fuzziness}
        min={0}
        max={1}
        step={0.01}
        unit="%"
        defaultValue={0.25}
        display={(v) => Math.round(v * 100)}
        parse={(v) => v / 100}
        onChange={setFuzziness}
      />
      <div className="form-field">
        <span className="form-label">{t("Look at")}</span>
        <Segmented<"image" | "layer">
          label={t("Look at")}
          value={sampleImage ? "image" : "layer"}
          onChange={(v) => setSampleImage(v === "image")}
          options={[
            { value: "image", label: t("Image") },
            { value: "layer", label: t("Layer") },
          ]}
        />
      </div>
      {original.current && (
        <div className="form-field">
          <span className="form-label">{t("Selection")}</span>
          <Segmented<SelectMode>
            label={t("Selection mode")}
            value={mode}
            onChange={setMode}
            options={[
              { value: "replace", label: t("Replace") },
              { value: "add", label: t("Add") },
              { value: "subtract", label: t("Subtract") },
              { value: "intersect", label: t("Intersect") },
            ]}
          />
        </div>
      )}
    </Modal>
  );
}
