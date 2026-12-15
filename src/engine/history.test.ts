import { describe, expect, it } from "vitest";
import { History, type Step } from "./history";

function counter() {
  const state = { value: 0, disposed: [] as [string, boolean][] };
  const step = (label: string, by: number): Step => ({
    label,
    icon: "x",
    undo: () => void (state.value -= by),
    redo: () => void (state.value += by),
    dispose: (applied) => void state.disposed.push([label, applied]),
  });
  return { state, step };
}

describe("history", () => {
  it("undoes, redoes and jumps", () => {
    const { state, step } = counter();
    const h = new History();
    for (const n of [1, 2, 3]) {
      state.value += n;
      h.push(step(`+${n}`, n));
    }
    expect(state.value).toBe(6);
    h.undo();
    expect(state.value).toBe(3);
    h.goTo(0);
    expect(state.value).toBe(0);
    h.goTo(3);
    expect(state.value).toBe(6);
    expect(h.canRedo).toBe(false);
  });

  it("drops the redo steps as not applied when a new step comes", () => {
    const { state, step } = counter();
    const h = new History();
    h.push(step("a", 1));
    h.push(step("b", 1));
    h.undo();
    h.push(step("c", 1));
    expect(state.disposed).toEqual([["b", false]]);
    h.clear();
    expect(state.disposed).toEqual([["b", false], ["a", true], ["c", true]]);
  });
});
