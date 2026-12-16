/*
 * Healing: copies texture from a source onto the area painted, then corrects its colour and light so it
 * blends with what surrounds the area. The correction is the difference between the destination and the
 * source just outside the painted area, spread smoothly across the inside (push-pull interpolation, a
 * fast stand-in for solving the membrane equation). Spot healing also picks the source itself: the
 * nearby patch whose surroundings match best.
 *
 * Everything here works on one rectangle of premultiplied RGBA bytes, row by row, on the CPU: healed
 * areas are brush-sized, and the result goes back to the GPU as the stroke's target.
 */

export interface Region {
  w: number;
  h: number;
}

/**
 * Fills in `values` (n channels per pixel) where `weight` is 0 from the pixels where it's 1, smoothly:
 * averages are pulled down a pyramid, then pushed back up into the gaps. Returns a new array.
 */
export function pushPull(values: Float32Array, weight: Float32Array, w: number, h: number, n: number): Float32Array {
  // Level 0: values times weight, and the weight.
  const levels: { v: Float32Array; wt: Float32Array; w: number; h: number }[] = [];
  let v = new Float32Array(values.length);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < n; c++) v[i * n + c] = values[i * n + c] * weight[i];
  let wt = Float32Array.from(weight);
  let lw = w;
  let lh = h;
  levels.push({ v, wt, w: lw, h: lh });
  // Pull: halve until one pixel is left, summing in 2×2 blocks; the weight caps at 1 so a full pixel stays exact.
  const acc = new Float32Array(n);
  while (lw > 1 || lh > 1) {
    const nw = Math.max(1, (lw + 1) >> 1);
    const nh = Math.max(1, (lh + 1) >> 1);
    const nv = new Float32Array(nw * nh * n);
    const nwt = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        let sw = 0;
        acc.fill(0);
        for (let dy = 0; dy < 2; dy++) {
          const sy = 2 * y + dy;
          if (sy >= lh) continue;
          for (let dx = 0; dx < 2; dx++) {
            const sx = 2 * x + dx;
            if (sx >= lw) continue;
            const i = sy * lw + sx;
            sw += wt[i];
            for (let c = 0; c < n; c++) acc[c] += v[i * n + c];
          }
        }
        const j = y * nw + x;
        // Stored normalised to weight min(1, sum): the average times its trust.
        const k = sw > 0 ? Math.min(1, sw) / sw : 0;
        for (let c = 0; c < n; c++) nv[j * n + c] = acc[c] * k;
        nwt[j] = Math.min(1, sw);
      }
    }
    v = nv;
    wt = nwt;
    lw = nw;
    lh = nh;
    levels.push({ v, wt, w: lw, h: lh });
  }
  // Push: from the top down, each level's gaps take the level above (bilinear), as far as they lack weight.
  for (let l = levels.length - 2; l >= 0; l--) {
    const up = levels[l + 1];
    const cur = levels[l];
    const est = new Float32Array(n);
    for (let y = 0; y < cur.h; y++) {
      for (let x = 0; x < cur.w; x++) {
        const i = y * cur.w + x;
        const a = cur.wt[i];
        if (a >= 1) continue;
        // Bilinear from the coarser level, whose pixel centres sit at (2x + 0.5) here.
        const fx = Math.min(up.w - 1, Math.max(0, (x - 0.5) / 2));
        const fy = Math.min(up.h - 1, Math.max(0, (y - 0.5) / 2));
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const x1 = Math.min(up.w - 1, x0 + 1);
        const y1 = Math.min(up.h - 1, y0 + 1);
        const tx = fx - x0;
        const ty = fy - y0;
        for (let c = 0; c < n; c++) {
          const p = (yy: number, xx: number) => up.v[(yy * up.w + xx) * n + c];
          est[c] = (p(y0, x0) * (1 - tx) + p(y0, x1) * tx) * (1 - ty) + (p(y1, x0) * (1 - tx) + p(y1, x1) * tx) * ty;
        }
        // The level above is complete (weight 1) after its own push.
        for (let c = 0; c < n; c++) cur.v[i * n + c] = cur.v[i * n + c] + (1 - a) * est[c];
        cur.wt[i] = 1;
      }
    }
  }
  return levels[0].v;
}

