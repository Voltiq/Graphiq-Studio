/*
 * Everything that draws: compositing the layers of a tile, drawing the view,
 * brush dabs, baking strokes into layers, moving tiles through transforms and
 * reading pixels back.
 *
 * Compositing is per tile and only for tiles marked dirty, visible ones first,
 * with a cap per frame so a big change never freezes the window: the rest
 * follows on the next frames.
 */

import { BLEND_INDEX } from "./blend";
import { ADJUST, adjustBackdrop, isIdentity } from "./adjust";
import { renderFill } from "./fills";
import { bindFrame, getGpu, giveMaskTexture, giveTileTexture, presentFrame, T, takeMaskTexture, takeTileTexture } from "./context";
import { DAB_STRIDE } from "./dynamics";
import { tipImage } from "./tips";
import { clipBase, flatLayers, maskOf, maskViewId, viewOf, onFreeComposite, type Doc, type Layer, type LayerMask, type Stroke } from "./document";
import { liveTile, previewTile, syncLiveFilters, type Mix } from "./livefilters";
import { syncSolo } from "./stack";
import { effectsTile, hasEffects, syncEffects, type FxSource, type FxTile } from "./effects";
import type { BlendMode } from "./blend";
import { bindTarget, createTexture, deleteTexture } from "./gl";
import { drawSelection, FULL, maskFromShape, type MaskTile, type Selection } from "./selection";
import { isEmptyPath, pathBounds, toPath2D, type VectorPath } from "./paths";
import { Tile } from "./tile";

const freeComp: WebGLTexture[] = [];

function takeCompTexture(): WebGLTexture {
  return freeComp.pop() ?? createTexture(getGpu().gl, T, T, { mipmaps: true });
}

export function freeCompTexture(tex: WebGLTexture) {
  if (freeComp.length < 64) freeComp.push(tex);
  else deleteTexture(getGpu().gl, tex);
}
onFreeComposite(freeCompTexture);

function setQuad(u: Record<string, WebGLUniformLocation>, rect: [number, number, number, number], uv: [number, number, number, number], target: [number, number], flip = 1) {
  const { gl } = getGpu();
  gl.uniform4f(u.u_rect, ...rect);
  gl.uniform4f(u.u_uv, ...uv);
  gl.uniform2f(u.u_target, ...target);
  gl.uniform1f(u.u_flip, flip);
}

/** Binds the selection's mask for tile `idx` to texture unit 3 for the stroke shaders. */
function bindSelection(u: Record<string, WebGLUniformLocation>, sel: Selection | null, idx: number) {
  const { gl } = getGpu();
  const t = sel ? sel.tiles[idx] : FULL;
  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(gl.TEXTURE_2D, t && t !== FULL ? t : null);
  gl.uniform1i(u.u_selKind, !sel ? 0 : t === FULL ? 1 : t ? 2 : 3);
  // New textures are bound on the active unit when made: keep that away from the selection's.
  gl.activeTexture(gl.TEXTURE0);
}

interface Pass {
  tile: Tile | null;
  opacity: number;
  mode: number;
  strokeTex?: WebGLTexture;
  stroke?: Stroke;
  /** The stroke's target for this tile (mode 3). */
  targetTex?: WebGLTexture | null;
  /** Moved pixels over this layer's own. */
  floatTex?: WebGLTexture | null;
  /** Pixels in place of the tile's (an adjustment's preview, a group's layers). */
  srcTex?: WebGLTexture | null;
  /** Mixes the backdrop towards the source by the opacity instead of blending (a pass-through group's opacity). */
  lerp?: boolean;
  /** The layer mask: 1 where it has no pixels here (`maskFill` decides), 2 with `maskTex`. */
  maskKind?: 0 | 1 | 2;
  maskTex?: WebGLTexture | null;
  maskFill?: number;
  /** The stroke goes on the mask, not the layer. */
  strokeOnMask?: boolean;
  /** The vector mask's coverage here. */
  vmask?: MaskTile;
  /** Draws the mask in grey instead. */
  showMask?: boolean;
  /** Clipped to what's below (the base of a clipping mask, alone in the backdrop). */
  clip?: boolean;
}

/** Binds the composite program and what stays the same for every pass of tile `idx`. */
function beginPasses(doc: Doc, idx: number, withStroke: boolean) {
  const g = getGpu();
  const { gl } = g;
  const { x, y } = doc.tileRect(idx);
  const u = g.composite.u;
  gl.useProgram(g.composite.program);
  gl.bindVertexArray(g.quad);
  gl.disable(gl.BLEND);
  setQuad(u, [0, 0, T, T], [0, 0, 1, 1], [T, T]);
  gl.uniform1i(u.u_backdrop, 0);
  gl.uniform1i(u.u_src, 1);
  gl.uniform1i(u.u_stroke, 2);
  gl.uniform1i(u.u_sel, 3);
  gl.uniform1i(u.u_float, 4);
  gl.uniform1i(u.u_strokeTarget, 5);
  gl.uniform1i(u.u_mask, 6);
  gl.uniform1i(u.u_vmask, 7);
  gl.uniform2f(u.u_origin, x, y);
  if (withStroke) bindSelection(u, doc.selection, idx);
}

