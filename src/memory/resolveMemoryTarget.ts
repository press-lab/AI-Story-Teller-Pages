import { canonicalRelationshipIds, relationshipMatches, relationshipTitle, validateRelationshipIds } from "./relationshipCards";
import type { RelationshipMetadata, Adventure, MemoryProposalType, StoryCard, StoryCardMemoryMode, StoryCardType } from "../types/adventure";

export interface MemoryTargetDraft {
  proposedType: MemoryProposalType;
  storyCardType?: StoryCardType;
  relationship?: RelationshipMetadata;
  title: string;
  content: string;
  sourceText?: string;
  suggestedTriggers?: string[];
  targetId?: string;
  appendContent?: boolean;
  memoryMode?: StoryCardMemoryMode;
  category?: string;
  rationale?: string;
}

export interface MemoryTargetResolution {
  proposedType: MemoryProposalType;
  storyCardType?: StoryCardType;
  relationship?: RelationshipMetadata;
  title: string;
  content: string;
  suggestedTriggers: string[];
  targetId?: string;
  appendContent?: boolean;
  memoryMode?: StoryCardMemoryMode;
  rationale?: string;
}

const TOKEN_STOPWORDS = new Set([
  "about", "after", "again", "also", "and", "are", "because", "before", "being", "between", "card",
  "current", "during", "from", "has", "have", "into", "its", "new", "now", "official", "only", "that",
  "the", "their", "them", "this", "through", "turn", "under", "was", "were", "with", "without",
  "any", "he", "her", "hers", "him", "his", "it", "she", "they", "we", "you", "your",
  "a", "an", "to", "of", "for", "i", "me", "my", "our", "us",
]);

const GENERIC_TRIGGER_WORDS = new Set([
  "agency", "case", "current scene", "current status",
  "active", "currently", "connection", "date", "event", "facts", "missing", "mutual interest", "now",
  "mission", "official", "relationship", "romantic", "scene", "search", "specialists", "status", "team",
  "termination", "the agency", "the case", "the mission", "the search", "the team",
]);

function normalize(value: string): string {
  return value.toLocaleLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").replace(/\s+/g, " ").trim();
}

/** Legacy import metadata only; all cards accept appends regardless of this value. */
export function inferStoryCardMemoryMode(draft: Pick<MemoryTargetDraft, "title" | "content" | "sourceText" | "category" | "memoryMode">): StoryCardMemoryMode {
  return draft.memoryMode ?? "static";
}

function exactStoryCardTarget(adventure: Adventure, draft: MemoryTargetDraft): StoryCard | undefined {
  if (draft.targetId) return adventure.storyCards.find(card => card.id === draft.targetId && card.type !== "relationship");
  const title = normalize(draft.title);
  const exact = adventure.storyCards.filter(card => card.type !== "relationship" && normalize(card.title) === title);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return undefined;
  const aliases = adventure.storyCards.filter(card => card.type !== "relationship" && card.type !== "character" && card.keys.some(key => normalize(key) === title));
  return aliases.length === 1 ? aliases[0] : undefined;
}

type TriggerContext = { storyCards: Array<Pick<StoryCard, "id" | "title" | "type" | "keys">> };

function triggerBelongsToCharacterCard(adventure: TriggerContext, normalizedTrigger: string, targetId?: string): boolean {
  return adventure.storyCards.some((card) => {
    if (card.id === targetId || card.type !== "character") return false;
    return [card.title, ...card.keys].some((key) => normalize(key) === normalizedTrigger);
  });
}

function isWeakTrigger(norm: string): boolean {
  if (!norm) return true;
  if (TOKEN_STOPWORDS.has(norm) || GENERIC_TRIGGER_WORDS.has(norm)) return true;
  const tokens = norm.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  if (tokens.every((token) => TOKEN_STOPWORDS.has(token))) return true;
  return tokens.length === 1 && norm.length < 4;
}

