/*
 * Live filters: filters kept on a layer and run again whenever its pixels or
 * the filters change.
 *
 * Each layer's result is cached as tiles. The last filter runs a tile at a
 * time as the compositor asks for it, within the frame budget, so a change
 * shows at once and the picture catches up over a few frames; the filters
 * before it (rare) run whole when something changes. After a change only the
 * tiles the filters can reach from it run again. The filter session (a copy
 * of the layer on the GPU) is kept only until every tile is done.
 */

import type { BlendMode } from "./blend";
import { giveTileTexture, T, takeTileTexture } from "./context";
import type { Doc, Layer, LayerMask, LiveFilter } from "./document";
import { FilterSession } from "./filter";
import { FILTER } from "./filters";
import { Tile } from "./tile";

/** Blends `src` over `back` (normal mixes towards it), faded by `opacity` and `mask`, into `to`. */
export type Mix = (idx: number, back: WebGLTexture | null, src: WebGLTexture | null, opacity: number, blend: BlendMode, mask: LayerMask | null, to: WebGLTexture) => void;

interface Live {
  doc: Doc;
  filters: LiveFilter[];
  width: number;
  height: number;
  /** The layer's tiles it was made from. */
  src: (Tile | null)[];
  /** Each filter's result but the last's (enabled ones only), whole. */
  stages: (Tile | null)[][];
  /** The filters' mask as it was: its tiles, fill and whether it's on. */
  mask: { tiles: (Tile | null)[]; fill: number; on: boolean } | null;
  session: FilterSession | null | "failed";
  /** The last filter's result, blended as it says; undefined where not made yet. */
  full: (Tile | null | undefined)[];
  /** `full` through the filters' mask. */
  out: (Tile | null | undefined)[];
  /** Tiles of `out` not made yet. */
  left: number;
}

const cache = new Map<Layer, Live>();

const enabled = (layer: Layer) => layer.filters?.filter((f) => f.enabled) ?? [];

/** Whether the layer shows with live filters now (they're on, and it isn't being moved or previewed). */
export function hasLiveFilters(doc: Doc, layer: Layer): boolean {
  return enabled(layer).length > 0 && doc.floating?.layerId !== layer.id && doc.adjusting?.layerId !== layer.id;
}

const release = (tiles: (Tile | null | undefined)[]) => tiles.forEach((t) => t?.release());

function disposeSession(l: Live) {
  if (l.session && l.session !== "failed") l.session.dispose();
  l.session = null;
}

function drop(layer: Layer) {
  const l = cache.get(layer);
  if (!l) return;
  release(l.full);
  release(l.out);
  l.stages.forEach(release);
  disposeSession(l);
  cache.delete(layer);
}

function session(doc: Doc, layer: Layer, tiles: (Tile | null)[], f: LiveFilter): FilterSession | null {
  try {
    return new FilterSession(doc, { ...layer, tiles }, FILTER[f.id], f.params, f.colours, true);
  } catch {
    return null;
  }
}

/** Tiles within `reach` pixels of those in `from` (all for Infinity). */
export function spread(doc: Doc, from: Set<number>, reach: number): Set<number> {
  if (!from.size || reach <= 0) return from;
  if (!Number.isFinite(reach)) return new Set(Array.from({ length: doc.tileCount }, (_, i) => i));
  const r = Math.ceil(reach / T);
  const out = new Set<number>();
  for (const idx of from) {
    const tx = idx % doc.cols;
    const ty = Math.floor(idx / doc.cols);
    for (let y = Math.max(0, ty - r); y <= Math.min(doc.rows - 1, ty + r); y++) for (let x = Math.max(0, tx - r); x <= Math.min(doc.cols - 1, tx + r); x++) out.add(y * doc.cols + x);
  }
  return out;
}

/** One filter's tile: filtered and blended with what it filtered. Held once for the caller, or null. */
function filterTile(s: FilterSession | null, f: LiveFilter, idx: number, input: Tile | null, mix: Mix): Tile | null {
  if (!s || !s.active || !s.affects(idx)) return input?.retain() ?? null;
  const tex = takeTileTexture();
  s.render(idx, tex);
  if (f.opacity >= 1 && f.blend === "normal") return new Tile(tex).retain();
  const out = takeTileTexture();
  mix(idx, input?.tex() ?? null, tex, f.opacity, f.blend, null, out);
  giveTileTexture(tex);
  return new Tile(out).retain();
}

/**
 * Runs the filters before the last again on the tiles in `changed` (all when null) and those
 * they reach; returns the tiles of the last one's input that changed (null: all).
 */
function runStages(doc: Doc, layer: Layer, l: Live, changed: Set<number> | null, mix: Mix): Set<number> | null {
  let input = l.src;
  let todo = changed;
  enabled(layer)
    .slice(0, -1)
    .forEach((f, k) => {
      const s = session(doc, layer, input, f);
      try {
        const stage = l.stages[k] ?? new Array<Tile | null>(doc.tileCount).fill(null);
        todo = todo && s ? spread(doc, todo, s.reach) : null;
        for (let idx = 0; idx < doc.tileCount; idx++) {
          if (todo && !todo.has(idx)) continue;
          const next = filterTile(s, f, idx, input[idx], mix);
          stage[idx]?.release();
          stage[idx] = next;
        }
        l.stages[k] = stage;
        input = stage;
      } finally {
        s?.dispose();
      }
    });
  return todo;
}

