/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createDefaultAdventure, defaultModelConfig } from "../state/defaults";
import type { Adventure } from "../types/adventure";
import { useAdventureRuntime } from "./useAdventureRuntime";

vi.mock("../db/adventureDb", () => ({ saveAdventure: vi.fn(async () => undefined) }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function setup(model = "test-model") {
  const initial = createDefaultAdventure("One request per Play action");
  initial.activeState.responseLengthHint = 20;
  const provider = { ...defaultModelConfig, baseUrl: "https://openrouter.ai/api/v1", model, apiKey: "test" };
  const memory = { enabled: true, everyNTurns: 1, generateContent: true };
  return renderHook(() => {
    const [adventure, setAdventure] = useState<Adventure | undefined>(initial);
    const runtime = useAdventureRuntime(adventure, setAdventure, provider,
      vi.fn(), vi.fn(), vi.fn(), async () => undefined, memory);
    return { adventure, runtime };
  });
}

it("sends only narration for Submit, Continue, and Regenerate with automatic memory enabled", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const narration = "You promised to open the gate. " + "The rain keeps falling. ".repeat(100).trim();
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: narration } }] })));
  const { result } = setup();

  for (const action of [
    () => result.current.runtime.submitTurn("I listen."),
    () => result.current.runtime.continueTurn(),
    () => result.current.runtime.regenerateLastResponse(),
  ]) {
    await act(async () => { await action(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(result.current.adventure?.messages.at(-1)?.content).toBe(narration);
    expect(result.current.adventure?.messages.at(-1)?.memoryEvaluation).toBeUndefined();
  }

  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(result.current.adventure?.activeState.apiCalls?.map(call => call.purpose)).toEqual(
    ["narration", "narration", "narration"],
  );
});

it("does not retry when OpenRouter DeepSeek Flash exhausts its output budget", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(JSON.stringify({ choices: [{ message: { content: "" }, finish_reason: "length" }] })),
  );
  const { result } = setup("deepseek/deepseek-v4-flash");
  await act(async () => { await result.current.runtime.submitTurn("I listen."); });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(result.current.runtime.error).toBeTruthy();
});
