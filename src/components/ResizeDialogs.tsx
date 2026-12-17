import { ArrowDown, ArrowDownLeft, ArrowDownRight, ArrowLeft, ArrowRight, ArrowUp, ArrowUpLeft, ArrowUpRight, Circle, Link2, Link2Off } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Doc } from "../engine/document";
import type { Floating } from "../engine/floating";
import { RESAMPLE_NAMES, type Resample } from "../engine/resample";
import { t } from "../lib/i18n";
import { cx } from "../lib/utils";
import { closeDialog } from "../state/dialogs";
import { afterEdit, changed } from "../state/editor";
import { canvasSize, MAX_SIDE, resizeImage, rotatedSize, rotateImage, rotateZoomMatrix, startRotateZoom, type NewArea } from "../state/resize";
import { Modal } from "./Modal";
import { Button, IconButton } from "./ui/Button";
import { Checkbox, NumberField, Segmented, SliderField } from "./ui/Controls";
import { Select } from "./ui/Select";

const RESAMPLE_ORDER: Resample[] = ["auto", "bicubic", "lanczos", "bilinear", "nearest"];
const resampleOptions = () => RESAMPLE_ORDER.map((r) => ({ value: r, label: t(RESAMPLE_NAMES[r]) }));

/** The method last used, remembered for the next time. */
const RESAMPLE_KEY = "graphiq-studio.resample";
const savedResample = (): Resample => {
  const v = localStorage.getItem(RESAMPLE_KEY) as Resample | null;
  return v && RESAMPLE_ORDER.includes(v) ? v : "auto";
};

function ResampleField({ value, onChange }: { value: Resample; onChange: (v: Resample) => void }) {
  return (
    <div className="form-field">
      <span className="form-label">{t("Resampling")}</span>
      <Select<Resample>
        label={t("Resampling")}
        value={value}
        options={resampleOptions()}
        onChange={(v) => {
          onChange(v);
          localStorage.setItem(RESAMPLE_KEY, v);
        }}
      />
    </div>
  );
}

const mb = (w: number, h: number) => ((w * h * 4) / 1048576).toFixed(1);
const clampSide = (v: number) => Math.max(1, Math.min(MAX_SIDE, Math.round(v)));

function Footer({ onOk, ok = t("OK") }: { onOk: () => void; ok?: string }) {
  return (
    <>
      <Button appearance="subtle" onClick={closeDialog}>
        {t("Cancel")}
      </Button>
      <Button appearance="primary" onClick={onOk}>
        {ok}
      </Button>
    </>
  );
}

/** Width and height, kept in proportion while linked. */
function SizeFields({ w, h, ratio, linked, setLinked, onSize }: { w: number; h: number; ratio: number; linked: boolean; setLinked: (v: boolean) => void; onSize: (w: number, h: number) => void }) {
  return (
    <div className="size-row">
      <NumberField label={t("Width")} prefix="W" suffix="px" min={1} max={MAX_SIDE} value={w} onChange={(v) => onSize(clampSide(v), linked ? clampSide(v / ratio) : h)} />
      <IconButton icon={linked ? Link2 : Link2Off} label={t("Keep proportions")} selected={linked} onClick={() => setLinked(!linked)} />
      <NumberField label={t("Height")} prefix="H" suffix="px" min={1} max={MAX_SIDE} value={h} onChange={(v) => onSize(linked ? clampSide(v * ratio) : w, clampSide(v))} />
    </div>
  );
}

type By = "percent" | "pixels";

