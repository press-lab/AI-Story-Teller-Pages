// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
afterEach(() => vi.unstubAllGlobals());
import { defaults, readSettings, saveSettings, validateSettings } from "./vectorSettings";

it("defaults to off and validates device-only experimental tuning", () => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => values.set(key, value) });
  expect(readSettings()).toEqual(defaults);
  const settings = validateSettings({ mode: "shadow", maxCandidates: -1, minSimilarity: 0.72, historyMessages: 3.5, waitMs: Infinity });
  expect(settings).toEqual({ ...defaults, mode: "shadow", minSimilarity: 0.72 });
  saveSettings(settings);
  expect(readSettings()).toEqual(settings);
});
