# Changelog

## 0.7.5 — 2026-12-17

Liquify.

### Added
- **Liquify** (Effects ▸ Liquify…): brushes that move the layer's pixels while the dialog is open.
  - **Push** (W): drags the pixels along with the brush.
  - **Twirl clockwise** (C) and **Twirl anticlockwise** (Alt+C): turn the pixels under the brush.
  - **Pucker** (S) and **Bloat** (B): draw the pixels in towards the middle of the brush, or push
    them out.
  - **Reconstruct** (R): puts what's under the brush back the way it was, a little at a time.
  - **Freeze** (F) and **Thaw** (D): paint a mask that keeps the other brushes off. It shows tinted
    red, which you can turn off. **Thaw all** clears it.
- **Brush controls:** Size (2 to 4000 px; [ and ] change it), Pressure, and Rate. A pen's pressure
  counts too. Twirl, Pucker, Bloat, Reconstruct and the freeze brushes keep working while you hold
  the brush still.
- **While the dialog is open:** the wheel zooms the canvas, and Space+drag pans it. **Restore all**
  takes every change back.
- **OK** puts it down as one "Liquify" step; Cancel leaves the layer as it was.
- **How it's drawn:** what the brushes paint is a field of offsets on the GPU, in 32-bit floats, at up
  to 2048 points a side. Pixels are read between their neighbours, so long pushes stay smooth, and
  only the tiles under the brush are drawn again.

## 0.7.4 — 2026-12-17

Warp.