/**
 * Heals `src` (the source, already moved into place) into `dst` over the pixels where `mask` is above 0,
 * all w × h premultiplied RGBA bytes: the source plus a smooth correction that matches the destination
 * round the edge. Returns the healed pixels for the whole rectangle (outside the mask: the destination).
 */
export function heal(dst: Uint8Array | Uint8ClampedArray, src: Uint8Array | Uint8ClampedArray, mask: Uint8Array, w: number, h: number): Uint8ClampedArray {
  const n = w * h;
  const diff = new Float32Array(n * 4);
  const weight = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (mask[i] > 0) continue;
    weight[i] = 1;
    for (let c = 0; c < 4; c++) diff[i * 4 + c] = dst[i * 4 + c] - src[i * 4 + c];
  }
  const corr = pushPull(diff, weight, w, h, 4);
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    if (mask[i] === 0) {
      for (let c = 0; c < 4; c++) out[i * 4 + c] = dst[i * 4 + c];
      continue;
    }
    const a = Math.min(255, Math.max(0, src[i * 4 + 3] + corr[i * 4 + 3]));
    out[i * 4 + 3] = a;
    // Premultiplied: colour can't pass alpha.
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.min(a, Math.max(0, src[i * 4 + c] + corr[i * 4 + c]));
  }
  return out;
}

/**
 * Where spot healing takes its source from: of the offsets tried round the painted area, the one whose
 * pixels just outside the area best match the destination's there (and whose own source area holds no
 * painted pixel). `img` is premultiplied RGBA covering `w` × `h`; `mask` marks the area in the middle.
 * Returns the offset to read from, or null when nothing fits inside the rectangle.
 */
export function findSource(img: Uint8Array | Uint8ClampedArray, mask: Uint8Array, w: number, h: number): [number, number] | null {
  // The painted area's box, and a ring round it.
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (mask[y * w + x]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const ringW = Math.max(3, Math.round(Math.max(bw, bh) * 0.25));
  // Pixels to compare: in the ring (outside the area, near it), sampled at most ~4000 of them.
  const ring: number[] = [];
  const area: number[] = [];
  const stride = Math.max(1, Math.round(Math.sqrt(((bw + 2 * ringW) * (bh + 2 * ringW)) / 4000)));
  for (let y = Math.max(0, y0 - ringW); y <= Math.min(h - 1, y1 + ringW); y += stride) {
    for (let x = Math.max(0, x0 - ringW); x <= Math.min(w - 1, x1 + ringW); x += stride) {
      if (mask[y * w + x]) area.push(x, y);
      else ring.push(x, y);
    }
  }
  if (!ring.length) return null;
  const size = Math.max(bw, bh);
  let best: [number, number] | null = null;
  let bestScore = Infinity;
  for (const dist of [1.15, 1.5, 2]) {
    const d = size * dist + ringW;
    for (let k = 0; k < 16; k++) {
      const ang = (k / 16) * Math.PI * 2;
      const dx = Math.round(Math.cos(ang) * d);
      const dy = Math.round(Math.sin(ang) * d);
      // The source box and its ring must sit inside the rectangle, clear of the painted area.
      if (x0 - ringW + dx < 0 || y0 - ringW + dy < 0 || x1 + ringW + dx >= w || y1 + ringW + dy >= h) continue;
      let clash = false;
      for (let i = 0; i < area.length && !clash; i += 2) if (mask[(area[i + 1] + dy) * w + area[i] + dx]) clash = true;
      if (clash) continue;
      let score = 0;
      for (let i = 0; i < ring.length; i += 2) {
        const a = (ring[i + 1] * w + ring[i]) * 4;
        const b = ((ring[i + 1] + dy) * w + ring[i] + dx) * 4;
        for (let c = 0; c < 4; c++) {
          const e = img[a + c] - img[b + c];
          score += e * e;
        }
      }
      // A slight preference for near sources, which tend to match in light and texture.
      score *= 1 + 0.15 * dist;
      if (score < bestScore) {
        bestScore = score;
        best = [dx, dy];
      }
    }
  }
  return best;
}
