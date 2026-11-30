import { afterEach, describe, expect, it, vi } from "vitest";
import * as transport from "../providers/memoryCompletion";
import { adventureReducer as reduce } from "../state/adventureReducer";
import { defaultModelConfig } from "../state/defaults";
import { looseMemoryFixture } from "../test/looseMemory";
import { thoughtText } from "./privateThoughtQuality";
import { prepareSinglePassMemoryBatch, runSinglePassMemoryBatch } from "./singlePassMemory";

afterEach(() => vi.restoreAllMocks());

const fred = { character: "C1", basis: "participated", evidence: "Fred sealed the ledger", thought: "I need a better answer for why I waited." };
const george = { character: "C2", basis: "was_told", evidence: "told George he had moved it", thought: "I still need to find out why he moved it." };

async function extract(drafts = JSON.stringify([fred, george]), autoLore = false) {
  const { a, ids } = looseMemoryFixture();
  a.storyCards.find(card => card.id === "location")!.autonomousDevelopment = true;
  a.brains = a.brains.filter(brain => brain.linkedStoryCardId !== "george");
  a.memoryAutoApprove.autonomousLoreStoryCard = autoLore;
  const batch = await prepareSinglePassMemoryBatch(a, ids, { allowAutonomousDevelopment: true });
  const claimed = reduce(a, { type: "CLAIM_SINGLE_PASS_MEMORY_BATCH", checkpoints: batch.checkpoints });
  const send = vi.spyOn(transport, "sendMemoryCompletion").mockResolvedValue({
    raw: {}, content: "S1\nNONE\nS2\nNONE\nS3\n(storyCard.lore.autonomous: The sealed ledger = Fred sealed the ledger at the Great Hall and told George he had moved it. Draconia owned the ledger. || A1 || Fred; George || " + drafts + ")",
  });
  const result = await runSinglePassMemoryBatch(claimed, defaultModelConfig, batch);
  const commit = { type: "COMMIT_SINGLE_PASS_MEMORY_BATCH", batchId: batch.batchId, sources: result.sources.map(result => ({
    result, checkpoint: batch.checkpoints.find(entry => entry.sourceId === result.sourceId)!.checkpoint,
  })) } as const;
  const state = reduce(claimed, commit);
  const event = state.activeState.memoryProposals.find(proposal => proposal.lore?.autonomous)!;
  return { state, event, send, commit };
}

const thoughts = (state: Awaited<ReturnType<typeof extract>>["state"]) =>
  state.activeState.memoryProposals.filter(proposal => proposal.autonomousThoughtOrigin);

describe("autonomous Lore private thoughts", () => {
  it("drafts reactions with one request and releases them only after the event becomes canon", async () => {
    const { state, event, send, commit } = await extract(JSON.stringify([fred, george, fred, {
      ...fred, character: "C3", evidence: "Draconia owned the ledger.",
    }]));
    expect(event.status).toBe("pending");
    expect(event.autonomousThoughtDrafts?.map(draft => draft.characterCardId)).toEqual(["fred", "george"]);
    expect(thoughts(state)).toHaveLength(0);

    const approve = { type: "APPROVE_MEMORY_PROPOSAL", proposalId: event.id } as const;
    const approved = reduce(state, approve);
    const [fredProposal, georgeProposal] = thoughts(approved);
    expect(fredProposal.status).toBe("approved");
    expect(georgeProposal.status).toBe("pending");
    expect(approved.brains.some(brain => brain.linkedStoryCardId === "george")).toBe(false);
    const applied = reduce(approved, { type: "APPROVE_MEMORY_PROPOSAL", proposalId: georgeProposal.id });
    expect(Object.values(applied.brains.find(brain => brain.linkedStoryCardId === "fred")!.thoughts).map(thoughtText)).toEqual([fred.thought]);
    expect(Object.values(applied.brains.find(brain => brain.linkedStoryCardId === "george")!.thoughts).map(thoughtText)).toEqual([george.thought]);
    expect(applied.messages.map(message => message.content)).toEqual(state.messages.map(message => message.content));
    expect(thoughts(reduce(reduce(applied, approve), commit))).toHaveLength(2);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("uses the same release path for automatic Lore approval", async () => {
    const { state, event } = await extract(JSON.stringify([fred, george]), true);
    expect(event.status).toBe("approved");
    expect(thoughts(state).map(proposal => proposal.status)).toEqual(["approved", "pending"]);
  });

  it("preserves a valid event when the thought array is malformed", async () => {
    const { state, event } = await extract("invalid JSON");
    expect(event.status).toBe("pending");
    expect(event.autonomousThoughtDrafts).toBeUndefined();
    expect(thoughts(state)).toHaveLength(0);
  });

  it("discards drafts if the approved event text changed", async () => {
    const { state, event } = await extract();
    const approved = reduce(state, { type: "APPROVE_MEMORY_PROPOSAL", proposalId: event.id,
      editedProposal: { content: event.content + " The seal was broken before dawn." } });
    expect(approved.storyCards.some(card => card.lore?.autonomous)).toBe(true);
    expect(thoughts(approved)).toHaveLength(0);
  });

  it("does not release thoughts from a rejected event or apply them after an event is removed", async () => {
    const { state, event } = await extract();
    expect(thoughts(reduce(state, { type: "REJECT_MEMORY_PROPOSAL", proposalId: event.id }))).toHaveLength(0);
    const approved = reduce(state, { type: "APPROVE_MEMORY_PROPOSAL", proposalId: event.id });
    const pending = thoughts(approved).find(proposal => proposal.status === "pending")!;
    const removed = { ...approved, storyCards: approved.storyCards.filter(card => card.id !== pending.autonomousThoughtOrigin!.loreCardId) };
    const attempted = reduce(removed, { type: "APPROVE_MEMORY_PROPOSAL", proposalId: pending.id });
    expect(thoughts(attempted).find(proposal => proposal.id === pending.id)?.approvalFeedback).toMatch(/missing or changed/);
    expect(attempted.brains.some(brain => brain.linkedStoryCardId === "george")).toBe(false);
  });
});
