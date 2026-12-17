import { Activity, Check, X, Maximize, Minus, Plus, Scan, Square, SquaresExclude, SquaresIntersect, SquaresSubtract, SquaresUnite } from "lucide-react";
import type { SelectMode } from "../engine/selection";
import { formatZoom } from "../engine/view";
import { icon } from "../lib/icons";
import { t } from "../lib/i18n";
import { activeDoc, app, bump, isSelectTool, paintSettings, retouchSettings, useApp, type BrushSettings } from "../state/app";
import { TOOLS } from "../state/commands";
import { actualSize, fit, onViewChange, zoomStep } from "../state/viewport";
import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { BrushSettingsPopover, TipThumb } from "./BrushSettings";
import { TextOptions } from "./TextOptions";
import { ShapeOptions } from "./ShapeOptions";
import { PenOptions } from "./PenOptions";
import { CropOptions, PerspectiveOptions } from "./CropOptions";
import { TransformOptions } from "./TransformOptions";
import { cx } from "../lib/utils";
import type { Doc } from "../engine/document";
import { settle } from "../state/editor";
import { openDialog } from "../state/dialogs";
import { GRADIENT_KINDS, type GradientKind } from "../engine/gradient";
import { gradientCss, kindIcon } from "./GradientEditor";
import { Button, IconButton } from "./ui/Button";
import { Checkbox, NumberField, Segmented, Slider } from "./ui/Controls";

const TONE_TOOLS = ["recolor", "dodge", "burn", "sponge", "smudge", "blur-brush", "sharpen-brush"] as const;

const MODES: { value: SelectMode; icon: typeof Square; label: string; keys: string }[] = [
  { value: "replace", icon: Square, label: "Replace", keys: "" },
  { value: "add", icon: SquaresUnite, label: "Add (union)", keys: "Ctrl" },
  { value: "subtract", icon: SquaresSubtract, label: "Subtract", keys: "Alt" },
  { value: "intersect", icon: SquaresIntersect, label: "Intersect", keys: "Alt + right click" },
  { value: "xor", icon: SquaresExclude, label: "Invert (xor)", keys: "Ctrl + right click" },
];

const KIND_LABELS: Record<GradientKind, string> = {
  linear: "Linear",
  radial: "Radial",
  angle: "Angle",
  reflected: "Reflected",
  diamond: "Diamond",
  conical: "Conical",
};

