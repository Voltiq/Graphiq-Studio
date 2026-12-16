/*
 * The smudge tool: drags colour along the stroke. Dabs are laid out as for any brush; each one changes
 * the working copy of the tiles under it on the CPU (see engine/smudge.ts), and the changed parts go to
 * the GPU so the canvas follows. The stroke ends as one undo step.
 */

import { DabPath } from "../engine/brush";
import { getGpu, giveMaskTexture, giveTileTexture, T, takeMaskTexture, takeTileTexture } from "../engine/context";
import { commit, tilesStep, type Doc, type Stroke } from "../engine/document";
import { bindTarget } from "../engine/gl";
import { bakeStroke } from "../engine/renderer";
import { readRect, Snapshot } from "../engine/retouch";
import { SmudgeCore } from "../engine/smudge";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import { app, type RetouchSettings } from "./app";
import { afterEdit, changed, settle } from "./editor";

export class SmudgeStroke {
  private readonly path: DabPath;
  private readonly core: SmudgeCore;
  private readonly stroke: Stroke;
  /** The working tiles on the GPU, for the canvas and the bake. */
  private readonly gpu = new Map<number, WebGLTexture>();
  private last = { x: 0, y: 0, p: 1 };

  private constructor(
    readonly doc: Doc,
    private readonly snap: Snapshot,
    private readonly s: RetouchSettings,
  ) {
    this.path = new DabPath({ size: s.size, hardness: s.hardness, flow: 1, spacing: Math.min(s.spacing, 0.1), smoothing: s.smoothing, pressureSize: false, pressureFlow: false, aliased: false });
    this.core = new SmudgeCore(doc.width, doc.height, doc.cols, (idx) => {
      if (!snap.tile(idx)) return null;
      const r = doc.tileRect(idx);
      // Whole tiles, padded past the canvas edge.
      return readRect(doc, (i) => (i === idx ? snap.tile(i) : null), { x: r.x, y: r.y, w: T, h: T });
    });
    this.stroke = { layerId: doc.active!.id, mode: 3, color: [0, 0, 0, 1], opacity: 1, tiles: new Map(), target: (idx) => this.gpu.get(idx) ?? null };
    doc.stroke = this.stroke;
  }

  /** No source to mark. */
  readonly shift = null;

  static start(doc: Doc, x: number, y: number, s: RetouchSettings): SmudgeStroke | null {
    const layer = doc.active;
    if (!layer) return null;
    if (app.quickMask) {
      toast({ kind: "info", title: t("Quick mask is on"), description: t("Press Q to leave quick mask first.") });
      return null;
    }
    if (!layer.visible) {
      toast({ kind: "warning", title: t("The layer is hidden"), description: t("Show it to paint on it.") });
      return null;
    }
    settle(doc);
    const stroke = new SmudgeStroke(doc, new Snapshot(doc, layer, false), s);
    stroke.add(x, y, 1);
    return stroke;
  }

  add(x: number, y: number, p: number) {
    this.last = { x, y, p };
    this.run(this.path.add(x, y, p));
  }

  private run(dabs: number[]) {
    if (!dabs.length) return;
    const strength = this.s.opacity;
    for (let i = 0; i < dabs.length; i += 4) this.core.dab(dabs[i], dabs[i + 1], dabs[i + 2], this.s.hardness, strength);
    this.upload();
  }

  /** Sends the changed parts of the working tiles to the GPU, and marks them for the canvas. */
  private upload() {
    const { gl } = getGpu();
    const sel = this.doc.selection;
    for (const [idx, box] of this.core.takeChanged()) {
      if (sel && !sel.tiles[idx]) continue;
      let tex = this.gpu.get(idx);
      const px = this.core.tiles.get(idx)!;
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      if (!tex) {
        // New to the stroke: the whole tile, and full coverage (the working pixels are the result).
        tex = takeTileTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, T, T, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(px.buffer));
        this.gpu.set(idx, tex);
        const cov = takeMaskTexture();
        bindTarget(gl, cov, T, T);
        gl.clearColor(1, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.stroke.tiles.set(idx, cov);
      } else {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, T);
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, box.x0);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, box.y0);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(px.buffer));
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
      }
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.bindTexture(gl.TEXTURE_2D, null);
      this.doc.dirty.add(idx);
    }
  }

  end(cancel = false) {
    try {
      if (!cancel) this.run(this.path.finish(this.last.x, this.last.y, this.last.p));
      const layer = this.doc.layer(this.stroke.layerId);
      const changes = cancel ? new Map() : bakeStroke(this.doc, this.stroke);
      for (const idx of this.stroke.tiles.keys()) this.doc.dirty.add(idx);
      if (layer && changes.size) commit(this.doc, tilesStep(this.doc, layer, changes, t("Smudge"), "pointer"));
    } finally {
      for (const tex of this.stroke.tiles.values()) giveMaskTexture(tex);
      this.stroke.tiles.clear();
      for (const tex of this.gpu.values()) giveTileTexture(tex);
      this.gpu.clear();
      this.doc.stroke = null;
      this.snap.release();
      afterEdit();
      changed();
    }
  }
}
