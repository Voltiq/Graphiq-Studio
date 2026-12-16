/*
 * Brush previews: a short S-shaped stroke drawn on a 2D canvas, the way the brush would paint it, for the
 * presets panel and the brush settings. Drawn on the CPU (they're small), with the same dab path and
 * dynamics as real strokes; the tip shapes follow the dab shader.
 */

import { DabPath } from "../engine/brush";
import { DAB_STRIDE, Dynamics, type BrushShape } from "../engine/dynamics";
import { tipImage } from "../engine/tips";

export interface PreviewBrush {
  size: number;
  hardness: number;
  flow: number;
  spacing: number;
  pressureSize: boolean;
  shape: BrushShape;
}

const TIP = 64;

function falloff(d: number, r: number, hardness: number) {
  const edge = Math.min(1, Math.max(0, r - d + 0.5));
  if (hardness >= 0.995) return edge;
  const inner = r * hardness;
  const t = Math.min(1, Math.max(0, (d - inner) / (r + 0.5 - inner)));
  return edge * (1 - t * t * (3 - 2 * t));
}

/** The tip as a TIP × TIP canvas: white, its alpha the coverage, before turning and squashing. */
function tipCanvas(shape: BrushShape, hardness: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = TIP;
  const g = c.getContext("2d")!;
  const img = g.createImageData(TIP, TIP);
  const r = TIP / 2 - 1;
  const image = shape.tip !== "round" && shape.tip !== "square" ? tipImage(shape.tip) : null;
  for (let y = 0; y < TIP; y++)
    for (let x = 0; x < TIP; x++) {
      const u = x + 0.5 - TIP / 2;
      const v = y + 0.5 - TIP / 2;
      let a: number;
      if (image) {
        const sx = Math.min(image.width - 1, Math.floor(((x + 0.5) / TIP) * image.width));
        const sy = Math.min(image.height - 1, Math.floor(((y + 0.5) / TIP) * image.height));
        a = image.data[sy * image.width + sx] / 255;
      } else if (shape.tip === "square") a = falloff(Math.max(Math.abs(u), Math.abs(v)), r, hardness);
      else a = falloff(Math.hypot(u, v), r, hardness);
      const i = (y * TIP + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = Math.round(a * 255);
    }
  g.putImageData(img, 0, 0);
  return c;
}

function hash(x: number, y: number) {
  let px = (x * 123.34) % 1;
  let py = (y * 456.21) % 1;
  if (px < 0) px += 1;
  if (py < 0) py += 1;
  const d = px * (px + 45.32) + py * (py + 45.32);
  px += d;
  py += d;
  return (((px * py) % 1) + 1) % 1;
}

function vnoise(x: number, y: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash(xi, yi);
  const b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1);
  const d = hash(xi + 1, yi + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** Draws the brush's preview stroke into `canvas` (sized by CSS), in `color` (CSS rgb components 0–255). */
export function drawBrushPreview(canvas: HTMLCanvasElement, b: PreviewBrush, color: [number, number, number]) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d")!;
  g.clearRect(0, 0, w, h);
  // The stroke at a size that fits: big brushes shrink, everything scales with it.
  const size = Math.max(3 * dpr, Math.min(b.size * dpr, h * 0.5));
  const k = size / b.size;
  const path = new DabPath({ size, hardness: b.hardness, flow: b.flow, spacing: b.spacing, smoothing: 0, pressureSize: b.pressureSize, pressureFlow: false, aliased: false });
  const shape: BrushShape = { ...b.shape, grainScale: b.shape.grainScale * k, dual: b.shape.dual * k };
  const dyn = new Dynamics(shape, [color[0] / 255, color[1] / 255, color[2] / 255], 7);
  const pts: number[] = [];
  const x0 = size * 0.7;
  const x1 = w - size * 0.7;
  const N = 64;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const p = b.pressureSize ? Math.max(0.15, Math.sin(Math.PI * t)) : 1;
    path.add(x0 + (x1 - x0) * t, h / 2 - Math.sin(t * Math.PI * 2) * (h / 2 - size * 0.6) * 0.75, p, pts);
  }
  const dabs = dyn.apply(pts);
  const tip = tipCanvas(b.shape, b.hardness);
  const tint = document.createElement("canvas");
  tint.width = tint.height = TIP;
  const tg = tint.getContext("2d")!;
  const layer = document.createElement("canvas");
  layer.width = w;
  layer.height = h;
  const lg = layer.getContext("2d")!;
  let last = "";
  for (let i = 0; i < dabs.length; i += DAB_STRIDE) {
    const [x, y, r, flow, angle, roundness] = dabs.subarray(i, i + 6);
    const css = `rgb(${Math.round(dabs[i + 8] * 255)},${Math.round(dabs[i + 9] * 255)},${Math.round(dabs[i + 10] * 255)})`;
    if (css !== last) {
      tg.globalCompositeOperation = "copy";
      tg.drawImage(tip, 0, 0);
      tg.globalCompositeOperation = "source-in";
      tg.fillStyle = css;
      tg.fillRect(0, 0, TIP, TIP);
      last = css;
    }
    lg.save();
    lg.translate(x, y);
    lg.rotate(-angle);
    lg.scale(1, roundness);
    lg.globalAlpha = flow;
    lg.drawImage(tint, -r, -r, 2 * r, 2 * r);
    lg.restore();
  }
  // Grain, the dual brush's dots and wet edges work on the stroke as a whole.
  const s = shape;
  if (s.grain > 0 || s.dual > 0 || s.wet) {
    const img = lg.getImageData(0, 0, w, h);
    const d = img.data;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (!d[i + 3]) continue;
        let m = 1;
        if (s.grain > 0) {
          const gx = x / Math.max(1, s.grainScale);
          const gy = y / Math.max(1, s.grainScale);
          const n = vnoise(gx, gy) * 0.55 + vnoise(gx * 2.7 + 13.1, gy * 2.7 + 13.1) * 0.3 + vnoise(gx * 7.3 + 5.7, gy * 7.3 + 5.7) * 0.15;
          const sm = Math.min(1, Math.max(0, (n - 0.25) / 0.5));
          m *= 1 - s.grain + s.grain * sm * sm * (3 - 2 * sm);
        }
        if (s.dual > 0) {
          const cx = Math.floor(x / s.dual);
          const cy = Math.floor(y / s.dual);
          let best = 0;
          for (let oy = -1; oy <= 1; oy++)
            for (let ox = -1; ox <= 1; ox++) {
              const ex = cx + ox;
              const ey = cy + oy;
              const px = (ex + hash(ex, ey)) * s.dual;
              const py = (ey + hash(ex + 17, ey + 17)) * s.dual;
              const rad = s.dual * (0.3 + 0.35 * hash(ex + 31, ey + 31));
              const dd = Math.hypot(x - px, y - py);
              best = Math.max(best, Math.min(1, Math.max(0, rad - dd)));
            }
          m *= best;
        }
        let a = d[i + 3] / 255;
        if (s.wet) a *= 0.45 + 0.55 * 4 * a * (1 - a);
        d[i + 3] = Math.round(a * m * 255);
      }
    lg.putImageData(img, 0, 0);
  }
  g.drawImage(layer, 0, 0);
}

/** Draws the tip alone (turned and squashed as set) into `canvas`, filling it. */
export function drawTip(canvas: HTMLCanvasElement, shape: BrushShape, hardness: number, color: [number, number, number]) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext("2d")!;
  g.clearRect(0, 0, w, h);
  const tip = tipCanvas(shape, hardness);
  const tg = tip.getContext("2d")!;
  tg.globalCompositeOperation = "source-in";
  tg.fillStyle = `rgb(${color.join(",")})`;
  tg.fillRect(0, 0, TIP, TIP);
  const r = Math.min(w, h) * 0.42;
  g.save();
  g.translate(w / 2, h / 2);
  g.rotate((-shape.angle * Math.PI) / 180);
  g.scale(1, Math.max(0.05, shape.roundness));
  g.drawImage(tip, -r, -r, 2 * r, 2 * r);
  g.restore();
}

/** The colour of the element's text, as RGB 0–255 (for drawing previews in the theme's ink). */
export function inkOf(el: Element): [number, number, number] {
  const m = getComputedStyle(el).color.match(/[\d.]+/g);
  return m ? [+m[0], +m[1], +m[2]] : [128, 128, 128];
}
