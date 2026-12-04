import type { StoryCard } from "../types/adventure";
import { matchPatterns } from "../triggers/matching";
import { characterParticipants } from "./storyCardEntities";

/** Most linked-card pickups added in one context build. */
export const MAX_LINKED_CARDS_PER_BUILD = 4;

/** Links to existing cards only: no self link, no duplicates. Missing means no links. */
export function normalizeLinks(cards: readonly StoryCard[], selfId: string, ids: readonly unknown[] | undefined): string[] | undefined {
  const known = new Set(cards.map(card => card.id));
  const out = [...new Set((ids ?? []).filter((id): id is string => typeof id === "string" && id !== selfId && known.has(id)))];
  return out.length ? out : undefined;
}

export const playerCardId = (cards: readonly StoryCard[]) => cards.find(card => card.type === "character" && card.isPlayer)?.id;

const mentionsCard = (card: StoryCard, text: string) =>
  matchPatterns(text, [card.title, ...card.keys], card.matchType ?? "phrase").matched;

/**
 * Non-lore cards named in BOTH the memory note and the scene it came from. The player card is never linked.
 * Local only: the model request and the inline note format are unchanged.
 */
export function sceneLinksForLore(cards: readonly StoryCard[], noteContent: string, sceneText: string): string[] {
  const all = [...cards];
  const player = playerCardId(all);
  const inNote = new Set(characterParticipants(all, noteContent));
  const inScene = new Set(characterParticipants(all, sceneText));
  const characters = all.filter(card => card.type === "character" && card.id !== player
    && inNote.has(card.title) && inScene.has(card.title)).map(card => card.id);
  const locations = all.filter(card => card.type === "location" && card.active
    && mentionsCard(card, noteContent) && mentionsCard(card, sceneText)).map(card => card.id);
  return [...characters, ...locations];
}

/** Cards linked to `sourceId` in either direction. */
export function cardsLinkedTo(cards: readonly StoryCard[], sourceId: string): StoryCard[] {
  const source = cards.find(card => card.id === sourceId);
  return cards.filter(card => card.id !== sourceId
    && (source?.linkedCardIds?.includes(card.id) || card.linkedCardIds?.includes(sourceId)));
}