/** One layer over `back` into `to`. */
function drawPass(back: WebGLTexture | null, pass: Pass, to: WebGLTexture) {
  const g = getGpu();
  const { gl } = g;
  const u = g.composite.u;
  bindTarget(gl, to, T, T);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, back);
  gl.uniform1i(u.u_hasBackdrop, back ? 1 : 0);
  gl.activeTexture(gl.TEXTURE1);
  const src = pass.srcTex !== undefined ? pass.srcTex : pass.tile ? pass.tile.tex() : null;
  gl.bindTexture(gl.TEXTURE_2D, src);
  gl.uniform1i(u.u_hasSrc, src ? 1 : 0);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, pass.strokeTex ?? null);
  gl.uniform1i(u.u_strokeMode, pass.strokeTex ? pass.stroke!.mode : 0);
  if (pass.strokeTex) {
    gl.uniform4f(u.u_strokeColor, ...pass.stroke!.color);
    gl.uniform1f(u.u_strokeOpacity, pass.stroke!.opacity);
    gl.uniform1i(u.u_strokeWet, pass.stroke!.wet ? 1 : 0);
  }
  gl.activeTexture(gl.TEXTURE4);
  gl.bindTexture(gl.TEXTURE_2D, pass.floatTex ?? null);
  gl.uniform1i(u.u_hasFloat, pass.floatTex ? 1 : 0);
  gl.activeTexture(gl.TEXTURE5);
  gl.bindTexture(gl.TEXTURE_2D, pass.targetTex ?? null);
  gl.activeTexture(gl.TEXTURE6);
  gl.bindTexture(gl.TEXTURE_2D, pass.maskTex ?? null);
  gl.uniform1i(u.u_maskKind, pass.maskKind ?? 0);
  gl.uniform1f(u.u_maskFill, pass.maskFill ?? 1);
  gl.uniform1i(u.u_strokeOnMask, pass.strokeOnMask ? 1 : 0);
  gl.activeTexture(gl.TEXTURE7);
  const v = pass.vmask;
  gl.bindTexture(gl.TEXTURE_2D, v && v !== FULL ? v : null);
  gl.uniform1i(u.u_vmaskKind, v === undefined ? 0 : v === FULL ? 1 : v ? 2 : 3);
  gl.uniform1i(u.u_showMask, pass.showMask ? 1 : 0);
  gl.activeTexture(gl.TEXTURE0);
  gl.uniform1f(u.u_opacity, pass.opacity);
  gl.uniform1i(u.u_mode, pass.mode);
  gl.uniform1i(u.u_lerp, pass.lerp ? 1 : 0);
  gl.uniform1i(u.u_clip, pass.clip ? 1 : 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

function endPasses() {
  const { gl } = getGpu();
  for (const unit of [gl.TEXTURE4, gl.TEXTURE5, gl.TEXTURE6, gl.TEXTURE7]) {
    gl.activeTexture(unit);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  gl.activeTexture(gl.TEXTURE0);
}

// ----- Vector masks -----

/** Each layer's vector mask as coverage tiles, made again when its path or the canvas changes. */
const vectorMasks = new Map<string, { path: VectorPath; w: number; h: number; tiles: MaskTile[] }>();

function freeMaskTiles(tiles: MaskTile[]) {
  for (const t of tiles) if (t && t !== FULL) giveMaskTexture(t);
}

/** The coverage of a layer's vector mask, or null when it has none (or its path is gone). */
function vectorMaskTiles(doc: Doc, layer: Layer): MaskTile[] | null {
  const v = layer.vmask;
  const path = v && doc.paths.find((p) => p.id === v.pathId);
  const key = `${doc.id}:${layer.id}`;
  const had = vectorMasks.get(key);
  if (!path) return null;
  if (had && had.path === path && had.w === doc.width && had.h === doc.height) return had.tiles;
  if (had) freeMaskTiles(had.tiles);
  const b = pathBounds(path);
  const shape = toPath2D(path);
  const tiles = b && !isEmptyPath(path) ? maskFromShape(doc, { x: Math.floor(b.x) - 1, y: Math.floor(b.y) - 1, w: Math.ceil(b.w) + 3, h: Math.ceil(b.h) + 3 }, (ctx) => ctx.fill(shape)) : new Array<MaskTile>(doc.tileCount).fill(null);
  vectorMasks.set(key, { path, w: doc.width, h: doc.height, tiles });
  return tiles;
}

/** Frees vector masks no layer of `doc` uses any more. */
export function pruneVectorMasks(doc: Doc, closing = false) {
  const live = new Set(closing ? [] : doc.allLayers.filter((l) => l.vmask).map((l) => `${doc.id}:${l.id}`));
  for (const [key, v] of vectorMasks) {
    if (!key.startsWith(`${doc.id}:`) || live.has(key)) continue;
    freeMaskTiles(v.tiles);
    vectorMasks.delete(key);
  }
}

/** Marks the tiles of layers whose vector mask's path changed (the pen edits paths in place of steps while dragging). */
function syncVectorMasks(doc: Doc) {
  for (const l of doc.allLayers) {
    if (!l.vmask) continue;
    const had = vectorMasks.get(`${doc.id}:${l.id}`);
    const path = doc.paths.find((p) => p.id === l.vmask!.pathId);
    if ((had?.path ?? null) !== (path ?? null) && (had || path)) {
      doc.markLayerDirty(l);
      if (!path && had) {
        freeMaskTiles(had.tiles);
        vectorMasks.delete(`${doc.id}:${l.id}`);
      }
    }
  }
}

/** Brings layer effects up to date (their vector masks' paths among what they depend on). */
function syncLayerEffects(doc: Doc) {
  syncEffects(doc, (l) => (l.vmask ? doc.paths.find((p) => p.id === l.vmask!.pathId) : undefined));
}

/** Makes the vector masks the layers of `list` need, before compositing starts (making one uses other programs). */
function prepareVectorMasks(c: Composer, list: Layer[]) {
  for (const l of list) {
    if (l.vmask?.enabled && (l.visible || c.force?.has(l) || c.showMask === l)) {
      const tiles = vectorMaskTiles(c.doc, l);
      if (tiles) (c.vmasks ??= new Map()).set(l, tiles);
    }
    if (l.children) prepareVectorMasks(c, l.children);
  }
}

/**
 * How a layer stack is drawn for one tile. `live` shows what's in progress over the layers (the
 * stroke being painted, pixels being moved, an adjustment's preview); merging leaves it out.
 */
interface Composer {
  doc: Doc;
  idx: number;
  live: boolean;
  /** The adjustment preview's pixels for this tile, rendered before compositing starts. */
  adjTex?: WebGLTexture;
  targetTex?: WebGLTexture | null;
  /** Layers in the list given at the top count as shown even when hidden (merging a hidden layer down). */
  force?: Set<Layer>;
  /** The bottom layer drawn as Normal at full opacity (its own are kept on the merged layer). */
  base?: Layer;
  passes: number;
  vmasks?: Map<Layer, MaskTile[]>;
  /** The layer whose mask is shown in grey instead of the image. */
  showMask?: Layer;
  /** Leaves masks out (applying a mask works out the layer's pixels without its other mask). */
  noMasks?: boolean;
  /** Layers with live filters: their pixels for this tile with the filters, made before compositing starts. */
  filtered?: Map<Layer, { tile?: Tile | null; tex?: WebGLTexture }>;
  /** Layers with effects: their parts for this tile, made before compositing starts. */
  fx?: Map<Layer, FxTile>;
  /** Textures to give back when the tile is done. */
  scratch?: WebGLTexture[];
}

/** Draws `src` over `back` for tile `idx` of `doc` (normal mixes towards it), faded by `opacity` and the mask. */
function mixer(doc: Doc, extra?: (idx: number, pass: Pass) => void): Mix {
  return (idx: number, back: WebGLTexture | null, src: WebGLTexture | null, opacity: number, blend: BlendMode, mask: LayerMask | null, to: WebGLTexture) => {
    const pass: Pass = { tile: null, srcTex: src, opacity, mode: BLEND_INDEX[blend], lerp: blend === "normal" };
    if (mask) {
      pass.maskTex = mask.tiles[idx]?.tex() ?? null;
      pass.maskKind = pass.maskTex ? 2 : 1;
      pass.maskFill = mask.fill;
    }
    extra?.(idx, pass);
    beginPasses(doc, idx, !!pass.strokeTex);
    drawPass(back, pass, to);
    endPasses();
  };
}

/**
 * The pixels of the layers in `list` with live filters, for this tile: from their caches, made
 * now where they aren't yet (counted in the passes). Painting on (or previewing) the filters' mask
 * mixes it again here on every frame.
 */
function prepareLiveFilters(c: Composer, list: Layer[]) {
  if (c.filtered) return;
  c.filtered = new Map();
  const { doc, idx } = c;
  const mix = mixer(doc);
  for (const l of flatLayers(list)) {
    if (!l.filters?.length || (!l.visible && !c.force?.has(l))) continue;
    if (doc.filterPreview === l) {
      const to = takeTileTexture();
      (c.scratch ??= []).push(to);
      const cost = previewTile(doc, l, idx, mix, to, () => {
        const t = takeTileTexture();
        c.scratch!.push(t);
        return t;
      });
      if (cost !== false) {
        c.passes += cost;
        c.filtered.set(l, { tex: to });
        continue;
      }
    }
    const r = liveTile(doc, l, idx, mix);
    if (!r) continue;
    c.passes += r.cost;
    const view = maskViewId(l, "filters");
    const s = c.live ? doc.stroke : null;
    const stroke = s && s.layerId === view && s.tiles.has(idx) ? s : null;
    const preview = c.live && doc.adjusting?.layerId === view ? c.adjTex : undefined;
    if ((!stroke && !preview) || !l.filterMask) {
      c.filtered.set(l, { tile: r.out });
      continue;
    }
    const tex = takeTileTexture();
    (c.scratch ??= []).push(tex);
    const m = l.filterMask;
    mixer(doc, (_, pass) => {
      if (preview) {
        pass.maskTex = preview;
        pass.maskKind = 2;
      }
      if (stroke) {
        pass.maskKind ??= 1;
        pass.maskFill ??= m.fill;
        pass.strokeTex = stroke.tiles.get(idx);
        pass.stroke = stroke;
        pass.strokeOnMask = true;
        pass.targetTex = c.targetTex;
      }
    })(idx, l.tiles[idx]?.tex() ?? null, r.full?.tex() ?? null, 1, "normal", m, tex);
    c.filtered.set(l, { tex });
    c.passes++;
  }
}

/** What a layer's effects read about it near the tile being composed. */
function fxSource(c: Composer, l: Layer): FxSource {
  const { doc } = c;
  const mix = mixer(doc);
  const vm = l.vmask?.enabled && !c.noMasks ? vectorMaskTiles(doc, l) : null;
  const live = (n: number) => liveTile(doc, l, n, mix);
  return {
    content(n) {
      if (l.fill) {
        const t = takeTileTexture();
        (c.scratch ??= []).push(t);
        renderFill(doc, l.fill, n, t);
        return t;
      }
      const r = live(n);
      return r ? (r.out?.tex() ?? null) : (l.tiles[n]?.tex() ?? null);
    },
    has(n) {
      if (l.fill) return true;
      const r = live(n);
      return r ? !!r.out : !!l.tiles[n];
    },
    mask(n) {
      const m = l.mask;
      return m?.enabled && !c.noMasks ? { tex: m.tiles[n]?.tex() ?? null, fill: m.fill } : null;
    },
    vmask(n) {
      return vm ? vm[n] : l.vmask?.enabled && !c.noMasks ? null : undefined;
    },
  };
}

/** The effects of the layers in `list` for this tile: from their caches, made now where they aren't yet. */
function prepareEffects(c: Composer, list: Layer[]) {
  if (c.fx) return;
  c.fx = new Map();
  for (const l of flatLayers(list)) {
    if ((!l.visible && !c.force?.has(l)) || !hasEffects(c.doc, l)) continue;
    const r = effectsTile(c.doc, l, c.idx, () => fxSource(c, l));
    if (!r) continue;
    c.passes += r.cost;
    c.fx.set(l, r.fx);
  }
}

/**
 * Draws a layer with its effects over `back` into `to`: what goes under it, then the layer itself
 * (`draw`), then what goes over it.
 */
function withEffects(c: Composer, l: Layer, back: WebGLTexture | null, to: WebGLTexture, draw: (back: WebGLTexture | null, to: WebGLTexture) => void) {
  const fx = c.fx?.get(l);
  if (!fx || (!fx.under.length && !fx.over.length)) return draw(back, to);
  const opacity = c.base === l ? 1 : l.opacity;
  const temps: WebGLTexture[] = [];
  let cur = back;
  const next = (last: boolean) => {
    if (last) return to;
    const t = takeTileTexture();
    temps.push(t);
    return t;
  };
  for (const u of fx.under) {
    const t = next(false);
    drawPass(cur, { tile: u.tile, opacity: u.opacity * opacity, mode: BLEND_INDEX[u.blend] }, t);
    c.passes++;
    cur = t;
  }
  const t = next(!fx.over.length);
  draw(cur, t);
  cur = t;
  fx.over.forEach((o, i) => {
    const t = next(i === fx.over.length - 1);
    drawPass(cur, { tile: o.tile, opacity: o.opacity * opacity, mode: BLEND_INDEX[o.blend] }, t);
    c.passes++;
    cur = t;
  });
  for (const t of temps) giveTileTexture(t);
}

function endComposer(c: Composer) {
  for (const t of c.scratch ?? []) giveTileTexture(t);
  c.scratch = undefined;
}

/** A layer's masks for this tile, onto its pass. */
function maskInto(c: Composer, l: Layer, pass: Pass, force = false) {
  const m = l.mask;
  if (m && (m.enabled || force) && !c.noMasks) {
    const own = m.tiles[c.idx]?.tex() ?? null;
    const preview = c.live && c.doc.adjusting?.layerId === -l.id ? c.adjTex : undefined;
    pass.maskTex = preview ?? own;
    pass.maskKind = pass.maskTex ? 2 : 1;
    pass.maskFill = m.fill;
    const s = c.live ? c.doc.stroke : null;
    if (s && s.layerId === -l.id && s.tiles.has(c.idx)) {
      pass.strokeTex = s.tiles.get(c.idx);
      pass.stroke = s;
      pass.strokeOnMask = true;
      pass.targetTex = c.targetTex;
    }
  }
  const v = l.vmask && (l.vmask.enabled || force) && !c.noMasks ? c.vmasks?.get(l) : undefined;
  if (v) pass.vmask = v[c.idx];
}

const hasMask = (c: Composer, l: Layer) => !c.noMasks && (!!l.mask?.enabled || (!!l.vmask?.enabled && !!c.vmasks?.has(l)));

/** Whether a layer shows anything in the tile. */
function shows(c: Composer, l: Layer): boolean {
  if ((!l.visible && !c.force?.has(l)) || l.opacity <= 0) return false;
  if (l.adjust || l.fill) return true;
  if (l.children) return l.children.some((k) => shows(c, k));
  const fx = c.fx?.get(l);
  if (fx && (fx.under.length || fx.over.length || fx.body)) return true;
  const lf = c.filtered?.get(l);
  if (lf ? lf.tex || lf.tile : l.tiles[c.idx]) return true;
  if (!c.live) return false;
  const { doc, idx } = c;
  const s = doc.stroke;
  const f = doc.floating;
  const adj = doc.adjusting;
  return !!((s && s.layerId === l.id && s.tiles.has(idx) && s.mode !== 2) || (f && f.layerId === l.id && f.tile(idx)) || (adj?.touchesEmpty && adj.layerId === l.id));
}

let fillScratch: WebGLTexture | null = null;

function leafPass(c: Composer, l: Layer): Pass {
  const base = c.base === l;
  const pass: Pass = { tile: l.tiles[c.idx], opacity: base ? 1 : l.opacity, mode: base ? 0 : BLEND_INDEX[l.blend] };
  const f = c.filtered?.get(l);
  if (f) {
    if (f.tex) pass.srcTex = f.tex;
    else pass.tile = f.tile ?? null;
  }
  const fx = c.fx?.get(l);
  if (fx && fx.body !== undefined) {
    // With the effects inside its shape (a stroke in progress still shows over them).
    pass.tile = fx.body;
    pass.srcTex = undefined;
  } else if (l.fill) {
    // Drawn from its settings into a scratch tile, used straight away by the pass.
    fillScratch ??= takeTileTexture();
    renderFill(c.doc, l.fill, c.idx, fillScratch);
    resumePasses();
    pass.srcTex = fillScratch;
    c.passes++;
    return pass;
  }
  if (!c.live) return pass;
  const { doc, idx } = c;
  const s = doc.stroke;
  const strokeTex = s && s.layerId === l.id ? s.tiles.get(idx) : undefined;
  pass.strokeTex = strokeTex;
  pass.stroke = s ?? undefined;
  pass.targetTex = strokeTex ? c.targetTex : null;
  pass.floatTex = doc.floating && doc.floating.layerId === l.id ? doc.floating.tile(idx) : null;
  if (doc.adjusting && doc.adjusting.layerId === l.id) pass.srcTex = c.adjTex;
  return pass;
}

function leafWithMasks(c: Composer, l: Layer): Pass {
  const pass = leafPass(c, l);
  maskInto(c, l, pass);
  return pass;
}

/**
 * Draws the layers of `list` that show, bottom first, over `back`. The last pass goes into `out`
 * when given, else into a temporary texture; the result is returned. `back` is the caller's: it's
 * never given back here, but textures made along the way are.
 */
/** Back to compositing after another program drew (an adjustment layer's). */
function resumePasses() {
  const g = getGpu();
  const { gl } = g;
  gl.useProgram(g.composite.program);
  gl.bindVertexArray(g.quad);
  gl.disable(gl.BLEND);
}

/**
 * An adjustment layer's pass: what's below (`back`) adjusted, faded in by its
 * opacity and masks. Null where it changes nothing (nothing below, or settings
 * that change nothing).
 */
function adjustPass(c: Composer, l: Layer, back: WebGLTexture | null, temps: WebGLTexture[]): Pass | null {
  const a = l.adjust!;
  const d = ADJUST[a.id];
  if (!back || isIdentity(d, a.params, a.lut)) return null;
  const tex = takeTileTexture();
  temps.push(tex);
  adjustBackdrop(c.doc, d, a.params, a.lut, c.idx, back, tex);
  resumePasses();
  c.passes += d.cost ?? 1;
  // Normal mixes towards the adjusted picture, keeping its coverage; other modes blend it over.
  const pass: Pass = { tile: null, srcTex: tex, opacity: l.opacity, mode: BLEND_INDEX[l.blend], lerp: l.blend === "normal" };
  maskInto(c, l, pass);
  return pass;
}

/** A layer's own look for this tile (a group's layers composed on their own) as a pass, its masks on. */
function isolatedPass(c: Composer, l: Layer, temps: WebGLTexture[], back: WebGLTexture | null = null): Pass {
  let pass: Pass;
  if (l.adjust) pass = adjustPass(c, l, back, temps) ?? { tile: null, srcTex: null, opacity: 0, mode: 0 };
  else if (l.children) {
    const inner = composeList(c, l.children, null, null);
    temps.push(inner);
    pass = { tile: null, srcTex: inner, opacity: l.opacity, mode: BLEND_INDEX[l.blend] };
    maskInto(c, l, pass);
  } else pass = leafWithMasks(c, l);
  return pass;
}

/**
 * A clipping group for this tile: the base at full strength, each clipped
 * layer blended over it inside the base's coverage, then the whole drawn as
 * the base (its opacity and blend mode), like Photoshop's "blend clipped
 * layers as group".
 */
function composeClipped(c: Composer, base: Layer, clipped: Layer[], back: WebGLTexture | null, to: WebGLTexture) {
  const temps: WebGLTexture[] = [];
  const basePass = isolatedPass(c, base, temps);
  basePass.opacity = 1;
  basePass.mode = 0;
  let cur: WebGLTexture = takeTileTexture();
  drawPass(null, basePass, cur);
  c.passes++;
  for (const k of clipped) {
    const pass = isolatedPass(c, k, temps, cur);
    pass.clip = true;
    const next = takeTileTexture();
    drawPass(cur, pass, next);
    c.passes++;
    giveTileTexture(cur);
    cur = next;
  }
  const asBase = c.base === base;
  const group = cur;
  withEffects(c, base, back, to, (b, t) => drawPass(b, { tile: null, srcTex: group, opacity: asBase ? 1 : base.opacity, mode: asBase ? 0 : BLEND_INDEX[base.blend] }, t));
  c.passes++;
  giveTileTexture(cur);
  for (const t of temps) giveTileTexture(t);
}

/** The layers of `list` that show here, each with the layers clipped to it that show. */
function clipUnits(c: Composer, list: Layer[]): { layer: Layer; clipped: Layer[] }[] {
  const units: { layer: Layer; clipped: Layer[]; on: boolean }[] = [];
  list.forEach((l, i) => {
    const base = clipBase(list, i);
    const unit = base && units.length && units[units.length - 1].layer === base ? units[units.length - 1] : undefined;
    if (base && unit) {
      if (unit.on && shows(c, l)) unit.clipped.push(l);
    } else if (base) {
      // Its base doesn't show here, so neither does it.
    } else units.push({ layer: l, clipped: [], on: shows(c, l) });
  });
  return units.filter((u) => u.on);
}

/**
 * Composes `list` over `back` into `out`, or into a new texture it returns
 * when `out` is null (never `back` itself, which the caller still owns).
 */
function composeList(c: Composer, list: Layer[], back: WebGLTexture | null, out: WebGLTexture | null): WebGLTexture {
  const units = clipUnits(c, list);
  if (!units.length) {
    // Nothing shows (layers clipped to a base that doesn't): the backdrop as it was.
    const to = out ?? takeTileTexture();
    drawPass(back, { tile: null, srcTex: null, opacity: 0, mode: 0 }, to);
    return to;
  }
  let cur = back;
  units.forEach(({ layer: l, clipped }, i) => {
    const to = out && i === units.length - 1 ? out : takeTileTexture();
    if (clipped.length) composeClipped(c, l, clipped, cur, to);
    else if (l.adjust) {
      const temps: WebGLTexture[] = [];
      drawPass(cur, adjustPass(c, l, cur, temps) ?? { tile: null, srcTex: null, opacity: 0, mode: 0 }, to);
      for (const t of temps) giveTileTexture(t);
      c.passes++;
    } else if (!l.children) {
      withEffects(c, l, cur, to, (b, t) => drawPass(b, leafWithMasks(c, l), t));
      c.passes++;
    } else if (l.passThrough && l.opacity >= 1 && c.base !== l && !hasMask(c, l)) {
      // Its layers blend into what's below as if they weren't in a group.
      composeList(c, l.children, cur, to);
    } else if (l.passThrough && c.base !== l) {
      // Faded (or masked) as a whole, back towards what was below.
      const inner = composeList(c, l.children, cur, null);
      const pass: Pass = { tile: null, srcTex: inner, opacity: l.opacity, mode: 0, lerp: true };
      maskInto(c, l, pass);
      drawPass(cur, pass, to);
      giveTileTexture(inner);
      c.passes++;
    } else {
      // Its layers are drawn on their own, and the result blends in like one layer.
      const inner = composeList(c, l.children, null, null);
      const base = c.base === l;
      const pass: Pass = { tile: null, srcTex: inner, opacity: base ? 1 : l.opacity, mode: base ? 0 : BLEND_INDEX[l.blend] };
      maskInto(c, l, pass);
      drawPass(cur, pass, to);
      giveTileTexture(inner);
      c.passes++;
    }
    if (cur && cur !== back) giveTileTexture(cur);
    cur = to;
  });
  return cur!;
}

/** Composites `list` for tile `idx` into `target`; false when nothing in it shows there. */
function composeInto(c: Composer, list: Layer[], target: WebGLTexture): boolean {
  prepareLiveFilters(c, list);
  prepareEffects(c, list);
  if (!list.some((l) => shows(c, l))) return endComposer(c), false;
  prepareVectorMasks(c, list);
  beginPasses(c.doc, c.idx, c.live && !!c.doc.stroke);
  composeList(c, list, null, target);
  endPasses();
  endComposer(c);
  return true;
}

/** Rebuilds one composite tile. Returns how many layer passes it took. */
export function compositeTile(doc: Doc, idx: number): number {
  const { gl } = getGpu();
  doc.compVersion++;
  const c: Composer = { doc, idx, live: true, passes: 0 };
  const viewed = doc.viewMask ? doc.active : undefined;
  if (viewed && (viewed.mask || viewed.vmask)) return showMaskTile(c, viewed);
  // The preview renders first: it uses a program of its own.
  const adj = doc.adjusting;
  const adjLayer = adj ? doc.layer(adj.layerId) : undefined;
  // An adjustment of a mask: its owner's visibility is what counts.
  if (adj && adjLayer && (adj.layerId < 0 ? doc.shows(adjLayer) : shows(c, adjLayer))) c.adjTex = adj.render(idx);
  const s = doc.stroke;
  // So does the stroke's target.
  c.targetTex = s?.mode === 3 && s.target && s.tiles.has(idx) ? s.target(idx) : null;
  // And live filters, and effects. The Edit stack's solo view shows one layer in place of them all.
  const layers = doc.soloView ?? doc.layers;
  prepareLiveFilters(c, layers);
  prepareEffects(c, layers);
  if (!layers.some((l) => shows(c, l))) {
    endComposer(c);
    if (doc.comp[idx]) freeCompTexture(doc.comp[idx]!);
    doc.comp[idx] = null;
    return 0;
  }
  const comp = (doc.comp[idx] ??= takeCompTexture());
  composeInto(c, layers, comp);
  gl.bindTexture(gl.TEXTURE_2D, comp);
  gl.generateMipmap(gl.TEXTURE_2D);
  return c.passes;
}

/** A composite tile showing a layer's masks in grey (Alt+click on the mask's thumbnail). */
function showMaskTile(c: Composer, layer: Layer): number {
  const { doc, idx } = c;
  const { gl } = getGpu();
  const comp = (doc.comp[idx] ??= takeCompTexture());
  const s = doc.stroke;
  const adj = doc.adjusting;
  if (adj && adj.layerId === -layer.id) c.adjTex = adj.render(idx);
  c.targetTex = s?.mode === 3 && s.target && s.tiles.has(idx) ? s.target(idx) : null;
  c.showMask = layer;
  prepareVectorMasks(c, [layer]);
  beginPasses(doc, idx, !!s);
  const pass: Pass = { tile: null, srcTex: null, opacity: 1, mode: 0, showMask: true };
  maskInto(c, layer, pass, true);
  drawPass(null, pass, comp);
  endPasses();
  gl.bindTexture(gl.TEXTURE_2D, comp);
  gl.generateMipmap(gl.TEXTURE_2D);
  return 1;
}

/** A layer's pixels with its live filters, each tile held once for the caller. */
export function filteredTiles(doc: Doc, layer: Layer): (Tile | null)[] {
  const mix = mixer(doc);
  syncLiveFilters(doc, mix);
  return layer.tiles.map((t, idx) => {
    const r = liveTile(doc, layer, idx, mix);
    return r ? (r.out?.retain() ?? null) : (t?.retain() ?? null);
  });
}

/** `layers` (groups and all) merged for tile `idx` into `target`; false when nothing shows there. */
export function composeLayers(doc: Doc, idx: number, layers: Layer[], target: WebGLTexture): boolean {
  syncLiveFilters(doc, mixer(doc));
  syncLayerEffects(doc);
  return composeInto({ doc, idx, live: false, passes: 0 }, layers, target);
}

/**
 * Layers merged into new tiles: each with its own opacity and blend mode over
 * the ones below, the bottom one as if normal at full opacity when `asBase`.
 * The layers given count as shown even when hidden; those in groups don't.
 */
export function mergeTiles(doc: Doc, layers: Layer[], asBase = true): (Tile | null)[] {
  const out: (Tile | null)[] = new Array(doc.tileCount).fill(null);
  const force = new Set(layers);
  syncLiveFilters(doc, mixer(doc));
  syncLayerEffects(doc);
  for (let idx = 0; idx < doc.tileCount; idx++) {
    const tex = takeTileTexture();
    if (composeInto({ doc, idx, live: false, passes: 0, force, base: asBase ? layers[0] : undefined }, layers, tex)) out[idx] = new Tile(tex).retain();
    else giveTileTexture(tex);
  }
  return out;
}

/**
 * Composites dirty tiles, the ones in `visible` (tile indices) first, until
 * about `budget` layer passes are done. Returns true when tiles are left.
 */
export function processDirty(doc: Doc, visible: number[] | null, budget = 600, ms = Infinity): boolean {
  syncSolo(doc);
  doc.floating?.syncDirect();
  syncVectorMasks(doc);
  syncLiveFilters(doc, mixer(doc));
  syncLayerEffects(doc);
  if (doc.dirty.size === 0) return false;
  let spent = 0;
  const until = performance.now() + ms;
  let order: number[];
  if (!visible) order = [...doc.dirty];
  else if (doc.adjusting || doc.previewing) {
    // A preview marks the same tiles again on every change: oldest first (the set keeps the order
    // tiles were marked in), so the ones at the bottom aren't left behind while a slider moves.
    const shown = new Set(visible);
    const all = [...doc.dirty];
    order = [...all.filter((i) => shown.has(i)), ...all.filter((i) => !shown.has(i))];
  } else order = [...visible.filter((i) => doc.dirty.has(i)), ...[...doc.dirty].filter((i) => !visible.includes(i))];
  for (const idx of order) {
    if (spent >= budget || performance.now() > until) break;
    doc.dirty.delete(idx);
    if (idx >= doc.tileCount) continue;
    spent += compositeTile(doc, idx) + 1 + (doc.adjusting?.cost ?? 0);
  }
  return doc.dirty.size > 0;
}

/** Composites everything that's out of date, however long it takes (before export or reading pixels). */
export function flush(doc: Doc) {
  while (processDirty(doc, null, 100000));
}

/** Brings the whole image up to date before it's read: the Edit stack's solo view ends first. */
export function flushImage(doc: Doc) {
  if (doc.solo) doc.solo = null;
  flush(doc);
}

export interface DrawOptions {
  /** Canvas size in device pixels. */
  width: number;
  height: number;
  dpr: number;
  /** Moves the marching ants. */
  antsPhase?: number;
  quickMask?: boolean;
  checkerLight: [number, number, number];
  checkerDark: [number, number, number];
}

/** Tiles of `doc` that are on screen in `view`. */
export function visibleTiles(doc: Doc, width: number, height: number): number[] {
  const v = doc.view;
  if (!v) return [];
  const x0 = Math.max(0, -v.x / v.zoom);
  const y0 = Math.max(0, -v.y / v.zoom);
  const x1 = Math.min(doc.width, (width - v.x) / v.zoom);
  const y1 = Math.min(doc.height, (height - v.y) / v.zoom);
  if (x1 <= x0 || y1 <= y0) return [];
  return doc.tilesIn(x0, y0, x1, y1);
}

export function drawView(doc: Doc, o: DrawOptions) {
  const { gl } = getGpu();
  bindFrame(gl, o.width, o.height);
  drawScene(doc, o);
  presentFrame(gl);
}

/** The view's picture, ants and all, into the frame drawView binds. */
function drawScene(doc: Doc, o: DrawOptions) {
  const g = getGpu();
  const { gl } = g;
  const v = doc.view;
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  if (!v) return;
  gl.bindVertexArray(g.quad);
  const ox = Math.round(v.x);
  const oy = Math.round(v.y);
  const w = doc.width * v.zoom;
  const h = doc.height * v.zoom;

  // Transparency checkerboard under the image.
  gl.disable(gl.BLEND);
  gl.useProgram(g.checker.program);
  const cu = g.checker.u;
  setQuad(cu, [ox, oy, w, h], [0, 0, 1, 1], [o.width, o.height], -1);
  gl.uniform2f(cu.u_anchor, ox, oy);
  gl.uniform1f(cu.u_size, Math.max(4, Math.round(8 * o.dpr)));
  gl.uniform3f(cu.u_light, ...o.checkerLight);
  gl.uniform3f(cu.u_dark, ...o.checkerDark);
  gl.uniform1f(cu.u_screenH, o.height);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  // The composite, tile by tile.
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.useProgram(g.copy.program);
  const u = g.copy.u;
  gl.uniform1i(u.u_tex, 0);
  gl.uniform1f(u.u_alpha, 1);
  gl.activeTexture(gl.TEXTURE0);
  for (const idx of visibleTiles(doc, o.width, o.height)) {
    const tex = doc.comp[idx];
    if (!tex) continue;
    const r = doc.tileRect(idx);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    setQuad(u, [ox + r.x * v.zoom, oy + r.y * v.zoom, r.w * v.zoom, r.h * v.zoom], [0, 0, r.w / T, r.h / T], [o.width, o.height], -1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  gl.disable(gl.BLEND);
  doc.floating?.drawOnScreen(o.width, o.height);
  if (doc.selection || o.quickMask) drawSelection(doc, doc.selection, o.width, o.height, o.dpr, o.antsPhase ?? 0, !!o.quickMask, doc.floating?.m);
}

// ----- Brush -----

/** A blank (fully transparent) tile. */
function blankTile(): WebGLTexture {
  const { gl } = getGpu();
  const tex = takeTileTexture();
  bindTarget(gl, tex, T, T);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  return tex;
}

/**
 * Draws dabs (x, y, radius, flow, in image pixels; four floats each) into the
 * stroke's coverage tiles. Returns the tiles touched.
 */
/** How dabs are drawn: the tip and what breaks its paint up. */
export interface DabStyle {
  hardness: number;
  /** Hard pixels, no anti-aliasing (the pencil). */
  aliased?: boolean;
  /** "round", "square" or an image tip's id. */
  tip?: string;
  /** How far past its radius a dab may reach. */
  reach?: number;
  grain?: number;
  grainScale?: number;
  dual?: number;
}

const tipTextures = new Map<string, WebGLTexture>();
let blankTip: WebGLTexture | null = null;

/** An image tip on the GPU (one channel, mipmapped so small dabs stay smooth); a blank one when there's none. */
function tipTexture(id: string | null): WebGLTexture {
  const { gl } = getGpu();
  const make = (w: number, h: number, data: Uint8Array) => {
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  };
  const img = id ? tipImage(id) : null;
  if (!img) return (blankTip ??= make(1, 1, new Uint8Array([0])));
  let tex = tipTextures.get(id!);
  if (!tex) {
    tex = make(img.width, img.height, img.data);
    tipTextures.set(id!, tex);
  }
  return tex;
}

/** Forgets an image tip's texture (the tip was removed). */
export function dropTipTexture(id: string) {
  const tex = tipTextures.get(id);
  if (tex) getGpu().gl.deleteTexture(tex);
  tipTextures.delete(id);
}

/**
 * Draws dabs (DAB_STRIDE floats each, image pixels) into the stroke's tiles; returns the tiles drawn
 * into. Coverage builds up in one-channel tiles, or colour in RGBA ones for a stroke in mode 4.
 */
export function drawDabs(doc: Doc, stroke: Stroke, dabs: Float32Array, style: DabStyle): number[] {
  const g = getGpu();
  const { gl } = g;
  const n = dabs.length / DAB_STRIDE;
  if (n === 0) return [];
  const reach = style.reach ?? 1;
  // Which dabs land on which tile.
  const perTile = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const x = dabs[i * DAB_STRIDE];
    const y = dabs[i * DAB_STRIDE + 1];
    const r = dabs[i * DAB_STRIDE + 2] * reach + 1.5;
    for (const idx of doc.tilesIn(x - r, y - r, x + r, y + r)) {
      let list = perTile.get(idx);
      if (!list) perTile.set(idx, (list = []));
      list.push(i);
    }
  }
  const tip = style.tip ?? "round";
  const u = g.dab.u;
  gl.useProgram(g.dab.program);
  gl.bindVertexArray(g.dabVao);
  gl.enable(gl.BLEND);
  if (stroke.rgba) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
  gl.uniform2f(u.u_target, T, T);
  gl.uniform1f(u.u_hardness, style.hardness);
  gl.uniform1i(u.u_aliased, style.aliased ? 1 : 0);
  gl.uniform1f(u.u_reach, reach);
  gl.uniform1i(u.u_tip, tip === "round" ? 0 : tip === "square" ? 1 : 2);
  gl.uniform1f(u.u_grain, style.grain ?? 0);
  gl.uniform1f(u.u_grainScale, style.grainScale ?? 24);
  gl.uniform1f(u.u_dual, style.dual ?? 0);
  gl.uniform1i(u.u_rgba, stroke.rgba ? 1 : 0);
  gl.uniform1i(u.u_tipTex, 0);
  const tipTex = tipTexture(tip === "round" || tip === "square" ? null : tip);
  gl.bindBuffer(gl.ARRAY_BUFFER, g.dabBuffer);
  const sel = doc.selection;
  for (const [idx, list] of perTile) {
    // Nothing selected in this tile: the stroke can't change it (unless it is painting the selection itself).
    if (sel && !sel.tiles[idx] && !stroke.mask) continue;
    let tex = stroke.tiles.get(idx);
    if (!tex) {
      tex = stroke.rgba ? takeTileTexture() : takeMaskTexture();
      bindTarget(gl, tex, T, T);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      stroke.tiles.set(idx, tex);
    } else {
      bindTarget(gl, tex, T, T);
    }
    // Bound after the target: making a texture binds it on the active unit.
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tipTex);
    const data = new Float32Array(list.length * DAB_STRIDE);
    list.forEach((d, j) => data.set(dabs.subarray(d * DAB_STRIDE, (d + 1) * DAB_STRIDE), j * DAB_STRIDE));
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
    const r = doc.tileRect(idx);
    gl.uniform2f(u.u_offset, r.x, r.y);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, list.length);
    doc.dirty.add(idx);
  }
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.disable(gl.BLEND);
  gl.bindVertexArray(null);
  return [...perTile.keys()];
}

/** Bakes the stroke into new tiles for its layer; the caller makes the history step. */
export function bakeStroke(doc: Doc, stroke: Stroke): Map<number, Tile | null> {
  const g = getGpu();
  const { gl } = g;
  const layer = doc.layer(stroke.layerId);
  const out = new Map<number, Tile | null>();
  if (!layer) return out;
  // Targets first: making one uses a program of its own.
  const targets = new Map<number, WebGLTexture | null>();
  if (stroke.mode === 3 && stroke.target) for (const idx of stroke.tiles.keys()) targets.set(idx, stroke.target(idx));
  gl.useProgram(g.merge.program);
  gl.bindVertexArray(g.quad);
  gl.disable(gl.BLEND);
  const u = g.merge.u;
  setQuad(u, [0, 0, T, T], [0, 0, 1, 1], [T, T]);
  gl.uniform1i(u.u_src, 1);
  gl.uniform1i(u.u_stroke, 2);
  gl.uniform1i(u.u_strokeMode, stroke.mode);
  gl.uniform4f(u.u_strokeColor, ...stroke.color);
  gl.uniform1f(u.u_strokeOpacity, stroke.opacity);
  gl.uniform1i(u.u_strokeWet, stroke.wet ? 1 : 0);
  gl.uniform1i(u.u_sel, 3);
  gl.uniform1i(u.u_strokeTarget, 5);
  const sel = doc.selection;
  for (const [idx, mask] of stroke.tiles) {
    const src = layer.tiles[idx];
    if (!src && stroke.mode === 2) continue;
    if (sel && !sel.tiles[idx]) continue;
    const tex = takeTileTexture();
    bindSelection(u, sel, idx);
    bindTarget(gl, tex, T, T);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, src ? src.tex() : null);
    gl.uniform1i(u.u_hasSrc, src ? 1 : 0);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, mask);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, targets.get(idx) ?? null);
    gl.activeTexture(gl.TEXTURE0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    out.set(idx, new Tile(tex));
  }
  gl.activeTexture(gl.TEXTURE5);
  gl.bindTexture(gl.TEXTURE_2D, null);
  gl.activeTexture(gl.TEXTURE0);
  return out;
}

