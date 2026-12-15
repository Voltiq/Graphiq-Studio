# Changelog

## 0.1.0 — 2026-12-15

The first version: a GPU canvas with layers, blend modes and a real brush.

### Added
- **Canvas** drawn on the GPU in 512 px tiles: only tiles with pixels use memory, only changed tiles are
  recomposited. Animated zoom anchored to the cursor (`Ctrl`+wheel, `Ctrl++`, `Ctrl+-`), zoom to window
  (`Ctrl+B`), actual size (`Ctrl+0`), pan with `Space`, the middle button or the Pan tool (`H`).
- **Tabs** for open images (`Ctrl+Tab`, `Ctrl+PgUp` / `Ctrl+PgDn`, `Alt+1…9`), a dot for unsaved changes, and
  a question before closing one.
- **New image** (`Ctrl+N`) with size presets and a white, black, transparent or colour background; **open**
  PNG, JPEG, WebP, BMP, GIF, AVIF and ICO (`Ctrl+O`, or drop files on the window).
- **Layers**: add, duplicate, delete, merge down, flatten, show and hide, reorder by dragging or with
  Paint.NET's keys, rename by double-clicking, opacity, thumbnails.
- **27 blend modes**, from Multiply and Screen to Hue and Luminosity, with live preview in Layer properties
  (`F4`).
- **Paintbrush** (`B`), **Pencil** (`P`) and **Eraser** (`E`): size, hardness, opacity, flow and smoothing;
  pen pressure for size and flow; flow builds up within a stroke and opacity caps it, as in Photoshop. `[`
  and `]` change the size; the right button paints with the secondary colour.
- **Colour picker** panel and tool (`K`): saturation/value square, hue and opacity strips, hex, RGB and HSV
  fields, recent colours; `X` swaps the colours.
- **Rotate** 90° and 180° (`Ctrl+H`, `Ctrl+G`) and **flip** the image or a layer.
- **Undo and redo** (`Ctrl+Z`, `Ctrl+Y`) that keep only the tiles a step changed, and a **History** panel to
  go back to any step. Older steps move from the GPU to memory when it fills up.
- **Export** PNG, JPEG or WebP with a quality setting (`Ctrl+Shift+S`); `Ctrl+S` exports again to the same
  file.
- **Find any command** with `Ctrl+K`; **keyboard shortcuts** listed with `F1`.
- **Settings** (`Alt+X`): Graphite or Porcelain theme or follow Windows, six accent colours, how much GPU
  memory undo may use; **updates** from this repository's signed releases.
