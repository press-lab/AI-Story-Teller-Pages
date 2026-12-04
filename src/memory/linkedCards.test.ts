import { describe, expect, it } from "vitest";
import { buildContext } from "../contextBuilder/contextBuilder";
import { adventureReducer as reduce } from "../state/adventureReducer";
import { createDefaultAdventure, makeStoryCard } from "../state/defaults";
import { migrateStoryCard } from "./storyCardArchitecture";
import { cardsLinkedTo, MAX_LINKED_CARDS_PER_BUILD, normalizeLinks, playerCardId, sceneLinksForLore } from "./linkedCards";
import type { Adventure, MemoryProposal, StoryCard } from "../types/adventure";

function base(): Adventure {
  const a = createDefaultAdventure("Links");
  a.storyCards = [
    makeStoryCard({ id: "tara", type: "character", title: "Tara", keys: ["Tara"], content: "A courier." }),
    makeStoryCard({ id: "marcus", type: "character", title: "Marcus", keys: ["Marcus"], content: "A guard." }),
    makeStoryCard({ id: "hero", type: "character", title: "Hero", keys: ["Hero"], content: "The player." }),
    makeStoryCard({ id: "bar", type: "location", title: "The Anchor", keys: ["Anchor"], content: "A bar." }),
  ];
  return a;
}

const update = (a: Adventure, storyCardId: string, patch: Partial<StoryCard>) => reduce(a, { type: "UPDATE_STORY_CARD", storyCardId, patch });
const card = (a: Adventure, id: string) => a.storyCards.find(c => c.id === id)!;

describe("link fields", () => {
  it("keeps only existing, unique, non-self links", () => {
    let a = base();
    a = update(a, "tara", { linkedCardIds: ["marcus", "marcus", "tara", "ghost"] });
    expect(card(a, "tara").linkedCardIds).toEqual(["marcus"]);
    a = update(a, "tara", { linkedCardIds: [] });
    expect(card(a, "tara").linkedCardIds).toBeUndefined();
  });

  it("allows only one player card, and only on Characters", () => {
    let a = base();
    a = update(a, "tara", { isPlayer: true });
    a = update(a, "hero", { isPlayer: true });
    expect(playerCardId(a.storyCards)).toBe("hero");
    expect(card(a, "tara").isPlayer).toBeUndefined();
    a = update(a, "bar", { isPlayer: true });
    expect(card(a, "bar").isPlayer).toBeUndefined();
  });

  it("removes a deleted card from every link list", () => {
    let a = base();
    a = update(a, "tara", { linkedCardIds: ["bar", "marcus"] });
    a = reduce(a, { type: "DELETE_STORY_CARD", storyCardId: "bar" });
    expect(card(a, "tara").linkedCardIds).toEqual(["marcus"]);
    a = reduce(a, { type: "DELETE_STORY_CARD", storyCardId: "marcus" });
    expect(card(a, "tara").linkedCardIds).toBeUndefined();
  });

  it("migrates old cards with no link fields unchanged and cleans bad ones", () => {
    const old = migrateStoryCard({ ...makeStoryCard({ id: "x", title: "X", content: "" }), linkedCardIds: ["x", "y", "y", 3 as unknown as string], isPlayer: true });
    expect(old.linkedCardIds).toEqual(["y"]);
    expect(old.isPlayer).toBeUndefined();
    expect(makeStoryCard({ title: "Plain", content: "" })).not.toHaveProperty("linkedCardIds");
  });

  it("reads links in both directions", () => {
    let a = base();
    a = update(a, "tara", { linkedCardIds: ["marcus"] });
    expect(cardsLinkedTo(a.storyCards, "marcus").map(c => c.id)).toEqual(["tara"]);
    expect(normalizeLinks(a.storyCards, "tara", ["marcus", "nope"])).toEqual(["marcus"]);
  });
});

