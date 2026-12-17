# Graphiq Studio — Roadmap

A professional photo editor for Windows, modelled on Photoshop and Affinity Photo, with Paint.NET's keyboard
shortcuts. Built with Tauri 2, Rust and React, in the Graphiq design language shared with Inq, Logiq, Tasq
and Disq Studio. Everything runs on your PC: no account, no upload, no server; the only network call is the
update check.

`[x]` = done, `[ ]` = to do. Work top to bottom: each milestone builds on the one before it, and each ends in
a released version with its own `CHANGELOG.md` section.

**Ground rules for every milestone**

- **The GPU draws, the CPU thinks.** Layers live on the GPU as 512 px tiles (WebGL2), allocated only where
  there are pixels. Compositing, blend modes, brushes, adjustments and filters are shaders; only the tiles
  that changed are recomposited. Rust does file formats, decoding, encoding and heavy batch work on its own
  threads.
- **Performance budgets**, measured on an 8000 × 6000 image with 20 layers on a mid-range laptop and written
  down here at each release:
  | What | Budget |
  | --- | --- |
  | Brush: pointer to pixels on screen | ≤ 1 frame (16 ms) at 500 px brush |
  | Zoom and pan | 60 fps, no hitch at any zoom |
  | Open a 24 MP JPEG | < 600 ms |
  | Gaussian blur 50 px on 48 MP | < 300 ms |
  | Adjustment slider drag (live preview) | 60 fps |
  | Undo / redo of a stroke | < 50 ms |
  | Idle CPU with a document open | ~0 % |
- **Never lose work.** Every change can be undone; closing with unsaved changes asks; autosave and crash
  recovery keep a copy.
- **Every control is the app's own**: dropdowns, menus, dialogs, sliders, number fields, colour pickers,
  tooltips and the title bar are drawn by Graphiq Studio, never by Windows or the web view.
- **Paint.NET's keys.** Shortcuts follow Paint.NET's documentation (single-letter tools that cycle within a
  group, `Ctrl+Shift+N` new layer, `F4` layer properties, `Ctrl+L` levels…); where Paint.NET has no key, the
  Photoshop one is used if it does not clash.

---

## v0.1 — Foundation: canvas, layers, brush

### Project
- [x] Public repository `Voltiq/Graphiq-Studio`, MIT license; the web version renamed to `Graphiq-Studio-Web`
- [x] Tauri 2 + React 19 + TypeScript + Vite scaffold; Rust 2021 backend
- [x] CI (type check, vitest, `cargo test`, release build) and a release workflow for `vX.Y.Z` tags: NSIS
      installer, signed update files and `latest.json`
