import { describe, expect, it } from "vitest";
import { Doc } from "./document";
import { fitView, formatZoom, nextZoom, toImage, zoomAbout } from "./view";

describe("view", () => {
  it("fits and centres, never past 100 % by default", () => {
    const doc = new Doc(8000, 6000, "big");
    const v = fitView(doc, 1600, 1000, 20);
    expect(v.zoom).toBeCloseTo(960 / 6000);
    expect(v.x + (8000 * v.zoom) / 2).toBeCloseTo(800);
    expect(fitView(new Doc(100, 100, "small"), 1600, 1000, 20).zoom).toBe(1);
  });

  it("zooms about a point without moving it", () => {
    const v = { zoom: 0.5, x: 100, y: 50 };
    const before = toImage(v, 400, 300);
    const after = toImage(zoomAbout(v, 2, 400, 300), 400, 300);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
  });

  it("steps through the zoom levels", () => {
    expect(nextZoom(1, 1)).toBe(1.5);
    expect(nextZoom(1, -1)).toBeCloseTo(2 / 3);
    expect(nextZoom(0.7, 1)).toBe(1);
    expect(formatZoom(0.125)).toBe("12.5%");
    expect(formatZoom(2)).toBe("200%");
  });
});
