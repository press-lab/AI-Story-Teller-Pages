import { mockAssessment, isAssessment } from "../test/memoryAssessment";
/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDefaultAdventure, defaultModelConfig, normalizeAdventure } from "../state/defaults";
import type { Adventure, MemoryDetectionSettings } from "../types/adventure";
import { useAdventureRuntime } from "./useAdventureRuntime";
import { sendOpenAICompatibleChatCompletion } from "../providers/openAICompatible";
import { saveAdventure } from "../db/adventureDb";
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
function setup(saved?: Adventure, overrides: Partial<MemoryDetectionSettings> = {}) {
  const initial = saved ?? createDefaultAdventure("Independent runtime");
  initial.components = [];
  return renderHook(() => {
    const [adventure, setAdventure] = useState<Adventure | undefined>(initial);
    const runtime = useAdventureRuntime(adventure, setAdventure, { ...defaultModelConfig, apiKey: "offline-test" }, vi.fn(), vi.fn(), vi.fn(), async () => undefined,
      { pipeline: "legacy", enabled: true, everyNTurns: 1, generateContent: true, ...overrides });
    return { adventure, runtime, setAdventure };
  });
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });
beforeEach(() => {
  vi.restoreAllMocks(); fastIdleDeadline(); vi.clearAllMocks(); provider.mockReset();
  provider.mockImplementation(async request => ({ content: request.memoryEvaluation ? mockAssessment(request.messages) : story, raw: {} }));
});
it("honors global OFF and manual-only cadence over saved ON settings", async () => {
  for (const overrides of [{ enabled: false }, { everyNTurns: 0 }]) {
    provider.mockClear(); const hook = setup(undefined, overrides);
    await act(async () => { await hook.result.current.runtime.submitTurn("I listen."); await tickIdle(); });
  await waitFor(() => expect(hook.result.current.runtime.memoryWork?.status).not.toBe("running"));
    expect(provider).toHaveBeenCalledTimes(1);
    expect(hook.result.current.adventure!.messages.at(-1)?.memoryEvaluation).toBeUndefined(); hook.unmount();
  }
});
it.each([story, story + '<memory_updates>{invalid}', story + '<memory_updates>{"updates":[]}</memory_updates>'])("preserves prose when the initial response has a legacy tail %s", async content => {
  provider.mockImplementation(async request => ({ content: request.memoryEvaluation ? mockAssessment(request.messages) : content, raw: {} }));
  const hook = setup(); await act(async () => { await hook.result.current.runtime.submitTurn("I listen."); await tickIdle(); });
  await waitFor(() => expect(hook.result.current.runtime.memoryWork?.status).not.toBe("running"));
  expect(hook.result.current.adventure!.messages.at(-1)?.content).toBe(story);
  expect(hook.result.current.adventure!.messages.at(-1)?.memoryEvaluation?.status).toBe("pending");
  expect(provider).toHaveBeenCalledTimes(1);
});
it("does not replay legacy or new pending memory on load", async () => {
  const saved = createDefaultAdventure();
  saved.messages = Array.from({ length: 80 }, (_, i) => ({ id: String(i), role: "assistant" as const, content: story, createdAt: "2026-01-01", memoryRecovery: { status: "pending" as const, turn: i } }));
  saved.messages[0].memoryEvaluation = { status: "failed", turn: 1, attempts: 1, completedGroups: [] };
  const hook = setup(normalizeAdventure(saved)); await act(async () => {});
  expect(provider).not.toHaveBeenCalled(); expect(hook.result.current.adventure!.messages).toHaveLength(80);
});
it("blocks duplicate submissions before React rerenders loading", async () => {
  const hook = setup();
  await act(async () => { await Promise.all([hook.result.current.runtime.submitTurn("I listen."), hook.result.current.runtime.submitTurn("I listen.")]); await tickIdle(); });
  await waitFor(() => expect(hook.result.current.runtime.memoryWork?.status).not.toBe("running"));
  expect(provider).toHaveBeenCalledTimes(1);
});
it("does not count OOC or failed narration as an evaluated story source", async () => {
  const hook = setup(); await act(async () => { await hook.result.current.runtime.submitTurn("Explain this.", "comms"); await tickIdle(); });
  await waitFor(() => expect(hook.result.current.runtime.memoryWork?.status).not.toBe("running"));
  expect(provider).toHaveBeenCalledTimes(1);
  expect(hook.result.current.adventure!.messages.at(-1)?.memoryEvaluation).toBeUndefined();
  provider.mockRejectedValueOnce(new Error("offline narration"));
  await act(async () => { await hook.result.current.runtime.continueTurn(); await tickIdle(); });
  await waitFor(() => expect(hook.result.current.runtime.memoryWork?.status).not.toBe("running"));
  expect(hook.result.current.adventure!.activeState.memoryRecoveryStoryTurn ?? 0).toBe(0);
});
it("allows explicit bounded evaluation of a legacy source while automatic memory is disabled", async () => {
  const a = createDefaultAdventure(); a.messages = [{ id: "legacy", role: "assistant", content: story, createdAt: "2026-01-01" }];
  const hook = setup(a, { enabled: false });
  await act(async () => { await hook.result.current.runtime.evaluateMemorySources(["legacy"]); });
  expect(provider).toHaveBeenCalledTimes(1);
  expect(hook.result.current.adventure!.messages[0].memoryEvaluation?.status).toBe("complete");
});