/** The last filter's input. */
const lastInput = (layer: Layer, l: Live) => l.stages[enabled(layer).length - 2] ?? l.src;

function snapshotMask(layer: Layer): Live["mask"] {
  const m = layer.filterMask;
  return m ? { tiles: m.tiles.slice(), fill: m.fill, on: m.enabled } : null;
}

/** Marks tile `idx` to be made again (its filtering too with `full`, else only the masking); true if it had been made. */
function forget(l: Live, idx: number, full: boolean): boolean {
  const had = l.out[idx] !== undefined;
  if (had) l.left++;
  l.out[idx]?.release();
  l.out[idx] = undefined;
  if (full) {
    l.full[idx]?.release();
    l.full[idx] = undefined;
  }
  return had;
}

/**
 * Brings each layer's result up to date with its pixels, filters and mask, marking the tiles that
 * change. Results of layers no longer in the document are freed.
 */
export function syncLiveFilters(doc: Doc, mix: Mix) {
  const layers = new Set(doc.renderLayers);
  for (const [layer, l] of [...cache]) if (l.doc === doc && !layers.has(layer)) drop(layer);
  for (const layer of layers) {
    if (!enabled(layer).length) {
      drop(layer);
      continue;
    }
    let l = cache.get(layer);
    if (l && l.filters !== layer.filters) retune(doc, layer, l);
    if (l && (l.filters !== layer.filters || l.width !== doc.width || l.height !== doc.height || l.src.length !== layer.tiles.length)) {
      drop(layer);
      l = undefined;
    }
    if (!l) {
      const n = doc.tileCount;
      l = { doc, filters: layer.filters!, width: doc.width, height: doc.height, src: layer.tiles.slice(), stages: [], mask: snapshotMask(layer), session: null, full: new Array(n).fill(undefined), out: new Array(n).fill(undefined), left: n };
      cache.set(layer, l);
      runStages(doc, layer, l, null, mix);
      doc.markAllDirty();
      continue;
    }
    // New pixels (a stroke is shown over the filtered ones until it's baked in, so it changes nothing yet).
    const changed = new Set<number>();
    layer.tiles.forEach((t, i) => t !== l!.src[i] && changed.add(i));
    if (changed.size) {
      l.src = layer.tiles.slice();
      const stages = runStages(doc, layer, l, changed, mix);
      // The last filter's session takes the new pixels (or one is made): it says how far the filter
      // reaches, and makes the tiles next.
      const filters = enabled(layer);
      const input = lastInput(layer, l);
      let s: FilterSession | null;
      if (l.session && l.session !== "failed") {
        s = l.session;
        s.update(input, stages ?? input.keys());
      } else {
        s = session(doc, layer, input, filters[filters.length - 1]);
        l.session = s ?? "failed";
      }
      const redo = stages ? spread(doc, stages, s?.reach ?? 0) : null;
      for (let idx = 0; idx < doc.tileCount; idx++) {
        if (redo && !redo.has(idx)) continue;
        forget(l, idx, true);
        doc.dirty.add(idx);
      }
    }
    // The mask: the tiles painted on, or all when its fill or switch changed.
    const was = l.mask;
    const now = snapshotMask(layer);
    if (!was || !now || was.fill !== now.fill || was.on !== now.on) {
      if (was?.on || now?.on) for (let idx = 0; idx < doc.tileCount; idx++) if (forget(l, idx, false)) doc.dirty.add(idx);
    } else now.tiles.forEach((t, idx) => t !== was.tiles[idx] && forget(l, idx, false) && doc.dirty.add(idx));
    l.mask = now;
    // Done, and another layer is being worked on: the session goes.
    if (l.left === 0 && doc.active !== layer) disposeSession(l);
  }
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Only the last filter's values or blending changed (a slider in its dialog), on the same pixels:
 * its session takes the new values and every tile is made again, without copying the layer anew.
 */
function retune(doc: Doc, layer: Layer, l: Live): boolean {
  const was = l.filters.filter((f) => f.enabled);
  const now = enabled(layer);
  const n = now.length;
  if (!n || was.length !== n || l.width !== doc.width || l.height !== doc.height || l.src.length !== layer.tiles.length) return false;
  if (layer.tiles.some((t, i) => t !== l.src[i])) return false;
  for (let i = 0; i < n - 1; i++) if (!same(was[i], now[i])) return false;
  const a = was[n - 1];
  const b = now[n - 1];
  if (a.id !== b.id || !same(a.colours, b.colours)) return false;
  if (l.session && l.session !== "failed") l.session.set(b.params);
  else l.session = null;
  l.filters = layer.filters!;
  for (let idx = 0; idx < doc.tileCount; idx++) {
    forget(l, idx, true);
    doc.dirty.add(idx);
  }
  return true;
}

const masked = (m: LayerMask | undefined): m is LayerMask => !!m && m.enabled && (m.fill < 1 || m.tiles.some(Boolean));

/**
 * The layer's tile `idx` with its filters (made now if needed): the result, the filters' result
 * before their mask, and the GPU work it took (in compositing passes). Undefined when the layer
 * shows as it is.
 */
export function liveTile(doc: Doc, layer: Layer, idx: number, mix: Mix): { out: Tile | null; full: Tile | null; cost: number } | undefined {
  if (!hasLiveFilters(doc, layer)) return undefined;
  const l = cache.get(layer);
  // Not synced yet: as it is, until the next frame.
  if (!l || l.filters !== layer.filters || l.src.length !== layer.tiles.length) return undefined;
  let cost = 0;
  let full = l.full[idx];
  if (full === undefined) {
    const filters = enabled(layer);
    const input = lastInput(layer, l);
    if (l.session === null) l.session = session(doc, layer, input, filters[filters.length - 1]) ?? "failed";
    const s = l.session === "failed" ? null : l.session;
    full = l.full[idx] = filterTile(s, filters[filters.length - 1], idx, input[idx], mix);
    cost += (s?.cost ?? 0) + 1;
  }
  let out = l.out[idx];
  if (out === undefined) {
    const m = layer.filterMask;
    const own = l.src[idx];
    if (!masked(m) || full === own || (!m.tiles[idx] && m.fill === 1)) out = full?.retain() ?? null;
    else if (!m.tiles[idx] && m.fill === 0) out = own?.retain() ?? null;
    else {
      const tex = takeTileTexture();
      mix(idx, own?.tex() ?? null, full?.tex() ?? null, 1, "normal", m, tex);
      out = new Tile(tex).retain();
      cost++;
    }
    l.out[idx] = out;
    // Every tile made: the session's copy of the layer isn't needed any more, unless it's the
    // layer being worked on (making one again takes a while).
    if (--l.left === 0 && doc.active !== layer) disposeSession(l);
  }
  return { out, full, cost };
}

/**
 * The layer's tile `idx` with its filters as a dialog changes them: rendered into `to` for this
 * frame only (nothing is kept, as the values change on every step). False where it shows as it is.
 * Returns the GPU work it took, in compositing passes.
 */
export function previewTile(doc: Doc, layer: Layer, idx: number, mix: Mix, to: WebGLTexture, temp: () => WebGLTexture): number | false {
  if (!hasLiveFilters(doc, layer)) return false;
  const l = cache.get(layer);
  if (!l || l.filters !== layer.filters || l.src.length !== layer.tiles.length) return false;
  const filters = enabled(layer);
  const f = filters[filters.length - 1];
  const input = lastInput(layer, l);
  if (l.session === null) l.session = session(doc, layer, input, f) ?? "failed";
  const s = l.session === "failed" ? null : l.session;
  const own = l.src[idx];
  const m = layer.filterMask;
  const maskHere = masked(m) && (m.tiles[idx] || m.fill < 1);
  let cost = 1;
  // The last filter, blended as it says, into `full` (`to` itself when nothing else follows).
  const blends = f.opacity < 1 || f.blend !== "normal";
  let full: WebGLTexture | null;
  if (!s || !s.active || !s.affects(idx)) full = input[idx]?.tex() ?? null;
  else {
    full = blends || maskHere ? temp() : to;
    s.render(idx, full);
    cost += s.cost;
    if (blends) {
      const blended = maskHere ? temp() : to;
      mix(idx, input[idx]?.tex() ?? null, full, f.opacity, f.blend, null, blended);
      full = blended;
      cost++;
    }
  }
  if (maskHere) {
    mix(idx, own?.tex() ?? null, full, 1, "normal", m!, to);
    cost++;
  } else if (full !== to) {
    mix(idx, null, full, 1, "normal", null, to);
    cost++;
  }
  return cost;
}

/**
 * The session the layer's last live filter runs in, made now if needed (null until the layer has
 * been synced with its filters). For a dialog's pane: good until the layer next changes.
 */
export function liveSession(doc: Doc, layer: Layer): FilterSession | null {
  const l = cache.get(layer);
  if (!l || l.filters !== layer.filters || !hasLiveFilters(doc, layer)) return null;
  if (l.session === null) {
    const filters = enabled(layer);
    l.session = session(doc, layer, lastInput(layer, l), filters[filters.length - 1]) ?? "failed";
  }
  return l.session === "failed" ? null : l.session;
}

/** The tiles results hold, so they aren't counted as unused. */
export function liveFilterTiles(into: Set<Tile>) {
  for (const l of cache.values()) {
    for (const t of l.out) if (t) into.add(t);
    for (const t of l.full) if (t) into.add(t);
    for (const s of l.stages) for (const t of s) if (t) into.add(t);
  }
}

/** Frees the results of a document's layers (it's closing). */
export function dropLiveFilters(doc: Doc) {
  for (const [layer, l] of [...cache]) if (l.doc === doc) drop(layer);
}