### Added
- **Warp** (Edit ▸ Warp, or the move tools' **Warp** mode): bends what's selected, or the whole layer,
  on a 4 × 4 Bézier net.
  - **Points:** drag any of the sixteen.
  - **Surface:** drag the picture itself, and the points nearby follow so that the spot you grabbed
    stays under the pointer.
  - **Presets:** Arc, Arch, Bulge, Flag, Wave, Fish, Rise, Inflate, Squeeze and Twist, each with a
    **Bend** from -100 to 100%. Editing a preset by hand makes it Custom. **Reset warp** goes back to
    the plain box.
  - **Apply and cancel:** Enter puts it down as one "Warp" step, and Esc puts it back.
  - **What follows the warp:** the selection outline, and a whole layer's linked mask.
- **Preview:** the warped pixels are drawn on the GPU as a fine mesh, 32 × 32 cells per tile, so even
  an 8000 × 6000 layer bends at full frame rate.

## 0.7.3 — 2026-12-17

Free transform.

### Added
- **Free transform** (Ctrl+T, Edit menu): picks the Move selected pixels tool and lifts what's selected,
  or the whole layer, with its handles out.
- **Handle modes** for the move tools, chosen in the option bar:
  - **Scale:** handles scale, and dragging outside the box turns it.
  - **Skew:** handles slide along the sides.
  - **Distort:** handles go anywhere.
  - **Perspective:** a corner and its neighbour move apart or together.
- **Modifiers for a single drag:**
  - Ctrl+drag a handle: distort.
  - Ctrl+Shift+drag a side: skew.
  - Ctrl+Alt+Shift+drag a corner: perspective.

  Shift still keeps the ratio or steps the turn by 15°, and Alt scales from the centre. A drag that
  would cross or dent the box stops where it last made sense.
- **Numeric entry** in the option bar while something is lifted: centre X and Y, width and height
  (%), angle and skew. Type a value and Tab to see it.
- **Resampling** for putting transformed pixels down: Bicubic, Lanczos, Bilinear, Nearest neighbour
  or Best quality. The choice is remembered.

### Changed
- The floating pixels, the selection outline and its moved mask all follow perspective transforms. The
  preview is drawn perspective-correct on the GPU, and the pixels are put down through the resampler.

## 0.7.2 — 2026-12-17

Perspective crop.

### Added
- **Perspective crop**, in the crop tool's slot on the rail (right-click or hold it):
  - **Corners:** drag the four corners onto the corners of something that should come out square-on,
    such as a painting on a wall, a page or a façade. Enter (or a double-click inside) straightens what
    lies between them into the new image.
  - **Editing the shape:** drag an edge's middle to move both of its corners, or drag inside to move
    them all.
  - **Grid:** drawn through the perspective, so you can see how the image will lie.
  - **Size:** it comes out at the mean lengths of opposite edges. Type a size in the option bar to
    override that, and **From the edges** goes back to it.
  - **Bad shapes:** corners that cross or dent show a red outline, and the crop waits until they don't.

### Changed
- **Resampler:** handles any projective transform, not just affine ones. Where the transform shrinks
  the image, the filter widens along each axis, so shrunk parts don't alias.

## 0.7.1 — 2026-12-17

The crop tool.

### Added
- **Crop tool**, in the Move tools' slot on the rail. It has no key of its own: C stays Paint.NET's
  colour switch.
  - **The box:** starts as the whole image (or round the selection). Drag a handle to size it; Shift
    keeps its shape and Alt sizes it about the centre. Drag inside to move it, or, while the box is
    untouched, to draw a new one. Drag outside it to turn it (Shift: 15° steps).
  - **Crop and Reset:** Enter, a double-click in the box, or **Crop** in the option bar crops. Esc puts
    the box back.
  - **Ratios:** Free, Original, 1:1, 4:3, 3:2, 16:9, 5:4, 7:5 or your own, with a button to turn the
    ratio portrait.
  - **Guides:** rule of thirds, golden ratio, a grid or diagonals.
  - **Numeric entry:** the box's width, height and angle can be typed in the option bar.
  - **Straighten:** switch it on in the option bar, or hold Ctrl, and draw along something that should
    be level or upright. The box turns to match.
  - **No empty corners:** turning a box that lies inside the image shrinks it to stay inside. A box that
    reaches past the image's edge crops to transparent pixels there.
  - **Resampling:** a turned crop is resampled (with the method last picked for Image size or Rotate).
    An upright one moves whole pixels.

## 0.7.0 — 2026-12-17

Image size, canvas size and rotating by any angle.

### Added
- **Image size** (`Ctrl+R`, Image menu): by percentage or to a size in pixels, in proportion or not.
  Every layer and mask is resampled, and paths scale with the image.
- **Resampling**: Best quality (Lanczos when shrinking, bicubic when enlarging), Bicubic, Lanczos, Bilinear
  or Nearest neighbour. Shrinking reads every pixel it covers, so fine detail doesn't break up into
  jagged patterns. The method you pick is kept for next time.
- **Canvas size** (`Ctrl+Shift+R`): a new width and height, with an anchor for where the image sits.
  As in Paint.NET, new area on the bottom layer takes the secondary colour (or the primary, or stays
  transparent). One undo step.
- **Rotate…** (Image menu): any angle, clockwise. By default the canvas grows to fit the turned image;
  the corners left over are transparent.
- **Rotate / zoom layer** (`Ctrl+Shift+Z`, Layers menu): turns, zooms and pans the active layer (or what's
  selected on it), shown on the canvas as you change it.

### Changed
- Pixels put down turned or scaled with the Move tool (and pasted pixels) are now resampled with
  bicubic when you put them down, so they come out sharper.

## 0.6.6 — 2026-12-17

The edit stack. This completes non-destructive editing (v0.6).

### Added
- **Edit stack**, a tab beside History and Paths: every non-destructive step that makes the active layer
  look as it does, in the order they apply. That's its pixels (or text, shape or fill), its live filters
  and their mask, its layer and vector masks, its effects, and the layers clipped to it.
- Each step has an eye to switch it off (one undo step each). Live filters and clipped layers have arrows
  to run them earlier or later. Double-click a live filter, an effect, a fill or a clipped adjustment
  layer to change its settings.
- **Solo**: the button at the end of a step shows the layer on its own, as it looks after that step, with
  the steps after it left out and dimmed in the list. Click it again, click **Show all**, pick another
  layer or leave the tab to see the whole image again. Nothing about the layer changes. Saving, exporting,
  copy merged, and the magic wand, bucket fill and colour range when they sample the image all use the
  whole image (and end the solo view).

## 0.6.5 — 2026-12-17

Layer effects.

### Added
- **Layer effects** (Layers ▸ Layer style, or right-click a layer ▸ Layer style…): drop shadow, inner
  shadow, outer glow, inner glow, bevel & emboss (inner, outer, emboss, pillow), stroke (outside, inside,
  centre), colour overlay and gradient overlay. Each has its own blend mode, opacity and settings, and
  shows on the canvas as you change it. They work on pixel, text, shape and fill layers, follow the layer's
  masks, and are made again when the layer changes.
- **Fill opacity** (Blending, in the Layer style dialog) fades a layer's own pixels and leaves its effects:
  a stroke or a shadow on its own.
- The Layers panel lists a layer's effects under it: the eye on **Effects** hides them all, each effect's
  eye hides it, and double-clicking opens its settings.
- **Copy, Paste and Clear layer style** in the Layers ▸ Layer style menu and on a layer's right-click
  menu.
- **Rasterize layer** bakes the effects (and the masks that shape them) into the pixels. Merging down or
  flattening keeps the look.

### Notes
- While a layer is being moved or its pixels previewed in an adjustment, its effects are left out until
  you let go.
- Sizes and distances go up to 250 px.

## 0.6.4 — 2026-12-17

Live filters.

### Added
- **Live filters**: tick **Live** in any effect's dialog (or Effects ▸ Add effects as live filters) and the
  effect stays on the layer instead of changing its pixels. The layer's filters are listed under it in the
  Layers panel, the last to run on top: double-click one to change its values, click its eye to hide it,
  right-click it to run it earlier or later, delete it, or rasterize the layer.
- Each live filter has its own blend mode and opacity, set in its dialog.
- The live filters share a **filter mask**: click its thumbnail to paint where they show (black hides
  them), Shift+click to turn it off. With a selection, the first live filter's mask shows it only there.
- Painting, filling or retouching a layer with live filters filters the new pixels as soon as the stroke
  ends; only the part the filters can reach from the change runs again.
- **Rasterize layer** bakes the live filters into the pixels. Merging down or flattening keeps the look.
- Repeat effect (`Ctrl+F`) repeats a live filter as a live filter.

### Fixed
- The canvas could start redrawing twice (or more) in the same frame after something changed while a
  frame was being drawn, which made previews and slider drags slower than they should be.
- An effect dialog's full-size pane no longer waits for the graphics card to finish before the canvas can
  draw: dragging an effect's slider on a big image is smoother (p95 frame 8 ms, was 16–23).

## 0.6.3 — 2026-12-17

Adjustment layers and fill layers.

### Added
- **Adjustment layers** for every adjustment: Levels, Curves, Brightness / contrast, Hue / saturation,
  Exposure, Vibrance, White balance, Colour balance, Channel mixer, Photo filter, Selective colour,
  Gradient map, Black and white, Sepia, Invert, Posterize, Threshold and the rest. Add one with the
  half-circle button in the Layers panel or Layers ▸ New adjustment layer. It changes everything below it
  without touching any pixels.
- Double-click its thumbnail, or pick the same adjustment from the Adjustments menu, to change its
  settings at any time. The dialog opens where you left it (Levels and Curves included) and shows the
  change live; Cancel leaves it as it was.
- Each comes with a mask: paint black to hide the adjustment from parts of the picture. Opacity, blend
  modes, clipping (to adjust one layer only) and groups all work with it. Merge down bakes it into the
  layer below.
- **Fill layers**: a solid colour, a gradient (any of the six shapes, at an angle and scale, from the
  gradient tool's colours or a preset) or a pattern (checkerboard, stripes, dots, grid, diamonds or
  waves, in two colours, at any size and angle) over the whole canvas. Add one from the same Layers panel
  button or Layers ▸ New fill layer. Double-click its thumbnail to change it, live. Like adjustment
  layers they hold no pixels, so they cost no memory and stay sharp at any canvas size, and each comes
  with a mask.
- **Rasterize layer** (Layers menu) turns a fill, text or shape layer into plain pixels and keeps its
  masks.

### Fixed
- Merging a group with a mask lost the mask's effect; the merged layer now looks as the group did.
- A layer's mask stayed the paint target after undo or redo picked another layer.

## 0.6.2 — 2026-12-17

Clipping masks.

### Added
- **Clipping masks** (`Ctrl+Alt+G`, Layers ▸ Clipping mask, or a layer's right-click menu): a layer clipped
  to the one below shows only where that layer has pixels. Several layers in a row can clip to the same
  base. Clipped layers are indented with an arrow, and the base's name is underlined.
- Clipped layers keep their own opacity, blend mode and masks, which blend with the base only. The base's
  opacity and blend mode apply to the whole clipped stack, and hiding the base hides it too. Groups can
  clip and be clipped to.
- `Ctrl+Alt+G` on a clipped layer releases it. Layers clipped above it then clip to it instead.

## 0.6.1 — 2026-12-17

Layer masks and vector masks.

### Added
- **Layer masks**: Add mask (the button in the Layers panel, Layers ▸ Layer mask, or a layer's
  right-click menu) shows the selection and hides the rest, or shows everything when nothing is selected.
  Alt+click the button, or use Add mask that hides, for the opposite. Groups take masks too.
- Painting on a mask: click the mask's thumbnail and every brush, fill, gradient, eraser, adjustment and
  filter works on the mask instead of the pixels. Black hides, white shows, greys show in part, and
  colours paint as their grey. Click the layer's thumbnail to go back to its pixels; the one you're
  editing has a ring.
- **Alt+click** a mask's thumbnail to see the mask in grey on the canvas; Alt+click again for the
  picture. **Shift+click** turns the mask off and on (a red cross on its thumbnail).
- **Link / unlink** (the chain between the thumbnails): a linked mask moves, flips and transforms with
  its layer, and an unlinked one stays put. Crop and rotating the image take every mask along.
- Invert mask, Apply mask (bakes it into the layer's pixels) and Delete mask.
- **Vector masks**: Add vector mask from path masks the layer by the path picked in the Paths panel,
  with clean edges at any zoom. Edit the path with the Pen and the mask follows. It can be turned off or
  deleted on its own, and works alongside a layer mask.
- A pixel lock doesn't stop painting on the layer's mask; Lock all does.

## 0.6.0 — 2026-12-17

Layer groups, locks and colour labels: the first part of non-destructive editing.

### Added
- **Layer groups**: Group layers (the folder button in the Layers panel, the Layers menu or a row's
  right-click menu) puts the selected layers in a group; groups can hold groups. A group opens and closes
  with its arrow, drags like a layer, and a layer dropped onto a group goes in at its top. Ungroup puts
  its layers back where it was; New group makes an empty one.
- **Pass through** (a new group's mode): its layers blend into what's below as if they weren't grouped,
  and the group's opacity fades them all together. Pick any other mode and the group is drawn on its own
  first, then blended in like one layer.
- **Merge group** (`Ctrl+M` on a group) turns it into one layer; hiding, duplicating or deleting a group
  does so with everything in it, and Flatten, Copy and the retouch tools' "all layers" see groups as they
  look.
- **Picking several layers**: Ctrl+click adds or removes a layer, Shift+click picks a run of them. Group
  layers and Delete layer work on all of them.
- **Locks** (under the blend mode, in the right-click menu and in Layer properties): lock pixels (no
  painting, filling, adjusting or erasing), lock position (no moving or flipping) or lock all (nothing
  changes, opacity and blend mode included). A lock on a group holds every layer in it, and a locked
  layer shows a padlock.
- **Colour labels** (right-click menu or Layer properties): red, orange, yellow, green, blue, violet or
  grey, shown as a stripe and a tint by the eye.

### Fixed
- Typing a value in a number field, pressing Enter and then clicking elsewhere applied the value a second
  time, to whatever was selected by then (in the Layers panel: the next layer's opacity).

## 0.5.7 — 2026-12-16

The pen tool and paths. This completes v0.5.

### Added
- **Pen tool** (`P` after the Pencil): click for corners and drag for curves (Shift keeps to 45°, Alt
  pulls one handle only). Click the first anchor to close a path; Enter or Esc leaves it open, and a
  click on either end of an open path carries on from it.
- Editing paths with the pen: drag anchors and handles (handles of a smooth anchor stay in line; Alt
  breaks them), Ctrl+drag moves an anchor, a handle or a whole subpath, a click on the path adds an
  anchor without changing its shape, Alt+click makes an anchor a corner (Alt+drag gives it new
  handles), and Delete removes the anchor last touched.
- **Paths** (a tab beside History, shown when you pick the Pen): new, rename (double-click), delete, and
  click empty space to put the path away. Each path has a thumbnail.
- **Path to selection** (Ctrl+Enter, also in the Select menu), **Fill path** with the primary colour
  and **Stroke path** with the paintbrush (Edit menu, the Paths panel and the option bar). Stroke path
  can simulate pressure, thinning the stroke towards its ends. Fill and stroke stay within the
  selection.
- Paths follow the image when it's cropped, rotated or flipped, and every change to a path is a step in
  the history.

## 0.5.6 — 2026-12-16

Shapes.

### Added
- **Shapes** (`O`; `A` and Shift+`A` change the shape): rectangle, rounded rectangle, ellipse, polygon,
  star and arrow, filled with the primary colour and outlined in the secondary (either can be turned
  off). Shift draws a square, circle or even shape; Alt draws from the middle.
- **Line** (`O` again): in the primary colour, with a flat, round, square or arrow cap at each end.
  Shift keeps it to steps of 45°.
- **Editable shape layers**: each shape is a layer of its own. While it's selected, drag its handles to
  resize it, drag inside to move it, and change its colours, outline width, corner radius, sides, points
  or inner radius. Click a shape later with the Shapes or Line tool (or double-click its thumbnail) to
  edit it again. Shape layers are marked in the Layers panel; painting on one makes it an ordinary layer
  (undo makes it a shape again).

### Changed
- New text and shape layers are numbered among their kind ("Star 1", "Star 2").
- Layer thumbnails wait until the mouse button is let go, so a drag never stutters while they redraw.

## 0.5.5 — 2026-12-16

Text.

### Added
- **Text tool** (`T`): click to type on the canvas, in any font on this PC. The letters are drawn as
  you type, with the caret, selection, undo while typing and the IME of a normal text box. Enter starts
  a new line; Esc or Ctrl+Enter finishes, and the whole edit is one step in the history.
- **Editable text layers**: click text with the Text tool (or double-click a text layer's thumbnail) to
  change what it says or how it looks. Text layers are marked in the Layers panel, and their name
  follows their text unless you rename them.
- Text options: font (a searchable list, each name in its own font), weight, size, bold, italic,
  alignment, tracking and leading. The colour is the primary colour, and choosing a colour while typing
  recolours the text. Ctrl+drag moves the text while you type.
- Painting, filters or anything else that changes a text layer's pixels makes it an ordinary layer (undo
  makes it text again).

## 0.5.4 — 2026-12-16

The pen: Wintab, a pressure curve and tilt.

### Added
- **Wintab** (Settings → Pen → Pen input): pressure and tilt for tablets whose drivers don't give
  Windows Ink, or have it turned off. Windows Ink stays the default; the setting says whether Wintab
  found a tablet, and which.
- **Pressure curve** (Settings → Pen): from firm (light touches count for less) to soft (they count for
  more), with a small drawing of the curve.
- Pen tilt reaches the brush from either Windows Ink or Wintab: a tip whose angle follows the pen
  (Brush settings → Angle follows → Pen tilt) turns the way the pen leans.

### Fixed
- The area around the picture no longer turns black for a moment after making a new image, or while
  every layer is hidden (and a hidden layer no longer leaves its old picture on screen).
- The New image dialog no longer scrolls sideways: the background choices fit side by side.

## 0.5.3 — 2026-12-16

A brush engine: tips, dynamics, texture and presets.

### Added
- **Brush tips**: round, square, and image tips (chalk, charcoal, spatter, flat bristles, leaves), each
  at any angle and roundness. The angle can stay fixed, follow the stroke, or follow the way the pen
  leans.
- **Make brush tip from selection** (Edit menu): the dark pixels of the selection become a tip of
  their own, kept on this PC. Right-click one in the tip list to delete it.
- **Dynamics**: scatter across the stroke, and size, angle, hue and brightness jitter.
- **Texture**: paper grain showing through the paint, a dual brush that breaks the paint into a second
  tip's dots, and wet edges, where the paint pools at the edge of the stroke.
- **Brush settings**: the tip button at the start of the option bar opens them all, with a preview of
  the stroke as you change them; spacing is there too.
- **Brushes panel**: fourteen presets to start from (soft and hard round, airbrush, ink pen, square,
  calligraphy, chalk, charcoal, spatter, flat bristles, leaves, watercolour, confetti, stipple). + saves
  the brush as it is; right-click one of your own to rename or delete it.
- The brush outline on the canvas takes the tip's shape, angle and roundness.

## 0.5.2 — 2026-12-16

Brushes that work on the picture: recolour, dodge, burn, sponge, smudge, blur and sharpen.

### Added
- **Recolour** (`R`): paint to turn the secondary colour into the primary one, keeping its shading.
  Tolerance says how near a colour must be; "Sample first dab" replaces the colour under the first dab
  instead.
- **Dodge** and **Burn** (`D`): lighten or darken where you paint, working mostly on the shadows,
  midtones or highlights. Exposure sets how strongly.
- **Sponge** (`D`): takes colour away where you paint, or adds it.
- **Smudge** (`U`): drags colour along as you paint, like a finger through wet paint.
- **Blur brush** and **Sharpen brush** (`U`): soften or crisp up where you paint.
- Pressing a tool's key again cycles through the tools that share it, as before; the rail gains three
  slots for them.

## 0.5.1 — 2026-12-16

Retouch tools: clone, heal, patch and red-eye.

### Added
- **Clone stamp** (`L`): `Ctrl`+click where to copy from, then paint it elsewhere. Aligned (the source
  moves with you from stroke to stroke) or not (each stroke starts from the source point); a mark on the
  canvas shows where it copies from.
- **Healing brush** (`J`): copies like the clone stamp, then matches the copy's light and colour to what
  surrounds it, so it blends in.
- **Spot healing brush** (`J`): paint over a blemish and it's replaced from round it: the tool finds a
  nearby patch whose surroundings match, and heals from there.
- **Patch** (`J`): draw round an area (or select it any way), then drag it to where its replacement
  comes from; it's healed in when you let go.
- **Red-eye** (`J`): click a red pupil to take the red out and darken it; the brush size is the pupil's.
- Each can read the active layer or every visible layer merged, so retouching onto an empty layer works.

### Changed
- The tool rail groups related tools into slots: a slot shows the tool you used last, and right click
  or a long press opens the others. Tool keys cycle through a slot's tools as before.
- The option bar scrolls sideways (with the mouse wheel) when the window is too narrow for all of it.

### Fixed
- The zoom in the option bar now follows the view as it changes.

## 0.5.0 — 2026-12-16

The first paint tools of v0.5: the paint bucket and the gradient.

### Added
- **Paint bucket** (`F`): fills the area round a click that is close in colour to the pixel clicked, with
  the primary colour (right click: the secondary), within the selection. Tolerance, opacity, global fill
  (or `Shift`+click) and sampling the whole image instead of the layer (or `Ctrl`+click).
- **Gradient** (`G`): drag a line to lay a gradient over the layer, previewed live while you drag. Linear,
  radial, angle, reflected, diamond and conical; opacity; reverse (or drag with the right button);
  transparency mode, which fades the layer out along the line instead of painting. `Shift` keeps the
  line to steps of 15°, `Esc` drops it.
- **Gradient editor**, from the colour strip in the option bar: presets, up to eight stops to add (click
  the strip), move and remove (drag one down off the strip), each the primary colour, the secondary or a
  fixed colour, with its own opacity. Stops that fade to transparent keep their colour on the way.

## 0.4.5 — 2026-12-16

Render effects, under Effects → Render. This completes v0.4: filters and effects.

### Added
- **Clouds**: soft clouds from the primary colour to the secondary, at any size and roughness.
- **Fractal noise**: smooth, turbulent or ridged noise in grey, with detail, roughness and contrast.
- **Vignette**: darkens (or lightens) towards the edges, with the clear middle, softness, roundness and
  centre to set.
- **Lens flare**: a light with rays, a ring of colour and reflections along the lens, for a zoom, prime
  or anamorphic lens; click the canvas to place the light.
- Clouds and fractal noise can replace the layer or blend with it (multiply, screen, overlay or
  difference), at any opacity. Clouds, fractal noise and lens flare also work on an empty layer.

## 0.4.4 — 2026-12-16

Distort effects, under Effects → Distort. Twirl, pinch / bulge, spherise and ripple take their centre
from a click on the canvas. Each one can repeat the edge, leave transparency or wrap round where it reads
past the canvas.

### Added
- **Twirl**: turns the picture round a point, most at the centre.
- **Pinch / bulge**: squeezes the middle of a circle inwards, or swells it out.
- **Spherise**: as if the picture were wrapped round a ball, or the other way out.
- **Ripple**: rings spreading from a point, as on water.
- **Wave**: sine, triangle or square waves in any direction.
- **Polar coordinates**: rolls the picture into a circle, or unrolls a circle into a strip.
- **Displace**: moves pixels by smooth noise, or by the picture's own light and dark, like looking
  through rippled glass.

## 0.4.3 — 2026-12-16

Stylise effects, under Effects → Stylise.

### Added
- **Emboss**: a relief lit from any angle, in grey or keeping the colours.
- **Find edges**: dark edges on white, or light edges on black.
- **Outline**: a line in the primary colour along the edges of the picture and round cut-outs, as thick
  as you like.
- **Oil paint**: smooths each area into flat strokes while keeping edges, with brush size and sharpness.
- **Pixelate**: squares of the average colour, 2 to 200 px.
- **Crystallise**: irregular cells of flat colour, with a choice of pattern.
- **Halftone**: printers' dots, in four inks or black and white, at any size and angle.
- **Glow**: light spreading from the bright parts of the picture.

## 0.4.2 — 2026-12-16

Noise, and two fixes.

### Added
- **Add noise**: even or bell-curve grain, in colour or monochrome, with a choice of pattern.
- **Reduce noise**: smooths grain in lightness while keeping edges, with a control to keep fine detail,
  and takes out colour blotches separately.
- **Median**: each pixel takes the middle value of the pixels round it (or any percentile: 0 is the
  darkest, 100 the lightest), up to a radius of 100 px.
- **Dust and scratches**: pixels that stand out from their surroundings by more than a threshold take the
  median, and the rest stay as they are.

### Fixed
- Doing anything in the right-hand panels, such as picking a colour, no longer scrolls them all to the
  bottom. The History panel kept its current step in view by scrolling every panel round it too.
- The canvas no longer flickers while you paint. A frame could reach the screen half drawn; frames are
  now drawn off screen and shown whole.
- Lists in drop-downs and the command palette scroll only themselves to keep the highlighted item in
  view.

## 0.4.1 — 2026-12-16

The rest of the blurs and sharpening.

### Added
- **Motion blur**: a straight smear at any angle, up to 500 px.
- **Radial blur**: spin round a centre or zoom towards it; click the canvas to put the centre there.
- **Surface blur**: smooths flat areas and keeps edges sharp, with a threshold for what counts as an edge.
- **Lens blur**: the out-of-focus look of a lens, with a round, five-, six- or eight-sided iris you can turn,
  and highlights that spread into bright shapes (bokeh) as they do through glass.
- **Tilt-shift**: a sharp band (at any angle, placed by clicking the canvas) with the blur growing away from
  it, for the miniature look.
- **Smart sharpen**: sharpens lightness only, ignores differences at the level of noise, can fade in the
  shadows and highlights, takes out a Gaussian or a lens blur, and keeps edges free of bright or dark halos.

### Changed
- **Shadows / highlights** scales the tones it lifts towards black (and the ones it darkens towards
  white), so a dark area beside a bright edge no longer gets a light halo.

## 0.4.0 — 2026-12-16

Effects: the first filters, and the engine for the rest of v0.4.

### Added
- **Effects menu** (`Alt+C`) with **Gaussian blur**, **Box blur**, **Unsharp mask** and **High pass**. Each
  previews on the canvas as you move its sliders, and in a pane in its dialog at full size: drag in the pane
  to look elsewhere, click the canvas to look there, hold the pointer down in it to see the original.
- **Repeat** (`Ctrl+F`) applies the last effect again with the same values; the menu names it.
- **Shadows / highlights** has a radius: it works out the tones from each pixel's neighbourhood, so detail
  keeps its contrast while the shadows lift. At 0 it works pixel by pixel, as before.
- Menus can have submenus (Effects has one per kind), opened by pointing or with the arrow keys.
- `Alt+A` opens the Adjustments menu.

### Notes
- Filters read the whole layer, so a blur spreads past the selection's edge into it the way it should, and
  into transparent areas without a dark fringe. Wide blurs work at a reduced size and stay smooth and fast.

## 0.3.5 — 2026-12-16

The histogram panel, which completes v0.3 (adjustments).

### Added
- **Histogram panel** above Layers: the picture as shown (all layers, inside the selection, an adjustment
  being previewed included), in colour, luminosity or one channel, counted again once the picture stops
  changing. Markers show the pixel under the pointer, hovering the graph reads out a level, and the mean,
  median and standard deviation sit underneath. Fold it away with its title; it remembers.

## 0.3.4 — 2026-12-16

Automatic tones, gradient maps, shadows and highlights.

### Added
- **Auto level** (`Ctrl+Shift+L`) stretches each channel to its own range; **Auto contrast**
  (`Ctrl+Alt+Shift+L`) stretches all three together so colours don't shift; **Auto colour**
  (`Ctrl+Alt+Shift+B`) stretches each channel and evens out a colour cast. Each takes the active layer's
  histogram inside the selection and is one history step.
- **Gradient map**: the picture's tones mapped to a gradient, from the primary to the secondary colour or
  one of seven others (sepia, cyanotype, sunset, heat and more), reversed if you like, with the gradient
  shown in the dialog.
- **Shadows / highlights**: brightens the dark tones and darkens the light ones, keeping black, white and
  the colours. It works pixel by pixel for now; a radius that keeps local contrast comes with the filters.

### Fixed
- The first Levels, Curves or gradient map preview after starting could show part of the layer black.

## 0.3.3 — 2026-12-16

More colour adjustments.

### Added
- **Colour balance**: cyan–red, magenta–green and yellow–blue for the shadows, midtones and highlights,
  keeping the brightness if you like.
- **Channel mixer**: each output channel as a mix of red, green and blue plus a constant, or monochrome.
- **Photo filter**: Photoshop's twenty filters (warming, cooling, colours, deep tones, underwater) with a
  density, keeping the brightness if you like.
- **Selective colour**: cyan, magenta, yellow and black for reds, yellows, greens, cyans, blues, magentas,
  whites, neutrals and blacks, relative or absolute.
- **Hue / Saturation** now also changes one colour range at a time (reds, yellows, greens, cyans, blues,
  magentas) on top of the master values.

### Changed
- Heavier adjustments preview a few tiles fewer each frame, so dragging their sliders on a big image stays
  smooth.

## 0.3.2 — 2026-12-16

Levels and Curves.

### Added
- **Levels** (`Ctrl+L`): input black, midtones and white over the layer's histogram, and the output range,
  for RGB and for each channel. Eyedroppers set the black, grey and white points from a pixel of the
  picture (the grey point makes that pixel neutral); **Auto** stretches each channel to its own range.
- **Curves** (`Ctrl+Shift+M`): a smooth curve for RGB and for each channel over the histogram. Press the
  graph to add a point and drag it; drag a point off the graph or press Delete to remove it; arrows nudge it,
  and Input and Output take exact values. A click on the picture adds a point at that pixel's tone. The RGB
  view shows the channel curves faintly.
- Both preview on the canvas, keep to the selection, and start from the values last confirmed.

## 0.3.1 — 2026-12-16

### Fixed
- Zooming and panning after the canvas had been still for a moment left the old picture on screen until the
  next edit. The canvas now redraws at once.
- Closing the window closed the images but left an empty window behind that couldn't be closed. The app now
  quits.

### Changed
- A new app icon: a photo with a brush, in the same style as the other Studio apps.

## 0.3.0 — 2026-12-16

Adjustments.

### Added
- An **Adjustments** menu. **Brightness / Contrast** (`Ctrl+Shift+T`), **Hue / Saturation** (`Ctrl+Shift+U`,
  with colourise), **Exposure** (exposure, offset, gamma, in linear light), **Vibrance**, **White balance**
  (temperature and tint), **Black and white** (`Ctrl+Shift+G`) with a weight for reds, yellows, greens, cyans,
  blues and magentas, **Posterize** (`Ctrl+Shift+P`) and **Threshold** open a dialog at the side, and the
  canvas shows the change as the values move. **Preview** off shows the original, **Reset** goes back to the
  defaults, OK makes it one history step. Each dialog starts from the values it was last confirmed with.
- **Invert colours** (`Ctrl+Shift+I`), **Invert alpha** (`Ctrl+Alt+I`) and **Sepia** (`Ctrl+Shift+E`) apply
  at once.
- Adjustments change the active layer inside the selection; soft selection edges blend.
- They run on the GPU: on an 8000 × 6000 image, frames keep up with the display while a slider moves, and
  OK takes about a quarter of a second.

### Changed
- In a narrow window the command search gets narrower instead of covering the menus.

## 0.2.3 — 2026-12-15

The clipboard.

### Added
- **Cut** (`Ctrl+X`), **copy** (`Ctrl+C`), **copy merged** (`Ctrl+Shift+C`), **paste** (`Ctrl+V`),
  **paste into new layer** (`Ctrl+Shift+V`) and **paste into new image** (`Ctrl+Alt+V`), with Paint.NET's
  keys, plus `Ctrl+Insert`, `Shift+Insert` and `Shift+Delete`. Copy takes the selection's box from the layer
  (or the whole picture for copy merged), with soft selection edges kept as transparency.
- A paste arrives selected and floating with **Move selected pixels**, at the top-left of the part of the
  canvas you can see, ready to move, scale or turn; `Enter` puts it down as one history step. `Ctrl+Z` before
  that takes it back, including the layer that paste into new layer made.
- Other programs get a PNG (with transparency) and a bitmap; images copied in other programs paste in.
- On an 8000 × 6000 image, copying all of it takes about 0.7 s and pasting it about 0.8 s. The pixels pass
  between the app's two halves in shared memory, not through messages.
- When another program is holding the clipboard, the app says so within a second.

### Changed
- Graphiq Studio opens the clipboard only for as long as it takes to put the image there, not while
  encoding it.
- Switching documents puts down pixels being moved.

## 0.2.2 — 2026-12-15

Moving and transforming.

### Added
- **Move selected pixels** (`M`) and **Move selection** (`M` again). Drag inside the box to move, a handle
  to scale (`Shift` keeps the ratio, `Alt` scales about the centre), outside the box or with the right
  button to rotate (`Shift`: 15° steps). Arrows nudge a pixel, `Ctrl`+arrows ten. `Ctrl`+drag moves a copy.
  `Enter` or **Apply** puts it down as one history step, `Esc` or **Cancel** (or `Ctrl+Z`) puts it back;
  any other tool or command applies it first.
- The pixels are sampled from where they were lifted however often you move them, so nothing gets softer.
  Whole-pixel moves, flips and quarter turns stay exact; other turns and sizes are smooth, and shrinking reads
  mipmaps.
- On an 8000 × 6000 image with all of it moving, dragging keeps up with the display (one frame per refresh).
  When the moved layer is the top one at full opacity, the pixels are drawn straight to the screen; with
  layers above, the tiles are rebuilt a few at a time, so dragging stays smooth.

### Changed
- Finding a selection's bounds reads only its outer tiles and remembers the answer.

## 0.2.1 — 2026-12-15

Refining selections, colour range and quick mask.

### Added
- **Feather** (`Ctrl+Alt+D`, `Shift+F6`), **smooth**, **expand**, **contract** and **border** in the Select
  menu, previewed on the canvas while you change the radius. They run on the GPU: expand and contract use a
  distance pass whose cost grows with the logarithm of the radius, so 400 px is about as quick as 4 px.
  Nothing shrinks or fades from the canvas edge.
- **Colour range**: selects every pixel close to a colour, softly by its fuzziness, from the whole image or
  the layer. The colour starts as the primary colour; click the picture to pick another. Adds to, takes
  from or intersects with the selection there is.
- **Quick mask** (`Q`): the selection shows as a red tint over the picture, and every brush paints it. Paint
  to select, erase or paint with the right button to deselect; soft brushes make soft selections. `Q` again
  shows the marching ants.
- Dialogs that preview on the canvas sit at the side without dimming the picture.

### Fixed
- After a rectangle, ellipse or lasso selection, images opened later could show wrong colours where they are
  partly transparent.

## 0.2.0 — 2026-12-15

Selections: the first part of v0.2.

### Added
- **Selection tools** on `S` (cycles, `Shift+S` backwards): **Rectangle**, **Lasso** (freehand, or polygon:
  click the corners, double-click or `Enter` to close, `Backspace` takes back a corner, `Esc` cancels),
  **Ellipse** and **Magic wand** (tolerance, connected or global with `Shift`, the layer or the whole image).
- **Selection modes** from the option bar or the keys: `Ctrl` adds, `Alt` subtracts, `Alt` + right button
  intersects, `Ctrl` + right button inverts. `Shift` keeps a square or a circle. A click without a drag
  deselects.
- The selection is an 8-bit mask, so smooth edges on the ellipse and lasso are real; **marching ants** are
  drawn on the GPU.
- **Select** menu: select all (`Ctrl+A`), deselect (`Ctrl+D`, `Enter`), invert (`Ctrl+I`), reselect
  (`Ctrl+Shift+J`). Every selection change is a step in the History panel.
- **Painting stays inside the selection**, soft edges included. `Delete` erases what's selected,
  `Backspace` fills it with the primary colour and `Shift+Backspace` with the secondary.
- **Crop to selection** (`Ctrl+Shift+X`) and **zoom to selection** (`Ctrl+Shift+B`).

### Fixed
- On a short window the panels on the right scroll, instead of pushing the title bar out of view.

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
