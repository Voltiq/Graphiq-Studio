# Graphiq Studio

**A photo editor for Windows that keeps up with you.** Layers, blend modes, a pressure-sensitive brush and a
GPU canvas that stays smooth on huge images, built with Tauri 2, Rust and React. Modelled on Photoshop and
Affinity Photo, with Paint.NET's keyboard shortcuts.

[![CI](https://github.com/Voltiq/Graphiq-Studio/actions/workflows/ci.yml/badge.svg)](https://github.com/Voltiq/Graphiq-Studio/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Voltiq/Graphiq-Studio)](https://github.com/Voltiq/Graphiq-Studio/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

## Download

Get **`Graphiq.Studio_<version>_x64-setup.exe`** from the [latest release](https://github.com/Voltiq/Graphiq-Studio/releases/latest)
and double-click it. It installs for your account only (no administrator rights) and keeps itself up to
date.

Windows 10 or 11, 64-bit. The installer isn't code-signed yet, so the first time SmartScreen says "Windows
protected your PC": choose **More info › Run anyway**.

## What it does

- **A GPU canvas**: layers live on the graphics card as 512 px tiles, allocated only where there are pixels.
  Only the tiles that changed are recomposited, visible ones first, so painting and zooming stay smooth on
  8000 × 6000 images with many layers. Zoom is animated and anchored to the cursor; past 100 % every pixel is
  a crisp square.
- **Layers** with 27 blend modes (multiply, screen, overlay, soft light, colour dodge, hue, luminosity…),
  opacity, visibility, drag to reorder, duplicate, merge down, flatten, and a properties dialog with live
  preview (`F4`).
- **Paintbrush, pencil and eraser** that work like Photoshop's: flow builds up within a stroke, opacity caps
  it. Size, hardness, flow and smoothing; pen pressure for size and flow; right button paints with the
  secondary colour.
- **Colour picker** with a saturation/value square, hue and opacity strips, hex, RGB and HSV fields and
  recent colours; the colour picker tool samples the layer or (with `Ctrl`) the whole image.
- **Undo everything**, per tile: only the tiles a step changed are kept, and old steps move from the GPU to
  memory when the GPU fills up. The History panel goes back to any step with one click.
- **Rotate, flip**, open PNG, JPEG, WebP, BMP, GIF, AVIF and ICO, export PNG, JPEG and WebP with a quality
  setting. Drop files on the window to open them.
- **Paint.NET's keys**: single-letter tools, `Ctrl+Shift+N` new layer, `Ctrl+H` rotate, `Ctrl+B` zoom to
  window and the rest. `F1` lists them all; `Ctrl+K` finds any command by name.
- **Every control is its own**: menus, dropdowns, sliders, number fields (type `120*2`), dialogs, tooltips,
  and the title bar. Graphite (dark) and Porcelain (light) themes, six accent colours.

Nothing leaves your PC: no account, no upload, no telemetry. The only network request is the update check
against this repository's releases.

[ROADMAP.md](ROADMAP.md) lists what comes next: selections, adjustments, filters, retouching, masks and
adjustment layers, text, PSD and TIFF, RAW, 16-bit colour.

## Build it yourself

You need [Node.js](https://nodejs.org) 20 or later, [Rust](https://rustup.rs) (stable, MSVC) and the
[Tauri prerequisites for Windows](https://v2.tauri.app/start/prerequisites/) (WebView2 and the C++ build tools).

```bash
npm install
npm run tauri dev
```

To work on the interface without the Rust side, run `npm run dev` and open http://localhost:1420: files open
through the browser's file picker and exports download.

```bash
npm run installer
```

Builds a per-user NSIS installer at `release\Graphiq Studio Setup <version>.exe` and prints its SHA-256.
Update files are signed with `%USERPROFILE%\.tauri\graphiq-studio.key` when it exists; otherwise they're
left out.

Tests:

```bash
npm test                    # interface and engine: history, brush paths, zoom, controls, colour
cd src-tauri && cargo test  # Rust: file reading and atomic writing
```

## Releasing

1. `node scripts/bump.mjs 1.2.3` sets the version in `package.json`, `src-tauri/Cargo.toml` and
   `src-tauri/tauri.conf.json` and refreshes `package-lock.json`. Add a section to [CHANGELOG.md](CHANGELOG.md):
   it becomes the release notes.
2. Commit, push `main`, then tag and push: `git tag v1.2.3 && git push origin v1.2.3`.
3. [The release workflow](.github/workflows/release.yml) builds the installer, signs the update files with the
   `TAURI_SIGNING_PRIVATE_KEY` secret, and publishes a GitHub release with `latest.json`, which installed
   copies check for updates.

## How it's put together

- `src/engine/context.ts`, `gl.ts`, `shaders.ts`: the WebGL2 context, texture pools and every shader
- `src/engine/renderer.ts`: compositing tiles, drawing the view, brush dabs, transforms, reading pixels
- `src/engine/blend.ts`: the 27 blend modes; their maths is in `shaders.ts` (W3C compositing formulas)
- `src/engine/document.ts`, `tile.ts`, `history.ts`: documents, ref-counted immutable tiles, undo steps
- `src/engine/brush.ts`: dab spacing, smoothing and pressure; a stroke session that bakes into one step
- `src/engine/io.ts`, `view.ts`: decoding and encoding; zoom steps and fitting
- `src/state/`: app state, commands and keys (`commands.ts`), editing actions (`editor.ts`), the view
- `src/components/`: the interface; `ui/` holds the control kit
- `src-tauri/src/files.rs`: reads and writes files as raw bytes (atomic writes via a temporary file)

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
