import { resolveChainedStoryCardTriggers } from "../contextBuilder/chainedStoryCardTriggers";
import type { Adventure, ContextItem, StoryCard, TokenBudgetSettings } from "../types/adventure";
import { eligibleAutonomousSubjects } from "./autonomousLore";
import { storyCardContextContent } from "./storyCardPolicy";

export interface AutonomousFrequency { minTurns: number; maxTurns: number }

/** Missing or invalid frequency means every story turn. */
export function normalizeAutonomousFrequency(value: unknown): AutonomousFrequency {
  const f = (value && typeof value === "object" ? value : {}) as { minTurns?: unknown; maxTurns?: unknown };
  const min = Math.max(1, Math.floor(Number(f.minTurns) || 1));
  return { minTurns: min, maxTurns: Math.max(min, Math.floor(Number(f.maxTurns) || min)) };
}

export function rollNextDueTurn(card: StoryCard, turn: number, random: () => number): number {
  const { minTurns, maxTurns } = normalizeAutonomousFrequency(card.autonomousFrequency);
  return turn + minTurns + Math.min(maxTurns - minTurns, Math.floor(random() * (maxTurns - minTurns + 1)));
}

/** A pinned card is always in context, so it never counts as being in the scene. */
const inScene = (card: StoryCard, onScreen: ReadonlySet<string>) => !card.pinned && onScreen.has(card.id);

/** Most autonomous subjects sent in one request. Missing or invalid means 1. */
export function autonomousSubjectsPerRequest(settings: Pick<TokenBudgetSettings, "autonomousSubjectsPerRequest">): number {
  return Math.max(1, Math.floor(Number(settings.autonomousSubjectsPerRequest) || 1));
}

/** Due subjects to send (longest waiting, then higher priority, up to the per-request limit), and
 * in-scene ones that are skipped but counted. Due subjects past the limit stay due for the next turn. */
export function planAutonomousTurn(adventure: Adventure, turn: number, onScreen: ReadonlySet<string>) {
  const dueTurn = (card: StoryCard) => adventure.activeState.autonomousNextDueTurn?.[card.id] ?? 0;
  const due = eligibleAutonomousSubjects(adventure).filter(card => dueTurn(card) <= turn);
  const ready = due.filter(card => !inScene(card, onScreen))
    .sort((a, b) => dueTurn(a) - dueTurn(b) || b.priority - a.priority);
  return { send: ready.slice(0, autonomousSubjectsPerRequest(adventure.tokenBudgetSettings)).map(card => card.id),
    countedOnScreen: due.filter(card => inScene(card, onScreen)).map(card => card.id) };
}

export function autonomousScheduleEntries(adventure: Adventure, ids: readonly string[], turn: number, random: () => number) {
  return ids.flatMap(id => {
    const card = adventure.storyCards.find(entry => entry.id === id);
    return card ? [{ storyCardId: id, nextDueTurn: rollNextDueTurn(card, turn, random) }] : [];
  });
}

/** Story card IDs in the narration context for this turn. */
export function narrationStoryCardIds(context: { sections: { id: string; items: { id: string }[] }[] }): Set<string> {
  return new Set(context.sections.find(section => section.id === "storyCards")?.items.map(item => item.id) ?? []);
}

/** One-layer story cards found from the subject card with the same one-hop rule narration uses. Background only. */
export function autonomousOneLayerCards(adventure: Adventure, subject: StoryCard, onScreen: ReadonlySet<string>) {
  const source: ContextItem = {
    id: subject.id, sourceType: "message", title: subject.title, content: storyCardContextContent(subject),
    priority: 0, protected: false, pinned: false, active: true, inclusionPolicy: "always", tokenEstimate: 0, generatedBy: "user",
  };
  const found = resolveChainedStoryCardTriggers(adventure, [], [], [source])
    .flatMap(candidate => adventure.storyCards.filter(card => card.id === candidate.destinationId && card.id !== subject.id));
  return {
    oneLayerCards: found.filter(card => !inScene(card, onScreen))
      .map(card => ({ id: card.id, title: card.title, content: storyCardContextContent(card) })),
    unavailable: found.filter(card => inScene(card, onScreen)).map(card => card.title),
  };
}
