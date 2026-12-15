/*
 * The Rust side: files as raw bytes, and the files the app was started with.
 * In a plain browser (`npm run dev` without Tauri) the same calls fall back to
 * a file input and downloads, so the interface can be worked on there.
 */

import { invoke } from "@tauri-apps/api/core";

export const IN_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return String(e);
}

export async function readFile(path: string): Promise<Uint8Array> {
  const buf = await invoke<ArrayBuffer>("read_file", { path });
  return new Uint8Array(buf);
}

export async function writeFile(path: string, bytes: Uint8Array): Promise<void> {
  await invoke("write_file", bytes, { headers: { path: encodeURIComponent(path) } });
}

export async function startupFiles(): Promise<string[]> {
  if (!IN_TAURI) return [];
  return invoke<string[]>("startup_files").catch(() => []);
}

export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "jfif", "webp", "bmp", "gif", "avif", "ico"];

export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function stripExtension(name: string): string {
  return name.replace(/\.[^.]+$/, "");
}

/** Asks for image files to open: their paths in the app, File objects in a browser. */
export async function pickImages(title: string, filterName: string): Promise<(string | File)[]> {
  if (IN_TAURI) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const chosen = await open({ title, multiple: true, filters: [{ name: filterName, extensions: IMAGE_EXTENSIONS }] });
    if (!chosen) return [];
    return Array.isArray(chosen) ? chosen : [chosen];
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = IMAGE_EXTENSIONS.map((e) => `.${e}`).join(",");
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.click();
  });
}

/** Asks where to save; null when cancelled. In a browser the file is downloaded instead, under `defaultName`. */
export async function pickSavePath(title: string, defaultName: string, filters: { name: string; extensions: string[] }[]): Promise<string | null> {
  if (!IN_TAURI) return defaultName;
  const { save } = await import("@tauri-apps/plugin-dialog");
  return save({ title, defaultPath: defaultName, filters });
}

/** Saves bytes to `path` (a download in a browser). */
export async function saveBytes(path: string, bytes: Uint8Array, mime: string) {
  if (IN_TAURI) return writeFile(path, bytes);
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = baseName(path);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
