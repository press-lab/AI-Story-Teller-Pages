import type { VectorSettings } from "./vectorTypes";

const KEY = "aist.local-semantic-retrieval.v1";

export const defaults: VectorSettings = {
  mode: "disabled",
  maxCandidates: 3,
  minSimilarity: 0.50,
  historyMessages: 4,
  waitMs: 250,
};

export function validateSettings(value?: Partial<VectorSettings> | null): VectorSettings {
  function number(input: unknown, fallback: number, min: number, max: number, integer = true) {
    return typeof input === "number" && Number.isFinite(input) && input >= min && input <= max
      && (!integer || Number.isInteger(input)) ? input : fallback;
  }
  return {
    mode: value?.mode === "enabled" || value?.mode === "shadow" ? value.mode : "disabled",
    maxCandidates: number(value?.maxCandidates, defaults.maxCandidates, 1, 20),
    minSimilarity: number(value?.minSimilarity, defaults.minSimilarity, 0, 1, false),
    historyMessages: number(value?.historyMessages, defaults.historyMessages, 1, 8),
    waitMs: number(value?.waitMs, defaults.waitMs, 25, 2000),
  };
}

export function readSettings(): VectorSettings {
  try { return validateSettings(JSON.parse(localStorage.getItem(KEY) ?? "null")); }
  catch { return { ...defaults }; }
}

export function saveSettings(settings: VectorSettings): void {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); }
  catch { /* Keep the in-memory preference when device storage is unavailable. */ }
}
