import { expect, it } from "vitest";
import { createDefaultAdventure, makeStoryCard } from "../state/defaults";
import type { RetrievalDiagnostics } from "../retrieval/vectorTypes";
import { buildContext } from "./contextBuilder";

function retrieval(mode: RetrievalDiagnostics["mode"], ...ids: string[]): RetrievalDiagnostics {
  return { mode, durationMs: 12, candidates: ids.map((storyCardId, index) => ({ storyCardId, score: 1 - index * 0.1 })) };
}

const ids = (result: ReturnType<typeof buildContext>) => result.sections.find(section => section.id === "storyCards")?.items.map(card => card.id);
const card = (id: string, overrides: Partial<ReturnType<typeof makeStoryCard>> = {}) =>
  makeStoryCard({ id, title: "Record " + id, keys: [id + "-trigger"], content: "The stones are damp.", ...overrides });

it("only merges enabled candidates into the Story Cards section in ordinary priority order", () => {
  const adventure = createDefaultAdventure();
  adventure.storyCards = [card("low", { priority: 20 }), card("high", { priority: 90 }),
    card("manual", { inclusionPolicy: "manual" }), card("inactive", { active: false })];
  const currentInput = "low-trigger";
  const baseline = buildContext(adventure, { currentInput });
  const matches = ["low", "high", "high", "manual", "inactive", "removed"];
  expect(buildContext(adventure, { currentInput, semanticRetrieval: undefined })).toEqual(baseline);
  const shadow = buildContext(adventure, { currentInput, semanticRetrieval: retrieval("shadow", ...matches) });
  expect(shadow.messages).toEqual(baseline.messages);
  expect(shadow.sections).toEqual(baseline.sections);
  const merged = buildContext(adventure, { currentInput, semanticRetrieval: retrieval("enabled", ...matches) });
  expect(merged.sections.map(section => section.id)).toEqual(baseline.sections.map(section => section.id));
  expect(ids(merged)).toEqual(["high", "low"]);
  expect(merged.semanticDecisions?.find(candidate => candidate.storyCardId === "low")?.ordinaryReasons).toContain("Trigger: low-trigger");
});

it("maintains one-hop source eligibility and evaluates linked characters after semantic selection", () => {
  const adventure = createDefaultAdventure();
  adventure.storyCards = [
    card("a", { type: "character", content: "expansion-trigger" }),
    card("b", { type: "character" }),
    card("expansion", { content: "recursive-trigger" }),
    card("recursive"),
    card("relationship", { type: "relationship", relationship: { characterIds: ["a", "b"] } }),
  ];
  expect(ids(buildContext(adventure, { currentInput: "b-trigger", semanticRetrieval: retrieval("enabled", "a", "relationship") }))).toEqual(["a", "b", "relationship"]);
  const chain = ids(buildContext(adventure, { currentInput: "a-trigger b-trigger", semanticRetrieval: retrieval("enabled", "a") }));
  expect(chain).toContain("expansion");
  expect(chain).not.toContain("recursive");
  expect(ids(buildContext(adventure, { semanticRetrieval: retrieval("enabled", "relationship") }))).not.toContain("relationship");
});

it("uses current budgeting to drop a lower-priority trigger while retaining a vector match", () => {
  const adventure = createDefaultAdventure();
  adventure.storyCards = [card("low", { priority: 1, content: "Masonry and limestone. ".repeat(100) }),
    card("high", { priority: 99, content: "Stone and timber. ".repeat(100) })];
  adventure.tokenBudgetSettings.allowSystemToDropUnpinnedTriggeredCards = true;
  const currentInput = "low-trigger";
  const one = buildContext({ ...adventure, storyCards: [adventure.storyCards[1]] }, { currentInput, semanticRetrieval: retrieval("enabled", "high") });
  adventure.tokenBudgetSettings.maxContextTokens = one.totalEstimatedTokens + 1;
  const matched = retrieval("enabled", "high", "low");
  const result = buildContext(adventure, { currentInput, semanticRetrieval: matched });
  expect(ids(result)).toEqual(["high"]);
  expect(result.excludedItems).toEqual(expect.arrayContaining([expect.objectContaining({ id: "low", reason: "budget_exceeded" })]));
});
