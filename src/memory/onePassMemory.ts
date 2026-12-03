import { isMemoryNoteLine } from "./looseMemoryParser";
import { memoryEvidenceWindow } from "./memoryEvidenceWindow";
import { matchingStoryCardEntities } from "./storyCardEntities";
import { STORY_CARD_MEMORY_CHECK, STORY_CARD_OUTPUT_SCHEMA, makeStoryCardSuggestion } from "./storyCardSuggestions";
import type { Adventure, AdventureAction, BrainEntry, ContextBuildResult, MemoryProposal, Message, StoryCardType } from "../types/adventure";
import { createId, nowIso } from "../utils/id";

export const ONE_PASS_MEMORY_ID = "one-pass-memory";
/** Inline reference ID prefixes. Budget cuts one-layer story cards before subjects. */
export const AUTONOMOUS_SUBJECT_REF = "autonomous-subject:";
export const AUTONOMOUS_ONE_LAYER_REF = "autonomous-one-layer:";
export const MEMORY_OUTPUT_RESERVE = 1400;

export interface SplitMemoryNotes {
  /** What the player sees. */
  story: string;
  /** Readable note lines (and any Evidence: lines), joined with \n, for the loose parser. */
  notesText: string;
  /** Lines that looked like notes, readable or not. */
  noteCount: number;
  /** Note-like lines removed because they could not be read. */
  strippedLines: string[];
}

