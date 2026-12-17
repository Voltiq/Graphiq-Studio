import { describe, expect, it } from "vitest";
import { addLayer, clipBase, deleteLayer, Doc, groupLayers, moveLayerTo, newGroup, newLayer, setLayerProps, spliceLayers, ungroupLayers, type Layer } from "./document";

/** A document with layers named a, b, c… (bottom first), no pixels. */
function docWith(...names: string[]): { doc: Doc; l: Record<string, Layer> } {
  const doc = new Doc(100, 100, "test");
  const l: Record<string, Layer> = {};
  for (const n of names) {
    l[n] = newLayer(doc, n);
    doc.layers.push(l[n]);
  }
  doc.activeId = doc.layers[doc.layers.length - 1].id;
  return { doc, l };
}

const names = (list: Layer[]): string => list.map((x) => (x.children ? `${x.name}[${names(x.children)}]` : x.name)).join(" ");

describe("layer groups", () => {
  it("groups picked layers where the topmost was, and undoes", () => {
    const { doc, l } = docWith("a", "b", "c", "d");
    groupLayers(doc, [l.b, l.d], newGroup(doc, "G"));
    expect(names(doc.layers)).toBe("a c G[b d]");
    expect(doc.active?.name).toBe("G");
    doc.history.undo();
    expect(names(doc.layers)).toBe("a b c d");
    doc.history.redo();
    expect(names(doc.layers)).toBe("a c G[b d]");
  });

  it("finds layers in groups, their parents, and where new layers go", () => {
    const { doc, l } = docWith("a", "b");
    const g = newGroup(doc, "G");
    groupLayers(doc, [l.b], g);
    expect(doc.layer(l.b.id)).toBe(l.b);
    expect(doc.parentOf(l.b)).toBe(g);
    expect(doc.siblingsOf(l.b)).toBe(g.children);
    // A selected group takes the new layer at its top.
    addLayer(doc, newLayer(doc, "n"));
    expect(names(doc.layers)).toBe("a G[b n]");
    expect(doc.panelRows().map((r) => `${r.layer.name}:${r.depth}`)).toEqual(["G:0", "n:1", "b:1", "a:0"]);
    g.collapsed = true;
    expect(doc.panelRows().map((r) => r.layer.name)).toEqual(["G", "a"]);
  });

  it("ungroups in place, keeping undo of earlier steps working", () => {
    const { doc, l } = docWith("a", "b", "c");
    const g = newGroup(doc, "G");
    groupLayers(doc, [l.b, l.c], g);
    doc.activeId = l.c.id;
    addLayer(doc, newLayer(doc, "n"));
    expect(names(doc.layers)).toBe("a G[b c n]");
    ungroupLayers(doc, g);
    expect(names(doc.layers)).toBe("a b c n");
    doc.history.undo();
    expect(names(doc.layers)).toBe("a G[b c n]");
    doc.history.undo();
    expect(names(doc.layers)).toBe("a G[b c]");
    doc.history.undo();
    expect(names(doc.layers)).toBe("a b c");
  });

  it("moves layers into and out of groups, never into themselves", () => {
    const { doc, l } = docWith("a", "b", "c");
    const g = newGroup(doc, "G");
    groupLayers(doc, [l.b], g);
    moveLayerTo(doc, l.c, { list: g.children!, index: 0 });
    expect(names(doc.layers)).toBe("a G[c b]");
    moveLayerTo(doc, l.b, { list: doc.layers, index: 0 });
    expect(names(doc.layers)).toBe("b a G[c]");
    moveLayerTo(doc, g, { list: g.children!, index: 0 });
    expect(names(doc.layers)).toBe("b a G[c]");
    doc.history.undo();
    doc.history.undo();
    expect(names(doc.layers)).toBe("a G[b] c");
  });

  it("deletes a group with what's in it, and replaces layers in a group", () => {
    const { doc, l } = docWith("a", "b", "c");
    const g = newGroup(doc, "G");
    groupLayers(doc, [l.b, l.c], g);
    const m = newLayer(doc, "m");
    spliceLayers(doc, g.children!, 0, 2, [m], m.id, "Merge", "merge");
    expect(names(doc.layers)).toBe("a G[m]");
    doc.history.undo();
    expect(names(doc.layers)).toBe("a G[b c]");
    expect(deleteLayer(doc, g)).toBe(true);
    expect(names(doc.layers)).toBe("a");
    expect(deleteLayer(doc, l.a)).toBe(false);
  });

  it("locks through groups", () => {
    const { doc, l } = docWith("a", "b");
    const g = newGroup(doc, "G");
    groupLayers(doc, [l.b], g);
    expect(doc.locked(l.b, "pixels")).toBe(false);
    setLayerProps(doc, g, { lock: { position: true } });
    expect(doc.locked(l.b, "position")).toBe(true);
    expect(doc.locked(l.b, "pixels")).toBe(false);
    setLayerProps(doc, l.b, { lock: { all: true } });
    expect(doc.locked(l.b, "pixels")).toBe(true);
    expect(doc.shows(l.b)).toBe(true);
    setLayerProps(doc, g, { visible: false });
    expect(doc.shows(l.b)).toBe(false);
  });
});

describe("clipping masks", () => {
  it("clips a run of layers to the first unclipped one below", () => {
    const { doc, l } = docWith("a", "b", "c", "d");
    setLayerProps(doc, l.c, { clip: true });
    setLayerProps(doc, l.d, { clip: true });
    expect(clipBase(doc.layers, 2)).toBe(l.b);
    expect(clipBase(doc.layers, 3)).toBe(l.b);
    expect(clipBase(doc.layers, 1)).toBeUndefined();
    doc.history.undo();
    expect(clipBase(doc.layers, 3)).toBeUndefined();
  });

  it("has nothing to clip to at the bottom", () => {
    const { doc, l } = docWith("a", "b");
    l.a.clip = true;
    l.b.clip = true;
    expect(clipBase(doc.layers, 0)).toBeUndefined();
    expect(clipBase(doc.layers, 1)).toBeUndefined();
  });
});
