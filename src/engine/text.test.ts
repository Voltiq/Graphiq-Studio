import { describe, expect, it } from "vitest";
import { fontString } from "./text";

describe("text fonts", () => {
  it("quotes the family, so names with spaces and digits work", () => {
    expect(fontString({ font: "Segoe UI", size: 72, weight: 700, italic: true })).toBe('italic 700 72px "Segoe UI", sans-serif');
    expect(fontString({ font: 'Bad"Name', size: 10, weight: 400, italic: false })).toBe('400 10px "BadName", sans-serif');
  });
});
