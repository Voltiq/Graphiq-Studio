import { useEffect, useRef, useState } from "react";
import type { Params } from "../engine/adjust";
import { getGpu, T } from "../engine/context";
import type { Doc } from "../engine/document";
import { FilterPreview, previewTarget, type FilterDef, type FilterSession } from "../engine/filter";
import { filterDefaults } from "../engine/filters";
import { bindTarget } from "../engine/gl";
import { unpremultiply } from "../engine/renderer";
import { t } from "../lib/i18n";
import { closeDialog } from "../state/dialogs";
import { changed } from "../state/editor";
import { applyFilter, lastFilterParams, startSession } from "../state/filter";
import { imageAt } from "../state/viewport";
import { Modal } from "./Modal";
import { ParamFields } from "./ParamFields";
import { Button } from "./ui/Button";
import { Checkbox } from "./ui/Controls";

/**
 * A filter's dialog: its values, the result on the canvas as they change, and a pane showing it at full
 * size (drag in it to look elsewhere, click the canvas to look there, hold the pointer down in it to see
 * the original). OK makes it one history step on the active layer.
 */
export function FilterDialog({ doc, def }: { doc: Doc; def: FilterDef }) {
  const [values, setValues] = useState<Params>(() => ({ ...filterDefaults(def), ...lastFilterParams[def.id] }));
  const [preview, setPreview] = useState(true);
  const [group, setGroup] = useState(def.defaultGroup ?? def.groups?.[0]?.key ?? "");
  const [session, setSession] = useState<FilterSession | null>(null);
  const [version, setVersion] = useState(0);
  const [focus, setFocus] = useState<[number, number]>(() => {
    const b = doc.selection?.bounds;
    return b ? [b.x + b.w / 2, b.y + b.h / 2] : [doc.width / 2, doc.height / 2];
  });
  const live = useRef<FilterPreview | null>(null);
  const valuesRef = useRef(values);
  valuesRef.current = values;

  useEffect(() => {
    const layer = doc.active;
    if (!layer) return;
    const s = startSession(doc, layer, def, valuesRef.current);
    if (!s) {
      closeDialog();
      return;
    }
    const p = new FilterPreview(s);
    live.current = p;
    setSession(s);
    changed();
    return () => {
      p.dispose();
      s.dispose();
      live.current = null;
      changed();
    };
  }, [doc, def]);

  useEffect(() => {
    live.current?.set(values, preview);
    setVersion((v) => v + 1);
    changed();
  }, [values, preview]);

  const finish = (apply: boolean) => {
    if (apply && session) {
      // The preview stands down first, so the step is made from the layer's own tiles.
      live.current?.dispose();
      live.current = null;
      applyFilter(session, valuesRef.current);
    }
    closeDialog();
  };

  const set = (key: string, v: number) => setValues((old) => ({ ...old, [key]: v }));

  return (
    <Modal
      title={t(def.name)}
      size="small"
      preview
      onOutsidePointer={(e) => {
        const at = imageAt(doc, e.clientX, e.clientY);
        if (!at) return;
        setFocus(at);
        // A filter with a centre puts it where the canvas was clicked.
        if (def.point) setValues((old) => ({ ...old, [def.point!.x]: round1((at[0] / doc.width) * 100), [def.point!.y]: round1((at[1] / doc.height) * 100) }));
      }}
      onClose={() => finish(false)}
      onSubmit={() => finish(true)}
      footer={
        <>
          <div className="modal-footer-start">
            <Checkbox checked={preview} onChange={setPreview}>
              {t("Preview")}
            </Checkbox>
          </div>
          <Button appearance="subtle" onClick={() => setValues(filterDefaults(def))}>
            {t("Reset")}
          </Button>
          <Button appearance="subtle" onClick={() => finish(false)}>
            {t("Cancel")}
          </Button>
          <Button appearance="primary" onClick={() => finish(true)}>
            {t("OK")}
          </Button>
        </>
      }
    >
      {session && <FilterPane doc={doc} session={session} version={version} on={preview} focus={focus} setFocus={setFocus} />}
      <ParamFields def={def} values={values} set={set} group={group} setGroup={setGroup} />
    </Modal>
  );
}