/**
 * Fills the selected part of `layer` with `color` (mode 1) or erases it (mode
 * 2), all of it when nothing is selected. Returns the new tiles for a history step.
 */
export function fillSelection(doc: Doc, layer: Layer, mode: 1 | 2, color: [number, number, number, number]): Map<number, Tile | null> {
  const { gl } = getGpu();
  const stroke: Stroke = { layerId: layer.id, mode, color, opacity: 1, tiles: new Map() };
  const sel = doc.selection;
  for (let idx = 0; idx < doc.tileCount; idx++) {
    if (sel && !sel.tiles[idx]) continue;
    if (mode === 2 && !layer.tiles[idx]) continue;
    const tex = takeMaskTexture();
    bindTarget(gl, tex, T, T);
    gl.clearColor(1, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    stroke.tiles.set(idx, tex);
  }
  const out = bakeStroke(doc, stroke);
  for (const idx of stroke.tiles.keys()) doc.dirty.add(idx);
  releaseStroke(stroke);
  return out;
}

/**
 * Paints `color` into a layer through a coverage mask (red = coverage, FULL = all of a tile), within
 * the selection if there is one. Takes the mask's textures; returns the tiles changed.
 */
export function fillMask(doc: Doc, layer: Layer, mask: (WebGLTexture | null | typeof FULL)[], color: [number, number, number, number]): Map<number, Tile | null> {
  const { gl } = getGpu();
  const stroke: Stroke = { layerId: layer.id, mode: 1, color, opacity: 1, tiles: new Map() };
  const sel = doc.selection;
  mask.forEach((m, idx) => {
    if (!m) return;
    if (sel && !sel.tiles[idx]) {
      if (m !== FULL) giveMaskTexture(m);
      return;
    }
    let tex = m;
    if (tex === FULL) {
      tex = takeMaskTexture();
      bindTarget(gl, tex, T, T);
      gl.clearColor(1, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    stroke.tiles.set(idx, tex);
  });
  const out = bakeStroke(doc, stroke);
  for (const idx of stroke.tiles.keys()) doc.dirty.add(idx);
  releaseStroke(stroke);
  return out;
}

export function releaseStroke(stroke: Stroke) {
  for (const t of stroke.tiles.values()) (stroke.rgba ? giveTileTexture : giveMaskTexture)(t);
  stroke.tiles.clear();
}

// ----- Pixels in and out -----

/** A layer made from an image (or any texture source), placed at (0, 0). */
export function tilesFromImage(doc: Doc, source: TexImageSource | { data: Uint8Array | Uint8ClampedArray; width: number; height: number; premultiplied?: boolean }): (Tile | null)[] {
  const { gl } = getGpu();
  const tiles: (Tile | null)[] = new Array(doc.tileCount).fill(null);
  const raw = "data" in source;
  const sw = raw ? source.width : (source as ImageBitmap).width;
  const sh = raw ? source.height : (source as ImageBitmap).height;
  if (raw && "premultiplied" in source && source.premultiplied) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  if (raw) gl.pixelStorei(gl.UNPACK_ROW_LENGTH, sw);
  for (let idx = 0; idx < doc.tileCount; idx++) {
    const r = doc.tileRect(idx);
    const w = Math.min(r.w, sw - r.x);
    const h = Math.min(r.h, sh - r.y);
    if (w <= 0 || h <= 0) continue;
    const tex = blankTile();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, r.x);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, r.y);
    if (raw) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(source.data.buffer, source.data.byteOffset, source.data.byteLength));
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, source as TexImageSource);
    }
    tiles[idx] = new Tile(tex).retain();
  }
  gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
  gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  return tiles;
}