- [x] `scripts/bump.mjs` and `npm run installer` (local installer into `release\`)

### Design system and control kit
- [x] Graphiq tokens (Graphite dark, Porcelain light, one violet accent), Geist and Geist Mono
- [x] Own title bar: icon, name, document in view, minimise / maximise / close
- [x] Controls: button, icon button, dropdown, menu and menu bar, tooltip, slider (with value bubble and
      bipolar mode), scrub-able number field, switch, segmented control, checkbox, modal dialog, confirm
      dialog, toasts
- [x] Colour picker: saturation/value square, hue and opacity strips, hex field, RGB/HSV fields, recent
      colours; primary and secondary colour with swap (`X`)

### Canvas
- [x] WebGL2 compositor: tiled layers (512 px), only dirty tiles recomposited, checkerboard transparency
- [x] Smooth zoom (wheel, `Ctrl+wheel`, pinch, `Ctrl++` / `Ctrl+-`), pan (`Space`+drag, middle drag, `H`),
      fit (`Ctrl+B`), actual size (`Ctrl+0`); animated, cursor-anchored; pixel-exact sampling past 100 %
- [x] Document tabs (`Ctrl+Tab`, `Ctrl+PgUp/PgDn`, `Alt+1…9`); unsaved dot; close asks to save
- [x] New image dialog (size presets, background), open PNG / JPEG / WebP / BMP / GIF, drag and drop files

### Layers
- [x] Layers panel: add (`Ctrl+Shift+N`), duplicate (`Ctrl+Shift+D`), delete (`Ctrl+Shift+Delete`),
      merge down (`Ctrl+M`), flatten (`Ctrl+Shift+F`), visibility (`Ctrl+,`), reorder by drag and by keys,
      rename, opacity, thumbnails
- [x] 27 blend modes on the GPU: normal, dissolve, darken, multiply, colour burn, linear burn, darker colour,
      lighten, screen, colour dodge, linear dodge, lighter colour, overlay, soft light, hard light, vivid
      light, linear light, pin light, hard mix, difference, exclusion, subtract, divide, hue, saturation,
      colour, luminosity
- [x] Layer properties (`F4`): name, visibility, blend mode, opacity, with live preview

### Tools
- [x] Tool rail and option bar in the Graphiq look; Paint.NET tool keys
- [x] Paintbrush (`B`): size, hardness, opacity, flow; pen pressure for size and flow;
      smoothing; opacity caps the stroke, flow builds up (as Photoshop); right button paints secondary
- [x] Eraser (`E`), Pencil (`P`, aliased 1 px), Colour picker (`K`, left primary / right secondary)
- [x] Pan (`H`) and Zoom (`Z`) tools; `[` `]` brush size, `Ctrl+[` `Ctrl+]` by 5

### History and files
- [x] Undo / redo (`Ctrl+Z`, `Ctrl+Y`) per tile, only changed tiles stored; History panel (click to go back)
- [x] Export PNG, JPEG, WebP with quality
- [x] Settings: theme, accent; Settings › Updates; About

**Measured for v0.1** (8000 × 6000, 21 layers, each with a stroke across the middle; 144 Hz laptop display,
test build driven with real input over the WebView debug port):

| What | Result |
| --- | --- |
| Frame time while painting, panning, zooming (95th percentile) | 7.0 ms (every frame at 144 Hz) |
| Worst frame | 35 ms, once, while zooming out over all 21 layers (tiles recomposited at a new level) |
| Undo of a stroke, including the redraw | 22 ms |
| Idle with an image open | the frame loop sleeps: no work until something changes |

## v0.2 — Selections
- [x] Rectangle, Ellipse, Lasso (freehand and polygon), Magic Wand (`S` cycles, `Shift+S` backwards)
- [x] Modes: replace, add (`Ctrl`), subtract (`Alt`), intersect, invert (xor); `Shift` square / circle
- [x] Marching ants on the GPU; selection as an 8-bit mask, so soft edges are real
- [x] Select all (`Ctrl+A`), deselect (`Ctrl+D`), invert (`Ctrl+I`), reselect
- [x] Feather, expand, contract, border, smooth; select colour range (fuzziness, live preview)
- [x] Quick mask (`Q`): paint a selection with any brush
- [x] Painting, fills, erasing and adjustments stay inside the selection
- [x] Move pixels (`M`) and move selection (`M` again): drag, nudge with arrows (1 px / `Ctrl` 10 px),
      scale with handles (`Shift` keep ratio, `Alt` from centre), rotate (`Shift` 15°)
- [x] Cut, copy, copy merged, paste, paste into new layer, paste into new image (Windows clipboard)
- [x] Delete erases the selection, `Backspace` fills it with the primary colour
- [x] Crop to selection (`Ctrl+Shift+X`)

**Measured for v0.2.3** (8000 × 6000, test build, real input): copying everything 0.67 s from the key to
the clipboard, pasting it 0.78 s to floating on screen, putting it down 0.31 s; a small copy 0.1 s, a small
paste 25–80 ms. Before shared memory the same copy took 4.3 s and the paste 2.4 s.

**Measured for v0.2.2** (8000 × 6000, everything selected and moving): lifting 0.35 s, each frame while
dragging or rotating 15 ms, putting down 0.47 s, undo and redo under 50 ms. A small selection lifts and
moves in 30 ms.

**Measured for v0.2.0** (8000 × 6000, test build, real input): magic wand 0.56 s connected over most of
the image, 0.44 s global; fill 60 ms; select all, invert, undo 13 ms; crop 180 ms. With a selection on
screen and nothing else happening, the marching ants cost under 1 % of one core.

## v0.3 — Adjustments ✓
- [x] Live, GPU-previewed dialogs with a preview toggle and reset, inside the selection:
      Brightness / Contrast (`Ctrl+Shift+T`), Hue / Saturation (`Ctrl+Shift+U`, with colourise), Exposure
      (exposure, offset, gamma), Vibrance, White balance (temperature / tint), Black & white with channel mix
      (`Ctrl+Shift+G`), Posterize (`Ctrl+Shift+P`), Threshold; at once: Invert (`Ctrl+Shift+I`), Invert alpha
      (`Ctrl+Alt+I`), Sepia (`Ctrl+Shift+E`)
- [x] Levels (`Ctrl+L`, per channel, eyedroppers), Curves (`Ctrl+Shift+M`, per channel, points)
- [x] Hue / Saturation per colour range, Colour balance (shadows / midtones / highlights), Channel mixer,
      Photo filter, Selective colour
- [x] Shadows / highlights (pixel by pixel; the radius comes with v0.4), Gradient map
- [x] Auto level (`Ctrl+Shift+L`), auto contrast (`Ctrl+Alt+Shift+L`), auto colour (`Ctrl+Alt+Shift+B`)
- [x] Histogram panel (RGB, luminance, per channel), live under the pointer

**Measured for v0.3.5** (8000 × 6000, test build, real input): the histogram panel shows the pasted picture's
counts 0.6 s after the paste; a recount after a change is one 0.2–0.3 s task once the picture has stayed the
same for a quarter of a second, never during a drag; dragging an adjustment slider with the panel open keeps
frames at 7 ms (p95 7–9 ms), the same as with it folded.

**Measured for v0.3.4** (8000 × 6000, test build, real input): auto level 0.25 s, auto contrast 0.31 s, auto colour
0.17 s from the key to the result on screen; dragging a Shadows / highlights slider keeps frames at 7 ms; OK
for it or a gradient map 0.15 s.

**Measured for v0.3.3** (8000 × 6000, test build, real input): dragging a Selective colour or Hue / Saturation
slider keeps frames at 7 ms (95th percentile; before the heavier programs were charged more of the frame
budget, 30 ms); OK 0.21–0.27 s.

**Measured for v0.3.2** (8000 × 6000, test build, real input): Levels opens with its histogram in 0.11 s,
Curves in 0.08 s; dragging a handle or a curve point keeps frames at 7 ms; OK about 0.25 s.

**Measured for v0.3.1** (test build, real input): a zoom, wheel or pan after the canvas has been idle
draws in the next frame; closing the window ends the process within a second.

**Measured for v0.3.0** (8000 × 6000, test build, real input, fitted on screen): dragging a Hue / Saturation
slider keeps frames at the display's rate (median 7 ms, 95th percentile 8 ms) while the whole picture
follows; OK 0.24 s, invert 0.23 s, undo and redo under 50 ms.

## v0.4 — Filters and effects ✓
- [x] Blur: Gaussian, box, motion, radial (spin and zoom), surface (edge-preserving), lens blur with bokeh,
      tilt-shift; Sharpen: unsharp mask, smart sharpen, high pass
- [x] Noise: add noise (uniform, Gaussian, monochrome), reduce noise, median, dust and scratches
- [x] Stylise: emboss, find edges, outline, oil paint, pixelate, crystallise, halftone, glow
- [x] Distort: twirl, pinch / bulge, ripple, wave, polar coordinates, spherise, displace
- [x] Render: clouds, fractal noise, vignette, lens flare
- [x] Repeat last effect (`Ctrl+F`); every filter previews live on the canvas and in its dialog
- [x] Shadows / highlights with a radius, so local contrast stays

**Measured for v0.4.5** (8000 × 6000, test build, real input, the PC as busy as for v0.4.2): clouds,
fractal noise, vignette and lens flare apply in 0.27–0.44 s; dragging a slider keeps an 8 ms median frame,
p95 36–45 ms. Clouds and lens flare fill an empty layer, every tile of it.

**Measured for v0.4.4** (8000 × 6000, test build, real input, the PC as busy as for v0.4.2): every
Distort effect applies in 0.25–0.35 s. Dragging a slider keeps a 7–8 ms median frame, p95 37–54 ms. Drawing
each frame off screen and copying it over (the flicker fix in 0.4.2) measured the same as drawing straight
onto the canvas in the same run (wave p95 33–35 ms against 39–41, emboss 44 against 34).

**Measured for v0.4.3** (8000 × 6000, test build, real input, the PC as busy as for v0.4.2): every
Stylise effect applies in 0.26–0.83 s (outline at a 20 px thickness the slowest). Dragging a slider keeps a
7 ms median frame, p95 30–47 ms. Pixelate averages each cell from the mipmapped picture: reading every
pixel on each step of the slider held frames at 90 ms.

**Measured for v0.4.2** (8000 × 6000, test build, real input, with the PC busier than for 0.4.1: the
0.4.1 blurs measured 1.3–2× slower in the same run): add noise applies in 0.2–0.4 s, reduce noise in
0.5–0.6 s, median and dust and scratches at a 30–50 px radius in 1.0–1.7 s (a 7 × 7 grid past a 5 px radius;
every pixel of the disc below). Dragging keeps a 7 ms median frame; the median's slider reaches p95 80–90 ms
while it previews a 30 px radius. Painting recorded frame by frame over the debug port shows no frame that
flashes and comes back.

**Measured for v0.4.1** (8000 × 6000, test build, real input): dragging a slider of motion, radial, surface,
lens or tilt-shift blur or smart sharpen keeps a 7 ms median frame (p95 20–40 ms; the heaviest, lens and
radial blur, now count for more against the frame budget); the preview fills 0.2–0.65 s after letting go and
OK takes 0.37–0.71 s. Motion blur matches an exact line to within a level; it reads `a + b` pixels for a line
`a × b` long.

**Measured for v0.4.0** (8000 × 6000, test build, real input): a filter dialog opens with its preview in about
0.25 s after the command (the layer is copied where the GPU can read it anywhere); dragging a blur, unsharp
mask or shadows / highlights slider keeps a 7 ms median frame (p95 16–23 ms) and the preview fills 0.14–0.33 s
after letting go; OK takes 0.24–0.39 s and Repeat (`Ctrl+F`) 0.3 s. Blurs up to a radius of 12 px run at full
size; wider ones at a reduced size, which matches an exact Gaussian to within one level.

## v0.5 — Paint and retouch tools ✓
- [x] Paint bucket (`F`): tolerance, contiguous / global (`Shift`), sample layer or image (`Ctrl`)
- [x] Gradient (`G`): linear, radial, angle, reflected, diamond, conical; editable stops; right drag reverses
- [x] Clone stamp (`L`, `Ctrl+click` source, aligned), Healing brush, Spot healing (content-aware patch
      from the surroundings), Patch, Red-eye
- [x] Recolor (`R`), Dodge / Burn / Sponge, Smudge, Blur / Sharpen brush
- [x] Brush engine: tip shapes (round, square, textured, image tips), angle and roundness, scatter, jitter
      (size, angle, colour), spacing, dual brush, wet edges, brush presets panel; Windows Ink and Wintab pressure,
      tilt
- [x] Text (`T`): fonts on this PC, size, weight, tracking, leading, alignment, colour; editable text layers;
      on-canvas editing
- [x] Shapes (`O` twice, `A` cycles shape): rectangle, rounded rectangle, ellipse, polygon, star, arrow, line
      (`O`) with caps; fill and stroke; editable shape layers
- [x] Pen tool: Bézier paths, convert to selection, stroke and fill paths, Paths panel

**Measured for v0.5.7** (8000 × 6000): dragging an anchor or a handle keeps frames at 7 ms (median; p95 9).
For a curved path round most of the image, Fill path takes 0.18 s, Stroke path with a 24 px brush 0.06 s and
Path to selection 0.04 s.

**Measured for v0.5.6** (8000 × 6000): dragging out a star across most of the image keeps frames at 7 ms
(median; p95 15); resizing or moving it afterwards at 7 ms (median; p95 34–38, the cost of compositing the
170 or so tiles it covers). While a shape is dragged at a low zoom it is drawn at screen resolution, and
at full resolution when the button is let go. Lines draw at 7 ms (median; p95 11).

**Measured for v0.5.5** (8000 × 6000): the fonts on this PC (193 families) are listed in 0.12–0.17 s, from
the font files themselves. Typing 400 px text keeps frames at 7 ms (median; p95 9–10).

**Measured for v0.5.4** (this PC has Wacom's Wintab driver but no tablet plugged in): choosing Wintab
answers in 0.1 s that no tablet answered, and the mouse paints as before; Windows Ink pressure and tilt
are unchanged. Wintab packets with a real tablet are untested here. Without the low-latency canvas (which turned the
pasteboard black in WebView2), brush strokes still take 7 ms a frame (median; p95 8) at 8000 × 6000.

**Measured for v0.5.3** (8000 × 6000, test build, real input): painting with every kind of tip keeps a
7 ms median frame, p95 7–9 ms: a 300 px soft round, chalk (an image tip with grain), spatter and leaves
(scatter and jitter, leaves with colour jitter), watercolour (wet edges) and stipple (a dual brush); the
step is made under 0.05 s after letting go. Pressure and tilt from Wintab come in 0.5.4.

**Measured for v0.5.2** (8000 × 6000, test build, real input): dodge, burn, sponge, recolour, blur and
sharpen strokes keep a 7 ms median frame, p95 7 ms, with one slow frame (about 0.1 s) the first time the
blur or sharpen brush is used; letting go makes the step in under 0.05 s. Smudging keeps a 7 ms median
frame, p95 8 ms at 40 px and 15 ms at 300 px.

**Measured for v0.5.1** (8000 × 6000, test build, real input): painting with the clone stamp keeps a 7 ms
median frame, p95 7–8 ms. Letting go of a healing stroke heals it in 0.09 s, spot healing (finding the
source included) in 0.09 s, a patch in 0.05 s; a red-eye click takes 0.03 s.

**Measured for v0.5.0** (8000 × 6000, test build, real input, the PC as busy as for v0.4.2): dragging a
gradient keeps a 7–8 ms median frame, p95 17–18 ms, after one slow first frame (up to 0.3 s) while the
layer is copied for the preview; letting go makes the step in 0.29–0.37 s. A paint bucket click takes
0.65 s, a global fill 0.83 s, most of it reading the layer back to find the area.

## v0.6 — Non-destructive editing
- [x] Layer groups (nesting, pass-through), lock pixels / position / all, colour labels
- [x] Layer masks (paint black / white, `Alt+click` to view, link / unlink), vector masks
- [x] Clipping masks (`Ctrl+Alt+G`)
- [x] Adjustment layers for every adjustment, editable at any time
- [x] Live filters (smart filters) with their own masks and blend modes, re-editable
- [x] Fill layers: solid colour, gradient, pattern
- [x] Layer effects: drop shadow, inner shadow, outer / inner glow, stroke, bevel, colour / gradient overlay
- [x] **Edit stack**: one panel that lists every non-destructive step on a layer in order, with on / off,
      reorder, and a solo view of each step

**Measured for v0.6.6** (8000 × 6000, test build, real input; a layer with a drop shadow, a bevel and a
stroke): showing a step on its own, switching a step off while it shows, and showing the whole image again
each keep frames at 7 ms (median; p95 8), the slowest frame 58–79 ms as the view is made again.

**Measured for v0.6.5** (8000 × 6000, test build, real input; a 300 px brush stroke with a drop shadow, a
stroke and a bevel): dragging the shadow's size keeps frames at 11 ms (median; p95 15–16), the effects
catching up a few tiles a frame; OK costs one frame of 44 ms. Painting on the layer keeps 7 ms (p95 8); when
the stroke ends, the effects are made again where it reaches, the slowest frame 60 ms.

**Measured for v0.6.4** (8000 × 6000, test build, real input): dragging a live Gaussian blur's radius keeps
frames at 7 ms (median; p95 8), the same as the ordinary Gaussian blur dialog, which is now also p95 8 (was
16–23: its full-size pane waited for the GPU). Painting on a layer with a live blur keeps 7 ms (p95 8); when
the stroke ends, the blur runs again on what it reaches over the next frames (median 7 ms; the first frame,
which updates the filter's copy of the layer, took 33–157 ms).

**Measured for v0.6.3** (8000 × 6000, test build, real input): dragging a slider in an adjustment layer's
dialog (Hue / saturation) or a fill layer's (a gradient's angle) keeps frames at 7 ms (median; p95 7), the
same as the Hue / saturation dialog on a layer's own pixels. The picture catches up a few tiles a frame.
Painting under an adjustment layer or a 50 % gradient fill keeps 7 ms (p95 8).

**Measured for v0.6.2** (8000 × 6000, test build, real input): painting a clipped layer with a 600 px brush
keeps frames at 7 ms (median; p95 8), the same as painting its base. Clipping or releasing redraws in one
frame of under 0.04 s.

**Measured for v0.6.1** (8000 × 6000, test build, real input): painting a masked layer, painting its mask
and painting a layer without one all keep frames at 7 ms (median; p95 8). Turning a mask off redraws the
picture in one frame of under 0.04 s.

**Measured for v0.6.0** (8000 × 6000, test build, real input): painting keeps frames at 7 ms (median; p95 8)
with no groups, in a pass-through group and in a Normal group at 50 % (drawn on its own first). Hiding a
group costs no more than hiding a layer (one frame of about 0.05 s, the histogram counting again).

## v0.7 — Crop and transform
- [x] Crop (`C`-less: from the rail and `Enter` to commit) with ratio presets, rule-of-thirds / golden
      overlays, straighten by drawing a line, rotate by dragging outside, perspective crop
- [x] Free transform, scale, rotate, skew, distort, perspective; numeric entry; `Shift` / `Alt` modifiers;
      bicubic and Lanczos resampling
- [x] Warp (mesh and presets), Puppet-free liquify: push, twirl, pucker, bloat, reconstruct, freeze mask
- [x] Image size (`Ctrl+R`) and canvas size (`Ctrl+Shift+R`) with anchor; rotate 90° (`Ctrl+H`, `Ctrl+G`),
      180°, arbitrary; flip horizontal / vertical (image and layer); layer rotate / zoom (`Ctrl+Shift+Z`)

**Measured for v0.7.5** (8000 × 6000, test build, real input): opening Liquify takes one frame of 0.16 s, most
of it compiling its shaders. With an 800 px brush, frames stay at 7 ms (median and p95) while pushing (slowest
30 ms), holding Twirl (slowest 8), dragging Bloat (8) and painting the freeze mask (9). OK puts it down in one
frame of 59 ms.

**Measured for v0.7.4** (8000 × 6000, test build, real input): turning Warp on and picking a preset each take
one frame (24 and 17 ms at most). Dragging the surface keeps frames at 7 ms (median; p95 9, slowest 11), and a
point 7 ms (p95 8, slowest 9). Putting the warp down takes one frame of 0.48 s.

**Measured for v0.7.3** (8000 × 6000, test build, real input): Ctrl+T lifts the whole layer in one frame of
0.28 s. Distort and perspective drags keep frames at 7 ms (median; p95 8, slowest 8). Putting a perspective
transform down (bicubic) takes one frame of 0.46 s, and a typed 15° turn 0.53 s.

**Measured for v0.7.2** (8000 × 6000, test build, real input): dragging a perspective crop corner keeps frames
at 7 ms (median; p95 9, slowest 13). Straightening a strong trapezoid to 6166 × 5750 takes one frame of 0.46 s.

**Measured for v0.7.1** (8000 × 6000, test build, real input): dragging the crop box's handle keeps frames at
7 ms (median; p95 9, slowest 13), and turning it 7 ms (p95 9, slowest 10). Cropping turned (bicubic) takes one
frame of 0.26 s; cropping upright to a square, 0.23 s.

**Measured for v0.7.0** (8000 × 6000, test build, real input): Image size to 50 % (Best quality) takes one
frame of 0.52 s; Canvas size to 9000 wide, 0.21 s; Rotate 30° with the canvas grown to 9928 × 9196, 0.57 s.
Dragging Rotate / zoom's angle keeps frames at 7 ms (p95 7, slowest 8); OK resamples the layer in 0.55 s.
Every other frame stays at 7 ms.

## v0.8 — Files
- [ ] Native project format `.graphiq`: layers, masks, adjustment layers, history snapshots, guides; one
      file, zipped, fast partial saves; opens the web version's `.gproj` files
- [ ] Autosave and crash recovery
- [ ] PSD import and export (layers, groups, masks, blend modes, opacity, text as pixels)
- [ ] TIFF (8 / 16-bit, layers flattened), AVIF, HEIC read, ICO, TGA, QOI, JPEG XL where the codec allows
- [ ] RAW import (DNG, CR2 / CR3, NEF, ARW, ORF, RAF, RW2) in Rust: demosaic, white balance, exposure,
      highlight recovery, lens profile-free corrections, as a develop dialog
- [ ] Export presets (format, size, quality, metadata, colour profile), export as / quick export,
      file-size preview
- [ ] Batch processing: a folder of images through a recorded action list (resize, adjust, filter, export),
      in Rust threads with progress
- [ ] Metadata: read EXIF / IPTC, keep or strip on export
- [ ] Recent files, open with Graphiq Studio from Explorer (file associations), print (`Ctrl+P`)

## v0.9 — Workspace
- [ ] Command palette (`Ctrl+K`): every command, tool, filter and setting, fuzzy search, recent first
- [ ] Keyboard shortcut editor: rebind anything, conflicts shown, reset to Paint.NET defaults
- [ ] Panels: dock, float, collapse, reorder; F5 tools, F6 history, F7 layers, F8 colours; saved
      workspaces (Photography, Painting, Retouch) and reset
- [ ] Rulers (px, cm, in), guides (drag from rulers, lock, clear), grid and pixel grid, snapping to
      guides, grid, layer edges and the canvas
- [ ] Navigator panel; rotate the view (`R`-less: from View) without changing pixels
- [ ] **Before / after**: split view with a draggable divider, or side by side, against any history step
- [ ] **Smart suggestions** (offline): looks at the histogram and colours and offers fixes in one click
      (straighten horizon, lift shadows, fix a colour cast, recover highlights), each as an adjustment layer
- [ ] Swatches panel (save, import .aco / .ase / .gpl), colour harmonies on the colour wheel

## v0.10 — Colour and depth
- [ ] 16-bit per channel and 32-bit float documents (RGBA16F tiles), convert between depths
- [ ] Colour management: embedded ICC profiles read and kept, sRGB / Display P3 / Adobe RGB working spaces,
      monitor profile, soft proof
- [ ] Colour picker: colour wheel (Paint.NET's modifiers: `Ctrl` hue only, `Alt` saturation only, `Shift`
      15° snapping), LAB and CMYK fields, gamut warning
- [ ] Channels panel: view and edit red, green, blue and alpha; save selection to channel

## v0.11 — Languages
- [ ] English, German, Spanish and French, following Windows or chosen in Settings; `npm test` fails when a
      string has no translation

## v1.0 — Release
- [ ] Performance measured against the budgets above and written down here
- [ ] Tested in the installed app with real input (WebView debug port, separate profile)
- [ ] README with download, features, shortcuts, building, releasing
- [ ] Updates: quiet check at start, Settings › Updates on demand, signed, passive install, restart

## After 1.0
- [ ] Content-aware fill and remove (PatchMatch on the GPU)
- [ ] Panorama stitching and HDR merge, focus stacking
- [ ] Frequency separation helper, dodge / burn helper layers
- [ ] Plug-in API for filters written in WGSL / GLSL
- [ ] WebGPU compositor where the web view supports it