const NOTE_LIMIT = 600;
// Wrapper debris from the old envelope contract: tags, S1, NONE, alone or together on one line.
const wrapperLine = (line: string) => /^(?:<\/?memory_updates\s*>\s*)*(?:S1\b\s*:?\s*)?(?:NONE[.!]?)?(?:\s*<\/?memory_updates\s*>)*$/i.test(line);
const evidenceLine = (line: string) => /^Evidence:/i.test(line);
// A bracketed line that names a memory label but cannot be parsed. Never shown as story.
const unreadableNoteLine = (line: string) => /^[([{]\s*(?:brain|thoughts?|lore|event|story\s*card|storycard|character|location|place|object|relationship|faction|custom|plot\s*essentials|plotessentials|current\s*arc|currentarc|component)\b[^\n]*[:=]/i.test(line);

function readNote(lines: string[], index: number): { note?: string; unreadable?: string; next: number } {
  const line = lines[index].trim().replace(/^S1\s*:?\s+(?=[([{])/i, "");
  if (isMemoryNoteLine(line) && !(line.startsWith("(") && !line.includes(")"))) return { note: line, next: index + 1 };
  if (/^\(/.test(line) && !line.includes(")")) {
    // A note may wrap onto following lines until it closes. Otherwise close it at the end of its line.
    let joined = line, next = index + 1;
    while (next < lines.length && lines[next].trim() && joined.length <= NOTE_LIMIT && !joined.includes(")")
      && !isMemoryNoteLine(lines[next])) joined += " " + lines[next++].trim();
    if (joined.includes(")") && joined.length <= NOTE_LIMIT && isMemoryNoteLine(joined)) return { note: joined, next };
    if (isMemoryNoteLine(line + ")")) return { note: line + ")", next: index + 1 };
  }
  if (unreadableNoteLine(line)) return { unreadable: line, next: index + 1 };
  return { next: index };
}

/** Notes come first, then the story. Reads forgivingly and never returns note text as story. */
export function splitLeadingMemoryNotes(text: string): SplitMemoryNotes {
  const value = text.replace(/^﻿/, "").replace(/[​-‍⁠﻿]/g, "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "");
  const notes: string[] = [];
  const strippedLines: string[] = [];
  let noteCount = 0;
  const take = (lines: string[], index: number) => {
    const trimmed = lines[index].trim();
    if (!trimmed || wrapperLine(trimmed)) return index + 1;
    if (evidenceLine(trimmed)) { if (notes.length) notes.push(trimmed); return index + 1; }
    const read = readNote(lines, index);
    if (read.note) { notes.push(read.note); noteCount++; }
    else if (read.unreadable) { strippedLines.push(read.unreadable); noteCount++; }
    return read.next;
  };
  let lines = value.split(/\r?\n/);
  let start = 0;
  while (start < lines.length) {
    const next = take(lines, start);
    if (next === start) break;
    start = next;
  }
  lines = lines.slice(start);
  // Leak guard: an old-style trailing envelope or stray tag never reaches the player.
  const partialTag = /<\/?memory_(?:updates\b|[a-z]*\s*$)/i;
  const envelope = lines.findIndex(line => partialTag.test(line));
  if (envelope >= 0) {
    const tail = lines.slice(envelope).join("\n").replace(/<\/?memory_updates\s*>/gi, "\n").split(/\r?\n/);
    const head = lines[envelope].split(partialTag)[0];
    lines = [...lines.slice(0, envelope), ...(head.trim() ? [head] : [])];
    for (let index = 0; index < tail.length;) index = Math.max(index + 1, take(tail, index));
  }
  // A trailing run of notes after the story is removed too, keeping readable notes.
  let end = lines.length;
  const trailing: string[] = [];
  while (end > 0) {
    const trimmed = lines[end - 1].trim();
    if (!trimmed || wrapperLine(trimmed) || evidenceLine(trimmed) || isMemoryNoteLine(trimmed) || unreadableNoteLine(trimmed)) {
      trailing.unshift(lines[--end]);
    } else break;
  }
  if (trailing.some(line => line.trim())) {
    lines = lines.slice(0, end);
    for (let index = 0; index < trailing.length;) index = Math.max(index + 1, take(trailing, index));
  }
  return { story: lines.join("\n").trim(), notesText: notes.join("\n"), noteCount, strippedLines };
}

/** At least three words of prose that are not themselves note lines. */
export function hasVisibleStory(story: string): boolean {
  const prose = story.split(/\r?\n/).filter(line => line.trim() && !isMemoryNoteLine(line) && !wrapperLine(line.trim()));
  return prose.join(" ").trim().split(/\s+/).filter(Boolean).length >= 3;
}

export function onePassMemoryInstruction(brains: BrainEntry[], categories: string[], includeStoryCards = true): string {
  return `[ONE-PASS MEMORY]
Write the requested narrative first, preserving its quality and visible word limit. Then append exactly one hidden JSON envelope:
<memory_updates>{"updates":[]}</memory_updates>
The envelope is mandatory on EVERY narrative response, including when nothing changed: emit <memory_updates>{"updates":[]}</memory_updates>. Stopping the visible scene does not end the response: append the envelope after that stopping point. Never invent changes to fill it. Maximum 4 small updates per turn. No other thought/memory tags.
Each update has: kind, target, content, evidence, reason. evidence is an EXACT quote from this turn's player input or your visible story, establishing the change. reason explains why it will matter beyond this scene. Do not treat a suggestion, possibility, or plan as an accomplished fact. Do not give absent characters knowledge they did not receive.
Allowed kinds:
- "thought": target is an eligible character name below; content is ONE new first-person internal reaction, belief, or private plan (max 45 words). Capture only if the character participated or learned something this turn. Never repeat existing thoughts or put generic world facts here.
${includeStoryCards ? STORY_CARD_MEMORY_CHECK + "\n" + STORY_CARD_OUTPUT_SCHEMA : "Story Cards are evaluated separately. Only eligible thought updates belong in this envelope; leave updates empty when none changed."}
Eligible thought targets: ${brains.map(b => JSON.stringify(b.characterName)).join(", ") || "none"}.
Only output changes supported by this turn and consistent with ALL supplied canon. These hidden updates are not narrative and must never steer the scene merely to create memory.`;
}

/** A broken/truncated tail must never leak JSON into the story or discard good prose. */
export function parseOnePassMemory(text: string): { story: string; updates: unknown[]; error?: string; envelope?: string } {
  const start = text.search(/<memory_(?:updates\b|[a-z]*$)/i);
  if (start < 0) return { story: text, updates: [], error: "Memory envelope missing; story preserved." };
  const story = text.slice(0, start).trimEnd();
  const tail = text.slice(start);
  const match = /^<memory_updates\s*>([\s\S]*?)<\/memory_updates>\s*$/i.exec(tail);
  if (!match || match[1].length > 16000) return { story, updates: [], error: "Incomplete or oversized memory envelope; story preserved." };
  const envelope = match[1].trim();
  if (/^S1(?=\s|:|$)/i.test(envelope)) return { story, updates: [], envelope };
  try {
    const parsed: unknown = JSON.parse(match[1]);
    if (!parsed || typeof parsed !== "object" || !("updates" in parsed) || !Array.isArray(parsed.updates) || parsed.updates.length > 4) throw new Error();
    return { story, updates: parsed.updates };
  } catch {
    return { story, updates: [], error: "Invalid memory JSON; story preserved." };
  }
}

const norm = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const words = (text: string) => text.trim().split(/\s+/).length;

// A conservative backstop for obvious episode recaps. Ambiguous facts stay in
// the model's chosen lane; this only prevents automatic character-card writes.
export function isSceneRecapForCharacter(content: string): boolean {
  const sceneAnchor = /\b(?:during|last night|last spring|that night|yesterday|previous night|this morning|today|on (?:the|his|her|\w+(?:'s|’s))|at (?:the|his|her)|after (?:the|their|his|her)|from (?:the|his|her)|to (?:the|his|her))\b/i;
  const completedAction = /\b(?:asked|agreed|brought|destroyed|drank|invited|kissed|knocked|opened|ordered|reacted|sparred|traveled|used|watched|went|won|cleaned|filmed|posted|edited|thanked|noticed|refused|insisted|surprised|hit)\b/i;
  const temporaryActivity = /\b(?:is|are|was|were)\s+(?:currently\s+)?(?:editing|filming|posting|cleaning|watching|planning|preparing|waiting|heading|working on)\b/i;
  const specificArtifact = /\b(?:video|montage|clip|post|quote|camera spot|views|likes|followers)\b/i;
  const interpersonalMoment = /\b(?:appreciates?|thanked|noticed|surprised|refused|insisted)\b/i.test(content)
    && /\b(?:cleaning|dishes|dinner|meal|coffee|gift|joke|comment|said|calling|helping)\b/i.test(content);
  return (sceneAnchor.test(content) && completedAction.test(content))
    || temporaryActivity.test(content)
    || (specificArtifact.test(content) && /\b(?:edited|posted|filmed|hit|said|quote|spot|views)\b/i.test(content))
    || interpersonalMoment;
}

/** Require explicit persistent evidence rather than a model's claim that one scene proves a habit. */
export function hasDurableCharacterEvidence(evidence: string): boolean {
  return /\b(?:can|cannot|can't|always|never|usually|regularly|habitually|tends? to|owns|knows|loves|hates|trusts|promised|agreed to|is allergic to|are allergic to|is able to|are able to|burns|weakens|heals)\b/i.test(evidence);
}

/** Resolve only an uninterrupted, single named third-person conversational partner.
 * Older scene summaries and model-supplied participant lists cannot establish presence. */
export function continuousThoughtParticipant(adventure: Adventure, target: string, story: string, playerInput: string, sourceTurnId: string): boolean {
  const index = adventure.messages.findIndex(message => message.id === sourceTurnId);
  const history = index >= 0 ? adventure.messages.slice(0, index) : adventure.messages;
  const previous = history.at(-1)?.role === "user" ? history.at(-2) : history.at(-1);
  if (!previous || previous.role !== "assistant" || previous.inputMode === "comms" || history.at(-1)?.inputMode === "comms") return false;
  // A named mention (a book, recollection, or report about an absent person) is
  // insufficient: the immediately preceding narrator must show participation.
  const participation = new RegExp(`(?:^| )${norm(target)} (?:says|asks|replies|answers|agrees|nods|sets|studies|taps|slides|looks|leans|explains|continues|adds|speaks)\\b`);
  if (!participation.test(norm(previous.content))) return false;
  const current = story + "\n" + playerInput;
  if (!/\b(?:she|he)\s+(?:says|asks|replies|answers|agrees|nods|continues|adds|explains|pulls|taps)\b/i.test(current)) return false;
  if (/\b(?:leaves?|left|depart(?:s|ed)?|alone|elsewhere|meanwhile|later|next morning)\b/i.test(previous.content + "\n" + current)
    || /\b(?:someone|another (?:woman|man|person|student))\s+(?:enters|arrives|says|asks|replies)\b/i.test(previous.content + "\n" + current)) return false;
  const names = [...new Set([...adventure.brains.map(brain => brain.characterName),
    ...adventure.storyCards.filter(card => card.type === "character").map(card => card.title)])];
  const mentioned = names.filter(name => (` ${norm(previous.content + "\n" + current)} `).includes(` ${norm(name)} `));
  return mentioned.length === 1 && mentioned[0] === target;
}

/** Local structural/evidence checks, not a claim that a quote proves every inference. */
export function onePassMemoryActions(adventure: Adventure, context: ContextBuildResult, updates: unknown[], story: string, sourceTurnId: string, error?: string, sourceLabel = "One-pass memory: no additional API call", playerInputOverride?: string, recentEvidence: string[] = [], recoverySources: Message[] = [], origin: "inline" | "recovery" = "inline"): AdventureAction[] {
  const actions: AdventureAction[] = [];
  if (origin === "recovery" && !error && !updates.length) actions.push({ type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
    id: createId("decision"), sourceId: sourceTurnId, createdAt: nowIso(), stage: "recovery", origin, outcome: "zero_candidates",
  } });
  const errors = error ? [error] : [];
  const executed: string[] = !error && !updates.length ? ["memory_evaluation_empty: valid evaluation; zero updates"] : [];
  const visibleIds = new Set(context.sections.flatMap(s => s.items.map(i => i.id)));
  const instruction = context.sections.flatMap(s => s.items).find(i => i.id === ONE_PASS_MEMORY_ID)?.content ?? "";
  const lastMessage = adventure.messages.at(-1);
  const playerInput = playerInputOverride ?? (lastMessage?.role === "user" ? lastMessage.content : "");
  const evidenceSources = [norm(story), norm(playerInput), ...recentEvidence.map(norm)];
  const sourceIndex = adventure.messages.findIndex(message => message.id === sourceTurnId);
  // Recovery may explicitly cite adjacent original messages. Normal narration has no
  // such allowance. Snapshot binding is checked again before the batch commits.
  const windowIds = new Set(memoryEvidenceWindow(adventure, sourceTurnId).map(message => message.id));
  const sourceReferences = recoverySources.filter(reference => sourceIndex >= 0
    && adventure.messages.some((message, index) => message.id === reference.id && message.content === reference.content
      && windowIds.has(message.id) && index <= sourceIndex && message.role !== "system" && message.inputMode !== "comms"));
  const seen = new Set<string>();
  for (const raw of updates) {
    const beforeErrors = errors.length, beforeActions = actions.length;
    let suppressionReason = "No new memory write after eligibility or duplicate checks.";
    const suppress = (reason: string) => { suppressionReason = reason; };
    const value = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const field = (key: string, limit = 4000) => typeof value[key] === "string" ? String(value[key]).slice(0, limit) : "";
    try {
    const reject = (reason: string) => errors.push(`One-pass memory skipped: ${reason}`);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) { reject("invalid update"); continue; }
    const u = raw as Record<string, unknown>;
    if (![u.kind, u.target, u.content, u.evidence, u.reason].every(v => typeof v === "string" && v.trim())) { reject("missing fields"); continue; }
    const kind = u.kind as string, target = (u.target as string).trim(), content = (u.content as string).trim(), evidence = (u.evidence as string).trim();
    if (u.sourceMessageIds !== undefined && (!Array.isArray(u.sourceMessageIds) || !u.sourceMessageIds.length
      || !u.sourceMessageIds.includes(sourceTurnId) || new Set(u.sourceMessageIds).size !== u.sourceMessageIds.length
      || u.sourceMessageIds.some(id => !sourceReferences.some(reference => reference.id === id)))) { reject(`${target}: invalid source references`); continue; }
    const references = Array.isArray(u.sourceMessageIds) ? sourceReferences.filter(reference => (u.sourceMessageIds as unknown[]).includes(reference.id)) : [];
    const evidenceQuotes: Array<{ messageId: string; quote: string }> = [];
    if (u.evidenceQuotes !== undefined && (!Array.isArray(u.evidenceQuotes) || u.evidenceQuotes.length > 8
      || u.evidenceQuotes.some(item => !item || typeof item !== "object" || typeof item.messageId !== "string"
        || typeof item.quote !== "string" || !item.quote.trim()
        || !references.some(reference => reference.id === item.messageId && reference.content.includes(item.quote))))) {
      reject(`${target}: exact evidence quote or source reference invalid`); continue;
    }
    if (Array.isArray(u.evidenceQuotes)) evidenceQuotes.push(...u.evidenceQuotes);
    const quote = norm(evidence);
    if (!quote || (quote.length < 12 && !["card", "lore", "newCard"].includes(kind)) || ![...evidenceSources, ...(["card", "lore", "newCard"].includes(kind) ? references.map(reference => norm(reference.content)) : [])].some(s => s.includes(quote))) { reject(`${target}: evidence is not in this turn`); continue; }
    if (words(content) > (kind === "essentials" ? 180 : kind === "newCard" || kind === "lore" ? 90 : kind === "card" ? 70 : 45)) { reject(`${target}: content exceeds limit`); continue; }
    if (content.includes("<") || content.length > 4000 || target.length > 150 || (u.reason as string).length > 600) { reject(`${target}: invalid content`); continue; }
    const key = `${kind}:${norm(target)}${["card", "lore", "newCard"].includes(kind) ? ":" + norm(content) : ""}`;
    if (seen.has(key)) { reject(`${target}: repeated target`); continue; }
    seen.add(key);
    const timestamp = nowIso();
    const proposal: MemoryProposal = {
      id: createId("proposal"), sourceTurnId, sourceText: evidence, proposedType: "storyCard", title: target,
      content, suggestedTriggers: [], confidence: 0.75, rationale: `One-pass memory: ${u.reason}`,
      status: "pending", createdAt: timestamp, updatedAt: timestamp,
    };
    if (kind === "thought") {
      const brains = adventure.brains.filter(b => b.active && b.characterName === target);
      const brain = brains.length === 1 ? brains[0] : undefined;
      // The prompt's eligible names includes empty brains, which have no context item yet.
      const eligibleNames = instruction.split("Eligible thought targets: ")[1]?.split(".\n")[0] ?? "";
      if (brain && (Object.keys({ ...brain.archivedThoughts, ...brain.thoughts }).some(key => key.endsWith(`_${sourceTurnId}`))
        || adventure.activeState.memoryProposals.some(proposal => proposal.proposedType === "brainUpdate" && proposal.targetId === brain.id && proposal.sourceTurnId === sourceTurnId))) { suppress("Duplicate Brain update for this source."); continue; }
      if (brain && brain.lastUpdatedTurn !== undefined && adventure.activeState.turn - brain.lastUpdatedTurn < (brain.autoUpdateCooldownTurns ?? 0)) {
        executed.push(`Brain cooldown retained: ${target}`); suppress("Brain cooldown retained."); continue;
      }
      if (!brain || !eligibleNames.includes(JSON.stringify(target))) { reject(`${target}: brain not eligible`); continue; }
      if (Object.keys(brain.thoughts ?? {}).length && !visibleIds.has(brain.id)) { reject(`${target}: brain context was omitted`); continue; }
      if (!evidenceSources.some(s => (` ${s} `).includes(` ${norm(target)} `))
        && !continuousThoughtParticipant(adventure, target, story, playerInput, sourceTurnId)) { reject(`${target}: character absent from this turn`); continue; }
      if (Object.values({ ...brain.archivedThoughts, ...brain.thoughts }).some(t => norm(t).includes(norm(content)))) { suppress("Duplicate existing Brain thought."); continue; }
      const patch = { thoughts: { [`${adventure.activeState.turn}_${sourceTurnId}`]: `${adventure.activeState.turn} → ${content}` } };
      actions.push({ type: "ADD_MEMORY_PROPOSAL", proposal: { ...proposal, proposedType: "brainUpdate", targetId: brain.id,
        brainUpdateMode: "append", requiresReview: brain.protected, content: JSON.stringify(patch) } });
      executed.push(`Thought: ${target}`);
      continue;
    }
    if (kind === "card" || kind === "newCard" || kind === "lore") {
      if (!story.includes(evidence) && !playerInput.includes(evidence) && !references.some(reference => reference.content.includes(evidence))) { reject(`${target}: Story Card quote must come from this completed exchange`); continue; }
      if (typeof u.targetId === "string" && !adventure.storyCards.some(card => card.id === u.targetId)) { reject(`${target}: unknown target ID`); continue; }
      const identityHistory = recoverySources.length ? sourceReferences : adventure.messages.slice(-6).filter(message => message.role !== "system" && message.inputMode !== "comms");
      const identityContext = [...identityHistory.map(reference => reference.content), story, playerInput].join("\n");
      const knownIdentity = kind === "newCard" && u.cardType === "character"
        ? matchingStoryCardEntities(adventure.storyCards.filter(card => card.type === "character"), target, identityContext) : [];
      if (knownIdentity.length && !adventure.storyCards.some(card => card.title === target)) { executed.push(`Identity already covered or ambiguous: ${target}`); suppress("Identity already covered or ambiguous."); continue; }
      const exact = adventure.storyCards.filter(card => u.targetId ? card.id === u.targetId : card.title === target);
      const existing = exact.length === 1 ? exact[0] : undefined;
      if (existing && norm(existing.content).includes(norm(content))) { suppress("Duplicate content already present in target Story Card."); continue; }
      // Evidence can be dialogue; a biography update must be a factual summary.
      // Do not append a copied first/second-person scene quote as an identity change.
      if (existing?.type === "character" && (story.includes(content) || playerInput.includes(content))
        && /["“”]/.test(content) && /\b(?:I|you|we|my|your|our)\b/i.test(content)) {
        reject(`${target}: Character content copies scene dialogue instead of an identity fact`); continue;
      }
      if (kind === "card" && exact.length === 0) { reject(`${target}: unknown target ID`); continue; }
      const inferredHabit = existing?.type === "character" && /\b(always|never|usually|regularly|habitually|tends? to|habit|coping|stable trait|usual|treats|uses? .{0,20}as a|uses? .{0,20}to manage)\b/i.test(content) && !hasDurableCharacterEvidence(evidence);
      if (u.cardType !== undefined && !["lore", "character", "location", "faction", "object", "custom"].includes(String(u.cardType))) { reject(`${target}: invalid Story Card type`); continue; }
      if (u.operation !== undefined && !["create", "update", "append"].includes(String(u.operation).toLowerCase())) { reject(`${target}: invalid operation`); continue; }
      const requested = ["character", "location", "faction", "object", "custom"].includes(String(u.cardType)) ? u.cardType as StoryCardType : "lore";
      const type: StoryCardType = existing?.type ?? (kind === "newCard" ? requested : "lore");
      if (!existing && type !== "lore" && !adventure.systemTriggers?.enabled) { reject(`${target}: new card suggestions disabled`); continue; }
      const suggestion = makeStoryCardSuggestion(adventure, sourceTurnId, story, { title: target, content, evidence, reason: `One-pass memory: ${u.reason}`,
        type, targetId: typeof u.targetId === "string" ? u.targetId : existing?.id, candidateOnly: Boolean(inferredHabit || quote.length < 12),
        triggers: Array.isArray(u.triggers) ? u.triggers.filter((value): value is string => typeof value === "string").slice(0, 3) : [],
        participants: Array.isArray(u.participants) ? u.participants.filter((value): value is string => typeof value === "string").slice(0, 8) : undefined,
      });
      if (references.length && suggestion.storyCardReview) {
        suggestion.storyCardReview.evidenceQuotes = evidenceQuotes;
        suggestion.storyCardReview.additionalSources = references.map(({ id, content }) => ({ id, content }));
        if (suggestion.lore) suggestion.lore.sourceMessageIds = [...new Set([...suggestion.lore.sourceMessageIds, ...references.map(reference => reference.id)])];
      }
      if (typeof u.eventDate === "string" && suggestion.lore) {
        const source = adventure.messages[sourceIndex];
        if (source?.storyTime?.date !== u.eventDate) { reject(`${target}: event date is not grounded in source time`); continue; }
        suggestion.lore.occurredAt = { text: u.eventDate, date: u.eventDate, precision: "day" };
      }
      if (u.memoryMode !== undefined && u.memoryMode !== null) {
        if (!["historical", "living", "static"].includes(String(u.memoryMode))) { reject(`${target}: invalid memory mode`); continue; }
        if (type === "lore") suggestion.memoryMode = u.memoryMode as "historical" | "living" | "static";
      }
      if (u.eventStatus !== undefined && u.eventStatus !== null) {
        if (!["completed", "ongoing", "unresolved"].includes(String(u.eventStatus))) { reject(`${target}: invalid event status`); continue; }
        if (suggestion.lore) suggestion.lore.status = u.eventStatus as "completed" | "ongoing" | "unresolved";
      }
      actions.push({ type: "ADD_MEMORY_PROPOSAL", proposal: suggestion });
      executed.push(`Proposed ${kind}: ${target}`);
      continue;
    } else { reject(`${target}: only Story Cards and Brains are automatic memory destinations`); continue; }
    } finally {
      const proposals = actions.slice(beforeActions).filter(a => a.type === "ADD_MEMORY_PROPOSAL");
      actions.push({ type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
        id: createId("decision"), sourceId: sourceTurnId, createdAt: nowIso(), stage: "candidate", origin,
        outcome: errors.length > beforeErrors ? "validation_rejected" : actions.length > beforeActions ? "validation_accepted" : "candidate_suppressed",
        reason: errors.length > beforeErrors ? errors.slice(beforeErrors).join("; ") : actions.length > beforeActions ? undefined : suppressionReason,
        proposalId: proposals[0]?.type === "ADD_MEMORY_PROPOSAL" ? proposals[0].proposal.id : undefined,
        candidate: { kind: field("cardType", 40) || field("kind", 40), title: field("target", 150), content: field("content"), evidence: field("evidence", 16000), rationale: field("reason", 600), targetId: field("targetId", 150) || undefined },
      } });
    }
  }
  if (!errors.length && executed.every(action => action.startsWith("Brain cooldown retained:"))) executed.push("memory_evaluation_empty: valid evaluation; no new meaningful updates after deduplication");
  actions.push({ type: "LOG_EVALUATION_RESULT", entry: {
    id: createId("eval"), turn: adventure.activeState.turn, createdAt: nowIso(), conditionsEvaluated: [],
    conditionsFired: [], actionsExecuted: [sourceLabel, `Memory source: ${sourceTurnId}`, ...executed], generatedContent: [], errors,
  } });
  return actions;
}
