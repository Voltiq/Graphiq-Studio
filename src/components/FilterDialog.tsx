import { useCallback, useEffect, useRef, useState } from "react";
import type { Params } from "../engine/adjust";
import { getGpu, T } from "../engine/context";
import type { Doc } from "../engine/document";
import { FilterPreview, previewTarget, type FilterDef, type FilterSession } from "../engine/filter";
import { filterDefaults } from "../engine/filters";
import { bindTarget } from "../engine/gl";
import { unpremultiply } from "../engine/renderer";
import { t } from "../lib/i18n";
import { closeDialog } from "../state/dialogs";
import { afterEdit, changed } from "../state/editor";
import { liveSession } from "../engine/livefilters";
import { addLiveFilter, applyFilter, changeLiveFilter, filterPrefs, lastFilterParams, liveTarget, startSession } from "../state/filter";
import { colourContext } from "../state/adjust";
import { BLEND_MODES, BLEND_NAMES, type BlendMode } from "../engine/blend";
import type { LiveFilter } from "../engine/document";
import { Select } from "./ui/Select";
import { imageAt } from "../state/viewport";
import { Modal } from "./Modal";
import { ParamFields } from "./ParamFields";
import { Button } from "./ui/Button";
import { Checkbox, SliderField } from "./ui/Controls";

/**
 * A filter's dialog: its values, the result on the canvas as they change, and a pane showing it at full
 * size (drag in it to look elsewhere, click the canvas to look there, hold the pointer down in it to see
 * the original). OK makes it one history step on the active layer.
 */
export function FilterDialog({ doc, def, live: editing }: { doc: Doc; def: FilterDef; live?: { layerId: number; index: number } }) {
  // A live filter being changed: the layer and the filter as they were.
  const [own] = useState(() => {
    const layer = editing ? doc.layer(editing.layerId) : undefined;
    const f = layer?.filters?.[editing!.index];
    return layer && f ? { layer, f, filters: layer.filters! } : null;
  });
  const [values, setValues] = useState<Params>(() => own?.f.params ?? { ...filterDefaults(def), ...lastFilterParams[def.id] });
  const [preview, setPreview] = useState(true);
  // Live: kept on the layer, editable later (not on a mask, group, adjustment or fill layer).
  const [canLive] = useState(() => !!own || !!liveTarget(doc));
  const [live, setLive] = useState(() => !!own || (filterPrefs.live && canLive));
  const [opacity, setOpacity] = useState(own ? Math.round(own.f.opacity * 100) : 100);
  const [blend, setBlend] = useState<BlendMode>(own?.f.blend ?? "normal");
  const [colours] = useState(() => own?.f.colours ?? colourContext());
  const [group, setGroup] = useState(def.defaultGroup ?? def.groups?.[0]?.key ?? "");
  const [session, setSession] = useState<FilterSession | null>(null);
  const [version, setVersion] = useState(0);
  const [focus, setFocus] = useState<[number, number]>(() => {
    const b = doc.selection?.bounds;
    return b ? [b.x + b.w / 2, b.y + b.h / 2] : [doc.width / 2, doc.height / 2];
  });
  const shown = useRef<FilterPreview | null>(null);
  const valuesRef = useRef(values);
  valuesRef.current = values;
  // The layer live filters go on, and its filters before the dialog.
  const [layer] = useState(() => own?.layer ?? liveTarget(doc));
  const [before] = useState(() => layer?.filters);
  const done = useRef(false);
  // The same function from render to render, so the pane draws only when something changed.
  const liveGetter = useCallback(() => (layer ? liveSession(doc, layer) : null), [doc, layer]);

  /** The layer's live filters with this one as the dialog has it. */
  const candidate = (): LiveFilter[] => {
    const f: LiveFilter = { id: def.id, params: { ...valuesRef.current }, colours, enabled: own?.f.enabled ?? true, opacity: opacity / 100, blend };
    return own ? own.filters.map((g, i) => (i === editing!.index ? f : g)) : [...(before ?? []), f];
  };

  // Not live: a session on the layer's own pixels, for the preview, the pane and applying the filter.
  // (Live, the pane shows the live filter's own: a second copy of a big layer slows everything down.)
  useEffect(() => {
    setSession(null);
    const target = own?.layer ?? doc.target;
    if (!target || live) return;
    const s = startSession(doc, target, def, valuesRef.current);
    if (!s) {
      closeDialog();
      return;
    }
    setSession(s);
    return () => {
      s.dispose();
      changed();
    };
  }, [doc, def, own, live]);

  // Not live: the filter previews in place of the layer's pixels.
  useEffect(() => {
    if (!session || live) return;
    const p = new FilterPreview(session);
    shown.current = p;
    p.set(valuesRef.current, preview);
    changed();
    return () => {
      p.dispose();
      shown.current = null;
      changed();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, live]);

  // Live: the layer shows with its filters as they'd be, and goes back to them unless OK is pressed.
  useEffect(() => {
    if (!live || !layer) return;
    doc.previewing = true;
    doc.filterPreview = layer;
    return () => {
      doc.previewing = false;
      doc.filterPreview = null;
      doc.markLayerDirty(layer);
      if (!done.current) {
        layer.filters = before;
        doc.markLayerDirty(layer);
      }
      changed();
    };
  }, [live, layer, doc, before]);

  useEffect(() => {
    if (live && layer) {
      const list = preview ? candidate() : before;
      layer.filters = list?.length ? list : undefined;
      doc.markLayerDirty(layer);
    } else shown.current?.set(values, preview);
    setVersion((v) => v + 1);
    changed();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values, preview, live, opacity, blend, session]);

  const finish = (apply: boolean) => {
    if (apply && live && layer) {
      const next = candidate();
      done.current = true;
      layer.filters = before;
      if (own) {
        lastFilterParams[def.id] = { ...valuesRef.current };
        changeLiveFilter(doc, layer, editing!.index, next[editing!.index], t("Change live filter"));
      } else {
        filterPrefs.live = true;
        addLiveFilter(doc, layer, next[next.length - 1]);
        afterEdit();
        changed();
      }
    } else if (apply && session) {
      // The preview stands down first, so the step is made from the layer's own tiles.
      shown.current?.dispose();
      shown.current = null;
      filterPrefs.live = false;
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
            {!own && (
              <Checkbox checked={live} onChange={setLive} disabled={!canLive}>
                <span data-tooltip={canLive ? t("Keep the filter on the layer, to change or take away later") : t("Live filters go on layers of pixels, not masks, groups, adjustment or fill layers")}>{t("Live")}</span>
              </Checkbox>
            )}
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
      {(session || (live && layer && (!own || own.filters.filter((f) => f.enabled).pop() === own.f))) && (
        <FilterPane doc={doc} session={session ?? liveGetter} version={version} on={preview} focus={focus} setFocus={setFocus} />
      )}
      <ParamFields def={def} values={values} set={set} group={group} setGroup={setGroup} />
      {live && (
        <div className="filter-live-blend">
          <Select<BlendMode> label={t("Blend mode")} value={blend} options={BLEND_MODES.map((m) => ({ value: m, label: t(BLEND_NAMES[m]) }))} onChange={setBlend} />
          <SliderField label={t("Opacity")} value={opacity} min={0} max={100} unit="%" defaultValue={100} onChange={setOpacity} />
        </div>
      )}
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
  /** Or a function that gives it when it's drawn (a live filter's, which comes and goes). */
  session: FilterSession | (() => FilterSession | null);
  version: number;
  on: boolean;
  focus: [number, number];
  setFocus: (f: [number, number]) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [original, setOriginal] = useState(false);
  const [retry, setRetry] = useState(0);
  const misses = useRef(0);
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
      const s = typeof session === "function" ? session() : session;
      // A live filter's session may not be made yet: try again on the next frame.
      if (!s) {
        if (misses.current++ < 60) setRetry((n) => n + 1);
        return;
      }
      misses.current = 0;
      read = drawPane(el, doc, s, on && !original, focus);
      // The pixels come back from the GPU when it gets to them; waiting for them would hold up the canvas.
      const poll = () => {
        if (read && !finishPane(el, read)) wait = requestAnimationFrame(poll);
        else read = null;
      };
      wait = requestAnimationFrame(poll);
    });
    let read: PaneRead | null = null;
    let wait = 0;
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(wait);
      if (read) dropPaneRead(read);
    };
  }, [doc, session, version, on, original, focus, retry]);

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

