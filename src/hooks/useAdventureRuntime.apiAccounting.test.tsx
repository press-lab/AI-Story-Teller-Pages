/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultAdventure, defaultModelConfig, makeBrain, makeComponent, makeStoryCard, normalizeAdventure } from "../state/defaults";
import { saveAdventure } from "../db/adventureDb";
import { INLINE_MEMORY_REMINDER } from "../memory/singlePassMemory";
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
type SentMessage = { role: string; content: string };
const sent = (fetchMock: ReturnType<typeof vi.spyOn>, call: number) =>
  JSON.parse(fetchMock.mock.calls[call][1]!.body as string).messages as SentMessage[];
const scenes = (a: Adventure) => a.messages.filter(m => m.role === "assistant");

describe("actual HTTP call accounting", () => {
  it("writes the second scene and evaluates the first in one HTTP request", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply("Mira reserved the studio through Friday."))
      .mockResolvedValueOnce(reply("(lore: Studio booking = Mira reserved the studio through Friday.)\nMira puts down her coat."));
    const { result } = setup();
    await act(async () => { await result.current.runtime.submitTurn("I listen."); });
    await act(async () => { await result.current.runtime.continueTurn(); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const current = result.current.adventure!;
    expect(scenes(current).map(m => m.memoryEvaluation?.status)).toEqual(["complete", "pending"]);
    expect(scenes(current)[1].content).toBe("Mira puts down her coat.");
    const payload = sent(fetchMock, 1);
    const rulesIndex = payload.findIndex(message => message.content.includes("[MEMORY NOTES]"));
    expect(payload[rulesIndex].content).toContain(scenes(current)[0].id);
    expect(payload[rulesIndex].content).not.toContain(scenes(current)[1].id);
    // Rules sit just before the newest transcript message; the reminder is last.
    expect(payload[rulesIndex + 1].content).toBe("Mira reserved the studio through Friday.");
    expect(payload.at(-1)!.content).toBe("[continue]\n\n" + INLINE_MEMORY_REMINDER);
    expect(current.activeState.memoryProposals).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: expect.stringContaining("Studio booking"), sourceTurnId: scenes(current)[0].id }),
    ]));
    expect(current.activeState.apiCallTotals!.memoryEvaluation).toBeUndefined();
    expect(current.activeState.inlineMemoryStats).toMatchObject({ notes: 1 });
  });

  it("appends the reminder to the player's action in the request only", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply("Mira waits beside the gate."))
      .mockResolvedValueOnce(reply("Mira opens the gate."));
    const { result } = setup();
    await act(async () => { await result.current.runtime.continueTurn(); });
    await act(async () => { await result.current.runtime.submitTurn("I knock."); });
    const payload = sent(fetchMock, 1);
    expect(payload.at(-1)).toEqual({ role: "user", content: "I knock.\n\n" + INLINE_MEMORY_REMINDER });
    expect(payload.at(-2)!.content).toContain("[MEMORY NOTES]");
    expect(result.current.adventure!.messages.find(m => m.role === "user")!.content).toBe("I knock.");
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
      .mockResolvedValueOnce(reply("Mira puts down her coat."));
    const { result } = setup(initial);
    await act(async () => { await result.current.runtime.submitTurn("I listen."); });
    await act(async () => { await result.current.runtime.continueTurn(); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const payload = sent(fetchMock, 1);
    expect(payload.filter(m => m.content.includes("[MEMORY NOTES]"))).toHaveLength(1);
    expect(payload.filter(m => m.content.includes(source))).toHaveLength(1);
    expect(result.current.adventure!.messages.find(m => m.content === source)?.memoryEvaluation).toMatchObject({ status: "pending", inlineQuiet: true });
  });

  it("routes Relationship, Brain and Component notes and saves card notes without a matching scene sentence", async () => {
    const initial = createDefaultAdventure();
    initial.storyCards = ["Mira", "Dara"].map(title => makeStoryCard({ id: title.toLowerCase(), title, type: "character", content: title + " is a researcher." }));
    initial.brains = [makeBrain({ id: "mira-brain", characterName: "Mira", active: true })];
    initial.components = [makeComponent({ id: "plot", type: "plotEssentials", title: "Plot Essentials", content: "The expedition is unfunded.", active: true, autoUpdate: true })];
    initial.memoryAutoApprove = { ...initial.memoryAutoApprove, loreStoryCard: true };
    const older = "Mira and Dara agreed to trust each other with their research. They secured permanent funding for the expedition.";
    const newer = "Dara acquires a horse.";
    const notes = [
      "(storyCard.relationship: Mira + Dara = Mira and Dara agreed to trust each other with their research.)",
      "(brain: Mira = I can finally trust Dara with what I have learned.)",
      "(component.plotEssentials: Plot Essentials = The expedition has permanent funding.)",
      "(storyCard.lore.create: New horse = Dara acquires a horse.)",
    ].join("\n");
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply(older))
      .mockResolvedValueOnce(reply(notes + "\n" + newer));
    const { result } = setup(initial);
    await act(async () => { await result.current.runtime.continueTurn(); });
    await act(async () => { await result.current.runtime.continueTurn(); });
    const saved = result.current.adventure!;
    const sourceTurnId = saved.messages[0].id;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(saved.messages[1].content).toBe(newer);
    expect(saved.activeState.memoryProposals).toEqual(expect.arrayContaining([
      expect.objectContaining({ storyCardType: "relationship", sourceTurnId, relationship: { characterIds: ["dara", "mira"] } }),
      expect.objectContaining({ proposedType: "brainUpdate", sourceTurnId, targetId: "mira-brain" }),
      expect.objectContaining({ proposedType: "plotEssentialsUpdate", sourceTurnId, targetId: "plot" }),
    ]));
    // The new scene is not evidence for the old one, but missing support no longer forces review.
    const horse = saved.activeState.memoryProposals.find(p => p.title.includes("New horse"));
    expect(horse).toMatchObject({ status: "approved", requiresReview: false });
  });

  it("makes exactly one request per turn when every turn has notes", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    for (let i = 0; i < 10; i++) fetchMock.mockResolvedValueOnce(reply(i === 0 ? "Mira waits beside gate 0."
      : `(lore: Gate ${i - 1} vigil = Mira waits beside gate ${i - 1}.)\nMira waits beside gate ${i}.`));
    const { result } = setup();
    for (let i = 0; i < 10; i++) await act(async () => { await result.current.runtime.continueTurn(); });
    await act(async () => { await settleHttp(); });
    expect(fetchMock).toHaveBeenCalledTimes(10);
    const current = result.current.adventure!;
    expect(current.activeState.apiCallTotals!.memoryRecovery).toBeUndefined();
    expect(current.activeState.inlineMemoryStats).toMatchObject({ notes: 9, quiet: 0, fallbacks: 0 });
  });

  it("sends one catch-up request for three quiet scenes in a row", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply("Mira waits beside the gate."))
      .mockResolvedValueOnce(reply("Mira picks up her hat."))
      .mockResolvedValueOnce(reply("Mira walks to the river."))
      .mockResolvedValueOnce(reply("Mira sits on the bank."))
      .mockResolvedValueOnce(reply("S1\nNONE\nS2\nNONE\nS3\nNONE"));
    const { result } = setup();
    for (let i = 0; i < 4; i++) await act(async () => { await result.current.runtime.continueTurn(); await settleHttp(); });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5));
    await act(async () => { await settleHttp(); });
    const current = result.current.adventure!;
    const ids = scenes(current).map(m => m.id);
    const catchUp = sent(fetchMock, 4).map(m => m.content).join("\n");
    for (const id of ids.slice(0, 3)) expect(catchUp).toContain(id);
    expect(catchUp).not.toContain(ids[3]);
    expect(catchUp).toContain("Return at most 9 operations in total across all sources.");
    expect(scenes(current).map(m => m.memoryEvaluation?.status)).toEqual(["complete", "complete", "complete", "pending"]);
    expect(current.activeState.apiCallTotals!.memoryRecovery).toMatchObject({ requests: 1 });
    expect(current.activeState.inlineMemoryStats).toMatchObject({ quiet: 3, fallbacks: 1 });
  });

  it("does not catch up when notes break the quiet streak", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply("Mira waits beside the gate."))
      .mockResolvedValueOnce(reply("Mira picks up her hat."))
      .mockResolvedValueOnce(reply("(lore: Hat retrieved = Mira picks up her hat from the gate.)\nMira walks to the river."))
      .mockResolvedValueOnce(reply("Mira sits on the bank."))
      .mockResolvedValueOnce(reply("Mira skips a stone."));
    const { result } = setup();
    for (let i = 0; i < 5; i++) await act(async () => { await result.current.runtime.continueTurn(); await settleHttp(); });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    const current = result.current.adventure!;
    expect(current.activeState.apiCallTotals!.memoryRecovery).toBeUndefined();
    const evaluations = scenes(current).map(m => m.memoryEvaluation);
    // Scene 1 was an isolated quiet turn, closed as nothing to save once scene 2 had notes.
    expect(evaluations.map(e => e?.status)).toEqual(["complete", "complete", "pending", "pending", "pending"]);
    expect(evaluations.map(e => Boolean(e?.inlineQuiet))).toEqual([false, false, true, true, false]);
  });

  it("re-asks once without memory instructions when a reply has notes but no story", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply("Mira reserved the studio through Friday."))
      .mockResolvedValueOnce(reply("S1\n(lore: Studio booking = Mira reserved the studio through Friday.)\n</memory_updates>"))
      .mockResolvedValueOnce(reply("Mira puts down her coat."));
    const { result } = setup();
    await act(async () => { await result.current.runtime.continueTurn(); });
    await act(async () => { await result.current.runtime.continueTurn(); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sent(fetchMock, 2).some(m => m.content.includes("[MEMORY NOTES]") || m.content.includes(INLINE_MEMORY_REMINDER))).toBe(false);
    const current = result.current.adventure!;
    expect(scenes(current).map(m => m.content)).toEqual(["Mira reserved the studio through Friday.", "Mira puts down her coat."]);
    expect(current.activeState.memoryProposals).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: expect.stringContaining("Studio booking"), sourceTurnId: scenes(current)[0].id }),
    ]));
    expect(current.activeState.inlineMemoryStats).toMatchObject({ notes: 1, noStoryReasks: 1 });
  });

  it("limits a catch-up reply to nine changes", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply("Mira waits beside the north gate with a lantern."))
      .mockResolvedValueOnce(reply("Mira trades the lantern for a compass."))
      .mockResolvedValueOnce(reply("Mira crosses the river by ferry."))
      .mockResolvedValueOnce(reply("Mira sits on the bank."));
    const topics = ["Lantern", "Compass", "Ferry", "Gate", "River", "Bank", "Stone", "Ferryman", "Toll", "Map", "Boots", "Cloak"];
    const operations = topics.map(topic => `(lore: ${topic} matter = Mira dealt with the ${topic.toLowerCase()} matter today.)`);
    fetchMock.mockResolvedValueOnce(reply(["S1", ...operations.slice(0, 4), "S2", ...operations.slice(4, 8), "S3", ...operations.slice(8)].join("\n")));
    const { result } = setup();
    for (let i = 0; i < 4; i++) await act(async () => { await result.current.runtime.continueTurn(); await settleHttp(); });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5));
    await act(async () => { await settleHttp(); });
    const titles = result.current.adventure!.activeState.memoryProposals.map(p => p.title).join(" | ");
    for (const topic of topics.slice(0, 9)) expect(titles).toContain(topic + " matter");
    for (const topic of topics.slice(9)) expect(titles).not.toContain(topic + " matter");
  });

  it("keeps notes when the length check rewrites the story", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply("Mira reserved the studio through Friday."))
      .mockResolvedValueOnce(reply("(lore: Studio booking = Mira reserved the studio through Friday.)\nYou agree to the bargain."))
      .mockResolvedValueOnce(reply("Mira waits for your answer."));
    const { result } = setup();
    await act(async () => { await result.current.runtime.continueTurn(); });
    await act(async () => { await result.current.runtime.submitTurn("I listen."); await settleHttp(); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const current = result.current.adventure!;
    expect(scenes(current).at(-1)!.content).toBe("Mira waits for your answer.");
    expect(current.activeState.memoryProposals).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: expect.stringContaining("Studio booking"), sourceTurnId: scenes(current)[0].id }),
    ]));
  });

  it("makes no request on reload after a quiet streak of two", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(reply("Mira waits beside the gate."))
      .mockResolvedValueOnce(reply("Mira picks up her hat."))
      .mockResolvedValueOnce(reply("Mira walks to the river."));
    let hook = setup();
    for (let i = 0; i < 3; i++) await act(async () => { await hook.result.current.runtime.continueTurn(); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const saved = normalizeAdventure(JSON.parse(JSON.stringify(vi.mocked(saveAdventure).mock.calls.at(-1)![0])));
    expect(saved.messages.map(m => Boolean(m.memoryEvaluation?.inlineQuiet))).toEqual([true, true, false]);
    hook.unmount(); hook = setup(saved);
    await act(async () => { await settleHttp(); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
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
