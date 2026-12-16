import { describe, expect, it } from "vitest";
import { blur, type Plan } from "./filter";
import { FILTERS, filterDefaults } from "./filters";
import { EFFECTS_MENU } from "../state/filter";

const ctx = { width: 8000, height: 6000, colours: { primary: [0, 0, 0] as [number, number, number], secondary: [255, 255, 255] as [number, number, number] } };

/** Plans for a spread of values: defaults, each slider at its ends and in the middle. */
function plans(): { id: string; plan: Plan }[] {
  const out: { id: string; plan: Plan }[] = [];
  for (const d of FILTERS) {
    const base = filterDefaults(d);
    const sets = [base];
    for (const p of d.params) for (const v of [p.min, p.max, (p.min + p.max) / 2]) sets.push({ ...base, [p.key]: v });
    for (const s of sets) {
      const plan = d.plan(s, ctx);
      if (plan) out.push({ id: d.id, plan });
    }
  }
  return out;
}

describe("filters", () => {
  it("have unique ids and defaults inside their ranges", () => {
    expect(new Set(FILTERS.map((d) => d.id)).size).toBe(FILTERS.length);
    for (const d of FILTERS) for (const p of d.params) expect(p.default >= p.min && p.default <= p.max, `${d.id}.${p.key}`).toBe(true);
  });

  it("are all reachable from a menu", () => {
    const listed = new Set(EFFECTS_MENU.flatMap((m) => m.items));
    // Shadows / highlights sits in the Adjustments menu.
    for (const d of FILTERS) if (d.id !== "shadowsHighlights") expect(listed.has(d.id), d.id).toBe(true);
  });

  it("use one GLSL source per program key", () => {
    const seen = new Map<string, string>();
    for (const { id, plan } of plans()) {
      for (const pass of [...(plan.low ?? []), ...plan.tile]) {
        const key = `${id}/${pass.key}`;
        const before = seen.get(key);
        if (before !== undefined) expect(pass.glsl, key).toBe(before);
        seen.set(key, pass.glsl);
      }
    }
  });

  it("end every plan with a tile pass, and only use margins before the last", () => {
    for (const { id, plan } of plans()) {
      expect(plan.tile.length, id).toBeGreaterThan(0);
      expect(plan.tile[plan.tile.length - 1].margin, id).toBeUndefined();
      expect(plan.cost, id).toBeGreaterThan(0);
    }
  });

  it("change nothing at no radius", () => {
    const g = FILTERS.find((d) => d.id === "gaussianBlur")!;
    expect(g.plan({ radius: 0 }, ctx)).toBeNull();
  });
});

describe("blur", () => {
  it("works at full size while it is narrow", () => {
    const b = blur(4);
    expect(b.way).toBe("full");
    expect(b.tile).toHaveLength(2);
    expect(b.tile[0].margin).toEqual([0, 12]);
    expect(b.reach).toBe(12);
  });

  it("works at a reduced size when wide, keeping its taps few", () => {
    for (const r of [13, 40, 250]) {
      const b = blur(r);
      expect(b.way).toBe("low");
      const pass = b.low[0];
      expect(pass.uniforms!.u_k as number).toBeLessThanOrEqual(18);
      expect(Math.log2(pass.scale) % 1).toBe(0);
    }
  });

  it("reaches as far as its box radius", () => {
    expect(blur(5, true).reach).toBe(5);
  });
});