/** Image ▸ Image size (Ctrl+R). */
export function ImageSizeDialog({ doc }: { doc: Doc }) {
  const W = doc.width;
  const H = doc.height;
  const [by, setBy] = useState<By>("percent");
  const [pct, setPct] = useState(100);
  const [w, setW] = useState(W);
  const [h, setH] = useState(H);
  const [linked, setLinked] = useState(true);
  const [method, setMethod] = useState<Resample>(savedResample);
  const setPercent = (v: number) => {
    const p = Math.max(1, Math.min(1000, v));
    setPct(p);
    setW(clampSide((W * p) / 100));
    setH(clampSide((H * p) / 100));
  };
  const ok = () => {
    closeDialog();
    resizeImage(doc, w, h, method);
  };
  return (
    <Modal title={t("Image size")} size="small" className="resize-dialog" onClose={closeDialog} onSubmit={ok} footer={<Footer onOk={ok} />}>
      <ResampleField value={method} onChange={setMethod} />
      <div className="form-field">
        <span className="form-label">{t("Resize by")}</span>
        <Segmented<By>
          label={t("Resize by")}
          value={by}
          onChange={setBy}
          options={[
            { value: "percent", label: t("Percentage") },
            { value: "pixels", label: t("Size") },
          ]}
        />
      </div>
      {by === "percent" ? (
        <div className="form-field">
          <span className="form-label">{t("Percentage")}</span>
          <div className="size-row">
            <NumberField label={t("Percentage")} suffix="%" min={1} max={1000} value={pct} onChange={setPercent} />
          </div>
        </div>
      ) : (
        <div className="form-field">
          <span className="form-label">{t("New size")}</span>
          <SizeFields
            w={w}
            h={h}
            ratio={W / H}
            linked={linked}
            setLinked={setLinked}
            onSize={(nw, nh) => {
              setW(nw);
              setH(nh);
            }}
          />
        </div>
      )}
      <p className="form-help resize-summary">
        {t("{0} × {1} px now; {2} × {3} px after ({4} MB per layer).", W, H, w, h, mb(w, h))}
      </p>
    </Modal>
  );
}

const ANCHORS: { x: number; y: number; icon: typeof ArrowUp; label: string }[] = [
  { x: 0, y: 0, icon: ArrowUpLeft, label: "Top left" },
  { x: 0.5, y: 0, icon: ArrowUp, label: "Top" },
  { x: 1, y: 0, icon: ArrowUpRight, label: "Top right" },
  { x: 0, y: 0.5, icon: ArrowLeft, label: "Left" },
  { x: 0.5, y: 0.5, icon: Circle, label: "Centre" },
  { x: 1, y: 0.5, icon: ArrowRight, label: "Right" },
  { x: 0, y: 1, icon: ArrowDownLeft, label: "Bottom left" },
  { x: 0.5, y: 1, icon: ArrowDown, label: "Bottom" },
  { x: 1, y: 1, icon: ArrowDownRight, label: "Bottom right" },
];