/**
 * Tiles holding a picture placed with its top-left corner at (ox, oy) in the image (it may hang off the
 * edges); tiles it doesn't reach stay null.
 */
export function tilesFromSource(doc: Doc, source: TexImageSource, sw: number, sh: number, ox: number, oy: number): (Tile | null)[] {
  const { gl } = getGpu();
  const tiles: (Tile | null)[] = new Array(doc.tileCount).fill(null);
  const x0 = Math.max(0, ox);
  const y0 = Math.max(0, oy);
  const x1 = Math.min(doc.width, ox + sw);
  const y1 = Math.min(doc.height, oy + sh);
  if (x1 <= x0 || y1 <= y0) return tiles;
  for (const idx of doc.tilesIn(x0, y0, x1, y1)) {
    const r = doc.tileRect(idx);
    // The part of this tile the picture covers.
    const ax = Math.max(r.x, x0);
    const ay = Math.max(r.y, y0);
    const bx = Math.min(r.x + r.w, x1);
    const by = Math.min(r.y + r.h, y1);
    if (bx <= ax || by <= ay) continue;
    const tex = blankTile();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, ax - ox);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, ay - oy);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, ax - r.x, ay - r.y, bx - ax, by - ay, gl.RGBA, gl.UNSIGNED_BYTE, source);
    tiles[idx] = new Tile(tex).retain();
  }
  gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
  gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  return tiles;
}

