import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultAdventure, defaultModelConfig, makeStoryCard } from "../state/defaults";
import { adventureReducer } from "../state/adventureReducer";
import { cardUpdateRequest, generateMemoryDrafts } from "./memoryDraft";
import { sendMemoryCompletion } from "../providers/memoryCompletion";
import type { Adventure, StoryCard } from "../types/adventure";

vi.mock("../providers/memoryCompletion", () => ({ sendMemoryCompletion: vi.fn() }));
afterEach(() => vi.clearAllMocks());

function fixture() {
  const adventure = createDefaultAdventure();
  adventure.tokenBudgetSettings.maxContextTokens = 100_000;
  adventure.messages = Array.from({ length: 4 }, (_, i) => ({ id: `entry-${i}`, role: i % 2 ? "assistant" as const : "user" as const,
    content: `SOURCE ${i}`, createdAt: "2026-01-01T00:00:00.000Z" }));
  adventure.storyCards = [
    makeStoryCard({ id: "mira", type: "character", title: "Mira", content: "Mira is a smuggler." }),
    makeStoryCard({ id: "tor", type: "character", title: "Tor", content: "Tor is a harbor guard." }),
    makeStoryCard({ id: "lore", type: "lore", title: "The Harbor Fire", content: "The harbor burned." }),
    makeStoryCard({ id: "rel", type: "relationship", title: "Mira and Tor", content: "They distrust each other.", keys: [],
      relationship: { characterIds: ["mira", "tor"] } }),
  ];
  return adventure;
}

async function update(adventure: Adventure, card: StoryCard, content = "Mira now owes Tor a debt for hiding her cargo.") {
  vi.mocked(sendMemoryCompletion).mockResolvedValue({ content: JSON.stringify({ title: card.title, content, keys: [], rationale: "Shown in play." }) } as never);
  const proposals = await generateMemoryDrafts(adventure, defaultModelConfig, cardUpdateRequest(card));
  return proposals.reduce((state, proposal) => adventureReducer(state, { type: "ADD_MEMORY_PROPOSAL", proposal }), adventure);
}

describe("one-click Story Card Update Now", () => {
  it("builds a recent-play request for the card with linked characters as references", () => {
    const adventure = fixture();
    const request = cardUpdateRequest(adventure.storyCards[3]);
    expect(request).toMatchObject({ oneClickUpdate: true, action: "suggest", storyCardType: "relationship", targetId: "rel",
      relationship: { characterIds: ["mira", "tor"] }, context: { storyCardIds: ["mira", "tor"], recentEntryCount: 20 } });
  });

  it.each([["lore", "loreStoryCard"], ["rel", "relationshipStoryCard"]] as const)("applies %s automatically when its switch is ON", async (id, category) => {
    const adventure = fixture();
    adventure.memoryAutoApprove[category] = true;
    const next = await update(adventure, adventure.storyCards.find(card => card.id === id)!);
    expect(next.storyCards.find(card => card.id === id)!.content).toContain("owes Tor a debt");
    expect(next.activeState.memoryProposals[0].status).toBe("approved");
  });

  it.each([["lore", "loreStoryCard"], ["rel", "relationshipStoryCard"]] as const)("waits for review for %s when its switch is OFF", async (id, category) => {
    const adventure = fixture();
    adventure.memoryAutoApprove[category] = false;
    const next = await update(adventure, adventure.storyCards.find(card => card.id === id)!);
    expect(next.storyCards.find(card => card.id === id)!.content).not.toContain("owes Tor a debt");
    expect(next.activeState.memoryProposals[0].status).toBe("pending");
  });

  it("keeps drafts from the builder form waiting for review even when the switch is ON", async () => {
    const adventure = fixture();
    adventure.memoryAutoApprove.loreStoryCard = true;
    vi.mocked(sendMemoryCompletion).mockResolvedValue({ content: JSON.stringify({ title: "The Harbor Fire", content: "New fact.", keys: [], rationale: "r" }) } as never);
    const [proposal] = await generateMemoryDrafts(adventure, defaultModelConfig, { ...cardUpdateRequest(adventure.storyCards[2]), oneClickUpdate: undefined });
    const next = adventureReducer(adventure, { type: "ADD_MEMORY_PROPOSAL", proposal });
    expect(next.activeState.memoryProposals[0]).toMatchObject({ status: "pending", requiresReview: true });
    expect(next.storyCards[2].content).toBe("The harbor burned.");
  });

  it("drops a one-click Lore update whose fact is already recorded", async () => {
    const adventure = fixture();
    adventure.memoryAutoApprove.loreStoryCard = true;
    const next = await update(adventure, adventure.storyCards[2], "The harbor burned.");
    expect(next.activeState.memoryProposals).toHaveLength(0);
    expect(next.storyCards[2].content).toBe("The harbor burned.");
  });
});
