/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultAdventure, defaultModelConfig, makeBrain, makeComponent, makeStoryCard, normalizeAdventure } from "../state/defaults";
import { saveAdventure } from "../db/adventureDb";
import type { Adventure } from "../types/adventure";
import { useAdventureRuntime } from "./useAdventureRuntime";

vi.mock("../db/adventureDb", () => ({ saveAdventure: vi.fn(async () => undefined) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.useRealTimers(); });

function setup(saved?: Adventure) {
  const initial = saved ?? createDefaultAdventure("HTTP accounting");
  initial.semanticEvaluationSettings.backgroundProviderConfig = { baseUrl: "https://example.test/v1", model: "arbitrary-evaluator", memoryReasoningControl: "omit" };
  const settings = { enabled: true, everyNTurns: 1, generateContent: true };
  return renderHook(() => {
    const [adventure, setAdventure] = useState<Adventure | undefined>(initial);
    return { adventure, runtime: useAdventureRuntime(adventure, setAdventure,
      { ...defaultModelConfig, baseUrl: "https://example.test/v1", model: "arbitrary-narrator", apiKey: "test" },
      vi.fn(), vi.fn(), vi.fn(), async () => undefined, settings) };
  });
}
const nativeTimeout = globalThis.setTimeout;
async function settleHttp() { await new Promise<void>(resolve => nativeTimeout(resolve, 100)); }
function reply(content: string, prompt = 100, completion = 10) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }],
    usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion } }));
}

