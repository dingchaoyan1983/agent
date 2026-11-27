import { describe, it, expect } from "vitest";
import { revealStep } from "./typing.ts";

describe("revealStep", () => {
  it("reveals more characters when the backlog is large", () => {
    expect(revealStep(0, 1000)).toBe(25);
    expect(revealStep(0, 40)).toBe(1);
  });

  it("never passes the end and always advances", () => {
    expect(revealStep(999, 1000)).toBe(1000);
    expect(revealStep(1000, 1000)).toBe(1000);
    expect(revealStep(0, 0)).toBe(0);
    expect(revealStep(5, 5)).toBe(5);
  });
});
