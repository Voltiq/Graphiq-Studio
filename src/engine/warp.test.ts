import { describe, expect, it } from "vitest";
import { netFromXf, netPoint, presetNet, pullNet, surfaceAt, WARP_PRESETS } from "./warp";

const box = { x: 100, y: 50, w: 300, h: 150 };
const flat = netFromXf(box, [1, 0, 0, 1, 0, 0]);

describe("warp", () => {
  it("leaves the box as it is when nothing is bent", () => {
    const [x, y] = netPoint(flat, 0.25, 0.8);
    expect(x).toBeCloseTo(175);
    expect(y).toBeCloseTo(170);
  });

  it("follows an affine transform exactly", () => {
    const net = netFromXf(box, [0.5, 0.2, -0.3, 1.1, 40, -10]);
    const [x, y] = netPoint(net, 0.6, 0.3);
    const px = 100 + 0.6 * 300;
    const py = 50 + 0.3 * 150;
    expect(x).toBeCloseTo(0.5 * px - 0.3 * py + 40);
    expect(y).toBeCloseTo(0.2 * px + 1.1 * py - 10);
  });

  it("pulls the surface point that was grabbed exactly to the pointer", () => {
    const net = pullNet(flat, 0.4, 0.6, [30, -20]);
    const [x, y] = netPoint(net, 0.4, 0.6);
    expect(x).toBeCloseTo(100 + 0.4 * 300 + 30);
    expect(y).toBeCloseTo(50 + 0.6 * 150 - 20);
  });

  it("finds where on the box a point of the surface comes from", () => {
    const net = presetNet("bulge", 0.7, box, flat);
    const p = netPoint(net, 0.3, 0.2);
    const uv = surfaceAt(net, p[0], p[1], 1)!;
    expect(uv[0]).toBeCloseTo(0.3, 3);
    expect(uv[1]).toBeCloseTo(0.2, 3);
    expect(surfaceAt(net, 1000, 1000, 5)).toBeNull();
  });

  it("bends by its presets, and not at all at 0", () => {
    const arch = presetNet("arch", 1, box, flat);
    expect(netPoint(arch, 0.5, 0)[1]).toBeCloseTo(50 - 75);
    for (const p of WARP_PRESETS) {
      const n = presetNet(p, 0, box, flat);
      n.forEach((q, i) => expect(q).toEqual([flat[i][0], flat[i][1]].map((v) => expect.closeTo(v, 9))));
    }
  });
});