describe("links on new lore", () => {
  const lore = (over: Partial<MemoryProposal>): MemoryProposal => ({
    id: "p", title: "Event", content: "Something happened.", sourceText: "Something happened.", sourceTurnId: "manual", proposedType: "storyCard",
    storyCardType: "lore", status: "pending", userInitiated: true, requiresReview: true, rationale: "test", suggestedTriggers: ["event"],
    confidence: 1, createdAt: "", updatedAt: "", ...over,
  });

  it("commits proposal links onto a new card and merges them on append", () => {
    let a = base();
    a = reduce(a, { type: "ADD_MEMORY_PROPOSAL", proposal: lore({ linkedCardIds: ["tara", "ghost"] }) });
    a = reduce(a, { type: "APPROVE_MEMORY_PROPOSAL", proposalId: "p" });
    const created = a.storyCards.find(c => c.type === "lore")!;
    expect(created.linkedCardIds).toEqual(["tara"]);
    a = reduce(a, { type: "ADD_MEMORY_PROPOSAL", proposal: lore({ id: "q", targetId: created.id, cardOperation: "append", appendContent: true,
      content: "A second thing happened.", sourceText: "A second thing happened.", linkedCardIds: ["marcus"] }) });
    a = reduce(a, { type: "APPROVE_MEMORY_PROPOSAL", proposalId: "q" });
    expect(a.storyCards.find(c => c.id === created.id)!.linkedCardIds).toEqual(["tara", "marcus"]);
  });

  it("links characters and locations named in both note and scene, never the player or lore", () => {
    let a = base();
    a = update(a, "hero", { isPlayer: true });
    const scene = "Tara and Marcus talked in The Anchor. Hero listened. Later Tara mentioned Marcus's cousin.";
    const links = sceneLinksForLore(a.storyCards, "Tara hid a key at The Anchor.", scene);
    expect(links.sort()).toEqual(["bar", "tara"]);
    expect(sceneLinksForLore(a.storyCards, "Tara hid a key.", "Marcus waited alone.")).toEqual([]);
    expect(sceneLinksForLore(a.storyCards, "Hero hid a key.", scene)).toEqual([]);
  });
});

describe("linked recall", () => {
  function recall(): Adventure {
    let a = base();
    a.storyCards = [
      ...a.storyCards,
      makeStoryCard({ id: "heist", type: "lore", title: "The Heist", keys: ["zzz heist"], content: "The vault was emptied." }),
    ];
    a = update(a, "heist", { linkedCardIds: ["tara"] });
    a.messages = [{ id: "m1", role: "assistant", content: "The room was quiet.", createdAt: "2026-01-01T00:00:00.000Z" }];
    return a;
  }
  const ids = (a: Adventure, input: string) => buildContext(a, { currentInput: input }).sections.find(s => s.id === "storyCards")!.items.map(i => i.id);

  it("picks up lore linked to a card in the scene, without a trigger word", () => {
    const a = recall();
    expect(ids(a, "Tara smiles")).toContain("heist");
    const result = buildContext(a, { currentInput: "Tara smiles" });
    expect(result.decisions).toContainEqual(expect.objectContaining({ itemId: "heist", action: "included", reason: "linked_card" }));
    expect(result.excludedItems.some(e => e.id === "heist")).toBe(false);
  });

  it("does nothing when the linked card is absent, and leaves unlinked lore alone", () => {
    const a = recall();
    expect(ids(a, "Marcus nods")).not.toContain("heist");
    const unlinked = update(a, "heist", { linkedCardIds: [] });
    expect(ids(unlinked, "Tara smiles")).not.toContain("heist");
  });

  it("does not pull from the player card or a pinned card", () => {
    let a = recall();
    a = update(a, "tara", { isPlayer: true });
    expect(ids(a, "Tara smiles")).not.toContain("heist");
    a = update(recall(), "tara", { pinned: true });
    expect(ids(a, "Marcus nods")).not.toContain("heist");
  });

  it("caps pickups per turn", () => {
    let a = recall();
    const extra = Array.from({ length: 6 }, (_, i) => makeStoryCard({ id: "l" + i, type: "lore", title: "Lore " + i, keys: ["zzz" + i], content: "Fact " + i, linkedCardIds: ["tara"] }));
    a.storyCards = [...a.storyCards, ...extra];
    const picked = ids(a, "Tara smiles").filter(id => id === "heist" || id.startsWith("l"));
    expect(picked).toHaveLength(MAX_LINKED_CARDS_PER_BUILD);
  });

  it("lets a hand-made lore-to-lore link pull one hop", () => {
    let a = recall();
    a.storyCards = [...a.storyCards, makeStoryCard({ id: "after", type: "lore", title: "Aftermath", keys: ["zzz after"], content: "Guards doubled." })];
    a = update(a, "after", { linkedCardIds: ["heist"] });
    expect(ids(a, "Tara smiles")).toContain("heist");
    expect(ids(a, "Tara smiles")).not.toContain("after");
  });

  it("does not mutate saved data", () => {
    const a = recall();
    const before = JSON.stringify(a);
    buildContext(a, { currentInput: "Tara smiles" });
    expect(JSON.stringify(a)).toBe(before);
  });
});
