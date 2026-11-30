import { compressHistoryInWorker } from "../memory/memoryHistoryWorker";
import { mockAssessment, isAssessment } from "../test/memoryAssessment";
/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDefaultAdventure, defaultModelConfig, normalizeAdventure, makeComponent, makeBrain } from "../state/defaults";
import { adventureReducer } from "../state/adventureReducer";
import type { Adventure } from "../types/adventure";
import { sendOpenAICompatibleChatCompletion } from "../providers/openAICompatible";
import { saveAdventure } from "../db/adventureDb";
import { useAdventureRuntime } from "./useAdventureRuntime";

vi.mock("../memory/memoryHistoryWorker", () => ({ compressHistoryInWorker: vi.fn() }));
vi.mock("../db/adventureDb", () => ({ saveAdventure: vi.fn(async () => undefined) }));
vi.mock("../providers/openAICompatible", async original => ({ ...await original<typeof import("../providers/openAICompatible")>(), sendOpenAICompatibleChatCompletion: vi.fn() }));
const nativeTimeout = globalThis.setTimeout;
async function tickIdle() { await new Promise<void>(resolve => nativeTimeout(resolve, 10)); }
function fastIdleDeadline() {
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: TimerHandler, delay?: number, ...args: unknown[]) =>
    nativeTimeout(callback, delay === 120_000 ? 0 : delay, ...args)) as typeof setTimeout);
}
const provider = vi.mocked(sendOpenAICompatibleChatCompletion);
const story = "Mira waits beside the gate.";
function response(content: string) { return { content, raw: {} }; }
function setup(saved?: Adventure, keepComponents = false) {
  const initial = saved ?? createDefaultAdventure("Memory worker");
  if (!keepComponents) initial.components = [];
  const openTab = vi.fn();
  return renderHook(() => {
    const [adventure, setAdventure] = useState<Adventure | undefined>(initial);
    return { adventure, setAdventure, openTab, runtime: useAdventureRuntime(adventure, setAdventure,
      { ...defaultModelConfig, apiKey: "offline-test" }, vi.fn(), vi.fn(), openTab, async () => undefined,
      { pipeline: "legacy", enabled: true, everyNTurns: 1, generateContent: true }) };
  });
}
beforeEach(() => { vi.restoreAllMocks(); fastIdleDeadline(); vi.clearAllMocks(); provider.mockReset();
  provider.mockImplementation(async request => response(request.memoryEvaluation ? mockAssessment(request.messages) : story)); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });












it("opens and reopens a save with the reported historical failure counts without requests, notices or redirects", async () => {
  const saved = createDefaultAdventure("Historical retry regression");
  saved.activeState.turn = 192; saved.activeState.memoryRecoveryStoryTurn = 175;
  const statuses = [...Array(24).fill("quarantined"), "running", "failed", "failed"] as const;
  saved.messages = statuses.map((status, index) => ({ id: "old-source-" + index, role: "assistant", content: "An earlier saved exchange.", createdAt: "2026-01-01",
    memoryEvaluation: { turn: index + 1, status, attempts: status === "running" ? 6 : 3,
      completedGroups: ["plot", "storyCards"], lastError: "memory_model_output_invalid: Placement verdict is missing or malformed." } }));
  let hook = setup(saved); await act(async () => {});
  expect(provider).not.toHaveBeenCalled(); expect(hook.result.current.runtime.memoryWork).toBeUndefined();
  expect(hook.result.current.openTab).not.toHaveBeenCalled();
  await act(async () => { expect(await hook.result.current.runtime.submitTurn("A new turn.")).toBe(true); await tickIdle(); });
  await waitFor(() => expect(hook.result.current.runtime.memoryWork?.status).not.toBe("running"));
  expect(hook.result.current.openTab).not.toHaveBeenCalled();
  expect(provider).toHaveBeenCalledTimes(1); // First new narration, with no eligible historical source.
  expect(hook.result.current.adventure!.messages.slice(0, statuses.length)).toEqual(saved.messages);
  const reopened = normalizeAdventure(JSON.parse(JSON.stringify(hook.result.current.adventure))); hook.unmount(); provider.mockClear();
  hook = setup(reopened); await act(async () => {});
  expect(provider).not.toHaveBeenCalled(); expect(hook.result.current.runtime.memoryWork).toBeUndefined();
  expect(hook.result.current.openTab).not.toHaveBeenCalled();
});


it("manual selection starts immediately and leaves an unrelated pending source queued", async () => {
  const initial = createDefaultAdventure();
  initial.messages = ["selected", "other"].map(id => ({ id, role: "assistant", content: story, createdAt: "2026-01-01",
    memoryEvaluation: { pipeline: "legacy", status: "pending", attempts: 0, turn: 1, completedGroups: [] } }));
  const hook = setup(initial);
  await act(async () => { await hook.result.current.runtime.evaluateMemorySources(["selected"]); });
  expect(provider.mock.calls.filter(([r]) => r.memoryEvaluation)).toHaveLength(1);
  expect(hook.result.current.adventure!.messages[0].memoryEvaluation?.status).toBe("complete");
  expect(hook.result.current.adventure!.messages[1].memoryEvaluation).toMatchObject({ status: "pending", attempts: 0 });
});



// These legacy assertions inspect detailed logging. OFF contracts are tested separately.
const debugLogging = vi.hoisted(() => ({ MEMORY_DEBUG_LOGGING: true }));
vi.mock("../config/debugLogging", () => debugLogging);


it("normal narration and evaluation persist without compression requests or archive save jobs", async () => {
  const worker = vi.fn(); vi.stubGlobal("Worker", worker);
  try {
    const hook = setup();
    await act(async () => { await hook.result.current.runtime.submitTurn("I listen."); await tickIdle(); });
    await waitFor(() => expect(hook.result.current.runtime.memoryWork).toBeUndefined());
    expect(hook.result.current.adventure!.messages.at(-1)?.content).toBe(story);
    expect(provider.mock.calls.filter(([r]) => !r.memoryEvaluation)).toHaveLength(1);
    expect(provider.mock.calls.filter(([r]) => r.memoryEvaluation)).toHaveLength(0);
    expect(saveAdventure).toHaveBeenCalled();
    expect(compressHistoryInWorker).not.toHaveBeenCalled(); expect(worker).not.toHaveBeenCalled();
    for (const [saved, options] of vi.mocked(saveAdventure).mock.calls) {
      expect(saved.activeState.compressedMemoryHistory).toBeUndefined();
      expect(options?.priority).not.toBe("background");
    }
  } finally { vi.unstubAllGlobals(); }
});
