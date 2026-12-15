/*
 * Images in and out. Decoding and encoding use the web view's own codecs
 * (PNG, JPEG, WebP, AVIF, BMP, GIF, ICO in; PNG, JPEG, WebP out), which are
 * fast and run off the main thread.
 */

import { Doc, newLayer } from "./document";
import { readComposite, solidTiles, tilesFromImage } from "./renderer";

export async function decode(bytes: Uint8Array | Blob): Promise<ImageBitmap> {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes as BlobPart]);
  return createImageBitmap(blob, { premultiplyAlpha: "premultiply", colorSpaceConversion: "none", imageOrientation: "from-image" });
}

/** A document holding one image as its background layer. */
export function docFromImage(image: ImageBitmap, name: string): Doc {
  const doc = new Doc(image.width, image.height, name);
  const layer = newLayer(doc, "Background");
  layer.tiles = tilesFromImage(doc, image);
  doc.layers = [layer];
  doc.activeId = layer.id;
  doc.markAllDirty();
  return doc;
}

export type Background = "white" | "black" | "transparent" | "primary" | "secondary";

/** A new blank document. `fill` is straight RGBA 0–255, or null for transparent. */
export function blankDoc(width: number, height: number, name: string, fill: [number, number, number, number] | null): Doc {
  const doc = new Doc(width, height, name);
  const layer = newLayer(doc, "Background");
  if (fill) layer.tiles = solidTiles(doc, fill);
  doc.layers = [layer];
  doc.activeId = layer.id;
  doc.markAllDirty();
  return doc;
}

export type ExportFormat = "png" | "jpeg" | "webp";

export const FORMAT_INFO: Record<ExportFormat, { mime: string; ext: string; name: string; lossy: boolean; alpha: boolean }> = {
  png: { mime: "image/png", ext: "png", name: "PNG", lossy: false, alpha: true },
  jpeg: { mime: "image/jpeg", ext: "jpg", name: "JPEG", lossy: true, alpha: false },
  webp: { mime: "image/webp", ext: "webp", name: "WebP", lossy: true, alpha: true },
};

/** The flattened image, encoded. Formats without transparency get `matte` behind it. */
export async function encode(doc: Doc, format: ExportFormat, quality: number, matte: [number, number, number] = [255, 255, 255]): Promise<Uint8Array> {
  const px = readComposite(doc);
  const info = FORMAT_INFO[format];
  if (!info.alpha) {
    for (let i = 0; i < px.length; i += 4) {
      const a = px[i + 3] / 255;
      if (a === 1) continue;
      px[i] = px[i] * a + matte[0] * (1 - a);
      px[i + 1] = px[i + 1] * a + matte[1] * (1 - a);
      px[i + 2] = px[i + 2] * a + matte[2] * (1 - a);
      px[i + 3] = 255;
    }
  }
  const canvas = new OffscreenCanvas(doc.width, doc.height);
  const ctx = canvas.getContext("2d")!;
  ctx.putImageData(new ImageData(px as ImageDataArray, doc.width, doc.height), 0, 0);
  const blob = await canvas.convertToBlob({ type: info.mime, quality: info.lossy ? quality : undefined });
  return new Uint8Array(await blob.arrayBuffer());
}