/**
 * Tiles holding a picture drawn smaller than it shows (a quick draft), stretched over the image
 * rectangle (x, y, w, h) with smooth filtering; tiles it doesn't reach stay null.
 */
export function tilesFromScaledSource(doc: Doc, source: TexImageSource, sw: number, sh: number, x: number, y: number, w: number, h: number): (Tile | null)[] {
  const g = getGpu();
  const { gl } = g;
  const tiles: (Tile | null)[] = new Array(doc.tileCount).fill(null);
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(doc.width, Math.ceil(x + w));
  const y1 = Math.min(doc.height, Math.ceil(y + h));
  if (x1 <= x0 || y1 <= y0) return tiles;
  gl.activeTexture(gl.TEXTURE0);
  const src = createTexture(gl, sw, sh);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, sw, sh, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.useProgram(g.copy.program);
  gl.bindVertexArray(g.quad);
  gl.disable(gl.BLEND);
  gl.uniform1i(g.copy.u.u_tex, 0);
  gl.uniform1f(g.copy.u.u_alpha, 1);
  for (const idx of doc.tilesIn(x0, y0, x1, y1)) {
    const r = doc.tileRect(idx);
    const tex = blankTile();
    bindTarget(gl, tex, T, T);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src);
    setQuad(g.copy.u, [x - r.x, y - r.y, w, h], [0, 0, 1, 1], [T, T]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    tiles[idx] = new Tile(tex).retain();
  }
  deleteTexture(gl, src);
  return tiles;
}