/** Image ▸ Canvas size (Ctrl+Shift+R). */
export function CanvasSizeDialog({ doc }: { doc: Doc }) {
  const W = doc.width;
  const H = doc.height;
  const [w, setW] = useState(W);
  const [h, setH] = useState(H);
  const [linked, setLinked] = useState(false);
  const [anchor, setAnchor] = useState<[number, number]>([0.5, 0.5]);
  const [fill, setFill] = useState<NewArea>("secondary");
  const ok = () => {
    closeDialog();
    canvasSize(doc, w, h, anchor, fill);
  };
  return (
    <Modal title={t("Canvas size")} size="small" className="resize-dialog" onClose={closeDialog} onSubmit={ok} footer={<Footer onOk={ok} />}>
      <div className="form-field">
        <span className="form-label">{t("New size")}</span>
        <SizeFields
          w={w}
          h={h}
          ratio={W / H}
          linked={linked}
          setLinked={setLinked}
          onSize={(nw, nh) => {
            setW(nw);
            setH(nh);
          }}
        />
        <span className="form-help">{t("{0} × {1} px now", W, H)}</span>
      </div>
      <div className="form-field">
        <span className="form-label" id="anchor-label">
          {t("Anchor")}
        </span>
        <div className="anchor-grid" role="radiogroup" aria-labelledby="anchor-label">
          {ANCHORS.map((a) => {
            const on = a.x === anchor[0] && a.y === anchor[1];
            const Icon = a.icon;
            return (
              <button
                key={a.label}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={t(a.label)}
                className={cx("anchor-cell", on && "is-on")}
                onClick={() => setAnchor([a.x, a.y])}
              >
                <Icon size={a.icon === Circle ? 10 : 14} aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </div>
      <div className="form-field">
        <span className="form-label">{t("New area on the bottom layer")}</span>
        <Select<NewArea>
          label={t("New area on the bottom layer")}
          value={fill}
          options={[
            { value: "secondary", label: t("Secondary colour") },
            { value: "primary", label: t("Primary colour") },
            { value: "transparent", label: t("Transparent") },
          ]}
          onChange={setFill}
        />
      </div>
    </Modal>
  );
}

/** Image ▸ Rotate… : any angle. */
export function RotateImageDialog({ doc }: { doc: Doc }) {
  const [deg, setDeg] = useState(0);
  const [grow, setGrow] = useState(true);
  const [method, setMethod] = useState<Resample>(savedResample);
  const [w, h] = grow ? rotatedSize(doc.width, doc.height, deg) : [doc.width, doc.height];
  const ok = () => {
    closeDialog();
    if (deg !== 0) rotateImage(doc, deg, grow, method);
  };
  return (
    <Modal title={t("Rotate image")} size="small" className="resize-dialog" onClose={closeDialog} onSubmit={ok} footer={<Footer onOk={ok} />}>
      <SliderField label={t("Angle")} value={deg} min={-180} max={180} step={0.1} bipolar defaultValue={0} unit="°" onChange={setDeg} />
      <Checkbox checked={grow} onChange={setGrow}>
        {t("Grow the canvas to fit")}
      </Checkbox>
      <ResampleField value={method} onChange={setMethod} />
      <p className="form-help resize-summary">{t("Clockwise. The image will be {0} × {1} px; the corners left over are transparent.", w, h)}</p>
    </Modal>
  );
}

/** Layers ▸ Rotate / zoom (Ctrl+Shift+Z): the layer (or what's selected on it) turned, zoomed and panned, shown as it changes. */
export function RotateZoomDialog({ doc }: { doc: Doc }) {
  const [deg, setDeg] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [pan, setPan] = useState<[number, number]>([0, 0]);
  const [method, setMethod] = useState<Resample>(() => {
    const v = savedResample();
    return v === "auto" ? "bicubic" : v;
  });
  const float = useRef<Floating | null>(null);
  const done = useRef(false);
  useEffect(() => {
    float.current = startRotateZoom(doc);
    if (!float.current) closeDialog();
    // Closed any way but OK: as it was.
    return () => {
      if (done.current || !float.current) return;
      float.current.cancel();
      changed();
    };
  }, [doc]);
  useEffect(() => {
    const f = float.current;
    if (!f) return;
    const b = f.box;
    f.setTransform(rotateZoomMatrix([b.x + b.w / 2, b.y + b.h / 2], deg, zoom / 100, pan));
    doc.touch();
  }, [deg, zoom, pan, doc]);
  const ok = () => {
    const f = float.current;
    done.current = true;
    if (f) {
      f.resample = method === "auto" ? "bicubic" : method;
      f.put(t("Rotate / zoom layer"), "rotate-cw");
      afterEdit();
    }
    closeDialog();
    changed();
  };
  return (
    <Modal title={t("Rotate / zoom layer")} size="small" preview className="resize-dialog" onClose={closeDialog} onSubmit={ok} footer={<Footer onOk={ok} />}>
      <SliderField label={t("Angle")} value={deg} min={-180} max={180} step={0.1} bipolar defaultValue={0} unit="°" onChange={setDeg} />
      <SliderField label={t("Zoom")} value={zoom} min={5} max={800} step={1} defaultValue={100} gamma={2} unit="%" onChange={setZoom} />
      <div className="form-field">
        <span className="form-label">{t("Pan")}</span>
        <div className="size-row">
          <NumberField label={t("Pan across")} prefix="X" suffix="px" value={pan[0]} onChange={(v) => setPan([Math.round(v), pan[1]])} />
          <NumberField label={t("Pan down")} prefix="Y" suffix="px" value={pan[1]} onChange={(v) => setPan([pan[0], Math.round(v)])} />
        </div>
      </div>
      <ResampleField value={method} onChange={setMethod} />
    </Modal>
  );
}
