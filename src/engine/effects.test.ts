import { describe, expect, it } from "vitest";
import { cloneLayer, Doc, newLayer, styled, styleStep, type LayerStyle } from "./document";
import { defaultEffect, EFFECT_KINDS, reachOf } from "./effects";

function docWithLayer() {
  const doc = new Doc(100, 100, "test");
  const layer = newLayer(doc, "a");
  doc.layers.push(layer);
  doc.activeId = layer.id;
  return { doc, layer };
}

describe("layer effects", () => {
  it("adds a style as one step, and undoes it", () => {
    const { doc, layer } = docWithLayer();
    const style: LayerStyle = { effects: [defaultEffect("dropShadow")], fill: 1 };
    styleStep(doc, layer, style, "Layer style");
    expect(layer.style).toBe(style);
    expect(styled(layer)).toBe(true);
    doc.history.undo();
    expect(layer.style).toBeUndefined();
    doc.history.redo();
    expect(layer.style).toBe(style);
  });

  it("drops a style with nothing in it", () => {
    const { doc, layer } = docWithLayer();
    styleStep(doc, layer, { effects: [], fill: 1 }, "Layer style");
    expect(layer.style).toBeUndefined();
    // A fill opacity alone is a style.
    styleStep(doc, layer, { effects: [], fill: 0.5 }, "Layer style");
    expect(styled(layer)).toBe(true);
  });

  it("shows nothing when every effect is off or all are hidden", () => {
    const { doc, layer } = docWithLayer();
    styleStep(doc, layer, { effects: [{ ...defaultEffect("stroke"), enabled: false }], fill: 1 }, "x");
    expect(styled(layer)).toBe(false);
    styleStep(doc, layer, { effects: [defaultEffect("stroke")], fill: 1, hidden: true }, "x");
    expect(styled(layer)).toBe(false);
  });

  it("reaches as far as its widest effect, at most a tile", () => {
    const s = (o: Partial<ReturnType<typeof defaultEffect>>, kind: Parameters<typeof defaultEffect>[0] = "dropShadow"): LayerStyle => ({ effects: [{ ...defaultEffect(kind), ...o }], fill: 1 });
    expect(reachOf(s({ distance: 10, size: 20 }))).toBe(32);
    expect(reachOf(s({ size: 8 }, "stroke"))).toBe(10);
    expect(reachOf(s({}, "colourOverlay"))).toBe(0);
    expect(reachOf(s({ distance: 250, size: 250 }))).toBe(502);
    expect(reachOf(s({ size: 900 }, "stroke"))).toBe(512);
    expect(reachOf(s({ enabled: false, size: 100 }, "stroke"))).toBe(0);
  });

  it("has starting values for every kind, and a copy shares the style", () => {
    for (const k of EFFECT_KINDS) expect(defaultEffect(k).kind).toBe(k);
    expect(defaultEffect("gradientOverlay").gradient?.kind).toBe("gradient");
    const { doc, layer } = docWithLayer();
    styleStep(doc, layer, { effects: [defaultEffect("outerGlow")], fill: 1 }, "x");
    expect(cloneLayer(layer, "b").style).toBe(layer.style);
  });
});