/** A layer filled with one colour (straight RGBA, 0–255). */
export function solidTiles(doc: Doc, rgba: [number, number, number, number]): (Tile | null)[] {
  const { gl } = getGpu();
  const a = rgba[3] / 255;
  return Array.from({ length: doc.tileCount }, () => {
    const tex = takeTileTexture();
    bindTarget(gl, tex, T, T);
    gl.clearColor((rgba[0] / 255) * a, (rgba[1] / 255) * a, (rgba[2] / 255) * a, a);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return new Tile(tex).retain();
  });
}

/** The flattened image as straight RGBA, row by row from the top. */
export function readComposite(doc: Doc): Uint8ClampedArray {
  flushImage(doc);
  const { gl } = getGpu();
  const out = new Uint8ClampedArray(doc.width * doc.height * 4);
  const buf = new Uint8Array(T * T * 4);
  for (let idx = 0; idx < doc.tileCount; idx++) {
    const tex = doc.comp[idx];
    if (!tex) continue;
    const r = doc.tileRect(idx);
    bindTarget(gl, tex, T, T);
    gl.readPixels(0, 0, r.w, r.h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    for (let row = 0; row < r.h; row++) {
      const src = row * r.w * 4;
      out.set(buf.subarray(src, src + r.w * 4), ((r.y + row) * doc.width + r.x) * 4);
    }
  }
  unpremultiply(out);
  return out;
}

export function unpremultiply(px: Uint8ClampedArray | Uint8Array) {
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a === 0 || a === 255) continue;
    const k = 255 / a;
    px[i] = Math.min(255, Math.round(px[i] * k));
    px[i + 1] = Math.min(255, Math.round(px[i + 1] * k));
    px[i + 2] = Math.min(255, Math.round(px[i + 2] * k));
  }
}

