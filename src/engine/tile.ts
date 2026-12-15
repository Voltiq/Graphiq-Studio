/*
 * A tile: 512 × 512 premultiplied RGBA pixels, on the GPU or, once spilled to
 * make room, in memory. Tiles never change after they're made: an edit renders
 * into a new tile, so the old one can stay in the undo history as it is, and
 * undo is just putting the old tile back. Layers and history entries share
 * tiles and count references; a tile frees itself when the last one goes.
 */

import { getGpu, giveTileTexture, T, takeTileTexture } from "./context";
import { bindTarget } from "./gl";

let liveTiles = new Set<Tile>();

export class Tile {
  private texture: WebGLTexture | null;
  private bytes: Uint8Array | null = null;
  private refs = 0;
  /** When it was last needed on the GPU, for spilling the least recently used first. */
  used = performance.now();

  constructor(texture: WebGLTexture) {
    this.texture = texture;
    liveTiles.add(this);
  }

  get onGpu(): boolean {
    return this.texture !== null;
  }

  /** The texture to draw with, brought back from memory if it was spilled. */
  tex(): WebGLTexture {
    this.used = performance.now();
    if (!this.texture) {
      const { gl } = getGpu();
      const tex = takeTileTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, T, T, gl.RGBA, gl.UNSIGNED_BYTE, this.bytes!);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      this.texture = tex;
      this.bytes = null;
    }
    return this.texture;
  }

  /** Moves the pixels to memory and gives the texture back. */
  spill() {
    if (!this.texture) return;
    const { gl } = getGpu();
    bindTarget(gl, this.texture, T, T);
    const bytes = new Uint8Array(T * T * 4);
    gl.readPixels(0, 0, T, T, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    this.bytes = bytes;
    giveTileTexture(this.texture);
    this.texture = null;
  }

  retain(): this {
    this.refs++;
    return this;
  }

  release() {
    this.refs--;
    if (this.refs > 0) return;
    if (this.texture) giveTileTexture(this.texture);
    this.texture = null;
    this.bytes = null;
    liveTiles.delete(this);
  }
}

/** Tiles on the GPU right now. */
export function gpuTileCount(): number {
  let n = 0;
  for (const t of liveTiles) if (t.onGpu) n++;
  return n;
}

/**
 * Keeps at most `budget` tiles on the GPU: the ones least recently drawn that
 * no layer holds (only the history does) go to memory first.
 */
export function enforceBudget(budget: number, inUse: Set<Tile>) {
  let onGpu = 0;
  const candidates: Tile[] = [];
  for (const t of liveTiles) {
    if (!t.onGpu) continue;
    onGpu++;
    if (!inUse.has(t)) candidates.push(t);
  }
  if (onGpu <= budget) return;
  candidates.sort((a, b) => a.used - b.used);
  for (const t of candidates) {
    if (onGpu <= budget) break;
    t.spill();
    onGpu--;
  }
}

/** For tests. */
export function resetTiles() {
  liveTiles = new Set();
}
