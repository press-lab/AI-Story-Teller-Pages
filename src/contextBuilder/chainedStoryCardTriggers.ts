import type { Adventure, ContextItem } from "../types/adventure";
import { selectEventMemories } from "../memory/eventMemory";
import { isHistoricalLore } from "../memory/storyCardArchitecture";
import { matchPatterns } from "../triggers/matching";

export const MAX_CHAINED_STORY_CARDS_PER_BUILD = 6;

export interface ChainedStoryCardCandidate {
  destinationId: string;
  sourceType: "component" | "storyCard" | "message";
  sourceId: string;
  sourceTitle: string;
  matchedTriggerPhrase: string;
  sourceContent: string;
}

/** A single pass over frozen included sources. Never scans its own results. */
export function resolveChainedStoryCardTriggers(
  adventure: Adventure,
  includedComponents: readonly ContextItem[],
  includedStoryCards: readonly ContextItem[],
  additionalSources: readonly ContextItem[] = [],
  semantic?: { destinationOnlyIds: ReadonlySet<string>; onMatched: (candidate: ChainedStoryCardCandidate) => void },
): ChainedStoryCardCandidate[] {
  const includedIds = new Set(includedStoryCards.map(source => source.id));
  const candidates = new Map<string, ChainedStoryCardCandidate>();
  // Prefer Story Cards, then stable source IDs when several sources match.
  const sources = [
    ...includedStoryCards.filter(card => !semantic?.destinationOnlyIds.has(card.id)).sort((a, b) => a.id.localeCompare(b.id)),
    ...[...includedComponents].sort((a, b) => a.id.localeCompare(b.id)),
    ...additionalSources,
  ];
  const relationships = new Set(adventure.storyCards.filter(card => card.type === "relationship").map(card => card.id));
  const reported = new Set<string>();
  for (const source of sources) {
    if (source.sourceType === "storyCard" && relationships.has(source.id)) continue;
    const recalledEvents = selectEventMemories(adventure.storyCards, source.content);
    for (const card of adventure.storyCards) {
      const reportSelected = semantic?.destinationOnlyIds.has(card.id) && !reported.has(card.id);
      if (card.type === "relationship" || !card.active || card.inclusionPolicy === "manual" || (includedIds.has(card.id) && !reportSelected) || candidates.has(card.id)) continue;
      const match = isHistoricalLore(card)
        ? { matched: recalledEvents.has(card.id), pattern: recalledEvents.get(card.id) }
        : matchPatterns(source.content, [card.title, ...card.keys], card.matchType ?? "phrase");
      if (!match.matched || !match.pattern) continue;
      const candidate: ChainedStoryCardCandidate = {
        destinationId: card.id,
        sourceType: source.sourceType === "storyCard" ? "storyCard" : source.sourceType === "message" ? "message" : "component",
        sourceId: source.id,
        sourceTitle: source.title,
        matchedTriggerPhrase: match.pattern,
        sourceContent: source.content,
      };
      if (reportSelected) {
        semantic?.onMatched(candidate);
        reported.add(card.id);
      } else {
        candidates.set(card.id, candidate);
      }
    }
  }
  const priorities = new Map(adventure.storyCards.map(card => [card.id, card.priority]));
  return [...candidates.values()]
    .sort((a, b) =>
      Number(b.sourceType === "storyCard") - Number(a.sourceType === "storyCard") ||
      (priorities.get(b.destinationId) ?? 0) - (priorities.get(a.destinationId) ?? 0) ||
      a.destinationId.localeCompare(b.destinationId))
    .slice(0, MAX_CHAINED_STORY_CARDS_PER_BUILD);
}