describe("actual HTTP call accounting", () => {
  it("writes the second scene and evaluates the first in one HTTP request", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply("Mira reserved the studio through Friday."))
      .mockResolvedValueOnce(reply("Mira puts down her coat.\n<memory_updates>\nS1\n(storyCard.lore.create: Studio booking = Mira reserved the studio through Friday.)\nEvidence: Mira reserved the studio through Friday.\n</memory_updates>"));
    const { result } = setup();
    await act(async () => { await result.current.runtime.submitTurn("I listen."); });
    await act(async () => { await result.current.runtime.continueTurn(); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const current = result.current.adventure!;
    const scenes = current.messages.filter(m => m.role === "assistant");
    expect(scenes.map(m => m.memoryEvaluation?.status)).toEqual(["complete", "pending"]);
    expect(scenes[1].content).toBe("Mira puts down her coat.");
    const payload = JSON.parse(fetchMock.mock.calls[1][1]!.body as string);
    const instruction = payload.messages.find((message: { content: string }) => message.content.includes("[ONE-PASS MEMORY]")).content as string;
    expect(instruction).toContain(scenes[0].id);
    expect(instruction).not.toContain(scenes[1].id);
    expect(current.activeState.memoryProposals).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: expect.stringContaining("Studio booking"), sourceTurnId: scenes[0].id }),
    ]));
    expect(current.activeState.apiCallTotals!.memoryEvaluation).toBeUndefined();
  });

  it("includes inline memory once when full card references would exceed the 35K budget", async () => {
    const initial = createDefaultAdventure();
    initial.tokenBudgetSettings.maxContextTokens = 35_000;
    initial.storyCards = Array.from({ length: 8 }, (_, i) => makeStoryCard({
      title: "Studio archive " + i, type: "lore", keys: ["studio"],
      content: ("Unused archive transcript " + i + " describing earlier work. ").repeat(1400),
    }));
    const source = "Mira reserved the studio through Friday.";
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(source))
      .mockResolvedValueOnce(reply("Mira puts down her coat.\n<memory_updates>\nS1\nNONE\n</memory_updates>"));
    const { result } = setup(initial);
    await act(async () => { await result.current.runtime.submitTurn("I listen."); });
    await act(async () => { await result.current.runtime.continueTurn(); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const payload = JSON.parse(fetchMock.mock.calls[1][1]!.body as string);
    expect(payload.messages.filter((m: { content: string }) => m.content.includes("[ONE-PASS MEMORY]"))).toHaveLength(1);
    expect(payload.messages.filter((m: { content: string }) => m.content.includes(source))).toHaveLength(1);
    expect(result.current.adventure!.messages.find(m => m.content === source)?.memoryEvaluation?.status).toBe("complete");
  });

  it("routes Relationship, Brain and Component updates and rejects evidence from the new scene", async () => {
    const initial = createDefaultAdventure();
    initial.storyCards = ["Mira", "Dara"].map(title => makeStoryCard({ id: title.toLowerCase(), title, type: "character", content: title + " is a researcher." }));
    initial.brains = [makeBrain({ id: "mira-brain", characterName: "Mira", active: true })];
    initial.components = [makeComponent({ id: "plot", type: "plotEssentials", title: "Plot Essentials", content: "The expedition is unfunded.", active: true, autoUpdate: true })];
    const older = "Mira and Dara agreed to trust each other with their research. They secured permanent funding for the expedition.";
    const newer = "Dara acquires a horse.";
    const block = [
      "S1",
      "(storyCard.relationship: Mira + Dara = Mira and Dara agreed to trust each other with their research.)",
      "Evidence: Mira and Dara agreed to trust each other with their research.",
      "(brain: Mira = I can finally trust Dara with what I have learned.)",
      "Evidence: Mira and Dara agreed to trust each other with their research.",
      "(component.plotEssentials: Plot Essentials = The expedition has permanent funding.)",
      "Evidence: They secured permanent funding for the expedition.",
      "(storyCard.lore.create: New horse = Dara acquires a horse.)",
      "Evidence: Dara acquires a horse.",
    ].join("\n");
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(older))
      .mockResolvedValueOnce(reply(newer + "\n<memory_updates>\n" + block + "\n</memory_updates>"));
    const { result } = setup(initial);
    await act(async () => { await result.current.runtime.continueTurn(); });
    await act(async () => { await result.current.runtime.continueTurn(); });
    const saved = result.current.adventure!;
    const sourceTurnId = saved.messages[0].id;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(saved.activeState.memoryProposals).toEqual(expect.arrayContaining([
      expect.objectContaining({ storyCardType: "relationship", sourceTurnId, relationship: { characterIds: ["dara", "mira"] } }),
      expect.objectContaining({ proposedType: "brainUpdate", sourceTurnId, targetId: "mira-brain" }),
      expect.objectContaining({ proposedType: "plotEssentialsUpdate", sourceTurnId, targetId: "plot" }),
    ]));
    expect(saved.activeState.memoryProposals.some(p => p.title.includes("New horse"))).toBe(false);
    expect(saved.messages[0].memoryEvaluation?.singlePass?.rejectedCount).toBe(1);
  });

  it("accepts NONE, and recovers one missing envelope without replay on reload", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply("Mira waits beside the gate."))
      .mockResolvedValueOnce(reply("Mira picks up her hat.\n<memory_updates>\nS1\nNONE\n</memory_updates>"))
      .mockResolvedValueOnce(reply("Mira walks away."))
      .mockRejectedValueOnce(new Error("Disconnected"));
    let hook = setup();
    for (let i = 0; i < 2; i++) await act(async () => { await hook.result.current.runtime.continueTurn(); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => { await hook.result.current.runtime.continueTurn(); await settleHttp(); });
    await waitFor(() => expect(hook.result.current.runtime.memoryWork?.status).toBe("failed"));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const saved = normalizeAdventure(JSON.parse(JSON.stringify(vi.mocked(saveAdventure).mock.calls.at(-1)![0])));
    expect(saved.messages.map(m => m.memoryEvaluation?.status)).toEqual(["complete", "failed", "pending"]);
    expect(saved.activeState.apiCallTotals!.memoryRecovery).toMatchObject({ requests: 1, failedRequests: 1 });
    hook.unmount(); hook = setup(saved);
    await act(async () => { await settleHttp(); });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("records corrections separately, including narration consumed before a failed correction", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply("You agree to the bargain.", 400, 20))
      .mockRejectedValueOnce(new Error("Correction disconnected"));
    const { result } = setup();
    await act(async () => { await result.current.runtime.submitTurn("I listen."); await settleHttp(); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.adventure!.activeState.apiCallTotals).toMatchObject({
      narration: { requests: 1, promptTokens: 400, completionTokens: 20 },
      correction: { requests: 1, failedRequests: 1, unreportedUsage: 1 },
    });
    expect(result.current.adventure!.messages.filter(m => m.role === "assistant")).toHaveLength(0);
  });
});