export function sanitizeStoryCardTriggers(
  adventure: TriggerContext,
  title: string,
  triggers: string[] | undefined,
  targetId?: string,
  memoryMode?: StoryCardMemoryMode,
  content = "",
): string[] {
  if (adventure.storyCards.some(card => card.id === targetId && card.type === "relationship")) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of triggers ?? []) {
    const clean = raw.trim().replace(/^(?:the|an?)\s+/i, "");
    if (!clean) continue;
    const norm = normalize(clean);
    if (!norm) continue;
    if (seen.has(norm)) continue;
    const shortName = norm === normalize(title) && norm.length >= 2 && /^\p{Lu}/u.test(clean)
      && !TOKEN_STOPWORDS.has(norm) && !GENERIC_TRIGGER_WORDS.has(norm);
    if (isWeakTrigger(norm) && !shortName) continue;
    if (norm.split(/\s+/).length > 6) continue;
    if (triggerBelongsToCharacterCard(adventure, norm, targetId)
      && !(norm.includes(" ") && normalize(content).includes(norm))) continue;
    seen.add(norm);
    result.push(clean);
    if (result.length >= 8) break;
  }
  return result;
}

/** Adds new keys after the existing ones without duplicates. Never trims. Limits are applied by the caller. */
export function appendKeys(existing: string[], incoming: string[]): string[] {
  const seen = new Set(existing.map(normalize));
  const result = [...existing];
  for (const key of incoming) {
    const norm = normalize(key);
    if (norm && !seen.has(norm)) { seen.add(norm); result.push(key); }
  }
  return result;
}

const PHRASE_BREAKS = new Set(("a an to of for on at by in as or but than then when where while who which what and is are was were be been being "
  + "i me my our us it its this that these those his her their your we you he she they "
  + "can could may might must should would will do does did has have had not no never now already later "
  + "says said tells told asks asked agrees agreed accepts accepted confirms confirmed promises promised reveals revealed discovers discovered "
  + "learns learned knows knew wants wanted needs needed becomes became remains remained gives gave gets got makes made uses used "
  + "develops developed creates created establishes established tests tested proves proved finds found recovers recovered studies studied signs signed supports supported recognizes recognized offers offered "
  + "before after during until since from with without through into over under between about also only still "
  + "first new current ongoing completed historical history status event events development developments candidate interpretation unconfirmed "
  + "one two three four five six seven eight nine ten twenty thirty percent "
  + "the him them off up out back down away set get go went come came take took put let just very really so if ll re ve t s d m").split(/\s+/));