const round1 = (v: number) => Math.round(Math.min(100, Math.max(0, v)) * 10) / 10;

/** The layer filtered at full size round `focus`, read back from the GPU into a canvas. */
function FilterPane({
  doc,
  session,
  version,
  on,
  focus,
  setFocus,
}: {
  doc: Doc;
  session: FilterSession;
  version: number;
  on: boolean;
  focus: [number, number];
  setFocus: (f: [number, number]) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [original, setOriginal] = useState(false);
  const drag = useRef<{ x: number; y: number; f: [number, number]; moved: boolean } | null>(null);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const el = canvas.current;
      if (!el) return;
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(el.clientWidth * dpr));
      const h = Math.max(1, Math.round(el.clientHeight * dpr));
      if (el.width !== w || el.height !== h) {
        el.width = w;
        el.height = h;
      }
      drawPane(el, doc, session, on && !original, focus);
    });
    return () => cancelAnimationFrame(frame);
  }, [doc, session, version, on, original, focus]);

  return (
    <canvas
      ref={canvas}
      className="filter-pane"
      aria-label={t("Preview at full size")}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, f: focus, moved: false };
        setOriginal(true);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const dpr = window.devicePixelRatio || 1;
        const dx = (e.clientX - d.x) * dpr;
        const dy = (e.clientY - d.y) * dpr;
        if (!d.moved && Math.hypot(dx, dy) < 3) return;
        if (!d.moved) setOriginal(false);
        d.moved = true;
        setFocus([Math.min(doc.width, Math.max(0, d.f[0] - dx)), Math.min(doc.height, Math.max(0, d.f[1] - dy))]);
      }}
      onPointerUp={() => {
        drag.current = null;
        setOriginal(false);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setOriginal(false);
      }}
    />
  );
}

function drawPane(el: HTMLCanvasElement, doc: Doc, s: FilterSession, filtered: boolean, focus: [number, number]) {
  const { gl } = getGpu();
  const layer = doc.layer(s.layerId);
  const ctx = el.getContext("2d");
  if (!layer || !ctx) return;
  const w = el.width;
  const h = el.height;
  // The region shown, kept on the picture where it's bigger than the pane.
  const x0 = doc.width > w ? Math.round(Math.min(doc.width - w, Math.max(0, focus[0] - w / 2))) : Math.round((doc.width - w) / 2);
  const y0 = doc.height > h ? Math.round(Math.min(doc.height - h, Math.max(0, focus[1] - h / 2))) : Math.round((doc.height - h) / 2);
  const out = new ImageData(w, h);
  const tx0 = Math.max(0, Math.floor(x0 / T));
  const ty0 = Math.max(0, Math.floor(y0 / T));
  const tx1 = Math.min(doc.cols - 1, Math.floor((x0 + w - 1) / T));
  const ty1 = Math.min(doc.rows - 1, Math.floor((y0 + h - 1) / T));
  for (let ty = ty0; ty <= ty1; ty++)
    for (let tx = tx0; tx <= tx1; tx++) {
      const idx = ty * doc.cols + tx;
      const r = doc.tileRect(idx);
      // The part of this tile in view, inside the canvas.
      const ax = Math.max(x0, r.x, 0);
      const ay = Math.max(y0, r.y, 0);
      const bx = Math.min(x0 + w, r.x + T, doc.width);
      const by = Math.min(y0 + h, r.y + T, doc.height);
      if (bx <= ax || by <= ay) continue;
      let tex: WebGLTexture | null = null;
      if (filtered && s.affects(idx)) {
        tex = previewTarget();
        s.render(idx, tex);
      } else tex = layer.tiles[idx]?.tex() ?? null;
      if (!tex) continue;
      const rw = bx - ax;
      const rh = by - ay;
      const buf = new Uint8Array(rw * rh * 4);
      bindTarget(gl, tex, T, T);
      gl.readPixels(ax - r.x, ay - r.y, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      unpremultiply(buf);
      for (let row = 0; row < rh; row++) out.data.set(buf.subarray(row * rw * 4, (row + 1) * rw * 4), ((ay - y0 + row) * w + (ax - x0)) * 4);
    }
  ctx.putImageData(out, 0, 0);
}