/** One pixel, straight RGBA 0–255: from a layer, or from the composite when `layer` is null. */
export function readPixel(doc: Doc, x: number, y: number, layer: Layer | null): [number, number, number, number] | null {
  x = Math.floor(x);
  y = Math.floor(y);
  if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) return null;
  const idx = Math.floor(y / T) * doc.cols + Math.floor(x / T);
  let tex: WebGLTexture | null;
  if (layer) {
    tex = layer.tiles[idx]?.tex() ?? null;
  } else {
    if (doc.dirty.has(idx)) {
      doc.dirty.delete(idx);
      compositeTile(doc, idx);
    }
    tex = doc.comp[idx];
  }
  if (!tex) return [0, 0, 0, 0];
  const { gl } = getGpu();
  const r = doc.tileRect(idx);
  bindTarget(gl, tex, T, T);
  const px = new Uint8Array(4);
  gl.readPixels(x - r.x, y - r.y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  unpremultiply(px);
  return [px[0], px[1], px[2], px[3]];
}

/**
 * A small picture of a layer (or the composite when `layer` is null), fitted into
 * `maxW` × `maxH`, as straight RGBA. Drawn at twice the size, for the caller to
 * scale down smoothly.
 */
export function thumbnail(doc: Doc, layer: Layer | null, maxW: number, maxH: number): ImageData | null {
  const g = getGpu();
  const { gl } = g;
  const scale = Math.min(maxW / doc.width, maxH / doc.height) * 2;
  const w = Math.max(1, Math.round(doc.width * scale));
  const h = Math.max(1, Math.round(doc.height * scale));
  if (!layer) flush(doc);
  const target = createTexture(gl, w, h);
  bindTarget(gl, target, w, h);
  // A mask is drawn over its fill: white where it shows the layer, black where it hides it.
  const view = layer ? viewOf(layer.id) : null;
  const fill = layer && view ? maskOf(doc.owner(layer), view.kind)?.fill : undefined;
  if (fill !== undefined) gl.clearColor(fill, fill, fill, 1);
  else gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.useProgram(g.copy.program);
  gl.bindVertexArray(g.quad);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.uniform1i(g.copy.u.u_tex, 0);
  gl.uniform1f(g.copy.u.u_alpha, 1);
  gl.activeTexture(gl.TEXTURE0);
  for (let idx = 0; idx < doc.tileCount; idx++) {
    const tex = layer ? layer.tiles[idx]?.tex() : doc.comp[idx];
    if (!tex) continue;
    const r = doc.tileRect(idx);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (layer) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    setQuad(g.copy.u, [r.x * scale, r.y * scale, r.w * scale, r.h * scale], [0, 0, r.w / T, r.h / T], [w, h]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (layer) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  }
  gl.disable(gl.BLEND);
  const px = new Uint8ClampedArray(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  deleteTexture(gl, target);
  unpremultiply(px);
  return new ImageData(px, w, h);
}

// ----- Transforms -----

/** A 2D affine transform as a column-major 3×3 matrix for GLSL. */
export type Affine = [number, number, number, number, number, number];

const apply = (m: Affine, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/**
 * The tiles of `layer` moved through `m` (image pixels to image pixels) onto a
 * grid of `cols` × `rows`, sampled with nearest neighbour: exact for flips and
 * quarter turns. Tiles that end up empty are left out.
 */
export function transformTiles(doc: Doc, layer: Layer, m: Affine, cols: number, rows: number): (Tile | null)[] {
  const g = getGpu();
  const { gl } = g;
  const out: (Tile | null)[] = new Array(cols * rows).fill(null);
  const sources = new Map<number, number[]>();
  layer.tiles.forEach((t, idx) => {
    if (!t) return;
    const r = doc.tileRect(idx);
    const pts = [apply(m, r.x, r.y), apply(m, r.x + T, r.y), apply(m, r.x, r.y + T), apply(m, r.x + T, r.y + T)];
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const c0 = Math.max(0, Math.floor(Math.min(...xs) / T));
    const c1 = Math.min(cols - 1, Math.floor((Math.max(...xs) - 1) / T));
    const r0 = Math.max(0, Math.floor(Math.min(...ys) / T));
    const r1 = Math.min(rows - 1, Math.floor((Math.max(...ys) - 1) / T));
    for (let rr = r0; rr <= r1; rr++)
      for (let cc = c0; cc <= c1; cc++) {
        const d = rr * cols + cc;
        if (!sources.has(d)) sources.set(d, []);
        sources.get(d)!.push(idx);
      }
  });
  gl.useProgram(g.xform.program);
  gl.bindVertexArray(g.quad);
  gl.disable(gl.BLEND);
  const u = g.xform.u;
  gl.uniform1i(u.u_tex, 0);
  gl.uniform1f(u.u_alpha, 1);
  gl.uniform2f(u.u_target, T, T);
  gl.uniformMatrix3fv(u.u_m, false, [m[0], m[1], 0, m[2], m[3], 0, m[4], m[5], 1]);
  gl.activeTexture(gl.TEXTURE0);
  for (const [d, list] of sources) {
    const tex = blankTile();
    gl.uniform2f(u.u_offset, (d % cols) * T, Math.floor(d / cols) * T);
    for (const s of list) {
      const r = doc.tileRect(s);
      gl.bindTexture(gl.TEXTURE_2D, layer.tiles[s]!.tex());
      gl.uniform4f(u.u_src, r.x, r.y, T, T);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    out[d] = new Tile(tex).retain();
  }
  return out;
}
