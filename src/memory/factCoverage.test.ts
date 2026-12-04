import { describe, expect, it } from "vitest";
import { keyAllowance } from "./factCoverage";

describe("keyAllowance", () => {
  it("gives a single fact and empty text the minimum of three", () => {
    expect(keyAllowance("One fact.")).toBe(3);
    expect(keyAllowance("")).toBe(3);
  });
  it("grows with the number of statements: 1.5 per statement, rounded up", () => {
    expect(keyAllowance("First fact. Second fact. Third fact. Fourth fact.")).toBe(6);
    expect(keyAllowance(Array.from({ length: 17 }, (_, index) => `[2026-12-03] Fact number ${index + 1}.`).join("\n"))).toBe(26);
  });
});