it("pauses invalid memory configuration before claims while narration continues, then allows explicit recovery", async () => {
  const a = createDefaultAdventure("Invalid evaluator");
  a.semanticEvaluationSettings = { ...a.semanticEvaluationSettings, backgroundProviderConfig: { baseUrl: "1", model: "" } };
  const hook = setup(a);
  for (let n = 0; n < 4; n++) {
    await act(async () => { await hook.result.current.runtime.submitTurn("I listen."); await tickIdle(); });
    await waitFor(() => expect(hook.result.current.runtime.memoryWork?.status).not.toBe("running"));
  }
  expect(provider.mock.calls.filter(([request]) => request.memoryEvaluation)).toHaveLength(0);
  const state = hook.result.current.adventure!;
  const sources = state.messages.filter(message => message.role === "assistant");
  expect(sources).toHaveLength(4);
  expect(sources.every(message => message.memoryEvaluation?.attempts === 0 && message.memoryEvaluation.status === "pending")).toBe(true);
  expect(state.activeState.memoryDiagnostics).toContainEqual(expect.objectContaining({ outcome: "not_attempted", failureCategory: "configuration" }));
  provider.mockImplementation(async request => {
    if (!request.memoryEvaluation) return { content: story, raw: {} };
    const payload = JSON.parse(request.messages.at(-1)!.content);
    return { content: JSON.stringify({ sources: payload.sources.map((source: { sourceId: string }) => ({ sourceId: source.sourceId, findings: [] })) }), raw: {} };
  });
  await act(async () => { hook.result.current.setAdventure({ ...state, semanticEvaluationSettings: { ...state.semanticEvaluationSettings, backgroundProviderConfig: undefined } }); });
  expect(provider.mock.calls.filter(([request]) => request.memoryEvaluation)).toHaveLength(0);
  await act(async () => { await hook.result.current.runtime.evaluateMemorySources([sources[0].id]); });
  expect(hook.result.current.adventure!.messages.find(message => message.id === sources[0].id)?.memoryEvaluation?.status).toBe("complete");
  expect(hook.result.current.adventure!.messages.find(message => message.id === sources[1].id)?.memoryEvaluation?.attempts).toBe(0);
});

// These legacy assertions inspect detailed logging. OFF contracts are tested separately.
const debugLogging = vi.hoisted(() => ({ MEMORY_DEBUG_LOGGING: true }));
vi.mock("../config/debugLogging", () => debugLogging);