/** The brush's tip, opening its settings: shape, dynamics, texture. */
function TipButton({ s }: { s: BrushSettings }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={cx("tip-button", open && "is-open")}
        aria-label={t("Brush settings")}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-tooltip={t("Tip, dynamics and texture")}
        onClick={() => setOpen(!open)}
      >
        <TipThumb shape={s.shape} hardness={s.hardness} />
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {open && ref.current && <BrushSettingsPopover s={s} anchor={ref.current} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The zoom, kept up to date as the view changes (which doesn't re-render the bar). */
function ZoomValue({ doc }: { doc: Doc }) {
  const [, setTick] = useState(0);
  useEffect(() => onViewChange(() => setTick((n) => n + 1)), []);
  return <output className="opt-value opt-zoom">{doc.view ? formatZoom(doc.view.zoom) : ""}</output>;
}

function Opt({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="opt">
      <span className="opt-label">{label}</span>
      {children}
    </div>
  );
}

/** The current tool's settings, in a bar above the canvas. */
export function OptionBar() {
  const a = useApp();
  const tool = TOOLS.find((x) => x.id === a.tool)!;
  const Icon = icon(tool.icon)!;
  const s = paintSettings();
  const rs = retouchSettings();
  const doc = activeDoc();
  // The red-eye tool has only a size; spot healing a size and hardness.
  const simple = a.tool === "red-eye" || a.tool === "spot-heal";
  // The tone brushes change the pixels in place: a size, hardness and strength, then their own options.
  const tone = (TONE_TOOLS as readonly string[]).includes(a.tool);
  const set = (patch: Partial<NonNullable<typeof s>>) => {
    Object.assign(s!, patch);
    bump();
  };
  const pct = (v: number) => `${Math.round(v * 100)}%`;

  return (
    <div
      className="optbar"
      role="toolbar"
      aria-label={t("Tool options")}
      onWheel={(e) => {
        // A plain wheel scrolls the bar sideways when it doesn't fit (sliders take their own wheel).
        const el = e.currentTarget;
        if (el.scrollWidth > el.clientWidth && !e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) el.scrollLeft += e.deltaY;
      }}
    >
      <div className="toolchip">
        <span className="toolchip-icon">
          <Icon size={14} aria-hidden="true" />
        </span>
        {t(tool.label)}
      </div>
      {a.quickMask && (
        <Button spacing="compact" appearance="primary" shortcut="Q" tooltip={t("Paint to select, erase or right-click to deselect. Q leaves quick mask.")} onClick={() => ((app.quickMask = false), bump())}>
          {t("Quick mask")}
        </Button>
      )}
      <span className="vsep" aria-hidden="true" />

      {s && (
        <>
          {(a.tool === "brush" || a.tool === "eraser") && <TipButton s={s} />}
          <Opt label={t("Size")}>
            <Slider className="opt-slider" label={t("Brush size")} value={s.size} min={1} max={a.tool === "pencil" ? 64 : 1000} gamma={2.6} onChange={(v) => set({ size: v })} format={(v) => `${v} px`} />
            <NumberField label={t("Brush size")} value={s.size} min={1} max={2000} suffix="px" width="4.75rem" onChange={(v) => set({ size: v })} />
          </Opt>
          {a.tool === "spot-heal" && (
            <Opt label={t("Hardness")}>
              <Slider className="opt-slider" label={t("Hardness")} value={Math.round(s.hardness * 100)} min={0} max={100} defaultValue={70} format={(v) => `${v}%`} onChange={(v) => set({ hardness: v / 100 })} />
              <output className="opt-value">{pct(s.hardness)}</output>
            </Opt>
          )}
          {tone && (
            <>
              <Opt label={t("Hardness")}>
                <Slider className="opt-slider" label={t("Hardness")} value={Math.round(s.hardness * 100)} min={0} max={100} defaultValue={50} format={(v) => `${v}%`} onChange={(v) => set({ hardness: v / 100 })} />
                <output className="opt-value">{pct(s.hardness)}</output>
              </Opt>
              <Opt label={a.tool === "dodge" || a.tool === "burn" ? t("Exposure") : t("Strength")}>
                <Slider className="opt-slider" label={t("Strength")} value={Math.round(s.opacity * 100)} min={1} max={100} defaultValue={50} format={(v) => `${v}%`} onChange={(v) => set({ opacity: v / 100 })} />
                <output className="opt-value">{pct(s.opacity)}</output>
              </Opt>
            </>
          )}
          {a.tool !== "pencil" && !simple && !tone && (
            <>
              <Opt label={t("Hardness")}>
                <Slider className="opt-slider" label={t("Hardness")} value={Math.round(s.hardness * 100)} min={0} max={100} defaultValue={80} format={(v) => `${v}%`} onChange={(v) => set({ hardness: v / 100 })} />
                <output className="opt-value">{pct(s.hardness)}</output>
              </Opt>
              <Opt label={t("Opacity")}>
                <Slider className="opt-slider" label={t("Opacity")} value={Math.round(s.opacity * 100)} min={1} max={100} defaultValue={100} format={(v) => `${v}%`} onChange={(v) => set({ opacity: v / 100 })} />
                <output className="opt-value">{pct(s.opacity)}</output>
              </Opt>
              <Opt label={t("Flow")}>
                <Slider className="opt-slider" label={t("Flow")} value={Math.round(s.flow * 100)} min={1} max={100} defaultValue={100} format={(v) => `${v}%`} onChange={(v) => set({ flow: v / 100 })} />
                <output className="opt-value">{pct(s.flow)}</output>
              </Opt>
              <Opt label={t("Smoothing")}>
                <Slider className="opt-slider opt-slider-short" label={t("Smoothing")} value={Math.round(s.smoothing * 100)} min={0} max={100} defaultValue={20} format={(v) => `${v}%`} onChange={(v) => set({ smoothing: v / 100 })} />
              </Opt>
              <span className="vsep" aria-hidden="true" />
              <IconButton
                icon={Activity}
                label={t("Pen pressure changes the size")}
                selected={s.pressureSize}
                appearance={s.pressureSize ? "default" : "subtle"}
                onClick={() => set({ pressureSize: !s.pressureSize })}
              />
              <Button spacing="compact" appearance="subtle" selected={s.pressureFlow} tooltip={t("Pen pressure changes the flow")} onClick={() => set({ pressureFlow: !s.pressureFlow })}>
                {t("Flow")}
              </Button>
            </>
          )}
          {a.tool === "pencil" && <span className="opt-hint">{t("Hard pixels, no smoothing: for pixel art and masks.")}</span>}
          {rs && (
            <>
              <span className="vsep" aria-hidden="true" />
              {(a.tool === "clone" || a.tool === "heal") && (
                <Checkbox checked={rs.aligned} onChange={(v) => ((rs.aligned = v), bump())}>
                  {t("Aligned")}
                </Checkbox>
              )}
              {(a.tool === "dodge" || a.tool === "burn") && (
                <Opt label={t("Range")}>
                  <Segmented
                    size="compact"
                    label={t("Tonal range")}
                    value={rs.range}
                    onChange={(range) => ((rs.range = range), bump())}
                    options={[
                      { value: "shadows", label: t("Shadows") },
                      { value: "midtones", label: t("Midtones") },
                      { value: "highlights", label: t("Highlights") },
                    ]}
                  />
                </Opt>
              )}
              {a.tool === "sponge" && (
                <Opt label={t("Mode")}>
                  <Segmented
                    size="compact"
                    label={t("Sponge mode")}
                    value={rs.saturate ? "saturate" : "desaturate"}
                    onChange={(m) => ((rs.saturate = m === "saturate"), bump())}
                    options={[
                      { value: "desaturate", label: t("Desaturate") },
                      { value: "saturate", label: t("Saturate") },
                    ]}
                  />
                </Opt>
              )}
              {a.tool === "recolor" && (
                <>
                  <Opt label={t("Tolerance")}>
                    <Slider className="opt-slider" label={t("Tolerance")} value={Math.round(rs.tolerance * 100)} min={1} max={100} defaultValue={40} format={(v) => `${v}%`} onChange={(v) => ((rs.tolerance = v / 100), bump())} />
                    <output className="opt-value">{pct(rs.tolerance)}</output>
                  </Opt>
                  <Checkbox checked={rs.sampleOnce} onChange={(v) => ((rs.sampleOnce = v), bump())}>
                    {t("Sample first dab")}
                  </Checkbox>
                </>
              )}
              {(a.tool === "clone" || a.tool === "heal" || a.tool === "spot-heal") && (
                <Checkbox checked={rs.sampleAll} onChange={(v) => ((rs.sampleAll = v), bump())}>
                  {t("All layers")}
                </Checkbox>
              )}
              {a.tool === "red-eye" && (
                <Opt label={t("Darken")}>
                  <Slider className="opt-slider" label={t("Darken")} value={Math.round(rs.darken * 100)} min={0} max={100} defaultValue={50} format={(v) => `${v}%`} onChange={(v) => ((rs.darken = v / 100), bump())} />
                  <output className="opt-value">{pct(rs.darken)}</output>
                </Opt>
              )}
              <span className="opt-hint">
                {a.tool === "clone"
                  ? t("Ctrl+click where to copy from, then paint.")
                  : a.tool === "heal"
                    ? t("Ctrl+click where to copy from, then paint: the copy takes on the light and colour round it.")
                    : a.tool === "spot-heal"
                      ? t("Paint over a blemish: it's replaced from round it.")
                      : a.tool === "red-eye"
                        ? t("Click a red pupil. The brush size is the pupil's.")
                        : a.tool === "recolor"
                          ? rs.sampleOnce
                            ? t("The colour under the first dab becomes the primary colour, keeping its shading.")
                            : t("The secondary colour becomes the primary colour, keeping its shading.")
                          : a.tool === "dodge"
                            ? t("Lightens where you paint.")
                            : a.tool === "burn"
                              ? t("Darkens where you paint.")
                              : a.tool === "sponge"
                                ? t("Takes colour away, or adds it.")
                                : a.tool === "smudge"
                                  ? t("Drags colour along as you paint.")
                                  : a.tool === "blur-brush"
                                    ? t("Softens where you paint.")
                                    : t("Crisps up edges where you paint.")}
              </span>
            </>
          )}
        </>
      )}

      {isSelectTool(a.tool) && (
        <>
          <Opt label={t("Mode")}>
            <Segmented
              size="compact"
              label={t("Selection mode")}
              value={a.select.mode}
              onChange={(mode) => ((app.select.mode = mode), bump())}
              options={MODES.map((m) => ({
                value: m.value,
                label: <m.icon size={15} aria-hidden="true" />,
                tooltip: m.keys ? `${t(m.label)} · ${m.keys}` : t(m.label),
              }))}
            />
          </Opt>
          {a.tool === "magic-wand" ? (
            <>
              <Opt label={t("Tolerance")}>
                <Slider
                  className="opt-slider"
                  label={t("Tolerance")}
                  value={Math.round(a.wand.tolerance * 100)}
                  min={0}
                  max={100}
                  defaultValue={35}
                  format={(v) => `${v}%`}
                  onChange={(v) => ((app.wand.tolerance = v / 100), bump())}
                />
                <output className="opt-value">{pct(a.wand.tolerance)}</output>
              </Opt>
              <Checkbox checked={a.wand.global} onChange={(v) => ((app.wand.global = v), bump())}>
                {t("Global")}
              </Checkbox>
              <Checkbox checked={a.wand.sampleImage} onChange={(v) => ((app.wand.sampleImage = v), bump())}>
                {t("Sample image")}
              </Checkbox>
            </>
          ) : (
            <>
              {a.tool === "select-lasso" && (
                <Segmented
                  size="compact"
                  label={t("Lasso")}
                  value={a.select.lasso}
                  onChange={(v) => ((app.select.lasso = v), bump())}
                  options={[
                    { value: "freehand", label: t("Freehand") },
                    { value: "polygon", label: t("Polygon") },
                  ]}
                />
              )}
              {a.tool !== "select-rect" && (
                <Checkbox checked={a.select.antialias} onChange={(v) => ((app.select.antialias = v), bump())}>
                  {t("Smooth edges")}
                </Checkbox>
              )}
            </>
          )}
          <span className="opt-hint">
            {a.tool === "magic-wand"
              ? t("Shift+click selects matching colours everywhere.")
              : a.tool === "select-lasso" && a.select.lasso === "polygon"
                ? t("Click the corners; double-click or Enter closes, Esc cancels.")
                : t("Shift keeps a square or circle. Ctrl adds, Alt subtracts.")}
          </span>
        </>
      )}

      {(a.tool === "move-pixels" || a.tool === "move-selection") && (
        <>
          {doc && <TransformOptions doc={doc} />}
          {doc && <span className="vsep" aria-hidden="true" />}
          {doc?.floating && (
            <>
              <Button spacing="compact" appearance="primary" iconBefore={Check} shortcut="Enter" onClick={() => settle(doc)}>
                {t("Apply")}
              </Button>
              <Button spacing="compact" iconBefore={X} shortcut="Esc" onClick={() => settle(doc, true)}>
                {t("Cancel")}
              </Button>
              <span className="vsep" aria-hidden="true" />
            </>
          )}
          <span className="opt-hint">
            {a.transformMode === "warp"
              ? t("Drag the net's points, or the picture itself: the points nearby follow.")
              : a.tool === "move-pixels"
              ? doc?.floating
                ? t("Shift keeps the ratio or steps by 15°; Alt works from the centre.")
                : t("Drag to move, a handle to scale, outside the box to rotate. Shift keeps the ratio or steps by 15°, Ctrl+drag moves a copy.")
              : t("Moves the selection's outline, not the pixels. Drag a handle to scale, outside the box to rotate.")}
          </span>
        </>
      )}

      {a.tool === "patch" && (
        <>
          <Checkbox checked={a.clone.sampleAll} onChange={(v) => ((app.clone.sampleAll = v), bump())}>
            {t("All layers")}
          </Checkbox>
          <span className="opt-hint">{t("Draw round the area to fix, then drag it to where its replacement comes from.")}</span>
        </>
      )}

      {a.tool === "paint-bucket" && (
        <>
          <Opt label={t("Tolerance")}>
            <Slider
              className="opt-slider"
              label={t("Tolerance")}
              value={Math.round(a.bucket.tolerance * 100)}
              min={0}
              max={100}
              defaultValue={35}
              format={(v) => `${v}%`}
              onChange={(v) => ((app.bucket.tolerance = v / 100), bump())}
            />
            <output className="opt-value">{pct(a.bucket.tolerance)}</output>
          </Opt>
          <Opt label={t("Opacity")}>
            <Slider className="opt-slider opt-slider-short" label={t("Opacity")} value={Math.round(a.bucket.opacity * 100)} min={1} max={100} defaultValue={100} format={(v) => `${v}%`} onChange={(v) => ((app.bucket.opacity = v / 100), bump())} />
            <output className="opt-value">{pct(a.bucket.opacity)}</output>
          </Opt>
          <Checkbox checked={a.bucket.global} onChange={(v) => ((app.bucket.global = v), bump())}>
            {t("Global")}
          </Checkbox>
          <Checkbox checked={a.bucket.sampleImage} onChange={(v) => ((app.bucket.sampleImage = v), bump())}>
            {t("Sample image")}
          </Checkbox>
          <span className="opt-hint">{t("Right click fills with the secondary colour. Shift fills matching colours everywhere, Ctrl switches between the layer and the image.")}</span>
        </>
      )}

      {a.tool === "gradient" && (
        <>
          <Opt label={t("Kind")}>
            <Segmented
              size="compact"
              label={t("Gradient kind")}
              value={a.gradient.kind}
              onChange={(kind: GradientKind) => ((app.gradient = { ...app.gradient, kind }), bump())}
              options={GRADIENT_KINDS.map((k) => ({
                value: k,
                label: <img className="grad-kind" src={kindIcon(k)} alt="" />,
                tooltip: t(KIND_LABELS[k]),
              }))}
            />
          </Opt>
          <Opt label={t("Colours")}>
            <button
              type="button"
              className="grad-chip"
              style={{ ["--grad" as string]: gradientCss(a.gradient.stops) }}
              aria-label={t("Edit the gradient")}
              data-tooltip={t("Edit the gradient")}
              onClick={() => openDialog({ kind: "gradient" })}
            />
          </Opt>
          <Opt label={t("Opacity")}>
            <Slider className="opt-slider opt-slider-short" label={t("Opacity")} value={Math.round(a.gradient.opacity * 100)} min={1} max={100} defaultValue={100} format={(v) => `${v}%`} onChange={(v) => ((app.gradient = { ...app.gradient, opacity: v / 100 }), bump())} />
            <output className="opt-value">{pct(a.gradient.opacity)}</output>
          </Opt>
          <Checkbox checked={a.gradient.reverse} onChange={(v) => ((app.gradient = { ...app.gradient, reverse: v }), bump())}>
            {t("Reverse")}
          </Checkbox>
          <Checkbox checked={a.gradient.transparency} onChange={(v) => ((app.gradient = { ...app.gradient, transparency: v }), bump())}>
            {t("Transparency")}
          </Checkbox>
          <span className="opt-hint">
            {a.gradient.transparency
              ? t("Drag to fade the layer out along the line. Shift steps by 15°, Esc cancels.")
              : t("Drag to draw. Right drag reverses, Shift steps by 15°, Esc cancels.")}
          </span>
        </>
      )}

      {a.tool === "text" && <TextOptions />}
      {(a.tool === "shape" || a.tool === "line") && <ShapeOptions line={a.tool === "line"} />}
      {a.tool === "pen" && <PenOptions />}
      {a.tool === "crop" && <CropOptions />}
      {a.tool === "perspective-crop" && <PerspectiveOptions />}

      {a.tool === "picker" && (
        <span className="opt-hint">{t("Left click picks the primary colour, right click the secondary. Hold Ctrl to pick from the whole image instead of the layer.")}</span>
      )}

      {(a.tool === "zoom" || a.tool === "pan") && doc && (
        <>
          <IconButton icon={Minus} label={t("Zoom out")} shortcut="Ctrl+-" onClick={() => zoomStep(doc, -1)} />
          <ZoomValue doc={doc} />
          <IconButton icon={Plus} label={t("Zoom in")} shortcut="Ctrl++" onClick={() => zoomStep(doc, 1)} />
          <span className="vsep" aria-hidden="true" />
          <Button spacing="compact" iconBefore={Maximize} shortcut="Ctrl+B" onClick={() => fit(doc)}>
            {t("Zoom to window")}
          </Button>
          <Button spacing="compact" iconBefore={Scan} shortcut="Ctrl+0" onClick={() => actualSize(doc)}>
            {t("Actual size")}
          </Button>
          {a.tool === "zoom" && <span className="opt-hint">{t("Click to zoom in, right click or Alt+click to zoom out.")}</span>}
        </>
      )}

    </div>
  );
}