// Keep the name attached to the event and preserve the wording from the source.
const NAMED_EVENT_RECALL = /(?<![\p{L}\p{N}])(?:(?:[Ff]irst|[Ss]econd|[Tt]hird|[Ff]inal) [\p{L}-]+ (?:with|at|in) \p{Lu}[\p{L}'’-]*(?: \p{Lu}[\p{L}'’-]*){0,2}|\p{Lu}[\p{L}-]+['’]s (?:first|second|third|final) [\p{L}-]+)(?![\p{L}\p{N}])/gu;

/** No extra model call. Recover named event and topic phrases from the card's own text. */
export function generatedStoryCardTriggers(
  adventure: TriggerContext, title: string, content: string, triggers?: string[], targetId?: string,
  memoryMode?: StoryCardMemoryMode, type?: StoryCard["type"],
): string[] {
  if (type === "relationship" || adventure.storyCards.some(card => card.id === targetId && card.type === "relationship")) return [];
  const supplied = sanitizeStoryCardTriggers(adventure, title, triggers, targetId, memoryMode, content);
  if (type === "character") return sanitizeStoryCardTriggers(adventure, title, [title, ...supplied], targetId, "static", content);
  if (supplied.length) return supplied;
  // An explicit list for an existing card that already has keys is final, even when empty. Local generation is for new
  // cards and cards with no keys yet (such as freshly generated ones), which have nothing to protect.
  if (triggers !== undefined && targetId && adventure.storyCards.some(card => card.id === targetId && card.keys.length > 0)) return supplied;
  const cardText = `${title}\n${content.split(/VOICE CONTRACT/i)[0]}`;
  const namedEvents = type === "lore"
    ? sanitizeStoryCardTriggers(adventure, title, Array.from(cardText.matchAll(NAMED_EVENT_RECALL), match => match[0]),
      targetId, memoryMode, content).slice(0, 2)
    : [];
  let text = cardText.replace(/['’]s\b/gu, "");
  // Names alone recall identity cards. Keep the topic of Lore rather than a participant's name.
  for (const card of adventure.storyCards.filter(card => card.type === "character" && card.id !== targetId)) {
    for (const name of [card.title, ...card.keys.filter(key => /^\p{Lu}/u.test(key))]) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (escaped) text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?:['’]s)?(?![\\p{L}\\p{N}])`, "giu"), "\n");
    }
  }
  const chunks: string[][] = [];
  let chunk: string[] = [];
  for (const token of text.match(/[\p{L}\p{N}]+|[^\p{L}\p{N}\t ]+/gu) ?? []) {
    if (!/\p{L}/u.test(token) || PHRASE_BREAKS.has(token.toLocaleLowerCase())) {
      if (chunk.length) chunks.push(chunk);
      chunk = [];
    } else chunk.push(token);
  }
  if (chunk.length) chunks.push(chunk);
  // Bigrams match ordinary future mentions more readily than an exact scene sentence.
  const phrases = chunks.flatMap(words => words.slice(0, -1).map((word, index) => `${word} ${words[index + 1]}`));
  const named = (phrase: string) => /(?:^|\s)\p{Lu}/u.test(phrase);
  // Names and places recall better than ordinary word pairs. Lone words only when capitalized.
  const candidates = [...namedEvents, ...phrases.filter(named), ...phrases.filter(phrase => !named(phrase)),
    ...chunks.filter(words => words.length === 1).flat().filter(named)];
  return sanitizeStoryCardTriggers(adventure, title, candidates, targetId, memoryMode, content).slice(0, 6);
}

export function resolveMemoryTarget(adventure: Adventure, draft: MemoryTargetDraft): MemoryTargetResolution {
  if (draft.proposedType !== "storyCard") {
    return {
      proposedType: draft.proposedType,
      title: draft.title,
      content: draft.content,
      suggestedTriggers: draft.suggestedTriggers ?? [],
      targetId: draft.targetId,
      appendContent: draft.appendContent,
      memoryMode: draft.memoryMode,
      rationale: draft.rationale,
    };
  }

  if (draft.storyCardType === "relationship") {
    const ids = draft.relationship?.characterIds;
    const error = validateRelationshipIds(adventure.storyCards, ids);
    if (error || !ids) throw new Error(error ?? "Relationship Cards require explicit linked participants.");
    const matches = relationshipMatches(adventure.storyCards, ids);
    if (matches.length > 1 || (draft.targetId && matches[0]?.id !== draft.targetId)) throw new Error("Invalid or ambiguous Relationship Card destination.");
    const target = matches[0];
    return { proposedType: "storyCard", storyCardType: "relationship", title: target?.title ?? relationshipTitle(adventure.storyCards, ids),
      relationship: { characterIds: canonicalRelationshipIds(ids) }, content: draft.content, suggestedTriggers: [],
      targetId: target?.id, appendContent: target ? true : undefined, memoryMode: "static", rationale: draft.rationale };
  }

  const requestedTarget = draft.targetId ? adventure.storyCards.find((card) => card.id === draft.targetId) : undefined;
  const inferredMode = draft.memoryMode ?? requestedTarget?.memoryMode ?? inferStoryCardMemoryMode(draft);
  const target = exactStoryCardTarget(adventure, draft);
  const targetMode = target?.memoryMode;
  const memoryMode = target ? (targetMode ?? inferredMode) : inferredMode;
  const appendContent = target ? true : undefined;
  const title = target?.title ?? draft.title;
  const storyCardType = target?.type ?? draft.storyCardType;
  const suggestedTriggers = generatedStoryCardTriggers(adventure, title, draft.content, draft.suggestedTriggers,
    target?.id, memoryMode, storyCardType === "lore" ? storyCardType : undefined);
  const rationale = [
    draft.rationale,
    target && !draft.targetId ? `Append to existing Story Card "${target.title}".` : undefined,
  ].filter(Boolean).join(" ") || undefined;

  return {
    proposedType: "storyCard",
    storyCardType,
    title,
    content: draft.content,
    suggestedTriggers,
    targetId: target?.id,
    appendContent,
    memoryMode,
    rationale,
  };
}
