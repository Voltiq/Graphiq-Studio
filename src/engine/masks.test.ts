import { describe, expect, it } from "vitest";
import { Doc, mapPixels, maskLayer, maskStep, newLayer, setMaskProps, type Layer } from "./document";
import { Tile } from "./tile";

/** A tile standing in for pixels: these tests never draw. */
const fake = () => new Tile({} as WebGLTexture).retain();

function docWithLayer(): { doc: Doc; layer: Layer } {
  const doc = new Doc(100, 100, "test");
  const layer = newLayer(doc, "a");
  doc.layers.push(layer);
  doc.activeId = layer.id;
  return { doc, layer };
}

describe("layer masks", () => {
  it("edits the mask through a view of the layer", () => {
    const { doc, layer } = docWithLayer();
    maskStep(doc, layer, { tiles: new Array(doc.tileCount).fill(null), fill: 1, enabled: true, linked: true, rev: 0 }, "Add mask");
    expect(doc.target).toBe(layer);
    doc.maskEditing = true;
    const view = doc.target!;
    expect(view).toBe(maskLayer(layer));
    expect(view.id).toBe(-layer.id);
    expect(doc.layer(-layer.id)).toBe(view);
    expect(doc.owner(view)).toBe(layer);
    // Tiles set on the view land on the mask.
    const t = fake();
    view.tiles = [t];
    expect(layer.mask!.tiles[0]).toBe(t);
    // Changing the mask changes how the layer looks.
    const rev = layer.rev;
    view.rev++;
    expect(layer.rev).toBeGreaterThan(rev);
  });

  it("keeps the mask's tiles in use and frees them when it goes", () => {
    const { doc, layer } = docWithLayer();
    const t = fake();
    maskStep(doc, layer, { tiles: [t], fill: 0, enabled: true, linked: true, rev: 0 }, "Add mask");
    const used = new Set<Tile>();
    doc.tilesInUse(used);
    expect(used.has(t)).toBe(true);
    maskStep(doc, layer, undefined, "Delete mask");
    expect(layer.mask).toBeUndefined();
    doc.history.undo();
    expect(layer.mask?.tiles[0]).toBe(t);
    expect(layer.mask?.fill).toBe(0);
  });

  it("turns off and unlinks as undoable steps", () => {
    const { doc, layer } = docWithLayer();
    maskStep(doc, layer, { tiles: [null], fill: 1, enabled: true, linked: true, rev: 0 }, "Add mask");
    setMaskProps(doc, layer, { enabled: false }, "Off");
    setMaskProps(doc, layer, { linked: false }, "Unlink");
    expect(layer.mask).toMatchObject({ enabled: false, linked: false });
    doc.history.undo();
    expect(layer.mask).toMatchObject({ enabled: false, linked: true });
    doc.history.undo();
    expect(layer.mask).toMatchObject({ enabled: true, linked: true });
  });

  it("moves a linked mask with the layer, and leaves an unlinked one", () => {
    const { layer } = docWithLayer();
    const moved: number[] = [];
    const fn = (l: Layer) => {
      moved.push(l.id);
      return l.tiles;
    };
    layer.mask = { tiles: [null], fill: 1, enabled: true, linked: true, rev: 0 };
    mapPixels(layer, fn, "linked");
    expect(moved).toEqual([-layer.id, layer.id]);
    moved.length = 0;
    layer.mask.linked = false;
    mapPixels(layer, fn, "linked");
    expect(moved).toEqual([layer.id]);
    // Canvas changes (crop, rotate) take every mask along.
    moved.length = 0;
    mapPixels(layer, fn, "all");
    expect(moved).toEqual([-layer.id, layer.id]);
  });

  it("lets a pixel lock through to the mask but not a full lock", () => {
    const { doc, layer } = docWithLayer();
    layer.mask = { tiles: [null], fill: 1, enabled: true, linked: true, rev: 0 };
    const view = maskLayer(layer);
    layer.lock = { pixels: true, position: false, all: false };
    expect(doc.locked(layer, "pixels")).toBe(true);
    expect(doc.locked(view, "pixels")).toBe(false);
    layer.lock = { pixels: false, position: false, all: true };
    expect(doc.locked(view, "pixels")).toBe(true);
  });
});

describe("adjustment layers", () => {
  it("changes its settings as one step, and redraws everything below", async () => {
    const { setAdjustStep } = await import("./document");
    const { doc, layer } = docWithLayer();
    layer.adjust = { id: "invert", params: {}, lut: null };
    doc.dirty.clear();
    setAdjustStep(doc, layer, { id: "invert", params: { x: 1 }, lut: null }, "Invert");
    expect(doc.dirty.size).toBe(doc.tileCount);
    expect(layer.adjust.params.x).toBe(1);
    doc.history.undo();
    expect(layer.adjust.params.x).toBeUndefined();
  });
});

describe("live filters", () => {
  const blur = { id: "gaussianBlur" as const, params: { radius: 4 }, colours: { primary: [0, 0, 0], secondary: [1, 1, 1] } as never, enabled: true, opacity: 1, blend: "normal" as const };

  it("adds filters with a mask that comes and goes with them", async () => {
    const { filtersStep } = await import("./document");
    const { doc, layer } = docWithLayer();
    filtersStep(doc, layer, [blur], "Live blur");
    expect(layer.filters).toHaveLength(1);
    const mask = layer.filterMask!;
    expect(mask.fill).toBe(1);
    // A second filter keeps the same mask.
    filtersStep(doc, layer, [blur, { ...blur, params: { radius: 8 } }], "Live blur");
    expect(layer.filterMask).toBe(mask);
    // Taking them all away takes the mask too; undo brings both back.
    filtersStep(doc, layer, undefined, "Delete live filters");
    expect(layer.filters).toBeUndefined();
    expect(layer.filterMask).toBeUndefined();
    doc.history.undo();
    expect(layer.filters).toHaveLength(2);
    expect(layer.filterMask).toBe(mask);
    doc.history.undo();
    doc.history.undo();
    expect(layer.filters).toBeUndefined();
  });

  it("paints the filters' mask through a view of its own", async () => {
    const { filtersStep, viewOf } = await import("./document");
    const { doc, layer } = docWithLayer();
    filtersStep(doc, layer, [blur], "Live blur");
    maskStep(doc, layer, { tiles: new Array(doc.tileCount).fill(null), fill: 1, enabled: true, linked: true, rev: 0 }, "Add mask");
    doc.maskEditing = true;
    doc.maskKind = "filters";
    const view = doc.target!;
    expect(view).toBe(maskLayer(layer, "filters"));
    expect(view).not.toBe(maskLayer(layer));
    expect(viewOf(view.id)).toEqual({ layerId: layer.id, kind: "filters" });
    expect(doc.layer(view.id)).toBe(view);
    expect(doc.owner(view)).toBe(layer);
    const t = fake();
    view.tiles = [t];
    expect(layer.filterMask!.tiles[0]).toBe(t);
    expect(layer.mask!.tiles[0]).toBeNull();
    // Leaving mask editing goes back to the layer's own mask next time.
    doc.maskEditing = false;
    expect(doc.maskKind).toBe("mask");
  });
});