/** A pane's pixels on their way back from the GPU: a buffer per tile piece, and a fence for when they're there. */
interface PaneRead {
  pieces: { buf: WebGLBuffer; rw: number; rh: number; dx: number; dy: number }[];
  sync: WebGLSync;
  w: number;
  h: number;
}

function dropPaneRead(r: PaneRead) {
  const { gl } = getGpu();
  for (const p of r.pieces) gl.deleteBuffer(p.buf);
  gl.deleteSync(r.sync);
}

/** Puts the pixels in the pane once the GPU has them; false while it hasn't yet. */
function finishPane(el: HTMLCanvasElement, r: PaneRead): boolean {
  const { gl } = getGpu();
  if (gl.clientWaitSync(r.sync, 0, 0) === gl.TIMEOUT_EXPIRED) return false;
  const ctx = el.getContext("2d");
  if (ctx && el.width === r.w && el.height === r.h) {
    const out = new ImageData(r.w, r.h);
    for (const p of r.pieces) {
      const px = new Uint8Array(p.rw * p.rh * 4);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, p.buf);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px);
      unpremultiply(px);
      for (let row = 0; row < p.rh; row++) out.data.set(px.subarray(row * p.rw * 4, (row + 1) * p.rw * 4), ((p.dy + row) * r.w + p.dx) * 4);
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    ctx.putImageData(out, 0, 0);
  }
  dropPaneRead(r);
  return true;
}

/** Renders what the pane shows and starts reading it back (see finishPane). */
function drawPane(el: HTMLCanvasElement, doc: Doc, s: FilterSession, filtered: boolean, focus: [number, number]): PaneRead | null {
  const { gl } = getGpu();
  const layer = doc.layer(s.layerId);
  if (!layer) return null;
  const w = el.width;
  const h = el.height;
  // The region shown, kept on the picture where it's bigger than the pane.
  const x0 = doc.width > w ? Math.round(Math.min(doc.width - w, Math.max(0, focus[0] - w / 2))) : Math.round((doc.width - w) / 2);
  const y0 = doc.height > h ? Math.round(Math.min(doc.height - h, Math.max(0, focus[1] - h / 2))) : Math.round((doc.height - h) / 2);
  const pieces: PaneRead["pieces"] = [];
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
      const buf = gl.createBuffer()!;
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, rw * rh * 4, gl.STREAM_READ);
      bindTarget(gl, tex, T, T);
      gl.readPixels(ax - r.x, ay - r.y, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      pieces.push({ buf, rw, rh, dx: ax - x0, dy: ay - y0 });
    }
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!;
  gl.flush();
  return { pieces, sync, w, h };
}
