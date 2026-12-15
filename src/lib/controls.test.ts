import { describe, expect, it } from "vitest";
import { evaluate } from "../components/ui/Controls";
import { hsvToRgb, rgbToHsv } from "./color";
import { comboOf } from "./keys";

describe("number fields", () => {
  it("take numbers and simple sums", () => {
    expect(evaluate("42")).toBe(42);
    expect(evaluate("1,5")).toBe(1.5);
    expect(evaluate("120*2")).toBe(240);
    expect(evaluate("1920 / 2 + 10")).toBe(970);
    expect(evaluate("(2+3)×4")).toBe(20);
    expect(evaluate("-8")).toBe(-8);
    expect(evaluate("abc")).toBeNull();
    expect(evaluate("4/0")).toBeNull();
    expect(evaluate("2+")).toBeNull();
  });
});

describe("colour", () => {
  it("goes to HSV and back", () => {
    for (const rgb of [[255, 0, 0], [100, 141, 255], [0, 0, 0], [255, 255, 255], [17, 19, 24]] as [number, number, number][]) {
      const { h, s, v } = rgbToHsv(rgb[0], rgb[1], rgb[2]);
      expect(hsvToRgb(h, s, v)).toEqual([...rgb]);
    }
  });
});

describe("key combinations", () => {
  const ev = (key: string, code: string, mods: Partial<KeyboardEvent> = {}) =>
    ({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent;
  it("names keys as the command list writes them", () => {
    expect(comboOf(ev(" ", "Space"))).toBe("Space");
    expect(comboOf(ev("n", "KeyN", { ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+N");
    expect(comboOf(ev("{", "BracketLeft", { ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+[");
    expect(comboOf(ev("+", "NumpadAdd", { ctrlKey: true }))).toBe("Ctrl+NumpadAdd");
    expect(comboOf(ev("PageUp", "PageUp", { altKey: true }))).toBe("Alt+PageUp");
  });
});
