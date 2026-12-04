import { isAutonomousLore } from "./autonomousLore";
import type { Adventure, LoreMetadata, MemoryProposal, StoryCard, StoryCardType, LegacyStoryCardType } from "../types/adventure";
import { canonicalRelationshipIds, relationshipIdError } from "./relationshipCards";
import { formatStoryTime } from "./storyTime";
import { resolveLoreEventDate } from "./validateLoreChronology";
import { approximateTokenCount } from "../tokenizer/approximateTokenCount";

export const PRIMARY_STORY_CARD_TYPES = ["character", "relationship", "location", "faction", "object", "custom", "lore"] as const;

/** Legacy values are accepted at data boundaries, never offered as creation choices. */
export function primaryStoryCardType(type: string | undefined): StoryCardType {
  if (type === "plot" || type === "event") return "lore";
  return type === "character" || type === "location" || type === "faction" || type === "object" || type === "lore" || type === "relationship" ? type : "custom";
}

export function isHistoricalLore(card: Pick<StoryCard, "memoryMode" | "eventMemory"> & { type: StoryCardType | LegacyStoryCardType }): boolean {
  return card.type === "event" || (card.type === "lore" && (card.memoryMode === "historical" || Boolean(card.eventMemory)));
}

export function mergeLoreMetadata(previous: LoreMetadata | undefined, next: LoreMetadata): LoreMetadata {
  const older = previous?.lastChangedAt?.date && next.lastChangedAt?.date && next.lastChangedAt.date < previous.lastChangedAt.date;
  return {
    ...previous, ...next,
    occurredAt: previous?.occurredAt ?? next.occurredAt,
    lastChangedAt: older ? previous.lastChangedAt : next.lastChangedAt ?? previous?.lastChangedAt,
    knownTo: next.knownTo ?? previous?.knownTo,
    ...(previous?.autonomous ? { autonomous: previous.autonomous } : {}),
    sourceMessageIds: Array.from(new Set([...(previous?.sourceMessageIds ?? []), ...next.sourceMessageIds])),
  };
}

export function migrateStoryCard(card: Omit<StoryCard, "type"> & { type: StoryCardType | LegacyStoryCardType }): StoryCard {
  const historical = card.type === "event";
  const type = primaryStoryCardType(card.type);
  const { autonomous, ...loreFields } = card.lore ?? {};
  const validLore = card.lore ? { ...loreFields, ...(type === "lore" && isAutonomousLore(autonomous) ? { autonomous } : {}) } as LoreMetadata : undefined;
  const lore = type === "lore" ? validLore ?? {
    status: historical || card.memoryMode === "historical" ? "completed" : "unresolved",
    sourceMessageIds: card.eventMemory?.sourceMessageIds ?? card.sourceTurnIds ?? [],
  } satisfies LoreMetadata : validLore;
  const { relationship, lore: _lore, linkedCardIds, isPlayer, ...fields } = card;
  const links = [...new Set((Array.isArray(linkedCardIds) ? linkedCardIds : []).filter((id): id is string => typeof id === "string" && id !== card.id))];
  const rest = { ...fields, autonomousDevelopment: card.autonomousDevelopment === true,
    ...(links.length ? { linkedCardIds: links } : {}), ...(type === "character" && isPlayer === true ? { isPlayer: true } : {}) };
  if (type === "relationship") {
    const ids = relationship?.characterIds;
    return {
      ...rest, type, ...(validLore ? { lore: validLore } : {}), keys: [], matchType: "phrase", inclusionPolicy: "triggered", memoryMode: "static",
      relationship: ids && !relationshipIdError(ids) ? { characterIds: canonicalRelationshipIds(ids) } : relationship,
    };
  }
  return { ...rest, type, ...(historical ? { memoryMode: "historical" } : {}), ...(lore ? { lore } : {}) };
}

export function proposalLore(adventure: Adventure, proposal: MemoryProposal): LoreMetadata {
  const source = adventure.messages.find(m => m.id === proposal.sourceTurnId);
  const sourceContent = "sourceContent" in proposal && typeof proposal.sourceContent === "string" ? proposal.sourceContent : undefined;
  const time = proposal.lore ? proposal.lore.occurredAt : resolveLoreEventDate(adventure, proposal, source);
  return {
    status: proposal.memoryMode === "historical" || proposal.eventMemory ? "completed" : "unresolved",
    ...proposal.lore,
    ...(time ? { occurredAt: time, lastChangedAt: proposal.lore?.lastChangedAt ?? time } : {}),
    sourceMessageIds: proposal.lore?.autonomous ? [] : Array.from(new Set([...(proposal.lore?.sourceMessageIds ?? []), ...(proposal.eventMemory?.sourceMessageIds ?? []), ...(source ? [source.id] : sourceContent && proposal.sourceTurnId ? [proposal.sourceTurnId] : [])])),
  };
}

export function loreContext(card: StoryCard): string {
  if (card.type !== "lore" || !card.lore) return "";
  const lore = card.lore;
  return [
    `Lore: ${lore.status}; occurred ${formatStoryTime(lore.occurredAt)}${lore.lastChangedAt ? `; last changed ${formatStoryTime(lore.lastChangedAt)}` : ""}.`,
    lore.knownTo?.length ? `Private knowledge: ${lore.knownTo.join(", ")}; other characters do not automatically know this.` : "",
    "Past events are history, not instructions to replay scenes. Age alone does not resolve an ongoing subject.",
  ].filter(Boolean).join("\n") + "\n";
}

/** Preserve the full history in Content; retrieve a bounded excerpt instead of deleting old events. */
export function loreExcerpt(card: StoryCard, content: string, query: string): { content: string; truncated: boolean } {
  const header = loreContext(card);
  const limit = card.tokenBudget && card.tokenBudget > 0 ? card.tokenBudget : 200;
  if (card.type !== "lore" || card.protected || approximateTokenCount(header + content) <= limit) {
    return { content: header + content, truncated: false };
  }
  const terms = new Set(query.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []);
  const lines = content.split("\n").filter(line => line.trim());
  const ranked = lines.map((line, index) => ({ line, index, score: (line.toLowerCase().match(/[\p{L}]{4,}/gu) ?? []).filter(word => terms.has(word)).length }))
    .sort((a, b) => b.score - a.score || b.index - a.index);
  const selected: typeof ranked = [];
  for (const entry of ranked) {
    if (approximateTokenCount(header + [...selected, entry].map(e => e.line).join("\n")) <= limit) selected.push(entry);
  }
  let excerpt = selected.sort((a, b) => a.index - b.index).map(e => e.line).join("\n");
  if (!excerpt) {
    // A single long paragraph still obeys the existing card budget; full text stays editable.
    excerpt = (ranked[0]?.line ?? "").slice(0, Math.max(0, (limit - approximateTokenCount(header) - 1) * 4));
  }
  let result = header + excerpt;
  while (approximateTokenCount(result) > limit && result.length > 0) result = result.slice(0, -4);
  return { content: result, truncated: true };
}
