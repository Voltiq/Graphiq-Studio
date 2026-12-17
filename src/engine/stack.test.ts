import { describe, expect, it } from "vitest";
import { Doc, newLayer, type Layer } from "./document";
import { defaultEffect } from "./effects";
import { clippedTo, soloLayers, stackOf, stepOn } from "./stack";

function setup() {
  const doc = new Doc(100, 100, "test");
  const base = newLayer(doc, "base");
  const above = newLayer(doc, "clipped");
  above.clip = true;
  const top = newLayer(doc, "top");
  doc.layers.push(base, above, top);
  doc.activeId = base.id;
  const filter = (id: string): NonNullable<Layer["filters"]>[number] => ({ id, params: {}, enabled: true, opacity: 1, blend: "normal" }) as never;
  base.filters = [filter("gaussianBlur"), filter("pixelate")];
  base.style = { effects: [defaultEffect("dropShadow"), defaultEffect("stroke")], fill: 1 };
  return { doc, base, above, top };
}

describe("edit stack", () => {
  it("lists a layer's steps in the order they apply", () => {
    const { doc, base, above } = setup();
    expect(stackOf(doc, base).map((s) => s.kind)).toEqual(["content", "filter", "filter", "effect", "effect", "clipped"]);
    expect(clippedTo(doc, base)).toEqual([above]);
    expect(clippedTo(doc, above)).toEqual([]);
  });

  it("knows which steps are on", () => {
    const { doc, base } = setup();
    base.filters![1].enabled = false;
    base.style = { ...base.style!, hidden: true };
    expect(stackOf(doc, base).map((s) => stepOn(base, s))).toEqual([true, true, false, false, false, true]);
  });

  it("shows the layer alone up to a step, without changing it", () => {
    const { doc, base, above } = setup();
    base.opacity = 0.5;
    const steps = stackOf(doc, base);
    const [view, ...rest] = soloLayers(base, steps, 1);
    expect(view.filters?.length).toBe(1);
    expect(view.style).toBeUndefined();
    expect(view.opacity).toBe(1);
    expect(view.tiles).toBe(base.tiles);
    expect(rest).toEqual([]);
    const all = soloLayers(base, steps, steps.length - 1);
    expect(all[0].style?.effects.length).toBe(2);
    expect(all[1]).toBe(above);
    expect(soloLayers(base, steps, 3)[0].style?.effects.map((e) => e.kind)).toEqual(["dropShadow"]);
    expect(base.filters?.length).toBe(2);
    expect(base.opacity).toBe(0.5);
  });
});
