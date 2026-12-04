import { arcReferenceState, arcStateSections, eligibleArc, isArcComponent, normalizeArcIntensity } from "../memory/currentArc";
import { canonicalRelationshipIds, linkedRelationships, relationshipCardError, relationshipIdError, relationshipMatches, relationshipProposalError, relationshipTitle, relationshipWriteError } from "../memory/relationshipCards";
import { DRAFT_COMPONENT_TYPES, SINGLETON_DRAFT_TYPES, draftTargetFingerprint } from "../memory/memoryDraft";
import { establishedLoreTime, routeDatedLoreProposal, loreEventDateKey, sameLoreEventDate } from "../memory/datedLoreRouting";
import { bindPlacement } from "../memory/storyCardPlacement";
import { isActivePressureAction, isActivePressureProposal } from "./activePressureRetirement";
import { snapshotFingerprint } from "../utils/snapshotFingerprint";
import { normalizeMemoryAutoApproveSettings } from "./defaults";
import { shouldAutoApprove, storyCardApprovalCategory } from "../memory/approvalPolicy";
import { ENABLE_HISTORY_COMPRESSION } from "../config/memoryHistoryCompression";
import { storyCardAutoApprovalBlockers } from "../memory/storyCardAutoApproval";
import { isLoreProposal } from "../memory/validateLoreChronology";
import { MEMORY_DEBUG_LOGGING } from "../config/debugLogging";
import { compactCompletedEvaluationWithoutDebug, pruneDebugHistory, compactHistoricalEvaluation, compactHistoricalProposal, eligibleHistory } from "../memory/memoryHistory";
import { applyAIMemoryUpdate } from "../memory/applyAIMemoryUpdate";
import { normalizeAutonomousFrequency } from "../memory/autonomousSchedule";
import { autonomousEventFingerprint, autonomousProposalError, autonomousThoughtApprovalError, autonomousThoughtKey,
  autonomousThoughtPatch, resolveAutonomousThoughtBrain, validAutonomousThoughtDraft } from "../memory/autonomousLore";
import { singlePassReferenceState } from "../memory/singlePassMemory";
import { singlePassSourceError, validateSinglePassSource, toSinglePassProposal } from "../memory/singlePassMemoryValidation";
import { reconcileBrainBatchState } from "../memory/brainBatchRecovery";
import { memoryDecisionState, rebaseAutomaticAssessments } from "../memory/memoryAssessment";
import { factsCovered, hasFactOverlap, proposalCoverage, loreNovelty, loreTitleKey, loreSubjectKey, loreStatements, loreFactsCovered } from "../memory/factCoverage";
import { placementValidationError, placementFingerprint } from "../memory/storyCardPlacement";
import { backgroundProviderConfigIssue } from "../providers/backgroundProvider";
import { memoryRecoveryInterval, MEMORY_RECOVERY_MAX_FAILURES } from "../memory/memoryRecoveryBatch";
import { MEMORY_EVALUATION_GROUPS, memoryTargetMatches } from "../memory/memoryCycleState";
import { memoryEvidenceWindow } from "../memory/memoryEvidenceWindow";
import { scanStoryCardExchange, equivalentStoryCardSuggestions, mergeStoryCardSuggestions, suggestionSourceValid, storyCardScanFingerprint, storyCardMustBeReviewed, uniqueStoryCardTitle } from "../memory/storyCardSuggestions";
import { mergeLoreMetadata, migrateStoryCard, primaryStoryCardType, isHistoricalLore, proposalLore } from "../memory/storyCardArchitecture";
import { normalizeLinks } from "../memory/linkedCards";
import { readStoryTime, formatStoryTime, reconcileStoryClock, transitionKey, initialStoryClock } from "../memory/storyTime";
import { sameEventMemory } from "../memory/eventMemory";
import type {
  Adventure,
  AdventureAction,
  BrainEntry,
  BrainPatch,
  BrainStateField,
  ComponentEntry,
  MemoryUpdateHistoryEntry,
  MemoryUpdateOperation,
  MemoryUpdateSnapshot,
  MemoryUpdateSource,
  MemoryProposal,
  Message,
  ProviderConfig,
  RawImportEntry,
  StoryEditHistoryEntry,
  StoryEditPatch,
  StoryCard,
  TriggerRule,
} from "../types/adventure";
import { cardMatchesName, defaultNextTurnNote, makeBrain, makeComponent, makeStoryCard } from "./defaults";
import { createId, nowIso } from "../utils/id";
import { appendKeys, generatedStoryCardTriggers, resolveMemoryTarget, sanitizeStoryCardTriggers } from "../memory/resolveMemoryTarget";
import {
  appendSourceTurnIds,
} from "../memory/storyCardPolicy";
import { dedupeBrainThoughts, normalizeThoughtForDedupe } from "../memory/thoughtDedupe";
import { orderedBrains } from "./brainOrder";

function touch<T extends { updatedAt: string }>(entry: T): T {
  return { ...entry, updatedAt: nowIso() };
}

interface MemoryUpdateMeta {
  source: MemoryUpdateSource;
  operation: MemoryUpdateOperation;
  proposalId?: string;
  sourceTurnId?: string;
}

function componentMemorySnapshot(component: ComponentEntry): MemoryUpdateSnapshot {
  return {
    title: component.title,
    content: component.content,
    state: component.state,
    type: component.type,
  };
}

function storyCardMemorySnapshot(card: StoryCard): MemoryUpdateSnapshot {
  return {
    title: card.title,
    content: card.content,
    state: card.state,
    keys: [...card.keys],
    type: card.type,
    eventMemory: card.eventMemory,
    lore: card.lore,
    relationship: card.relationship,
    memoryMode: card.memoryMode,
    compactKind: card.compactKind,
    compactStatus: card.compactStatus,
    coreFacts: card.coreFacts ? [...card.coreFacts] : undefined,
    currentFacts: card.currentFacts ? [...card.currentFacts] : undefined,
    recentDevelopments: card.recentDevelopments ? [...card.recentDevelopments] : undefined,
    sourceTurnIds: card.sourceTurnIds ? [...card.sourceTurnIds] : undefined,
    archivedFacts: card.archivedFacts,
  };
}

function memoryHistoryEntry(
  previous: MemoryUpdateSnapshot | null,
  next: MemoryUpdateSnapshot,
  meta: MemoryUpdateMeta,
  timestamp: string,
): MemoryUpdateHistoryEntry {
  return {
    id: createId("memoryRevision"),
    source: meta.source,
    operation: meta.operation,
    proposalId: meta.proposalId,
    sourceTurnId: meta.sourceTurnId,
    previous,
    next,
    updatedAt: timestamp,
  };
}

function recordComponentMemoryUpdate(
  previous: ComponentEntry | undefined,
  next: ComponentEntry,
  meta: MemoryUpdateMeta,
): ComponentEntry {
  const timestamp = nowIso();
  const stamped = { ...next, updatedAt: timestamp, lastMemoryUpdatedAt: timestamp };
  if (!MEMORY_DEBUG_LOGGING) return { ...stamped, memoryUpdateHistory: previous?.memoryUpdateHistory ?? next.memoryUpdateHistory };
  return {
    ...stamped,
    memoryUpdateHistory: [
      ...(previous?.memoryUpdateHistory ?? next.memoryUpdateHistory ?? []),
      memoryHistoryEntry(
        previous ? componentMemorySnapshot(previous) : null,
        componentMemorySnapshot(stamped),
        meta,
        timestamp,
      ),
    ],
  };
}

function recordStoryCardMemoryUpdate(
  previous: StoryCard | undefined,
  next: StoryCard,
  meta: MemoryUpdateMeta,
): StoryCard {
  const timestamp = nowIso();
  const stamped = { ...next, updatedAt: timestamp, lastMemoryUpdatedAt: timestamp };
  if (!MEMORY_DEBUG_LOGGING && next.type !== "relationship") return { ...stamped, memoryUpdateHistory: previous?.memoryUpdateHistory ?? next.memoryUpdateHistory };
  return {
    ...stamped,
    memoryUpdateHistory: [
      ...(previous?.memoryUpdateHistory ?? next.memoryUpdateHistory ?? []),
      memoryHistoryEntry(
        previous ? storyCardMemorySnapshot(previous) : null,
        storyCardMemorySnapshot(stamped),
        meta,
        timestamp,
      ),
    ],
  };
}

function touchAdventure(state: Adventure, patch: Partial<Adventure>): Adventure {
  const next = { ...state, ...patch, updatedAt: nowIso() };
  if (patch.components?.some(component => component.type === "authorNote" && component.active)) {
    next.components = patch.components.map(component => component.type === "authorNote" && component.active
      ? { ...component, active: false }
      : component);
  }
  if (patch.messages && !("storyClock" in patch)) next.storyClock = reconcileStoryClock(state.storyClock, patch.messages);
  return next;
}

/** After a card is written: keep its links to existing cards only, and at most one player card. */
function settleCardLinks(cards: StoryCard[], changedId: string): StoryCard[] {
  const changed = cards.find(card => card.id === changedId);
  if (!changed) return cards;
  return cards.map(card => {
    if (card.id === changedId) {
      const links = normalizeLinks(cards, card.id, card.linkedCardIds);
      if (JSON.stringify(links) === JSON.stringify(card.linkedCardIds)) return card;
      const { linkedCardIds: _old, ...rest } = card;
      return links ? { ...rest, linkedCardIds: links } : rest;
    }
    if (changed.isPlayer && card.isPlayer) { const { isPlayer: _old, ...rest } = card; return touch(rest); }
    return card;
  });
}

function removeCardLinks(cards: StoryCard[], deletedId: string): StoryCard[] {
  return cards.map(card => {
    if (!card.linkedCardIds?.includes(deletedId)) return card;
    const { linkedCardIds, ...rest } = card;
    const links = linkedCardIds.filter(id => id !== deletedId);
    return touch(links.length ? { ...rest, linkedCardIds: links } : rest);
  });
}

function upsertById<T extends { id: string }>(items: T[], item: T): T[] {
  const index = items.findIndex((existing) => existing.id === item.id);
  if (index === -1) return [...items, item];
  return items.map((existing) => (existing.id === item.id ? item : existing));
}

function updateById<T extends { id: string; updatedAt?: string }>(
  items: T[],
  id: string,
  updater: (item: T) => T,
): T[] {
  return items.map((item) => (item.id === id ? updater(item) : item));
}

function deleteById<T extends { id: string }>(items: T[], id: string): T[] {
  return items.filter((item) => item.id !== id);
}

function moveByPriority<T extends { id: string; priority: number; updatedAt: string }>(
  items: T[],
  id: string,
  direction: "up" | "down",
): T[] {
  const sorted = [...items].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  const index = sorted.findIndex((item) => item.id === id);
  const swapIndex = direction === "up" ? index - 1 : index + 1;
  if (index === -1 || swapIndex < 0 || swapIndex >= sorted.length) return items;
  const current = sorted[index];
  const other = sorted[swapIndex];
  return items.map((item) => {
    if (item.id === current.id) return touch({ ...item, priority: other.priority });
    if (item.id === other.id) return touch({ ...item, priority: current.priority });
    return item;
  });
}

function mergePatch<T extends { updatedAt: string }>(item: T, patch: Partial<T>): T {
  const sanitizedPatch = { ...patch };
  delete sanitizedPatch.updatedAt;
  return touch({ ...item, ...sanitizedPatch });
}

function updateBrainField(brain: BrainEntry, field: BrainStateField | undefined, text: string, mode: "append" | "replace"): BrainEntry {
  const targetField = field ?? "currentState";
  if (targetField === "thoughts") return brain; // thoughts is a Record — use APPLY_BRAIN_UPDATE instead
  const current = brain[targetField] as string;
  const nextValue = mode === "append" ? [current, text].filter(Boolean).join("\n") : text;
  return touch({ ...brain, [targetField]: nextValue });
}

function mergeThoughts(
  existing: Record<string, string>,
  archived: Record<string, string>,
  patch: Record<string, string | null>,
  dedupeAgainstArchived = true,
): { thoughts: Record<string, string>; archivedThoughts: Record<string, string> } {
  const nextThoughts = { ...existing };
  const nextArchived = { ...archived };
  const seen = new Set(
    [
      ...Object.values(existing),
      ...(dedupeAgainstArchived ? Object.values(archived) : []),
    ]
      .map((value) => normalizeThoughtForDedupe(value))
      .filter(Boolean),
  );
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      if (nextThoughts[key]) {
        const normalized = normalizeThoughtForDedupe(nextThoughts[key]);
        if (normalized) seen.delete(normalized);
        nextArchived[key] = nextThoughts[key];
      }
      delete nextThoughts[key];
    } else {
      const normalized = normalizeThoughtForDedupe(value);
      const currentForKey = nextThoughts[key] ?? nextArchived[key];
      const currentNormalized = currentForKey ? normalizeThoughtForDedupe(currentForKey) : "";
      if (normalized && seen.has(normalized) && normalized !== currentNormalized) continue;
      if (currentNormalized) seen.delete(currentNormalized);
      nextThoughts[key] = value;
      delete nextArchived[key];
      if (normalized) seen.add(normalized);
    }
  }
  return dedupeBrainThoughts(nextThoughts, nextArchived);
}

/** Default character budget for a brain's live thought log before old entries get archived. */
const DEFAULT_THOUGHT_BUDGET = 1600;

/** Card bodies preserve history; budgets apply during context assembly. */

function appendCardContent(existingContent: string, newContent: string): string {
  if (factsCovered(newContent, [existingContent])) return existingContent;
  const factKey = (line: string) => normalizedReplacementContent(line.replace(/^\[[^\]]+\]\s*/, ""));
  const seen = new Set(existingContent.split("\n").map(factKey));
  const incoming = newContent.split("\n").map(line => line.trim()).filter(line => {
    const key = factKey(line);
    if (!key || seen.has(key)) return false;
    seen.add(key); return true;
  });
  return incoming.length ? [existingContent, incoming.join("\n")].filter(Boolean).join("\n") : existingContent;
}

function guardStoryCard(card: StoryCard): StoryCard {
  return migrateStoryCard(card);
}

function pruneThoughtsToBudget(
  thoughts: Record<string, string>,
  archived: Record<string, string>,
  budget: number,
): { thoughts: Record<string, string>; archivedThoughts: Record<string, string> } {
  const kept = Object.entries(thoughts);
  const totalChars = (entries: [string, string][]) => entries.reduce((sum, [, value]) => sum + value.length, 0);
  if (totalChars(kept) <= budget) return { thoughts, archivedThoughts: archived };
  const nextArchived = { ...archived };
  while (kept.length > 1 && totalChars(kept) > budget) {
    const [oldKey, oldValue] = kept.shift()!;
    nextArchived[oldKey] = oldValue;
  }
  return { thoughts: Object.fromEntries(kept), archivedThoughts: nextArchived };
}

function applyBrainUpdate(
  brain: BrainEntry,
  patch: BrainPatch,
  mode: "replace" | "append" = "replace",
  turn?: number,
  preview?: string,
): BrainEntry {
  const timestamp = nowIso();
  const { thoughts: thoughtsPatch, ...stringPatch } = patch;

  const { thoughts: nextThoughts, archivedThoughts: nextArchivedThoughts } = thoughtsPatch
    ? mode === "replace"
      ? mergeThoughts({}, { ...brain.archivedThoughts, ...brain.thoughts }, thoughtsPatch, false)
      : mergeThoughts(brain.thoughts, brain.archivedThoughts, thoughtsPatch)
    : { thoughts: brain.thoughts, archivedThoughts: brain.archivedThoughts };

  if (mode === "append") {
    const perField: Partial<Record<Exclude<BrainStateField, "thoughts">, string>> = {};
    for (const [key, value] of Object.entries(stringPatch) as [Exclude<BrainStateField, "thoughts">, string][]) {
      if (typeof value === "string") {
        const existing = brain[key] as string;
        perField[key] = existing ? `${existing}\n${value}` : value;
      }
    }
    const { thoughts: boundedThoughts, archivedThoughts: boundedArchived } = pruneThoughtsToBudget(
      nextThoughts,
      nextArchivedThoughts,
      brain.condenseThreshold ?? DEFAULT_THOUGHT_BUDGET,
    );
    return touch({
      ...brain,
      ...perField,
      thoughts: boundedThoughts,
      archivedThoughts: boundedArchived,
      lastUpdatedTurn: turn ?? brain.lastUpdatedTurn,
      lastUpdatedAt: timestamp,
      lastGeneratedUpdatePreview: preview ?? JSON.stringify(patch).slice(0, 500),
    });
  }

  return touch({
    ...brain,
    ...stringPatch,
    thoughts: nextThoughts,
    archivedThoughts: nextArchivedThoughts,
    lastUpdatedTurn: turn ?? brain.lastUpdatedTurn,
    lastUpdatedAt: timestamp,
    lastGeneratedUpdatePreview: preview ?? JSON.stringify(patch).slice(0, 500),
  });
}

function stripProviderKey(config: ProviderConfig): ProviderConfig {
  const { apiKey: _apiKey, sessionId: _sessionId, ...safeConfig } = config;
  return safeConfig;
}

function addMessage(state: Adventure, action: Extract<AdventureAction, { type: "ADD_MESSAGE" }>): Message {
  return {
    id: action.id ?? createId("msg"),
    role: action.role,
    content: action.content,
    inputMode: action.inputMode,
    usage: action.usage,
    generation: action.generation,
    createdAt: action.createdAt ?? nowIso(),
  };
}

const STORY_HISTORY_LIMIT = 100;

function applyStoryPatch(state: Adventure, patch: StoryEditPatch): Partial<Adventure> {
  if (patch.type === "insertMessage") {
    const index = patch.index ?? state.messages.length;
    const evaluation = patch.message.memoryEvaluation;
    // Keep undo/redo entries exact. Resolve a removed archive reference only
    // when its message is restored after explicit cleanup.
    const restored = state.activeState.debugHistoryGeneration && evaluation?.archivedMemoryHistoryId
      && !state.activeState.compressedMemoryHistory?.blocks[evaluation.archivedMemoryHistoryId]
      ? { ...patch.message, memoryEvaluation: evaluation.status === "complete"
        ? compactCompletedEvaluationWithoutDebug(evaluation) : { ...evaluation, archivedMemoryHistoryId: undefined } } : patch.message;
    return {
      messages: [
        ...state.messages.slice(0, index),
        restored,
        ...state.messages.slice(index),
      ],
    };
  }
  if (patch.type === "deleteMessage") {
    return { messages: deleteById(state.messages, patch.messageId) };
  }
  if (patch.type === "updateMessage") {
    return {
      messages: state.messages.map((message) =>
        message.id === patch.messageId ? { ...message, content: patch.content } : message,
      ),
    };
  }
  return { openingScene: patch.content };
}

function storyHistoryEntry(label: string, undo: StoryEditPatch, redo: StoryEditPatch): StoryEditHistoryEntry {
  return {
    id: createId("storyEdit"),
    label,
    createdAt: nowIso(),
    undo,
    redo,
  };
}

function withStoryHistory(state: Adventure, patch: Partial<Adventure>, entry: StoryEditHistoryEntry): Adventure {
  return touchAdventure(state, {
    ...patch,
    activeState: {
      ...state.activeState,
      storyUndoStack: [entry, ...state.activeState.storyUndoStack].slice(0, STORY_HISTORY_LIMIT),
      storyRedoStack: [],
    },
  });
}

/** Removing a batch owner must not lose survivors held only in its checkpoint. */
function reconcileStoryMutation(previous: Adventure, next: Adventure): Adventure {
  const remaining = new Set(next.messages.map(m => m.id));
  const interrupted = previous.messages.filter(m => !remaining.has(m.id) && !m.memoryEvaluation?.completedGroups.includes("brains"))
    .flatMap(m => { const batch = m.memoryEvaluation?.groupWork?.brains?.brainBatch;
      return batch ? [...batch.enqueue, ...batch.batches.flat()] : []; });
  return reconcileBrainBatchState(interrupted.length ? { ...next, activeState: { ...next.activeState,
    pendingBrainDeltas: [...(next.activeState.pendingBrainDeltas ?? []), ...interrupted] } } : next);
}

/** Undo/redo content changes need the same source invalidation as direct edits. */
function reconcileStoryHistory(previous: Adventure, next: Adventure): Adventure {
  const recovered = reconcileStoryMutation(previous, next);
  const prior = new Map(previous.messages.map(m => [m.id, m]));
  const messages = recovered.messages.map(message => {
    if (!message.memoryEvaluation || message.role !== "assistant") return message;
    const old = prior.get(message.id);
    if (!old) return message;
    const before = memoryEvidenceWindow(previous, message.id).map(m => [m.id, m.content]);
    const after = memoryEvidenceWindow(recovered, message.id).map(m => [m.id, m.content]);
    if (JSON.stringify(before) === JSON.stringify(after)) return message;
    return { ...message, memoryEvaluation: { ...(message.memoryEvaluation.pipeline === "singlePass" ? { ...message.memoryEvaluation, lastError: "Source evidence changed. Explicit Retry required.", singlePass: message.memoryEvaluation.singlePass ? { ...message.memoryEvaluation.singlePass, status: "failed" as const, failureReason: "Source evidence changed." } : undefined } : {}), turn: message.memoryEvaluation.turn,
      revision: createId("memoryRevision"), status: message.memoryEvaluation.pipeline === "singlePass" ? "failed" as const : "pending" as const, attempts: message.memoryEvaluation.pipeline === "singlePass" ? Math.max(1, message.memoryEvaluation.attempts) : 0, completedGroups: [] } };
  });
  return { ...recovered, messages };
}

function undoStoryEdit(state: Adventure): Adventure {
  const [entry, ...remaining] = state.activeState.storyUndoStack;
  if (!entry) return state;
  return reconcileStoryHistory(state, touchAdventure(state, {
    ...applyStoryPatch(state, entry.undo),
    activeState: {
      ...state.activeState,
      storyUndoStack: remaining,
      storyRedoStack: [entry, ...state.activeState.storyRedoStack].slice(0, STORY_HISTORY_LIMIT),
    },
  }));
}

function redoStoryEdit(state: Adventure): Adventure {
  const [entry, ...remaining] = state.activeState.storyRedoStack;
  if (!entry) return state;
  return reconcileStoryHistory(state, touchAdventure(state, {
    ...applyStoryPatch(state, entry.redo),
    activeState: {
      ...state.activeState,
      storyUndoStack: [entry, ...state.activeState.storyUndoStack].slice(0, STORY_HISTORY_LIMIT),
      storyRedoStack: remaining,
    },
  }));
}

function updateMemoryProposal(proposal: MemoryProposal, patch: Partial<MemoryProposal>): MemoryProposal {
  const sanitizedPatch = { ...patch };
  delete sanitizedPatch.updatedAt;
  delete sanitizedPatch.approvalFeedback;
  const next = { ...proposal, ...sanitizedPatch, id: proposal.id, createdAt: proposal.createdAt, updatedAt: nowIso() };
  if (proposal.proposedType === "currentArcStateUpdate") {
    next.proposedType = proposal.proposedType;
    next.targetId = proposal.targetId;
    next.arcReference = proposal.arcReference;
    next.evaluationSource = proposal.evaluationSource;
  }
  if (["sourceTurnId", "sourceText", "storyCardReview", "evaluationSource", "title", "content", "targetId", "cardOperation", "appendContent", "lore", "relationship", "storyCardType"].some(key =>
    JSON.stringify(proposal[key as keyof MemoryProposal]) !== JSON.stringify(next[key as keyof MemoryProposal]))) next.approvalFeedback = undefined;
  if (next.storyCardType !== "relationship" || next.proposedType !== "storyCard") delete next.relationship;
  else {
    next.suggestedTriggers = [];
    const ids = next.relationship?.characterIds;
    if (ids && !relationshipIdError(ids)) next.relationship = { characterIds: canonicalRelationshipIds(ids) };
  }
  if (next.placementValidation && next.placementValidation.fingerprint !== placementFingerprint(next)) next.placementValidation = undefined;
  return next;
}

function proposalWithEdits(proposal: MemoryProposal, editedProposal?: Partial<MemoryProposal>): MemoryProposal {
  return editedProposal ? updateMemoryProposal(proposal, editedProposal) : proposal;
}

function stripThink(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

function stripLeadingCardTitle(title: string, content: string): string {
  if (!title || !content) return content;
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return content.replace(new RegExp(`^(?:#{1,3}[ \t]+|\\*{1,2})?${escaped}\\*{0,2}[ \t]*(?::[ \t]*|\\r?\\n|$)`, "i"), "").trimStart();
}

/**
 * Normalize a proposal/card title for duplicate detection: lowercase, drop a leading article,
 * strip punctuation, collapse whitespace. So "The Escape from Gutterglass" and "Escape from
 * Gutterglass!" collapse to the same key and the second suggestion is recognized as a duplicate.
 */
function normalizeProposalTitle(title: string): string {
  return (title ?? "")
    .toLowerCase()
    .replace(/^\s*(the|a|an)\s+/, "")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

const DUPLICATE_CONTENT_STOPWORDS = new Set([
  "about",
  "after",
  "again",
  "against",
  "also",
  "and",
  "are",
  "been",
  "being",
  "but",
  "can",
  "for",
  "from",
  "has",
  "have",
  "her",
  "his",
  "into",
  "its",
  "now",
  "only",
  "that",
  "the",
  "their",
  "them",
  "they",
  "this",
  "through",
  "with",
  "you",
]);

function normalizedContentTokens(content: string): Set<string> {
  const words = stripThink(content)
    .toLowerCase()
    .replace(/[•*#"'’]/g, " ")
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .map((word) => word.replace(/^-+|-+$/g, "").trim())
    .filter((word) => word.length > 2 && !DUPLICATE_CONTENT_STOPWORDS.has(word));
  return new Set(words);
}

function contentLooksDuplicate(a: string, b: string): boolean {
  const aTokens = normalizedContentTokens(a);
  const bTokens = normalizedContentTokens(b);
  const smaller = Math.min(aTokens.size, bTokens.size);
  if (smaller < 10) return false;
  let overlap = 0;
  for (const token of aTokens) {
    if (bTokens.has(token)) overlap += 1;
  }
  return overlap / smaller >= 0.72;
}

function normalizedReplacementContent(content: string): string {
  return stripThink(content)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function autonomousEditChangesOrigin(proposal: MemoryProposal, patch?: Partial<MemoryProposal>): boolean {
  if (!patch) return false;
  if (proposal.autonomousThoughtOrigin) return Object.keys(patch).some(key => key !== "content");
  if (["autonomousThoughtOrigin", "autonomousThoughtDrafts", "autonomousThoughtEventFingerprint"].some(key => Object.hasOwn(patch, key))) return true;
  if (!proposal.lore?.autonomous) return patch.lore?.autonomous !== undefined;
  return ["proposedType", "storyCardType", "cardOperation", "targetId", "appendContent", "sourceTurnId", "sourceText",
    "evaluationSource", "userInitiated", "manualDraft", "eventMemory"].some(key =>
    Object.hasOwn(patch, key) && JSON.stringify(patch[key as keyof MemoryProposal]) !== JSON.stringify(proposal[key as keyof MemoryProposal]))
    || Object.hasOwn(patch, "lore") && JSON.stringify(patch.lore) !== JSON.stringify(proposal.lore);
}

function sanitizeProposal(proposal: MemoryProposal): MemoryProposal | null {
  if (autonomousProposalError(proposal) || (proposal.storyCardPatch && Object.hasOwn(proposal.storyCardPatch, "autonomousDevelopment"))) return null;
  if (isActivePressureProposal(proposal)) return null;
  if (!["componentDraft", "currentArcStateUpdate", "storyCard", "brainUpdate", "plotEssentialsUpdate", "plotPressureUpdate", "plotMomentumUpdate", "ignore"].includes(proposal.proposedType)) return null;
  if (proposal.proposedType === "componentDraft" && (!proposal.userInitiated || !proposal.manualDraft?.componentType
    || !(proposal.manualDraft.componentType in DRAFT_COMPONENT_TYPES))) return null;
  const rawContent = stripThink(proposal.content ?? "").trim();
  const title = stripThink(proposal.title ?? "").trim();
  const content = proposal.proposedType === "storyCard" ? stripLeadingCardTitle(title, rawContent) : rawContent;
  const autoUpdateCooldownTurns = Number.isFinite(proposal.autoUpdateCooldownTurns)
    ? Math.max(0, Math.round(proposal.autoUpdateCooldownTurns ?? 0))
    : undefined;



  // brainUpdate: if the content looks like JSON, validate it has at least one recognised field
  if (proposal.proposedType === "brainUpdate" && content.startsWith("{")) {
    try {
      const parsed = JSON.parse(content) as Record<string, unknown>;
      const stringFields = new Set(["currentState", "relationshipPressure", "emotionalInterpretation", "recentDevelopments", "notes"]);
      const hasString = Object.entries(parsed).some(([k, v]) => stringFields.has(k) && typeof v === "string" && (v as string).trim());
      const hasThoughts = parsed.thoughts && typeof parsed.thoughts === "object" && !Array.isArray(parsed.thoughts) && Object.keys(parsed.thoughts as object).length > 0;
      if (!hasString && !hasThoughts) return null;
      if (hasThoughts && Object.values(parsed.thoughts as object).some(value => value !== null && typeof value !== "string")) return null;
    } catch {
      // Not JSON — allow as plain-text append (falls into recentDevelopments on apply)
    }
  }

  // Fall back title to first 60 chars of content when both are present
  const safeTitle = title || (content ? content.slice(0, 60) : "");

  return {
    ...proposal,
    content,
    title: safeTitle,
    suggestedTriggers: proposal.storyCardType === "relationship" ? [] : proposal.suggestedTriggers ?? [],
    ...(proposal.storyCardType === "relationship" ? {
      memoryMode: "static" as const, lore: undefined, eventMemory: undefined,
      relationship: proposal.relationship && !relationshipIdError(proposal.relationship.characterIds)
        ? { characterIds: canonicalRelationshipIds(proposal.relationship.characterIds) } : proposal.relationship,
    } : {}),
    ...(proposal.proposedType === "storyCard" ? { cardOperation: proposal.targetId ? "append" as const : "create" as const, appendContent: proposal.targetId ? true : undefined } : {}),
    autoUpdateCooldownTurns,
  };
}

// Only CREATE suggestions reserve a title; dismissed history and APPENDs do not.
function loreCreateTitleConflict(state: Adventure, proposal: MemoryProposal): boolean {
  if (proposal.proposedType !== "storyCard" || proposal.storyCardType !== "lore"
    || proposal.targetId || proposal.cardOperation === "append" || proposal.appendContent) return false;
  const title = loreSubjectKey(proposal);
  return state.storyCards.some(card => loreSubjectKey(card) === title
    && (!loreEventDateKey(proposal) || card.type !== "lore" || sameLoreEventDate(card, proposal)))
    || state.activeState.memoryProposals.some(other => other.id !== proposal.id
      && !(other.lore?.autonomous && other.status === "pending")
      && (other.status === "pending" || other.status === "approved")
      && other.proposedType === "storyCard" && !other.targetId
      && other.cardOperation !== "append" && !other.appendContent
      && loreSubjectKey(other) === title
      && (!loreEventDateKey(proposal) || sameLoreEventDate(other, proposal)));
}

function routedProposal(state: Adventure, proposal: MemoryProposal): MemoryProposal {
  if (proposal.lore?.autonomous !== undefined || proposal.storyCardType === "relationship" || (proposal.userInitiated && proposal.manualDraft)) return proposal;
  const originalCardType = proposal.storyCardType;
  if (proposal.proposedType === "storyCard") {
    const target = state.storyCards.find(c => c.type !== "relationship" && (proposal.targetId ? c.id === proposal.targetId : c.title.toLocaleLowerCase() === proposal.title.toLocaleLowerCase() || (c.type === "location" && !proposal.storyCardType && cardMatchesName(c, proposal.title))));
    if (target) proposal = { ...proposal, storyCardType: target.type };
    if (proposal.placementValidation) return proposal;
    const legacyEvent = proposal.storyCardType === "event";
    proposal = { ...proposal, storyCardType: proposal.storyCardType ? primaryStoryCardType(proposal.storyCardType) : undefined };
    if (legacyEvent || proposal.eventMemory) return { ...proposal, lore: proposalLore(state, proposal), requiresReview: true, appendContent: proposal.targetId ? true : undefined, cardOperation: proposal.targetId ? "append" : "create" };
    if (proposal.storyCardType === "lore" || target?.type === "lore") proposal = { ...proposal, lore: { ...proposalLore(state, proposal), status: proposal.lore?.status ?? target?.lore?.status ?? (proposal.memoryMode === "historical" ? "completed" : "unresolved") } };
  }
  // This pipeline already verified and ranked destinations. Do not run a second fuzzy resolver
  // that can override an explicit CREATE choice or an ambiguous set of review options.
  if (proposal.storyCardReview || proposal.placementValidation || proposal.evaluationSource) return proposal;
  const routed = resolveMemoryTarget(state, {
    proposedType: proposal.proposedType,
    storyCardType: proposal.storyCardType ? primaryStoryCardType(proposal.storyCardType) : undefined,
    title: proposal.title,
    content: proposal.content,
    sourceText: proposal.sourceText,
    suggestedTriggers: proposal.suggestedTriggers,
    targetId: proposal.targetId,
    appendContent: proposal.appendContent,
    memoryMode: proposal.memoryMode,
    rationale: proposal.rationale,
  });
  return {
    ...proposal,
    title: routed.title,
    content: routed.content,
    storyCardType: proposal.proposedType === "storyCard" && !routed.targetId && storyCardApprovalCategory(originalCardType) === undefined
      ? originalCardType : state.storyCards.find(card => card.id === routed.targetId)?.type ?? routed.storyCardType ?? proposal.storyCardType,
    suggestedTriggers: routed.suggestedTriggers,
    targetId: routed.targetId,
    appendContent: routed.appendContent,
    cardOperation: routed.targetId ? "append" : "create",
    memoryMode: routed.memoryMode,
    rationale: routed.rationale ?? proposal.rationale,
  };
}

const BRAIN_ARCHIVE_FIELDS: Array<[Exclude<BrainStateField, "thoughts">, string]> = [
  ["currentState", "Current state"],
  ["relationshipPressure", "Relationship pressure"],
  ["emotionalInterpretation", "Emotional interpretation"],
  ["recentDevelopments", "Recent developments"],
  ["notes", "Notes"],
];

function outgoingBrainFieldProposalsForReplacement(
  state: Adventure,
  brain: BrainEntry,
  patch: BrainPatch,
  mode: "replace" | "append" | undefined,
  sourceTurnId = String(state.activeState.turn),
): MemoryProposal[] {
  if (mode === "append") return [];
  const now = nowIso();
  const results: MemoryProposal[] = [];
  for (const [field, label] of BRAIN_ARCHIVE_FIELDS) {
    const nextValue = patch[field];
    if (typeof nextValue !== "string") continue;
    const previous = (brain[field] as string | undefined)?.trim();
    if (!previous) continue;
    const previousNormalized = normalizedReplacementContent(previous);
    const nextNormalized = normalizedReplacementContent(nextValue);
    if (!previousNormalized || previousNormalized === nextNormalized || nextNormalized.includes(previousNormalized)) continue;
    if (state.storyCards.some((card) => contentLooksDuplicate(card.content, previous) || normalizedReplacementContent(card.content).includes(previousNormalized))) continue;
    const content = `• ${label}: ${previous}`;
    const routed = resolveMemoryTarget(state, {
      proposedType: "storyCard",
      title: `${brain.characterName}: Brain History`,
      content,
      sourceText: previous,
      suggestedTriggers: [brain.characterName, ...brain.triggers],
      memoryMode: "historical",
      rationale: `${label} left ${brain.characterName}'s Brain during a replacement. Approve if it remains useful as durable historical context; reject if it was obsolete or purely private clutter.`,
    });
    results.push({
      id: createId("proposal"),
      sourceTurnId,
      sourceText: previous,
      proposedType: "storyCard",
      title: routed.title,
      content: routed.content,
      suggestedTriggers: routed.suggestedTriggers,
      confidence: 0.68,
      rationale: routed.rationale ?? `${label} left ${brain.characterName}'s Brain during a replacement. Approve if it remains useful as durable historical context; reject if it was obsolete or purely private clutter.`,
      status: "pending",
      targetId: routed.targetId,
      appendContent: routed.appendContent,
    cardOperation: routed.targetId ? "append" : "create",
      memoryMode: routed.memoryMode ?? "historical",
      createdAt: now,
      updatedAt: now,
    });
    if (results.length >= 3) break;
  }
  return results;
}

function relationshipSourceIds(state: Adventure, proposal: MemoryProposal): string[] {
  const ids = new Set([proposal.sourceTurnId, ...(proposal.placementValidation?.sources.map(source => source.id) ?? [])]);
  return state.messages.filter(message => ids.has(message.id)).map(message => message.id);
}

function reconcileRelationshipCreate(state: Adventure, proposal: MemoryProposal): MemoryProposal {
  if (proposal.storyCardType !== "relationship" || proposal.targetId) return proposal;
  const match = relationshipMatches(state.storyCards, proposal.relationship?.characterIds ?? [])[0];
  if (!match) return proposal;
  return {
    ...proposal, targetId: match.id, title: match.title, appendContent: true, cardOperation: "append",
    requiresReview: true, placementValidation: undefined,
    evaluationSource: proposal.evaluationSource && { ...proposal.evaluationSource, target: undefined },
    manualDraft: proposal.manualDraft && { ...proposal.manualDraft, targetSnapshot: draftTargetFingerprint(match) },
    rationale: "This participant set now has a Relationship Card. Review the new append destination. " + proposal.rationale,
  };
}

function applyApprovedMemoryProposal(state: Adventure, proposal: MemoryProposal, manualApproval = false): Partial<Adventure> {
  const proposalMemoryMeta = (operation: MemoryUpdateOperation): MemoryUpdateMeta => ({
    source: "memoryProposal",
    operation,
    proposalId: proposal.id,
    sourceTurnId: proposal.sourceTurnId,
  });

  if (proposal.proposedType === "storyCard" && proposal.storyCardType === "relationship") {
    if (relationshipProposalError(state, proposal) || !proposal.content.trim()) return {};
    const ids = proposal.relationship!.characterIds;
    const existing = relationshipMatches(state.storyCards, ids)[0];
    if ((!proposal.targetId && existing) || (proposal.targetId && !existing)) return {};
    const novel = proposal.content.split(/\n+/).filter(fact => fact.trim() && !factsCovered(fact, [existing?.content ?? ""])).join("\n");
    if (!novel) return {};
    const time = establishedLoreTime(state, proposal);
    const delta = existing && time?.text ? "[" + formatStoryTime(time) + "] " + novel : novel;
    const card = existing
      ? { ...existing, content: existing.content ? existing.content + (existing.content.endsWith("\n") ? "" : "\n") + delta : delta,
          sourceTurnIds: [...new Set([...(existing.sourceTurnIds ?? []), ...relationshipSourceIds(state, proposal)])] }
      : makeStoryCard({ type: "relationship", relationship: proposal.relationship,
          title: relationshipTitle(state.storyCards, ids), content: delta, sourceTurnIds: relationshipSourceIds(state, proposal) });
    if (relationshipCardError(state.storyCards, card)) return {};
    return { storyCards: upsertById(state.storyCards, recordStoryCardMemoryUpdate(existing, card, proposalMemoryMeta(existing ? "append" : "create"))) };
  }

  if (proposal.proposedType === "componentDraft") {
    const type = proposal.manualDraft?.componentType;
    if (!manualApproval || !proposal.userInitiated || !type || !(type in DRAFT_COMPONENT_TYPES) || !proposal.content.trim()) return {};
    const target = state.components.find(c => c.id === proposal.targetId && c.type === type);
    if (proposal.targetId && !target) return {};
    const inclusionPolicy = proposal.manualDraft?.inclusionPolicy ?? target?.inclusionPolicy ?? "always";
    const component = target
      ? recordComponentMemoryUpdate(target, { ...target, content: proposal.content, inclusionPolicy, alwaysOn: inclusionPolicy === "always" }, proposalMemoryMeta("replace"))
      : recordComponentMemoryUpdate(undefined, makeComponent({ title: proposal.title, type, content: proposal.content,
          active: true, inclusionPolicy, alwaysOn: inclusionPolicy === "always", autoUpdate: false }), proposalMemoryMeta("create"));
    return { components: upsertById(state.components, component) };
  }

  if (proposal.proposedType === "storyCard") {
    if (!proposal.content.trim()) return {};
    if (manualApproval && !proposal.storyCardType) proposal = { ...proposal, storyCardType: "custom" };
    const cardTitle = proposal.title || "Memory Proposal";
    const safeContent = stripLeadingCardTitle(cardTitle, proposal.content);
    if (!safeContent.trim()) return {};
    const existing = state.storyCards.find(
      (card) => !proposal.lore?.autonomous && card.type !== "relationship" && (proposal.targetId ? card.id === proposal.targetId : !manualApproval && !proposal.storyCardReview && normalizeProposalTitle(card.title) === normalizeProposalTitle(proposal.title)),
    );
    // A manual approval updates the chosen card without undoing a later type change.
    if (existing) proposal = { ...proposal, storyCardType: existing.type };
    proposal = { ...proposal, suggestedTriggers: generatedStoryCardTriggers(state, cardTitle, safeContent, proposal.suggestedTriggers,
      existing?.id, proposal.memoryMode ?? existing?.memoryMode, proposal.storyCardType ? primaryStoryCardType(proposal.storyCardType) : existing?.type) };
    if (!manualApproval && existing && (existing.lore?.autonomous
      || proposal.storyCardType && existing.type !== primaryStoryCardType(proposal.storyCardType))) return {};
    const changeTime = proposal.lore?.autonomous ? proposal.lore.occurredAt
      : proposal.storyCardType === "lore" && !manualApproval ? establishedLoreTime(state, proposal)
      : state.storyClock?.origin === "established" ? state.storyClock.current : undefined;
    if (proposal.storyCardType === "lore" || existing?.type === "lore") {
      proposal = { ...proposal, lore: { ...proposalLore(state, proposal),
        occurredAt: existing ? existing.lore?.occurredAt : changeTime, lastChangedAt: changeTime } };
    }
    const hasDatePrefix = /^\s*\[?\d{4}-\d{2}-\d{2}\]?/.test(safeContent)
      || /^\s*\[?(?:\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2})\b/i.test(safeContent);
    const labelDate = isLoreProposal(state, proposal) ? changeTime?.date && !hasDatePrefix : changeTime?.text;
    const datedContent = !proposal.lore?.autonomous && labelDate && changeTime && !safeContent.includes(changeTime.text)
      ? `[${formatStoryTime(changeTime)}] ${safeContent}` : safeContent;
    let storyCard: StoryCard;
    if (existing) {
      const statements = loreStatements(safeContent);
      const novel = manualApproval ? statements.filter(statement =>
        !(existing.type === "lore" ? loreFactsCovered(statement, [existing.content]) : factsCovered(statement, [existing.content]))) : statements;
      const incoming = novel.length === statements.length ? safeContent : novel.join("\n");
      const delta = incoming === safeContent ? datedContent : incoming && labelDate && changeTime ? `[${formatStoryTime(changeTime)}] ${incoming}` : incoming;
      const content = existing.type === "lore" ? [existing.content, delta].filter(Boolean).join("\n") : appendCardContent(existing.content, delta);
      if (content === existing.content && !proposal.storyCardPatch) return {};
      storyCard = recordStoryCardMemoryUpdate(existing, guardStoryCard({
        ...existing,
        // Lore novelty has already been checked against the latest destination.
        // Preserve distinct dates here; the legacy append helper strips bracket prefixes.
        content,
        keys: appendKeys(existing.keys, sanitizeStoryCardTriggers(state, existing.title,
          proposal.suggestedTriggers, existing.id, existing.memoryMode, safeContent)),
        sourceTurnIds: appendSourceTurnIds(existing.sourceTurnIds, proposal.sourceTurnId),
        ...(proposal.linkedCardIds?.length ? { linkedCardIds: [...new Set([...(existing.linkedCardIds ?? []), ...proposal.linkedCardIds])] } : {}),
        ...(existing.type === "lore" ? { lore: { ...mergeLoreMetadata(existing.lore, proposal.lore ?? proposalLore(state, proposal)), occurredAt: existing.lore?.occurredAt, lastChangedAt: changeTime ?? existing.lore?.lastChangedAt } } : {}),
      }), proposalMemoryMeta("append"));
    } else {
      storyCard = recordStoryCardMemoryUpdate(
        undefined,
        guardStoryCard(makeStoryCard({
          title: cardTitle,
          content: safeContent,
          keys: sanitizeStoryCardTriggers(state, cardTitle, proposal.suggestedTriggers, undefined, proposal.memoryMode ?? "static", safeContent),
          memoryMode: proposal.memoryMode ?? "static",
          eventMemory: proposal.eventMemory,
          active: true,
          pinned: false,
          autoUpdate: proposal.autoUpdate ?? false,
          autoUpdateCooldownTurns: proposal.autoUpdateCooldownTurns ?? 3,
          sourceTurnIds: proposal.lore?.autonomous ? [] : appendSourceTurnIds(undefined, proposal.sourceTurnId),
          state: "memoryProposal",
          ...proposal.storyCardPatch,
          autonomousDevelopment: false,
          type: proposal.storyCardType ?? "custom",
          lore: proposal.lore,
          linkedCardIds: proposal.linkedCardIds,
        })),
        proposalMemoryMeta("create"),
      );
    }
    if (proposal.evaluationSource) storyCard = { ...storyCard, lastAutoUpdateTurn: state.activeState.turn };
    let cards = settleCardLinks(upsertById(state.storyCards, storyCard), storyCard.id);

    return { storyCards: cards };
  }

  if (proposal.proposedType === "brainUpdate") {
    const existing = state.brains.find((brain) => brain.id === proposal.targetId || brain.characterName === proposal.title);
    if (!existing) {
      const storyCard = recordStoryCardMemoryUpdate(
        undefined,
        guardStoryCard(makeStoryCard({
          title: proposal.title || "Memory Proposal",
          content: proposal.content,
          keys: sanitizeStoryCardTriggers(state, proposal.title || "Memory Proposal", proposal.suggestedTriggers, undefined, proposal.memoryMode ?? "static"),
          memoryMode: proposal.memoryMode ?? "static",
          type: "character",
          active: true,
          sourceTurnIds: appendSourceTurnIds(undefined, proposal.sourceTurnId),
          state: "memoryProposal routedFromMissingBrain",
        })),
        proposalMemoryMeta("create"),
      );
      return { storyCards: upsertById(state.storyCards, storyCard) };
    }
    // Content may be a JSON patch (from auto-update flow) or a plain string (from Remember This)
    let parsedPatch: BrainPatch | null = null;
    try {
      const parsed: unknown = JSON.parse(proposal.content);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const raw = parsed as Record<string, unknown>;
        const patch: BrainPatch = {};
        const stringFields: (keyof Omit<BrainPatch, "thoughts">)[] = ["currentState", "relationshipPressure", "emotionalInterpretation", "recentDevelopments", "notes"];
        for (const f of stringFields) { if (typeof raw[f] === "string") patch[f] = raw[f] as string; }
        if (raw.thoughts && typeof raw.thoughts === "object" && !Array.isArray(raw.thoughts)) {
          patch.thoughts = raw.thoughts as Record<string, string | null>;
        }
        if (Object.keys(patch).length > 0) parsedPatch = patch;
      }
    } catch {
      // Not JSON — fall through to plain-string append
    }
    const brain = parsedPatch
      ? applyBrainUpdate(existing, parsedPatch, proposal.brainUpdateMode ?? "append", state.activeState.turn, proposal.content.slice(0, 500))
      : touch({
          ...existing,
          recentDevelopments: [existing.recentDevelopments, proposal.content].filter(Boolean).join("\n"),
          lastUpdatedTurn: state.activeState.turn,
          lastUpdatedAt: nowIso(),
          lastGeneratedUpdatePreview: proposal.content.slice(0, 500),
        });
    return { brains: upsertById(state.brains, brain) };
  }

  if (proposal.proposedType === "currentArcStateUpdate") {
    const arc = eligibleArc(state);
    if (!arc || arc.state.id !== proposal.targetId || !proposal.arcReference || proposal.arcReference !== arcReferenceState(state)
      || !proposal.evaluationSource?.target || !suggestionSourceValid(state, { ...proposal, status: "pending" })
      || !arcStateSections(proposal.content)) return {};
    return { components: upsertById(state.components, recordComponentMemoryUpdate(arc.state,
      { ...arc.state, content: proposal.content }, { source: "aiMemoryUpdate", operation: "replace" })) };
  }
  if (proposal.proposedType === "plotEssentialsUpdate") {
    if (!proposal.content.trim()) return {};
    const target =
      state.components.find((component) => component.id === proposal.targetId && component.type === "plotEssentials") ??
      state.components.find((component) => component.type === "plotEssentials");
    const turn = state.activeState.turn;
    const component = target
      ? recordComponentMemoryUpdate(
          target,
          {
            ...target,
            content: (proposal.appendContent && target.content.trim()) ? `${target.content.trim()}\n${proposal.content}` : proposal.content,
            lastAutoUpdateTurn: turn,
            ...proposal.componentPatch,
          },
          proposalMemoryMeta(proposal.appendContent && target.content.trim() ? "append" : "replace"),
        )
      : recordComponentMemoryUpdate(
          undefined,
          makeComponent({
            title: proposal.title || "Plot Essentials",
            type: "plotEssentials",
            content: proposal.content,
            active: true,
            alwaysOn: false,
            pinned: false,
            priority: 250,
            ...proposal.componentPatch,
          }),
          proposalMemoryMeta("create"),
        );
    return { components: upsertById(state.components, component) };
  }

  if (proposal.proposedType === "plotMomentumUpdate") {
    // Review-only legacy destination. Never create or guess a Momentum target.
    const target = state.components.find(c => c.id === proposal.targetId && c.type === "immediateMomentum" && c.active && c.autoUpdate !== false);
    if (!manualApproval || !target || !proposal.evaluationSource || !suggestionSourceValid(state, proposal) || !proposal.content.trim()) return {};
    return { components: upsertById(state.components, recordComponentMemoryUpdate(target,
      { ...target, content: proposal.content, lastAutoUpdateTurn: state.activeState.turn }, proposalMemoryMeta("replace"))) };
  }




  return {};
}

function applyCompanionMemoryProposals(
  state: Adventure,
  basePatch: Partial<Adventure>,
  proposals: MemoryProposal[],
): { patch: Partial<Adventure>; proposals: MemoryProposal[] } {
  let patch = basePatch;
  let workingState: Adventure = { ...state, ...patch };
  const recorded: MemoryProposal[] = [];

  for (const proposal of proposals) {
    const clean = sanitizeProposal(routedProposal(workingState, proposal));
    if (!clean) continue;
    const autoApprove = shouldAutoApprove(workingState, clean);
    if (clean.proposedType === "storyCard" ? storyCardAutoApprovalBlockers(workingState, clean).length > 0
      : !autoApprove || clean.requiresReview || placementValidationError(workingState, clean)) {
      recorded.push(clean);
      continue;
    }

    const approved = updateMemoryProposal(clean, { status: "approved" });
    const applied = applyApprovedMemoryProposal(workingState, approved);
    patch = { ...patch, ...applied };
    workingState = { ...workingState, ...applied };
    if (clean.proposedType !== "plotPressureUpdate") recorded.push(approved);
  }

  return { patch, proposals: recorded };
}

export function adventureReducer(state: Adventure, action: AdventureAction): Adventure {
  if (isActivePressureAction(state, action)) return state;
  if (action.type === "QUEUE_PENDING_UPDATE") {
    const actions = action.update.actions.filter(candidate => !isActivePressureAction(state, candidate));
    if (!actions.length) return state;
    if (actions.length !== action.update.actions.length) action = { ...action, update: { ...action.update, actions } };
  }
  if ((action.type === "APPROVE_MEMORY_PROPOSAL" || action.type === "UPDATE_MEMORY_PROPOSAL"
    || action.type === "REJECT_MEMORY_PROPOSAL" || action.type === "IGNORE_MEMORY_PROPOSAL")
    && state.activeState.memoryProposals.some(p => p.id === action.proposalId && p.archivedMemoryHistoryId)) return state;
  let reduced = reduceAdventure(state, action);
  // Discard review-only results after normal approval/application, including companions.
  if (reduced.memorySuggestionsEnabled === false && reduced.activeState.memoryProposals.some(p => p.status === "pending")) {
    reduced = { ...reduced, activeState: { ...reduced.activeState,
      memoryProposals: reduced.activeState.memoryProposals.filter(p => p.status !== "pending" || Boolean(p.manualDraft && p.userInitiated)) } };
  }
  const automatic = action.type === "COMMIT_MEMORY_EVALUATION_GROUP"
    || (action.type === "ADD_MEMORY_PROPOSAL" && !action.proposal.userInitiated)
    || (action.type === "APPROVE_MEMORY_PROPOSAL" && action.automatic === true)
    || (action.type === "APPLY_BRAIN_UPDATE" && Boolean(action.diagnosticSourceId));
  let next = automatic ? rebaseAutomaticAssessments(state, reduced) : reduced;
  if (!MEMORY_DEBUG_LOGGING) {
    // Compact only sources completed by this transaction, after proposal writes
    // and dependency validation. Existing logs are preserved until cleanup.
    if (action.type === "COMMIT_SINGLE_PASS_MEMORY_BATCH" || action.type === "COMMIT_MEMORY_EVALUATION_GROUP") {
      const sourceIds = new Set(action.type === "COMMIT_SINGLE_PASS_MEMORY_BATCH" ? action.sources.map(s => s.result.sourceId) : [action.source.id]);
      const messages = next.messages.map(m => sourceIds.has(m.id) && m.memoryEvaluation?.status === "complete"
        && state.messages.find(old => old.id === m.id)?.memoryEvaluation !== m.memoryEvaluation
        ? { ...m, memoryEvaluation: compactCompletedEvaluationWithoutDebug(m.memoryEvaluation) } : m);
      if (messages.some((m, i) => m !== next.messages[i])) next = { ...next, messages };
    }
    return next;
  }
  if (action.type === "APPLY_BRAIN_UPDATE" && action.diagnosticSourceId
    && next.brains.find(brain => brain.id === action.brainId) !== state.brains.find(brain => brain.id === action.brainId)) {
    return adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
      id: createId("decision"), sourceId: action.diagnosticSourceId, createdAt: nowIso(), stage: "reducer", outcome: "automatically_approved",
      reason: `Brain thought applied to ${action.brainId} under the saved auto-approval preference.`,
    } });
  }
  if (action.type === "ADD_MEMORY_PROPOSAL") {
    if (next.activeState.memoryDiagnostics !== state.activeState.memoryDiagnostics && next.activeState.memoryDiagnostics?.at(-1)?.outcome === "candidate_suppressed") return next;
    const proposal = action.proposal;
    const resulting = next.activeState.memoryProposals.find(p => p.id === proposal.id);
    const merged = next.activeState.memoryProposals.find(p => p !== state.activeState.memoryProposals.find(old => old.id === p.id));
    return adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
      id: createId("decision"), sourceId: proposal.sourceTurnId ?? "unknown", createdAt: nowIso(), stage: "reducer",
      outcome: resulting ? (resulting.status === "approved" ? "automatically_approved" : "proposal_accepted") : merged ? "candidate_merged" : "candidate_suppressed",
      reason: resulting ? undefined : merged ? "Equivalent suggestion merged into an existing proposal." : "Reducer validation or duplicate policy prevented a new proposal.",
      proposalId: resulting?.id ?? merged?.id,
      candidate: { kind: proposal.storyCardType ?? proposal.proposedType, title: proposal.title, content: proposal.content.slice(0, 4000), evidence: (proposal.sourceText ?? "").slice(0, 4000), rationale: (proposal.rationale ?? "").slice(0, 600), targetId: proposal.targetId },
    } });
  }
  if (action.type === "APPROVE_MEMORY_PROPOSAL" || action.type === "REJECT_MEMORY_PROPOSAL" || action.type === "IGNORE_MEMORY_PROPOSAL" || action.type === "UPDATE_MEMORY_PROPOSAL") {
    const previous = state.activeState.memoryProposals.find(p => p.id === action.proposalId);
    const proposal = next.activeState.memoryProposals.find(p => p.id === action.proposalId);
    if (proposal && previous?.status !== proposal.status && proposal.status !== "pending") return adventureReducer(next, {
      type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
        id: createId("decision"), sourceId: proposal.sourceTurnId ?? "unknown", createdAt: nowIso(), stage: "reducer", proposalId: proposal.id,
        outcome: proposal.status === "approved" ? (action.type === "APPROVE_MEMORY_PROPOSAL" && action.automatic ? "automatically_approved" : "proposal_approved") : proposal.status === "rejected" ? "proposal_rejected" : "proposal_ignored",
      },
    });
  }
  if (action.type === "COMPLETE_MEMORY_RECOVERY") {
    return action.sources.filter(source => next.messages.find(m => m.id === source.id)?.memoryRecovery?.status === "complete"
      && state.messages.find(m => m.id === source.id)?.memoryRecovery?.status !== "complete").reduce((current, source) => adventureReducer(current, {
      type: "RECORD_MEMORY_DIAGNOSTIC", entry: { id: createId("decision"), sourceId: source.id, createdAt: nowIso(), stage: "recovery", outcome: "recovery_completed" },
    }), next);
  }
  if (action.type === "CLAIM_MEMORY_RECOVERY") {
    return (action.sources ?? []).reduce((current, source) => adventureReducer(current, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
      id: createId("decision"), sourceId: source.id, createdAt: nowIso(), stage: "recovery", outcome: "recovery_attempted",
      sourceIds: action.sources?.map(item => item.id),
    } }), next);
  }
  if (action.type === "QUEUE_MEMORY_RECOVERY") return adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
    id: createId("decision"), sourceId: action.messageId, createdAt: nowIso(), stage: "recovery", outcome: "recovery_queued", reason: action.cause,
  } });
  return next;
}

function reduceAdventure(state: Adventure, action: AdventureAction): Adventure {
  switch (action.type) {
    case "SET_MEMORY_SUGGESTIONS_ENABLED":
      return touchAdventure(state, { memorySuggestionsEnabled: action.enabled });
    case "CLEAR_SUGGESTION_HISTORY": {
      const pending = state.activeState.memoryProposals.filter(p => p.status === "pending");
      const retainedIds = new Set(pending.map(p => p.archivedMemoryHistoryId));
      const archive = state.activeState.compressedMemoryHistory;
      return touchAdventure(state, { activeState: { ...state.activeState,
        debugHistoryGeneration: (state.activeState.debugHistoryGeneration ?? 0) + 1,
        memoryProposals: pending,
        compressedMemoryHistory: archive ? { ...archive, blocks: Object.fromEntries(Object.entries(archive.blocks)
          .filter(([id, block]) => block.kind !== "proposal" || retainedIds.has(id))) } : undefined } });
    }
    case "CLEAR_DECISION_HISTORY": {
      const clean = pruneDebugHistory(state);
      const archive = state.activeState.compressedMemoryHistory;
      return touchAdventure(state, { messages: clean.messages, activeState: { ...state.activeState,
        debugHistoryGeneration: clean.activeState.debugHistoryGeneration,
        legacyMemoryEvaluationSourceIds: clean.activeState.legacyMemoryEvaluationSourceIds,
        memoryDiagnostics: [],
        evaluationLog: state.activeState.evaluationLog.filter(log => !log.actionsExecuted.some(a => a.startsWith("Memory source:"))),
        compressedMemoryHistory: archive ? { ...archive, blocks: Object.fromEntries(Object.entries(archive.blocks)
          .filter(([, block]) => block.kind !== "evaluation")) } : undefined } });
    }
    case "PRUNE_DEBUG_HISTORY":
      return touchAdventure(pruneDebugHistory(state), {});
    case "MERGE_MEMORY_HISTORY_PROGRESS": {
      if (!ENABLE_HISTORY_COMPRESSION || !MEMORY_DEBUG_LOGGING) return state;
      if ((state.activeState.debugHistoryGeneration ?? 0) !== (action.latest.activeState.debugHistoryGeneration ?? 0)) return state;
      const { baseline, latest } = action;
      const incoming = state.activeState.compressedMemoryHistory;
      const progress = latest.activeState.compressedMemoryHistory;
      if (state.id !== baseline.id || state.id !== latest.id || !progress || progress === incoming || progress.version !== 1 || incoming && incoming.version !== 1) return state;
      // Narration may have started from an older immutable snapshot. Preserve
      // archive progress without changing any narrator or memory result.
      const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
      return { ...state,
        messages: state.messages.map(m => {
          const previous = baseline.messages.find(p => p.id === m.id);
          const saved = latest.messages.find(p => p.id === m.id)?.memoryEvaluation;
          if (m.memoryEvaluation === saved) return m;
          return saved?.archivedMemoryHistoryId && m.memoryEvaluation === previous?.memoryEvaluation
            && m.memoryEvaluation && same(compactHistoricalEvaluation(m.memoryEvaluation, saved.archivedMemoryHistoryId), saved)
            ? { ...m, memoryEvaluation: saved } : m;
        }), activeState: { ...state.activeState,
          compressedMemoryHistory: { version: 1, blocks: { ...incoming?.blocks, ...progress.blocks } },
          memoryProposals: state.activeState.memoryProposals.map(p => {
            const saved = latest.activeState.memoryProposals.find(q => q.id === p.id);
            if (p === saved) return p;
            return saved?.archivedMemoryHistoryId && p === baseline.activeState.memoryProposals.find(q => q.id === p.id)
              && same(compactHistoricalProposal(p, saved.archivedMemoryHistoryId), saved) ? saved : p;
          }) } };
    }
    case "ARCHIVE_MEMORY_HISTORY": {
      if (!ENABLE_HISTORY_COMPRESSION || !MEMORY_DEBUG_LOGGING) return state;
      const { record, block } = action;
      if (state.id !== action.adventureId || !eligibleHistory(record) || block.kind !== record.kind || block.recordId !== record.id
        || block.version !== 1 || !block.data || state.activeState.compressedMemoryHistory?.blocks[block.id]) return state;
      const current = record.kind === "proposal" ? state.activeState.memoryProposals.find(p => p.id === record.id)
        : state.messages.find(m => m.id === record.id)?.memoryEvaluation;
      // Immutable identity guards every field, including source edits, status,
      // retries and normalization. Worker results never replace a whole snapshot.
      if (current !== record.value) return state;
      const history = state.activeState.compressedMemoryHistory;
      if (history && history.version !== 1) return state;
      return { ...state, messages: record.kind === "evaluation" ? state.messages.map(m => m.id === record.id
        ? { ...m, memoryEvaluation: compactHistoricalEvaluation(record.value, block.id) } : m) : state.messages,
        activeState: { ...state.activeState, compressedMemoryHistory: { version: 1, blocks: { ...history?.blocks, [block.id]: block } },
          memoryProposals: record.kind === "proposal" ? state.activeState.memoryProposals.map(p => p.id === record.id
            ? compactHistoricalProposal(record.value, block.id) : p) : state.activeState.memoryProposals } };
    }
    case "APPLY_ARCHIVED_PROPOSAL_ACTION": {
      const current = state.activeState.memoryProposals.find(p => p.id === action.proposal.id);
      if (state.id !== action.adventureId || current?.archivedMemoryHistoryId !== action.archiveId
        || action.action.proposalId !== current.id || !state.activeState.compressedMemoryHistory?.blocks[action.archiveId]) return state;
      // Restore omitted debugging fields while preserving any intervening shallow
      // bookkeeping updates. The archive stays immutable and portable.
      const restored = { ...action.proposal, ...current, archivedMemoryHistoryId: undefined,
        placementValidation: action.proposal.placementValidation,
        evaluationSource: action.proposal.evaluationSource };
      const hydrated = { ...state, activeState: { ...state.activeState,
        memoryProposals: state.activeState.memoryProposals.map(p => p.id === current.id ? restored : p) } };
      return adventureReducer(hydrated, action.action);
    }
    case "CLAIM_SINGLE_PASS_MEMORY_BATCH": {
      if (action.checkpoints.length < 1 || action.checkpoints.length > 3 || new Set(action.checkpoints.map(c => c.sourceId)).size !== action.checkpoints.length) return state;
      const valid = action.checkpoints.filter(({ sourceId, checkpoint }) => {
        const source = state.messages.find(m => m.id === sourceId);
        const e = source?.memoryEvaluation;
        return source?.role === "assistant" && e?.pipeline === "singlePass" && e.status !== "complete" && e.status !== "running"
          && (action.manual ? !checkpoint.autonomousSubjects?.length : e.status === "pending" && e.attempts === 0)
          && !singlePassSourceError(state, sourceId, checkpoint) && snapshotFingerprint(checkpoint.referenceState) === singlePassReferenceState(state, sourceId, Boolean(checkpoint.autonomousSubjects?.length));
      });
      if (valid.length !== action.checkpoints.length) return state;
      return touchAdventure(state, { messages: state.messages.map(message => {
        const claim = valid.find(c => c.sourceId === message.id);
        return claim ? { ...message, memoryEvaluation: { ...message.memoryEvaluation!, status: "running" as const,
          attempts: message.memoryEvaluation!.attempts + 1, archivedMemoryHistoryId: undefined, archivedFindingCount: undefined, debugHistoryOmitted: undefined, singlePass: claim.checkpoint } } : message;
      }) });
    }
    case "FAIL_SINGLE_PASS_MEMORY_BATCH": {
      let next = state;
      for (const sourceId of action.sourceIds) {
        const e = next.messages.find(m => m.id === sourceId)?.memoryEvaluation;
        if (e?.status !== "running" || e.singlePass?.batchId !== action.batchId) continue;
        next = touchAdventure(next, { messages: next.messages.map(m => m.id === sourceId ? { ...m, memoryEvaluation: { ...e,
          status: "failed" as const, lastError: action.reason, singlePass: { ...e.singlePass!, status: "failed" as const, failureReason: action.reason, failureStack: action.stack } } } : m) });
        if (MEMORY_DEBUG_LOGGING) next = adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: { id: createId("decision"), sourceId,
          createdAt: nowIso(), stage: "independent", requestStage: "singlePass", outcome: "evaluation_failed", reason: action.reason, retryable: false } });
      }
      return next;
    }
    case "COMMIT_SINGLE_PASS_MEMORY_BATCH": {
      // Verify ALL dependencies against the same pre-commit state, before any automatic sibling write.
      const verified = action.sources.map(({ result, checkpoint }) => {
        const e = state.messages.find(m => m.id === result.sourceId)?.memoryEvaluation;
        if (e?.status !== "running" || e.singlePass?.batchId !== action.batchId || checkpoint.batchId !== action.batchId
          || JSON.stringify(e.singlePass) !== JSON.stringify(checkpoint)) return undefined;
        const stale = singlePassSourceError(state, result.sourceId, checkpoint)
          ?? (snapshotFingerprint(checkpoint.referenceState) !== singlePassReferenceState(state, result.sourceId, Boolean(checkpoint.autonomousSubjects?.length))
            ? checkpoint.autonomousSubjects?.length ? "Stale autonomous subject or memory reference." : "Memory references or author controls changed during extraction." : undefined);
        return { result, checkpoint, validation: stale ? undefined : validateSinglePassSource(state, result, checkpoint), stale };
      }).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
        .sort((x, y) => state.messages.findIndex(m => m.id === x.result.sourceId) - state.messages.findIndex(m => m.id === y.result.sourceId));
      let next = state;
      for (const { result, checkpoint, validation, stale } of verified) {
        if (stale || !validation) {
          next = adventureReducer(next, { type: "FAIL_SINGLE_PASS_MEMORY_BATCH", batchId: action.batchId, sourceIds: [result.sourceId], reason: stale ?? "Validation failed." });
          continue;
        }
        const dispositions: import("../types/adventure").SinglePassMemoryCheckpoint["dispositions"] = validation.rejected.map(r => ({ ...r, status: "rejected" as const }));
        for (const index of validation.suppressed) dispositions.push({ index, status: "suppressed", reason: validation.suppressionReasons[index] ?? "Factual delta already recorded or considered." });
        for (const { index, findingIndex } of validation.proposals) {
          // Rebind only after all external author edits were ruled out above. Existing reducer handles duplicate/approval policy.
          const finding = result.findings[findingIndex];
          if (finding.kind === "currentArcState" && checkpoint.arcReference !== arcReferenceState(next)) {
            dispositions.push({ index, status: "suppressed", reason: "A newer arc replacement has already changed this destination." });
            continue;
          }
          const proposal = toSinglePassProposal(next, result.sourceId, checkpoint, finding);
          next = adventureReducer(next, { type: "ADD_MEMORY_PROPOSAL", proposal });
          const stored = next.activeState.memoryProposals.find(p => p.id === proposal.id);
          dispositions.push({ index, status: !stored ? "suppressed" : stored.status === "approved" ? "accepted" : "review", proposalId: stored?.id,
            ...(finding.autonomous ? { reason: !stored ? "Autonomous development suppressed by proposal validation or duplicate coverage."
              : stored.status === "approved" ? "Approved autonomous Lore proposal." : "Valid pending autonomous Lore proposal." } : {}) });
        }
        if (MEMORY_DEBUG_LOGGING) for (const diagnostic of result.diagnostics ?? []) next = adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
          id: createId("decision"), sourceId: result.sourceId, createdAt: nowIso(), stage: "independent", requestStage: "singlePass", outcome: "finding_normalized",
          reason: `${diagnostic.index < 0 ? "Source record" : `Finding ${diagnostic.index}`}: ${diagnostic.reason}` } });
        const failureReason = validation.failureReason;
        const saved: import("../types/adventure").SinglePassMemoryCheckpoint = { ...checkpoint, findings: result.findings, dispositions,
          status: failureReason ? "failed" : "complete", failureReason,
          parsedCount: result.parsedCount ?? result.findings.length + result.rejected.length,
          routedCount: result.routedCount ?? result.findings.length, proposedCount: dispositions.filter(d => d.status === "accepted" || d.status === "review").length,
          acceptedCount: dispositions.filter(d => d.status === "accepted").length, rejectedCount: dispositions.filter(d => d.status === "rejected").length,
          reviewCount: dispositions.filter(d => d.status === "review").length, suppressedCount: dispositions.filter(d => d.status === "suppressed").length };
        next = touchAdventure(next, { messages: next.messages.map(m => m.id === result.sourceId ? { ...m, memoryEvaluation: { ...m.memoryEvaluation!,
          singlePass: saved, status: saved.status, lastError: failureReason, inlineQuiet: undefined } } : m) });
        if (MEMORY_DEBUG_LOGGING) next = adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: { id: createId("decision"), sourceId: result.sourceId,
          createdAt: nowIso(), stage: "independent", requestStage: "singlePass", outcome: failureReason ? "evaluation_failed" : "evaluation_completed",
          reason: failureReason ?? (result.findings.length ? "All returned findings have recorded dispositions." : "Valid evaluation with zero findings."),
          counts: { returned: saved.parsedCount!, parsed: saved.parsedCount, routed: saved.routedCount, proposed: saved.proposedCount, review: saved.reviewCount, accepted: saved.acceptedCount, rejected: saved.rejectedCount, suppressed: saved.suppressedCount, retryPending: 0 } } });
      }
      return next;
    }
    case "QUEUE_MEMORY_EVALUATION": {
      const pipeline = action.pipeline ?? state.memoryDetectionSettings.pipeline ?? "singlePass";
      const next = touchAdventure(state, { messages: state.messages.map(message => message.id === action.sourceId && !message.memoryEvaluation
        ? { ...message, memoryEvaluation: { pipeline, ...(pipeline === "singlePass" ? { revision: createId("memoryRevision") } : {}), turn: action.turn, status: "pending" as const, attempts: 0, completedGroups: [] } } : message) });
      return adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
        id: createId("decision"), sourceId: action.sourceId, createdAt: nowIso(), stage: "independent", outcome: "evaluation_queued",
      } });
    }
    case "STORE_MEMORY_ASSESSMENT_BATCH": {
      let changed = false;
      const messages = state.messages.map(message => {
        const source = action.sources.find(s => s.sourceId === message.id);
        const evaluation = message.memoryEvaluation;
        if (!source || !evaluation || evaluation.completedGroups.length === 4
          || message.content !== source.sourceContent || evaluation.revision !== source.sourceRevision
          || source.evidence.some(e => !state.messages.some(m => m.id === e.id && m.content === e.content))
          || JSON.stringify(evaluation.assessment) === JSON.stringify(source.assessment)) return message;
        changed = true;
        return { ...message, memoryEvaluation: { ...evaluation, assessment: source.assessment } };
      });
      return changed ? touchAdventure(state, { messages }) : state;
    }
    case "CLAIM_MEMORY_EVALUATION": {
      if (backgroundProviderConfigIssue(state)) return state;
      const source = state.messages.find(message => message.id === action.sourceId);
      if (!source || source.role !== "assistant" || source.inputMode === "comms" || source.memoryEvaluation?.status === "complete"
        || (!action.manual && ((source.memoryEvaluation?.attempts ?? 0) >= 3 || (source.memoryEvaluation?.nextEligibleTurn ?? 0) > action.turn))) return state;
      const next = touchAdventure(state, { messages: state.messages.map(message => message.id === action.sourceId
        ? { ...message, memoryEvaluation: { ...message.memoryEvaluation, turn: message.memoryEvaluation?.turn ?? action.turn,
          status: "running" as const, attempts: (message.memoryEvaluation?.attempts ?? 0) + 1,
          completedGroups: message.memoryEvaluation?.completedGroups ?? [],
          nextEligibleTurn: action.turn + Math.max(1, state.memoryDetectionSettings.everyNTurns) * 2 ** Math.min(3, message.memoryEvaluation?.attempts ?? 0) } } : message) });
      return adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
        id: createId("decision"), sourceId: action.sourceId, createdAt: nowIso(), stage: "independent", outcome: "evaluation_started",
      } });
    }
    case "COMMIT_MEMORY_EVALUATION_GROUP": {
      const source = state.messages.find(message => message.id === action.source.id);
      if (!source || source.memoryEvaluation?.completedGroups.includes(action.group)) return state;
      const staleBatch = action.group === "brains" && action.groupWork?.brainBatch
        && [...action.groupWork.brainBatch.enqueue, ...action.groupWork.brainBatch.batches.flat()]
          .some(d => !state.messages.some(m => m.id === d.sourceId && m.content === d.sourceContent));
      const stale = staleBatch || source.memoryEvaluation?.revision !== action.revision || source.content !== action.source.content || action.dependencies.some(item => !state.messages.some(message => message.id === item.id && message.content === item.content))
        || action.targets.some(target => !memoryTargetMatches(state, target))
        || (action.decisionState !== undefined && action.decisionState !== memoryDecisionState(state, source.id));
      if (stale) {
        if (action.group === "brains" && action.groupWork?.brainBatch) {
          const batch = action.groupWork.brainBatch;
          const sameSource = source.content === action.source.content && source.memoryEvaluation?.revision === action.revision;
          state = reconcileBrainBatchState({ ...state,
            messages: sameSource && staleBatch ? state.messages.map(m => m.id === source.id && m.memoryEvaluation
              ? { ...m, memoryEvaluation: { ...m.memoryEvaluation, groupWork: { ...m.memoryEvaluation.groupWork, brains: action.groupWork } } } : m) : state.messages,
            activeState: { ...state.activeState,
            pendingBrainDeltas: [...(state.activeState.pendingBrainDeltas ?? []), ...batch.enqueue, ...batch.batches.flat()] } });
        }
        return adventureReducer(reconcileBrainBatchState(source.memoryEvaluation ? touchAdventure(state, { messages: state.messages.map(message => message.id === source.id
        ? { ...message, memoryEvaluation: { ...message.memoryEvaluation!, status: MEMORY_EVALUATION_GROUPS.every(g => message.memoryEvaluation!.completedGroups.includes(g)) ? "complete" as const : "pending" as const } } : message) }) : state), { type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
        id: createId("decision"), sourceId: source.id, createdAt: nowIso(), stage: "independent",
        outcome: "evaluation_stale", group: action.group, reason: "Source evidence or destination changed during evaluation; result discarded.",
      } });
      }
      const error = action.error;
      const terminalAssessmentFailure = action.actions.some(item => item.type === "RECORD_MEMORY_DIAGNOSTIC"
        && item.entry.requestStage === "assessment" && item.entry.failureCategory === "invalid_model_output");
      let next = (error ? action.actions.filter(item => item.type === "RECORD_MEMORY_DIAGNOSTIC") : action.actions).reduce(adventureReducer, state);
      if (!error && action.group === "brains" && action.brainBatch) {
        const key = (delta: import("../types/adventure").PendingBrainDelta) => `${delta.sourceId}:${delta.brainId}`;
        const pending = new Map((next.activeState.pendingBrainDeltas ?? []).map(delta => [key(delta), delta]));
        for (const delta of action.brainBatch.enqueue) if (!pending.has(key(delta))) pending.set(key(delta), delta);
        for (const consumed of action.brainBatch.consumeKeys) pending.delete(consumed);
        next = { ...next, activeState: { ...next.activeState, pendingBrainDeltas: [...pending.values()] } };
      }
      const savedAssessment = next.messages.find(m => m.id === source.id)?.memoryEvaluation?.assessment;
      const incomingAssessment = action.assessment ?? savedAssessment;
      const assessment = incomingAssessment && savedAssessment?.assessmentSourceFingerprint === incomingAssessment.assessmentSourceFingerprint
        ? { ...incomingAssessment, reusableState: savedAssessment?.reusableState ?? incomingAssessment.reusableState } : incomingAssessment;
      const completedGroups = [...(source.memoryEvaluation?.completedGroups ?? []), ...(!error ? [action.group] : [])];
      const complete = MEMORY_EVALUATION_GROUPS.every(group => completedGroups.includes(group));
      const updated = reconcileBrainBatchState(touchAdventure(next, { messages: next.messages.map(message => message.id === source.id
        ? { ...message, memoryEvaluation: { ...message.memoryEvaluation, turn: source.memoryEvaluation?.turn ?? state.activeState.turn,
          attempts: source.memoryEvaluation?.attempts ?? 0, completedGroups,
          assessment: terminalAssessmentFailure ? message.memoryEvaluation?.assessment
            : complete && assessment ? { ...assessment, reusableState: undefined } : assessment,
          groupWork: terminalAssessmentFailure ? message.memoryEvaluation?.groupWork : { ...message.memoryEvaluation?.groupWork, [action.group]: error ? action.groupWork : undefined },
          ...(!terminalAssessmentFailure && action.group === "discovery" ? { discoveryCheckpoint: error ? action.discoveryCheckpoint : undefined } : {}),
          status: terminalAssessmentFailure ? "quarantined" as const : complete ? "complete" as const : error ? (source.memoryEvaluation?.attempts ?? 0) >= 3 ? "quarantined" as const : "failed" as const
            : message.memoryEvaluation?.status === "quarantined" ? "quarantined" as const : message.memoryEvaluation?.status === "failed" ? "failed" as const : "pending" as const,
          lastError: complete ? undefined : error ?? message.memoryEvaluation?.lastError } } : message) }));
      // A shared assessment failure already has one source-level diagnostic.
      // Group transaction bookkeeping is not another provider request/failure.
      if (error && action.actions.some(item => item.type === "RECORD_MEMORY_DIAGNOSTIC" && item.entry.requestStage === "assessment")) return updated;
      return adventureReducer(updated, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
        id: createId("decision"), sourceId: source.id, createdAt: nowIso(), stage: "independent",
        outcome: error ? "evaluation_failed" : "evaluation_completed", group: action.group,
        reason: `${action.group}: ${error ?? "Evaluation complete; proposals and suppressions are recorded separately."}`,
      } });
    }
    case "SCAN_STORY_CARD_EXCHANGE": {
      const source = state.messages.find(message => message.id === action.sourceMessageId && message.role === "assistant");
      if (!source || (!action.manual && !state.memoryDetectionSettings.enabled)) return state;
      // Bind model evidence to the finalized entry (including optional displayed thoughts).
      let next = { ...state, activeState: { ...state.activeState, memoryProposals: state.activeState.memoryProposals.map(proposal => {
        const review = proposal.storyCardReview;
        return review?.sourceMessageId === source.id && (source.content === review.sourceContent || source.content.startsWith(review.sourceContent + "\n\n*["))
          ? { ...proposal, storyCardReview: { ...review, sourceContent: source.content } } : proposal;
      }) } };
      const fingerprint = storyCardScanFingerprint(next, source);
      if (source.storyCardScan?.fingerprint !== fingerprint) {
        for (const proposal of scanStoryCardExchange(next, source)) next = adventureReducer(next, { type: "ADD_MEMORY_PROPOSAL", proposal });
        next = { ...next, messages: next.messages.map(message => message.id === source.id ? { ...message, storyCardScan: { fingerprint } } : message) };
      }
      // The one-pass model runs before its source is persisted. Opt-in approval waits
      // for the final saved source; local-only and ambiguous candidates still need review.
      for (const proposal of next.activeState.memoryProposals) {
        if (proposal.status === "pending" && proposal.proposedType === "storyCard" && proposal.storyCardReview?.sourceMessageId === source.id && storyCardAutoApprovalBlockers(next, proposal).length === 0
          && suggestionSourceValid(next, proposal)) next = adventureReducer(next, { type: "APPROVE_MEMORY_PROPOSAL", proposalId: proposal.id, automatic: true });
      }
      return next;
    }
    case "SET_STORY_CLOCK":
      return touchAdventure(state, { storyClock: { ...action.clock, sourceMessageId: undefined, pendingReference: undefined, anchor: action.clock.current, anchorMessageId: state.messages.at(-1)?.id, origin: "established" } });
    case "SET_TITLE":
      return touchAdventure(state, { title: action.title });
    case "SET_OPENING_SCENE":
      return touchAdventure(state, { openingScene: action.content, ...(state.storyClock?.origin === "assumed" && !state.messages.length ? { storyClock: initialStoryClock({ openingScene: action.content, messages: [] }) } : {}) });
    case "UPDATE_METADATA":
      return touchAdventure(state, { metadata: { ...state.metadata, ...action.metadata } });
    case "ADD_MESSAGE": {
      const message = addMessage(state, action);
      const observed = message.inputMode === "comms" || message.role === "system" ? undefined : readStoryTime(message.content, state.storyClock);
      const prior = state.messages.at(-1);
      const duplicateTransition = message.role === "assistant" && prior?.role === "user" && state.storyClock?.sourceMessageId === prior.id
        && Boolean(transitionKey(message.content)) && transitionKey(message.content) === transitionKey(prior.content);
      const messageTime = (duplicateTransition ? state.storyClock?.current : observed?.time) ?? (message.inputMode !== "comms" && message.role !== "system" && !observed?.flashback
          && state.storyClock?.origin === "established" ? state.storyClock.current : undefined);
      if (messageTime) message.storyTime = messageTime;
      const storyClock = observed?.advances && observed.time && !duplicateTransition ? { ...state.storyClock, current: observed.time, sourceMessageId: message.id, origin: transitionKey(message.content) ? state.storyClock?.origin : "established" as const, pendingReference: undefined }
        : observed?.time && !observed.advances && !observed.flashback ? { ...state.storyClock, pendingReference: observed.time.text } : state.storyClock;
      const index = state.messages.length;
      return withStoryHistory(
        state,
        { messages: [...state.messages, message], storyClock },
        storyHistoryEntry(
          action.role === "assistant" ? "Add generated section" : "Add entered section",
          { type: "deleteMessage", messageId: message.id },
          { type: "insertMessage", message, index },
        ),
      );
    }
    case "UPDATE_MESSAGE": {
      const existing = state.messages.find((message) => message.id === action.messageId);
      if (!existing || existing.content === action.content) return state;
      // Salvage frozen survivors before the existing edit invalidation drops work.
      state = reconcileBrainBatchState({ ...state, messages: state.messages.map(m =>
        m.id === action.messageId ? { ...m, content: action.content } : m) });
      // Old exports may have lost the marker after an edit. Only explicit prior
      // independent-evaluation records qualify; never nominate untracked history.
      const trackedIds = new Set([...(state.activeState.legacyMemoryEvaluationSourceIds ?? []), ...(state.activeState.memoryDiagnostics ?? []).filter(entry => entry.stage === "independent"
        && ["evaluation_queued", "evaluation_started", "evaluation_completed", "evaluation_failed"].includes(entry.outcome)).map(entry => entry.sourceId)]);
      const tracked = (message: Message) => message.role === "assistant" && message.inputMode !== "comms"
        && Boolean(message.memoryEvaluation || trackedIds.has(message.id));
      return reconcileStoryMutation(state, withStoryHistory(
        state,
        {
          messages: state.messages.map((message) =>
            message.id === action.messageId || tracked(message) && memoryEvidenceWindow(state, message.id).some(evidence => evidence.id === action.messageId)
              ? { ...message, ...(message.id === action.messageId ? { content: action.content } : {}),
                memoryEvaluation: tracked(message) ? { ...(message.memoryEvaluation?.pipeline === "singlePass" ? { ...message.memoryEvaluation, lastError: "Source evidence changed. Explicit Retry required.", singlePass: message.memoryEvaluation.singlePass ? { ...message.memoryEvaluation.singlePass, status: "failed" as const, failureReason: "Source evidence changed." } : undefined } : {}), turn: message.memoryEvaluation?.turn ?? state.activeState.turn, revision: createId("memoryRevision"),
                  status: message.memoryEvaluation?.pipeline === "singlePass" ? "failed" as const : "pending" as const, attempts: message.memoryEvaluation?.pipeline === "singlePass" ? Math.max(1, message.memoryEvaluation.attempts) : 0, completedGroups: [] } : undefined }
              : message,
          ),
        },
        storyHistoryEntry(
          "Edit story section",
          { type: "updateMessage", messageId: action.messageId, content: existing.content },
          { type: "updateMessage", messageId: action.messageId, content: action.content },
        ),
      ));
    }
    case "DELETE_MESSAGE": {
      const index = state.messages.findIndex((message) => message.id === action.messageId);
      const message = state.messages[index];
      if (!message) return state;
      return reconcileStoryMutation(state, withStoryHistory(
        state,
        { messages: state.messages.filter((entry) => entry.id !== action.messageId) },
        storyHistoryEntry(
          "Erase story section",
          { type: "insertMessage", message, index },
          { type: "deleteMessage", messageId: message.id },
        ),
      ));
    }
    case "DELETE_LAST_MESSAGE": {
      const index = state.messages.length - 1;
      const message = state.messages[index];
      if (!message) return state;
      return reconcileStoryMutation(state, withStoryHistory(
        state,
        { messages: state.messages.slice(0, -1) },
        storyHistoryEntry(
          message.role === "assistant" ? "Erase last generated section" : "Erase last entered section",
          { type: "insertMessage", message, index },
          { type: "deleteMessage", messageId: message.id },
        ),
      ));
    }
    case "REMOVE_LAST_ASSISTANT_MESSAGE": {
      const index = [...state.messages].reverse().findIndex((message) => message.role === "assistant");
      if (index === -1) return state;
      const removeIndex = state.messages.length - 1 - index;
      const message = state.messages[removeIndex];
      return reconcileStoryMutation(state, withStoryHistory(
        state,
        { messages: state.messages.filter((_, itemIndex) => itemIndex !== removeIndex) },
        storyHistoryEntry(
          "Erase last generated section",
          { type: "insertMessage", message, index: removeIndex },
          { type: "deleteMessage", messageId: message.id },
        ),
      ));
    }
    case "UNDO_STORY_EDIT":
      return undoStoryEdit(state);
    case "REDO_STORY_EDIT":
      return redoStoryEdit(state);
    case "INCREMENT_TURN":
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          turn: state.activeState.turn + 1,
          forceIncludeNextTurn: state.activeState.forceIncludeNextTurn.filter(
            (entry) => entry.expiresTurn > state.activeState.turn + 1,
          ),
          challengeMode: false,
        },
      });
    case "SET_CHALLENGE_MODE":
      return touchAdventure(state, {
        activeState: { ...state.activeState, challengeMode: true },
      });
    case "SET_LAST_MEMORY_CYCLE_TURN":
      return touchAdventure(state, {
        activeState: { ...state.activeState, lastMemoryCycleTurn: action.turn },
      });
    case "SET_LAST_SEMANTIC_EVAL_TURN":
      return touchAdventure(state, {
        activeState: { ...state.activeState, lastSemanticEvalTurn: action.turn },
      });
    case "CONVERT_ARC_STATE_TO_LORE": {
      const arcState = state.components.find(c => c.type === "currentArcState" && c.id === action.componentId);
      if (!arcState) return state;
      const history = arcStateSections(arcState.content)?.completed;
      if (!history || /^(?:none|no completed developments)[.!]?$/i.test(history)) return state;
      const title = uniqueStoryCardTitle(state, arcState.title + " History", "lore");
      const keys = generatedStoryCardTriggers(state, title, history, undefined, undefined, "historical", "lore");
      return touchAdventure(state, {
        storyCards: [...state.storyCards, makeStoryCard({ type: "lore", title, content: history, keys, memoryMode: "historical" })],
        components: deleteById(state.components, arcState.id),
      });
    }
    case "UPSERT_COMPONENT":
      if (isArcComponent(action.component.type) && state.components.some(c => c.type === action.component.type && c.id !== action.component.id)) return state;
      return touchAdventure(state, { components: upsertById(state.components, touch({
        ...action.component,
        arcIntensity: action.component.type === "currentArcState" ? normalizeArcIntensity(action.component.arcIntensity) : undefined,
      })) });
    case "DELETE_COMPONENT":
      return touchAdventure(state, { components: deleteById(state.components, action.componentId) });
    case "ACTIVATE_COMPONENT":
      return touchAdventure(state, { components: updateById(state.components, action.componentId, (item) => touch({ ...item, active: true })) });
    case "DEACTIVATE_COMPONENT":
      return touchAdventure(state, { components: updateById(state.components, action.componentId, (item) => touch({ ...item, active: false })) });
    case "PIN_COMPONENT":
      return touchAdventure(state, { components: updateById(state.components, action.componentId, (item) => touch({ ...item, pinned: true })) });
    case "UNPIN_COMPONENT":
      return touchAdventure(state, { components: updateById(state.components, action.componentId, (item) => touch({ ...item, pinned: false })) });
    case "UPDATE_COMPONENT":
      if (action.patch.type && isArcComponent(action.patch.type)
        && state.components.some(c => c.type === action.patch.type && c.id !== action.componentId)) return state;
      return touchAdventure(state, {
        components: updateById(state.components, action.componentId, item => {
          if (item.type === "authorNote") return item;
          const patch = mergePatch<ComponentEntry>(item, action.patch);
          if (!isArcComponent(item.type) && !isArcComponent(patch.type)) return patch;
          return { ...patch, arcIntensity: patch.type === "currentArcState" ? normalizeArcIntensity(patch.arcIntensity) : undefined };
        }),
      });
    case "APPLY_COMPONENT_UPDATE": {
      const target = state.components.find((component) => component.id === action.componentId);
      if (!target || target.type === "authorNote" || isArcComponent(target.type)) return state;
      const basePatch: Partial<Adventure> = {
        components: updateById(state.components, action.componentId, (item) =>
          recordComponentMemoryUpdate(item, { ...item, content: action.content }, { source: "aiMemoryUpdate", operation: "replace" }),
        ),
      };
      // Replaced text stays in component update history. Removal is not evidence of an event.
      return touchAdventure(state, basePatch);
    }
    case "REORDER_COMPONENT":
      return touchAdventure(state, { components: moveByPriority(state.components, action.componentId, action.direction) });
    case "IMPORT_STORY_CARDS": {
      const incoming = action.storyCards.map(migrateStoryCard);
      const ids = new Set(incoming.map(card => card.id));
      if (ids.size !== incoming.length) return state;
      const merged = new Map(state.storyCards.map(card => [card.id, card]));
      for (const card of incoming) merged.set(card.id, touch(card));
      const finalCards = [...merged.values()];
      if (incoming.some(card => relationshipWriteError(finalCards, state.storyCards.find(previous => previous.id === card.id), card))) return state;
      if (finalCards.some(card => card.type === "relationship" && Array.isArray(card.relationship?.characterIds)
        && card.relationship.characterIds.some(id => ids.has(id)) && relationshipCardError(finalCards, card))) return state;
      return touchAdventure(state, { storyCards: finalCards });
    }
    case "UPSERT_STORY_CARD": {
      const card = migrateStoryCard(action.storyCard);
      const previous = state.storyCards.find(candidate => candidate.id === card.id);
      if (relationshipWriteError(state.storyCards, previous, card)) return state;
      return touchAdventure(state, { storyCards: settleCardLinks(upsertById(state.storyCards, touch(card)), card.id) });
    }
    case "DELETE_STORY_CARD":
      if (state.storyCards.some(card => card.id === action.storyCardId && card.type === "character")
        && linkedRelationships(state.storyCards, action.storyCardId).length) return state;
      return touchAdventure(state, { storyCards: removeCardLinks(deleteById(state.storyCards, action.storyCardId), action.storyCardId) });
    case "ACTIVATE_STORY_CARD": {
      const card = state.storyCards.find(candidate => candidate.id === action.storyCardId);
      if (card && relationshipCardError(state.storyCards, card)) return state;
      return touchAdventure(state, { storyCards: updateById(state.storyCards, action.storyCardId, (item) => touch({ ...item, active: true })) });
    }
    case "DEACTIVATE_STORY_CARD":
      return touchAdventure(state, { storyCards: updateById(state.storyCards, action.storyCardId, (item) => touch({ ...item, active: false })) });
    case "PIN_STORY_CARD":
      return touchAdventure(state, { storyCards: updateById(state.storyCards, action.storyCardId, (item) => touch({ ...item, pinned: true })) });
    case "UNPIN_STORY_CARD":
      return touchAdventure(state, { storyCards: updateById(state.storyCards, action.storyCardId, (item) => touch({ ...item, pinned: false })) });
    case "UPDATE_STORY_CARD": {
      const previous = state.storyCards.find(card => card.id === action.storyCardId);
      if (!previous) return state;
      if (Object.keys(action.patch).length === 1 && Object.hasOwn(action.patch, "autonomousDevelopment")) {
        if (previous.type === "lore") return state;
        return touchAdventure(state, { storyCards: updateById(state.storyCards, action.storyCardId,
          card => touch({ ...card, autonomousDevelopment: action.patch.autonomousDevelopment === true })) });
      }
      if (Object.keys(action.patch).length === 1 && Object.hasOwn(action.patch, "autonomousFrequency")) {
        if (previous.type === "lore") return state;
        return touchAdventure(state, { storyCards: updateById(state.storyCards, action.storyCardId,
          card => touch({ ...card, autonomousFrequency: normalizeAutonomousFrequency(action.patch.autonomousFrequency) })) });
      }
      const patched = mergePatch<StoryCard>(previous, action.patch);
      if (patched.type === "lore" && previous.lore?.autonomous) {
        patched.lore = { ...(patched.lore ?? previous.lore), autonomous: previous.lore.autonomous };
      }
      const next = migrateStoryCard(previous.eventMemory ? { ...patched, memoryMode: "historical", autoUpdate: false } : patched);
      if (relationshipWriteError(state.storyCards, previous, next)) return state;
      return touchAdventure(state, { storyCards: settleCardLinks(updateById(state.storyCards, action.storyCardId, () => next), action.storyCardId) });
    }
    case "APPLY_STORY_CARD_UPDATE":
      if (state.storyCards.some(card => card.id === action.storyCardId && (card.type === "relationship" || card.lore?.autonomous))) return state;
      if (action.content === undefined && (!action.patch || Object.keys(action.patch).length === 0)) return state;
      return touchAdventure(state, {
        storyCards: updateById(state.storyCards, action.storyCardId, (item) => {
          const stripped = action.content !== undefined ? stripLeadingCardTitle(item.title, action.content) : item.content;
          const content = action.content !== undefined
            ? appendCardContent(item.content, stripped)
            : stripped;
          const source = [...state.messages].reverse().find(message => message.role === "assistant");
          const time = state.storyClock?.origin === "established" ? state.storyClock.current : undefined;
          const lore = item.type === "lore" ? mergeLoreMetadata(item.lore, {
            status: item.lore?.status ?? "unresolved", sourceMessageIds: source ? [source.id] : [],
            ...(time ? { occurredAt: time, lastChangedAt: time } : {}),
          }) : item.lore;
          return recordStoryCardMemoryUpdate(
            item,
            guardStoryCard({ ...item, ...action.patch, autonomousDevelopment: item.autonomousDevelopment, content, lore }),
            { source: "aiMemoryUpdate", operation: action.content !== undefined ? "append" : "patch", sourceTurnId: source?.id },
          );
        }),
      });
    case "MARK_STORY_CARD_UPDATED":
      // Approval-gated auto-updates carry the proposal id that justified starting the
      // cooldown. If proposal dedupe rejected that candidate, do not pretend the card
      // was updated and postpone the next useful review.
      if (action.proposalId && !state.activeState.memoryProposals.some((proposal) => proposal.id === action.proposalId)) {
        return state;
      }
      return touchAdventure(state, {
        storyCards: updateById(state.storyCards, action.storyCardId, (item) => touch({ ...item, lastAutoUpdateTurn: action.turn })),
      });
    case "MARK_COMPONENT_UPDATED":
      return touchAdventure(state, {
        components: updateById(state.components, action.componentId, (item) => touch({ ...item, lastAutoUpdateTurn: action.turn })),
      });
    case "REORDER_STORY_CARD":
      return touchAdventure(state, { storyCards: moveByPriority(state.storyCards, action.storyCardId, action.direction) });
    case "UPSERT_BRAIN":
      return touchAdventure(state, { brains: upsertById(state.brains, touch(action.brain)) });
    case "REORDER_BRAIN": {
      const ids = orderedBrains(state).map(brain => brain.id);
      const index = ids.indexOf(action.brainId);
      const neighbor = action.neighborId ? ids.indexOf(action.neighborId) : index + (action.direction === "up" ? -1 : 1);
      if (index < 0 || neighbor < 0 || neighbor >= ids.length || (action.direction === "up" ? neighbor >= index : neighbor <= index)) return state;
      [ids[index], ids[neighbor]] = [ids[neighbor], ids[index]];
      return touchAdventure(state, { activeState: { ...state.activeState, brainOrder: ids } });
    }
    case "DELETE_BRAIN":
      return touchAdventure(state, { brains: deleteById(state.brains, action.brainId) });
    case "ACTIVATE_BRAIN":
      return touchAdventure(state, { brains: updateById(state.brains, action.brainId, (item) => touch({ ...item, active: true })) });
    case "DEACTIVATE_BRAIN":
      return touchAdventure(state, { brains: updateById(state.brains, action.brainId, (item) => touch({ ...item, active: false })) });
    case "PIN_BRAIN":
      return touchAdventure(state, { brains: updateById(state.brains, action.brainId, (item) => touch({ ...item, pinned: true })) });
    case "UNPIN_BRAIN":
      return touchAdventure(state, { brains: updateById(state.brains, action.brainId, (item) => touch({ ...item, pinned: false })) });
    case "UPDATE_BRAIN":
      return touchAdventure(state, {
        brains: updateById(state.brains, action.brainId, (item) => mergePatch<BrainEntry>(item, action.patch)),
      });
    case "APPEND_BRAIN_STATE":
      return touchAdventure(state, {
        brains: updateById(state.brains, action.brainId, (item) => updateBrainField(item, action.field, action.text, "append")),
      });
    case "REPLACE_BRAIN_STATE":
      return touchAdventure(state, {
        brains: updateById(state.brains, action.brainId, (item) => updateBrainField(item, action.field, action.text, "replace")),
      });
    case "APPLY_BRAIN_UPDATE": {
      const target = state.brains.find((brain) => brain.id === action.brainId);
      if (!target) return state;
      const basePatch: Partial<Adventure> = {
        brains: updateById(state.brains, action.brainId, (item) =>
          applyBrainUpdate(item, action.patch, action.mode, action.turn, action.preview),
        ),
      };
      const outgoing = outgoingBrainFieldProposalsForReplacement(state, target, action.patch, action.mode, String(action.turn ?? state.activeState.turn));
      const companionResult = applyCompanionMemoryProposals(state, basePatch, outgoing);
      return touchAdventure(state, {
        ...companionResult.patch,
        ...(companionResult.proposals.length > 0
          ? {
              activeState: {
                ...state.activeState,
                memoryProposals: [...companionResult.proposals, ...state.activeState.memoryProposals],
              },
            }
          : {}),
      });
    }
    case "UPSERT_TRIGGER_RULE":
      return touchAdventure(state, { triggerRules: upsertById(state.triggerRules, touch(action.triggerRule)) });
    case "DELETE_TRIGGER_RULE":
      return touchAdventure(state, { triggerRules: deleteById(state.triggerRules, action.triggerRuleId) });
    case "UPDATE_TRIGGER_RULE":
      return touchAdventure(state, {
        triggerRules: updateById(state.triggerRules, action.triggerRuleId, (item) => mergePatch<TriggerRule>(item, action.patch)),
      });
    case "MARK_TRIGGER_FIRED":
      return touchAdventure(state, {
        triggerRules: updateById(state.triggerRules, action.triggerRuleId, (item) => touch({ ...item, lastFiredTurn: action.turn })),
      });
    case "LOG_TRIGGER_FIRE":
      if (!MEMORY_DEBUG_LOGGING) return state;
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          triggerLog: [action.entry, ...state.activeState.triggerLog].slice(0, 200),
        },
      });
    case "RECORD_MEMORY_DIAGNOSTIC":
      if (!MEMORY_DEBUG_LOGGING) return state;
      return touchAdventure(state, { activeState: { ...state.activeState,
        memoryDiagnostics: [...(state.activeState.memoryDiagnostics ?? []), action.entry].slice(-600) } });
    case "LOG_EVALUATION_RESULT":
      if (!MEMORY_DEBUG_LOGGING) return state;
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          evaluationLog: [action.entry, ...state.activeState.evaluationLog].slice(0, 100),
        },
      });
    case "FORCE_INCLUDE_NEXT_TURN":
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          forceIncludeNextTurn: [
            ...state.activeState.forceIncludeNextTurn.filter(
              (entry) => !(entry.targetType === action.targetType && entry.targetId === action.targetId),
            ),
            {
              id: createId("force"),
              targetType: action.targetType,
              targetId: action.targetId,
              expiresTurn: state.activeState.turn + 1,
              createdAt: nowIso(),
            },
          ],
        },
      });
    case "ADD_RAW_IMPORT":
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          rawImports: [action.rawImport, ...state.activeState.rawImports],
        },
      });
    case "UPDATE_RAW_IMPORT":
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          rawImports: updateById(state.activeState.rawImports, action.rawImportId, (entry) =>
            touch({ ...entry, ...action.patch } as RawImportEntry),
          ),
        },
      });
    case "DELETE_RAW_IMPORT":
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          rawImports: deleteById(state.activeState.rawImports, action.rawImportId),
        },
      });
    case "ADD_MEMORY_PROPOSAL": {
      // A private reaction is released only by successful approval of its parent event.
      if (action.proposal.autonomousThoughtOrigin) return state;
      let clean = sanitizeProposal(routedProposal(state, action.proposal));
      const suppressed = (reason: string, proposalId?: string) => !MEMORY_DEBUG_LOGGING ? state : adventureReducer(state, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
        id: createId("decision"), sourceId: action.proposal.sourceTurnId ?? "unknown", createdAt: nowIso(),
        stage: "reducer", outcome: "candidate_suppressed", reason, proposalId,
        candidate: { kind: action.proposal.storyCardType ?? action.proposal.proposedType, title: action.proposal.title, content: action.proposal.content.slice(0, 4000), evidence: (action.proposal.sourceText ?? "").slice(0, 4000), rationale: (action.proposal.rationale ?? "").slice(0, 600) },
      } });
      if (!clean) return suppressed("Proposal sanitization rejected the candidate.");
      if (clean.lore?.autonomous && (placementValidationError(state, clean) || !clean.evaluationSource || clean.status !== "pending"))
        return suppressed("Autonomous Lore requires a validated generation-context binding.");
      const relationError = relationshipProposalError(state, clean);
      if (relationError) return suppressed(relationError);
      if (clean.storyCardType === "relationship") {
        if (!clean.userInitiated && !clean.placementValidation) return suppressed("Relationship extraction requires validated participant-aware placement.");
        if (proposalCoverage(state, clean)) return suppressed("Relationship fact already recorded or considered.");
        clean = reconcileRelationshipCreate(state, clean);
        if (clean.manualDraft && !clean.manualDraft.oneClickUpdate) return touchAdventure(state, { activeState: { ...state.activeState,
          memoryProposals: [{ ...clean, status: "pending", requiresReview: true }, ...state.activeState.memoryProposals] } });
        clean.requiresReview = storyCardMustBeReviewed(state, clean) || Boolean(placementValidationError(state, clean));
        const next = touchAdventure(state, { activeState: { ...state.activeState,
          memoryProposals: [{ ...clean, status: "pending" }, ...state.activeState.memoryProposals] } });
        return storyCardAutoApprovalBlockers(next, clean).length === 0
          ? adventureReducer(next, { type: "APPROVE_MEMORY_PROPOSAL", proposalId: clean.id, automatic: true }) : next;
      }
      // A deliberate authoring request is a reviewable draft, not an automatic candidate.
      // Preserve explicit CREATE/target choices and allow the author to revise a prior draft.
      // A card's Update Now button follows the adventure's auto-approve switches.
      if (clean.userInitiated && clean.manualDraft) {
        const oneClick = clean.manualDraft.oneClickUpdate === true;
        if (oneClick && proposalCoverage(state, clean)) return suppressed("Factual delta already recorded or considered.");
        clean = { ...clean, status: "pending", requiresReview: !oneClick };
        const next = touchAdventure(state, { activeState: { ...state.activeState,
          memoryProposals: [clean, ...state.activeState.memoryProposals] } });
        return oneClick && storyCardAutoApprovalBlockers(next, clean).length === 0
          ? adventureReducer(next, { type: "APPROVE_MEMORY_PROPOSAL", proposalId: clean.id, automatic: true }) : next;
      }
      if (clean.proposedType === "storyCard" && clean.evaluationSource && clean.placementValidation && !placementValidationError(state, clean)) {
        clean = routeDatedLoreProposal(state, clean);
        const validation = clean.placementValidation!;
        clean = bindPlacement(state, clean, { ...validation, kind: clean.targetId ? "append" : "create" }, validation.sources.map(s => s.id));
        clean.evaluationSource = { ...clean.evaluationSource!, target: clean.placementValidation?.target };
      }
      // Other automatic processing conflicts remain available for explicit manual review.
      delete clean.approvalFeedback;
      const comparableProposals = state.activeState.memoryProposals.filter(proposal => !proposal.storyCardReview || suggestionSourceValid(state, proposal)
        || (!state.messages.some(message => message.id === proposal.storyCardReview!.sourceMessageId)
          && proposal.storyCardReview.sourceMessageId === clean.storyCardReview?.sourceMessageId && proposal.storyCardReview.sourceContent === clean.storyCardReview.sourceContent));
      if (clean.proposedType === "storyCard") {
        clean.requiresReview = storyCardMustBeReviewed(state, clean) || Boolean(placementValidationError(state, clean));
        const duplicate = comparableProposals.find(proposal => equivalentStoryCardSuggestions(proposal, clean));
        if (duplicate) {
          if (duplicate.status !== "pending") return suppressed("Equivalent suggestion already reviewed: " + duplicate.status, duplicate.id);
          const merged = mergeStoryCardSuggestions(duplicate, clean);
          const next = touchAdventure(state, { activeState: { ...state.activeState,
            memoryProposals: state.activeState.memoryProposals.map(proposal => proposal.id === duplicate.id ? merged : proposal) } });
          return storyCardAutoApprovalBlockers(next, merged).length === 0
            ? adventureReducer(next, { type: "APPROVE_MEMORY_PROPOSAL", proposalId: merged.id, automatic: true }) : next;
        }
      }
      if (Boolean(clean.eventMemory) && !clean.targetId && [...state.storyCards.filter(isHistoricalLore), ...state.activeState.memoryProposals.filter(p => Boolean(p.eventMemory))].some(c => sameEventMemory(c, clean))) return suppressed("Duplicate historical event already recorded.");
      if (proposalCoverage(state, clean)) return suppressed("Factual delta already recorded or considered.");

      if (clean.proposedType === "storyCard" && !clean.targetId && !clean.lore?.autonomous && !(clean.storyCardType === "lore" && loreEventDateKey(clean))) {
        clean.title = uniqueStoryCardTitle(state, clean.title, clean.storyCardType ?? "lore");
        if (clean.placementValidation) clean.placementValidation = { ...clean.placementValidation, fingerprint: placementFingerprint(clean) };
      }

      const loreQuality = clean.proposedType === "storyCard" && clean.storyCardType === "lore" && !clean.storyCardPatch
        ? loreNovelty(state, clean) : undefined;
      if (loreQuality && loreQuality.status !== "new") {
        clean.requiresReview = true;
        clean.rationale += " " + loreQuality.reason;
      }
      // Dedup: drop a proposal that duplicates one already pending, one the user already
      // dismissed (rejected/ignored), or a NEW story card whose title already exists as a card.
      // Without this, the model re-suggesting the same entity each turn spawns a fresh duplicate —
      // including resurrecting suggestions the user has already said no to.
      const normTitle = normalizeProposalTitle(clean.title);
      const isUpdate = clean.appendContent === true;
      const targetStoryCard = clean.proposedType === "storyCard" && clean.targetId
        ? state.storyCards.find((card) => card.id === clean.targetId)
        : undefined;
      const hasMemoryPatch =
        Boolean(clean.storyCardPatch && Object.keys(clean.storyCardPatch).length > 0) ||
        Boolean(clean.componentPatch && Object.keys(clean.componentPatch).length > 0);
      const matchesTarget = (p: MemoryProposal) =>
        p.proposedType === clean.proposedType &&
        normalizeProposalTitle(p.title) === normTitle &&
        (p.targetId ?? "") === (clean.targetId ?? "");
      const duplicatesPending = clean.storyCardType !== "lore" && comparableProposals.some((p) => p.status === "pending" && matchesTarget(p)
        && (!clean.evaluationSource || p.content === clean.content)
        && (!clean.storyCardReview || equivalentStoryCardSuggestions(p, clean)));
      // A dismissed new-card suggestion should not come back every turn. Targeted updates are
      // different: a Brain or Story Card keeps evolving, so rejecting one revision must not mute
      // every later revision for that target. Only suppress a targeted update when its content is
      // the same or substantially duplicates the dismissed revision.
      const duplicatesDismissed =
        clean.storyCardType !== "lore" && comparableProposals.some((p) =>
          (p.status === "rejected" || p.status === "ignored") &&
          matchesTarget(p) &&
          (!clean.storyCardReview || equivalentStoryCardSuggestions(p, clean)) &&
          (
            !clean.targetId ||
            contentLooksDuplicate(p.content, clean.content) ||
            normalizedReplacementContent(p.content) === normalizedReplacementContent(clean.content)
          )
        );
      const duplicatesCard =
        clean.storyCardType !== "lore" && clean.proposedType === "storyCard" &&
        !clean.targetId &&
        !(clean.requiresReview && clean.storyCardReview?.targetCandidates.length) &&
        state.storyCards.some((c) => c.type !== "relationship" && normalizeProposalTitle(c.title) === normTitle);
      // Similarity can deduplicate event retellings, but must not merge distinct character identities.
      const duplicatesStoryCardContent = clean.proposedType === "storyCard" && clean.storyCardType !== "character" && clean.storyCardType !== "lore"
        && !isUpdate && !clean.targetId && comparableProposals.some(p =>
          p.proposedType === "storyCard" && p.storyCardType !== "relationship" && p.storyCardType !== "character" && !p.targetId && contentLooksDuplicate(p.content, clean.content));
      const duplicatesExistingCardContent = clean.proposedType === "storyCard" && clean.storyCardType !== "character" && clean.storyCardType !== "lore"
        && !isUpdate && !clean.targetId && state.storyCards.some(c => c.type !== "relationship" && c.type !== "character" && contentLooksDuplicate(c.content, clean.content));
      const duplicatesExistingTargetContent =
        clean.storyCardType !== "lore" && clean.proposedType === "storyCard" &&
        isUpdate &&
        !hasMemoryPatch &&
        Boolean(targetStoryCard) &&
        (
          contentLooksDuplicate(targetStoryCard?.content ?? "", clean.content) ||
          normalizedReplacementContent(targetStoryCard?.content ?? "").includes(normalizedReplacementContent(clean.content))
        );
      const duplicatesCurrentPressure =
        clean.proposedType === "plotPressureUpdate" &&
        !hasMemoryPatch &&
        state.components.some(
          (component) =>
            component.type === "activePressure" &&
            (component.id === clean.targetId || !clean.targetId) &&
            normalizedReplacementContent(component.content) === normalizedReplacementContent(clean.content),
        );
      if (duplicatesPending || duplicatesDismissed || duplicatesCard || duplicatesStoryCardContent || duplicatesExistingCardContent || duplicatesExistingTargetContent || duplicatesCurrentPressure) return suppressed(
        duplicatesPending ? "Duplicate pending proposal" : duplicatesDismissed ? "Duplicate rejected or ignored proposal" : duplicatesCard ? "Story Card title already exists" : duplicatesStoryCardContent ? "Duplicate proposal content" : duplicatesExistingCardContent ? "Duplicate existing Story Card content" : duplicatesExistingTargetContent ? "Target already contains this content" : "Current pressure already contains this content");
      const autoApprove = clean.proposedType === "storyCard" ? storyCardAutoApprovalBlockers(state, clean).length === 0
        : !placementValidationError(state, clean) && suggestionSourceValid(state, clean) && shouldAutoApprove(state, clean);
      if (clean.lore?.autonomous) {
        const next = touchAdventure(state, { activeState: { ...state.activeState,
          memoryProposals: [clean, ...state.activeState.memoryProposals] } });
        return autoApprove && !clean.requiresReview
          ? adventureReducer(next, { type: "APPROVE_MEMORY_PROPOSAL", proposalId: clean.id, automatic: true }) : next;
      }
      if (autoApprove && !clean.requiresReview && !(clean.proposedType === "storyCard" && clean.storyCardType === "lore"
        && !clean.targetId && state.storyCards.some(card => card.lore?.autonomous && loreSubjectKey(card) === loreSubjectKey(clean)
          && (!loreEventDateKey(clean) || sameLoreEventDate(card, clean))))) {
        const approved = updateMemoryProposal(clean, { status: "approved" });
        const applied = applyApprovedMemoryProposal(state, approved);
        return touchAdventure(state, {
          ...applied,
          activeState: {
            ...state.activeState,
            memoryProposals: [approved, ...state.activeState.memoryProposals],
          },
        });
      }
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          memoryProposals: [clean, ...state.activeState.memoryProposals],
        },
      });
    }
    case "UPDATE_MEMORY_PROPOSAL": {
      const current = state.activeState.memoryProposals.find(p => p.id === action.proposalId);
      if (!current || current.status === "approved" || (action.expectedFingerprint && action.expectedFingerprint !== placementFingerprint(current))) return state;
      if (autonomousEditChangesOrigin(current, action.patch)) return state;
      if (current.manualDraft && (action.patch.userInitiated !== undefined || action.patch.manualDraft !== undefined
        || action.patch.proposedType !== undefined && action.patch.proposedType !== current.proposedType
        || "targetId" in action.patch && action.patch.targetId !== current.targetId
        || action.patch.storyCardType !== undefined && action.patch.storyCardType !== current.storyCardType)) return state;
      if (action.patch.placementValidation && placementValidationError(state, { ...current, ...action.patch })) return state;
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          memoryProposals: updateById(state.activeState.memoryProposals, action.proposalId, (proposal) =>
            updateMemoryProposal(proposal, { ...action.patch, status: "pending" }),
          ),
        },
      });
    }
    case "APPROVE_MEMORY_PROPOSAL": {
      const existing = state.activeState.memoryProposals.find((proposal) => proposal.id === action.proposalId);
      if (!existing || existing.status === "approved") return state;
      if (existing.autonomousThoughtOrigin) {
        if (existing.status !== "pending" || autonomousEditChangesOrigin(existing, action.editedProposal)) return state;
        const proposal = proposalWithEdits(existing, action.editedProposal);
        const origin = existing.autonomousThoughtOrigin;
        const destination = resolveAutonomousThoughtBrain(state, origin.characterCardId);
        if (action.automatic && (!destination.automatic || !shouldAutoApprove(state, proposal))) return state;
        const error = autonomousThoughtApprovalError(state, proposal);
        const patch = autonomousThoughtPatch(proposal);
        if (error || !patch || !destination.card) return action.automatic ? state : touchAdventure(state, {
          activeState: { ...state.activeState, memoryProposals: updateById(state.activeState.memoryProposals, existing.id,
            entry => ({ ...entry, approvalFeedback: error ?? "Invalid private thought." })) },
        });
        const brain = destination.brain ?? makeBrain({ characterName: destination.card.title, linkedStoryCardId: destination.card.id,
          triggers: [...new Set([destination.card.title, ...destination.card.keys])], source: "generated" });
        const key = autonomousThoughtKey(origin.loreCardId, origin.characterCardId);
        const turn = state.messages.find(message => message.id === proposal.sourceTurnId)?.memoryEvaluation?.turn ?? state.activeState.turn;
        patch.thoughts[key] = turn + " → " + patch.thoughts[key].trim();
        const prepared = destination.brain ? state : { ...state, brains: [...state.brains, brain] };
        const update = applyAIMemoryUpdate(prepared, [{ type: "brainPatch", brainId: brain.id, patch, mode: "append",
          turn: state.activeState.turn, preview: JSON.stringify(patch) }]);
        const actionToApply = update.actions[0];
        if (!actionToApply) return state;
        const updated = adventureReducer(prepared, actionToApply);
        return touchAdventure(updated, { activeState: { ...updated.activeState,
          memoryProposals: updateById(updated.activeState.memoryProposals, existing.id,
            () => updateMemoryProposal(proposal, { status: "approved", approvalFeedback: "Approved — private thought saved." })) } });
      }
      // Reviewers can approve the displayed draft after edits or regeneration.
      // Background approvals still require matching source evidence and placement.
      if (action.automatic && existing.manualDraft && !existing.manualDraft.oneClickUpdate) return state;
      if (action.automatic && existing.proposedType === "storyCard" && existing.status !== "pending") return state;
      if (action.automatic && (existing.proposedType === "storyCard" ? storyCardAutoApprovalBlockers(state, existing).length > 0
        : (!suggestionSourceValid(state, existing) || existing.requiresReview
        || !shouldAutoApprove(state, existing)
        || state.storyCards.some(card => card.id === existing.targetId && card.protected)))) return state;
      const fail = (reason: string) => touchAdventure(state, { activeState: { ...state.activeState,
        memoryProposals: state.activeState.memoryProposals.map(p => p.id === existing.id
          ? { ...p, approvalFeedback: `Unable to apply — ${reason}` } : p) } });
      if (autonomousEditChangesOrigin(existing, action.editedProposal)) return fail("autonomous generation provenance and destination are fixed.");
      const draft = { ...proposalWithEdits(existing, action.editedProposal), ...(existing.manualDraft ? { manualDraft: existing.manualDraft, userInitiated: true } : {}) };
      const relationError = relationshipProposalError(state, draft);
      if (relationError) return fail(relationError);
      const reconciled = reconcileRelationshipCreate(state, draft);
      if (reconciled !== draft && !proposalCoverage(state, draft, false)) {
        return touchAdventure(state, { activeState: { ...state.activeState, memoryProposals: state.activeState.memoryProposals.map(p =>
          p.id === draft.id ? { ...reconciled, approvalFeedback: "Review and approve the updated append destination." } : p) } });
      }
      if (existing.manualDraft) {
        if (typeof draft.content !== "string" || !draft.content.trim() || typeof draft.title !== "string" || !draft.title.trim())
          return fail("a draft needs a non-empty title and body.");
        if (!draft.userInitiated || draft.proposedType !== existing.proposedType || draft.targetId !== existing.targetId)
          return fail("the draft destination changed. Generate a fresh suggestion for that destination.");
        const target = draft.proposedType === "componentDraft"
          ? state.components.find(c => c.id === draft.targetId && c.type === existing.manualDraft?.componentType)
          : state.storyCards.find(c => c.id === draft.targetId && c.type === existing.storyCardType);
        if (draft.targetId && (!target || draftTargetFingerprint(target) !== existing.manualDraft.targetSnapshot))
          return fail("destination changed since this draft was generated. Generate a fresh suggestion using the current destination.");
        if (draft.proposedType === "componentDraft" && !draft.targetId && existing.manualDraft.componentType
          && SINGLETON_DRAFT_TYPES.has(existing.manualDraft.componentType) && state.components.some(c => c.type === existing.manualDraft?.componentType))
          return fail("this component now exists. Generate an update for the existing component.");
        if (draft.proposedType === "componentDraft" && !["always", "triggered", "manual", "systemSuggested"].includes(draft.manualDraft?.inclusionPolicy ?? "always"))
          return fail("unsupported component inclusion policy.");
        if (draft.proposedType === "storyCard" && draft.storyCardType !== "relationship" && !draft.targetId
          && state.storyCards.some(c => normalizeProposalTitle(c.title) === normalizeProposalTitle(draft.title)))
          return fail("a Story Card with this title exists. Change the draft title or generate an update for that card.");
      }

      if (typeof draft.content !== "string" || typeof draft.title !== "string"
        || !Array.isArray(draft.suggestedTriggers) || draft.suggestedTriggers.some(key => typeof key !== "string"))
        return action.automatic ? state : fail("content, title and trigger keys have invalid data types.");
      for (const patch of [draft.storyCardPatch, draft.componentPatch]) {
        if (!patch) continue;
        if (typeof patch !== "object" || Array.isArray(patch)) return fail("memory patch must be an object.");
        const reference = draft.storyCardPatch === patch ? makeStoryCard({ title: "", content: "" }) : makeComponent({ title: "", content: "" });
        for (const [key, value] of Object.entries(patch)) {
          const expected = (reference as unknown as Record<string, unknown>)[key];
          if (key === "id" || key === "type" || key === "lore" || key === "relationship") return fail(`edit ${key} through the destination controls, not the patch.`);
          if (value !== undefined && expected !== undefined && (Array.isArray(expected)
            ? !Array.isArray(value) || value.some(item => typeof item !== "string") : typeof value !== typeof expected))
            return fail(`invalid ${key} in memory patch.`);
        }
      }
      let proposal = sanitizeProposal(draft);
      if (!proposal) return action.automatic ? state : fail("invalid structured memory content or unsupported memory type.");
      if (proposal.proposedType === "currentArcStateUpdate") {
        const arc = eligibleArc(state);
        if (!arc || arc.state.id !== proposal.targetId || !existing.arcReference || existing.arcReference !== arcReferenceState(state)
          || !existing.evaluationSource?.target || !suggestionSourceValid(state, existing))
          return action.automatic ? state : fail("Current Arc State, its Plan, or the story evidence changed.");
      }
      if ((proposal.proposedType === "currentArcStateUpdate" || proposal.manualDraft?.componentType === "currentArcState") && !arcStateSections(proposal.content)) {
        return action.automatic ? state : fail("use CURRENT DEVELOPMENTS first and COMPLETED DEVELOPMENTS second.");
      }
      if (action.automatic && proposal.evaluationSource && proposal.placementValidation && !placementValidationError(state, proposal)) {
        proposal = routeDatedLoreProposal(state, proposal);
        const validation = proposal.placementValidation!;
        proposal = bindPlacement(state, proposal, { ...validation, kind: proposal.targetId ? "append" : "create" }, validation.sources.map(s => s.id));
        proposal.evaluationSource = { ...proposal.evaluationSource!, target: proposal.placementValidation?.target };
      }
      if (loreCreateTitleConflict(state, proposal)) return fail(proposal.lore?.autonomous
        ? "an equivalent Story Card title or active CREATE suggestion already exists. Edit the event title if this is a distinct event."
        : "an equivalent Story Card title or active CREATE suggestion already exists. Select an existing card or edit the title.");
      if (!action.automatic && proposal.proposedType === "storyCard" && proposal.targetId
        && !state.storyCards.some(card => card.id === proposal.targetId)) return fail("destination card is missing. Select CREATE or an existing Story Card.");
      if (action.automatic && proposal.proposedType === "storyCard" && storyCardAutoApprovalBlockers(state, proposal).length) return state;
      if ((action.automatic || Boolean(proposal.targetId) || proposal.storyCardType === "relationship" || Boolean(proposal.lore?.autonomous)) && proposalCoverage(state, proposal, false)) {
        const next = touchAdventure(state, { activeState: { ...state.activeState,
          memoryProposals: state.activeState.memoryProposals.map(p => p.id === proposal.id ? { ...updateMemoryProposal(proposal, { status: "approved" }), approvalFeedback: "Approved — no new memory content." } : p) } });
        return adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: { id: createId("decision"), sourceId: proposal.sourceTurnId,
          createdAt: nowIso(), stage: "reducer", outcome: "candidate_suppressed", proposalId: proposal.id,
          reason: "Approval retained as a no-op: the latest destination already contains the complete reviewed factual delta." } });
      }
      if (action.automatic && proposal.proposedType === "storyCard" && proposal.storyCardType !== "relationship" && !proposal.targetId) {
        const collisions = state.storyCards.filter(c => c.type === (proposal.storyCardType ?? "lore") && loreSubjectKey(c) === loreSubjectKey(proposal)
          && (!(proposal.storyCardType === "lore" && loreEventDateKey(proposal)) || sameLoreEventDate(c, proposal)));
        if (collisions.length) {
          const next = touchAdventure(state, { activeState: { ...state.activeState, memoryProposals: state.activeState.memoryProposals.map(p => p.id === proposal.id
            ? { ...proposal, requiresReview: true, placementValidation: undefined,
              rationale: "An equivalent Story Card title now exists. Choose a destination explicitly or edit the title before approval.",
              ...(proposal.storyCardReview ? { storyCardReview: { ...proposal.storyCardReview, candidateOnly: true, targetCandidates: collisions.map(c => c.id) } } : {}) } : p) } });
          return adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: { id: createId("decision"), sourceId: proposal.sourceTurnId,
            createdAt: nowIso(), stage: "reducer", outcome: "validation_rejected", proposalId: proposal.id, failureCode: "memory_destination_required",
            reason: "Equivalent Story Card title now exists; explicit destination selection required. Draft and source history preserved." } });
        }
      }
      if (action.automatic && proposal.proposedType === "storyCard" && proposal.targetId && !proposal.storyCardPatch) {
        const target = state.storyCards.find(c => c.id === proposal.targetId);
        if (target && (proposal.storyCardType === "lore" ? loreNovelty(state, proposal, false).status === "overlap" : hasFactOverlap(proposal.content, target.content))) {
          const next = touchAdventure(state, { activeState: { ...state.activeState, memoryProposals: state.activeState.memoryProposals.map(p =>
            p.id === proposal.id ? { ...proposal, requiresReview: true, placementValidation: undefined,
              rationale: "The destination now overlaps part of this draft. Edit the repeated information before approval. " + proposal.rationale } : p) } });
          return adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: { id: createId("decision"), sourceId: proposal.sourceTurnId,
            createdAt: nowIso(), stage: "reducer", outcome: "validation_rejected", proposalId: proposal.id, failureCode: "memory_overlap_review_required",
            reason: "The destination now overlaps part of this draft. Edit/regenerate and revalidate the remaining claim before approval; the reviewed draft was preserved." } });
        }
      }
      const placementError = placementValidationError(state, proposal);
      if (action.automatic && placementError) return adventureReducer(state, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: { id: createId("decision"), sourceId: proposal.sourceTurnId,
        createdAt: nowIso(), stage: "reducer", outcome: "validation_rejected", reason: placementError, proposalId: proposal.id, failureCode: "memory_placement_required" } });
      if (action.automatic && proposal.storyCardReview && proposal.targetId) {
        const target = state.storyCards.find(card => card.id === proposal.targetId);
        if (!target) return state;

      }
      const approved = updateMemoryProposal(proposal, { status: "approved" });
      const applied = applyApprovedMemoryProposal(state, approved, !action.automatic);
      if (approved.storyCardType === "relationship" && !applied.storyCards) return fail("the relationship update could not be applied.");
      if (approved.lore?.autonomous && !applied.storyCards) return fail("the autonomous Lore card could not be created.");
      approved.approvalFeedback = Object.entries(applied).some(([key, value]) => JSON.stringify(state[key as keyof Adventure]) !== JSON.stringify(value))
        ? "Approved — memory updated." : "Approved — no new memory content.";
      const event = approved.lore?.autonomous && approved.autonomousThoughtDrafts?.length
        ? applied.storyCards?.find(card => !state.storyCards.some(previous => previous.id === card.id))
        : undefined;
      const children: MemoryProposal[] = [];
      if (event) {
        const knownTo = event.lore?.knownTo ?? [];
        const edited = approved.autonomousThoughtEventFingerprint !== autonomousEventFingerprint(approved.content, knownTo);
        const eventFingerprint = autonomousEventFingerprint(event.content, knownTo);
        const seen = new Set(state.activeState.memoryProposals.flatMap(proposal => {
          const origin = proposal.autonomousThoughtOrigin;
          return origin?.loreCardId === event.id ? [origin.characterCardId] : [];
        }));
        if (!edited) for (const draft of approved.autonomousThoughtDrafts!) {
          if (!validAutonomousThoughtDraft(state, draft, event.content, knownTo) || seen.has(draft.characterCardId)) continue;
          seen.add(draft.characterCardId);
          const card = state.storyCards.find(card => card.id === draft.characterCardId)!;
          const key = autonomousThoughtKey(event.id, card.id);
          children.push({
            id: createId("proposal"), title: card.title, content: JSON.stringify({ thoughts: { [key]: draft.thought } }),
            confidence: approved.confidence, proposedType: "brainUpdate", brainUpdateMode: "append", status: "pending", createdAt: nowIso(), updatedAt: nowIso(),
            sourceTurnId: approved.sourceTurnId, sourceText: draft.eventEvidence, suggestedTriggers: [],
            rationale: "Private reaction to an approved autonomous Lore event.",
            autonomousThoughtOrigin: { loreCardId: event.id, characterCardId: card.id, eventFingerprint,
              basis: draft.basis, eventEvidence: draft.eventEvidence },
          });
        }
        const skipped = approved.autonomousThoughtDrafts!.length - children.length;
        if (skipped) approved.approvalFeedback += edited
          ? " Private drafts were skipped because the event text or knowledge changed."
          : " Some private drafts no longer matched the event or recipient.";
      }
      let next = touchAdventure(state, {
        ...applied,
        activeState: {
          ...state.activeState,
          memoryProposals: [...children, ...state.activeState.memoryProposals.map(entry => entry.id === action.proposalId ? approved : entry)],
        },
      });
      for (const child of children) next = adventureReducer(next, { type: "APPROVE_MEMORY_PROPOSAL", proposalId: child.id, automatic: true });
      return next;
    }
    case "REJECT_MEMORY_PROPOSAL":
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          memoryProposals: updateById(state.activeState.memoryProposals, action.proposalId, (proposal) =>
            updateMemoryProposal(proposal, { status: "rejected" }),
          ),
        },
      });
    case "IGNORE_MEMORY_PROPOSAL":
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          memoryProposals: updateById(state.activeState.memoryProposals, action.proposalId, (proposal) =>
            updateMemoryProposal(proposal, { status: "ignored" }),
          ),
        },
      });
    case "SET_TOKEN_BUDGET_SETTINGS":
      return touchAdventure(state, { tokenBudgetSettings: action.settings });
    case "SET_SYSTEM_TRIGGER_SETTINGS":
      return touchAdventure(state, { systemTriggers: action.settings });
    case "SET_MODEL_CONFIG":
      return touchAdventure(state, { modelConfig: stripProviderKey(action.config) });
    case "SET_SEMANTIC_EVALUATION_SETTINGS":
      return touchAdventure(state, { semanticEvaluationSettings: action.settings });
    case "SET_MEMORY_AUTO_APPROVE":
      return touchAdventure(state, { memoryAutoApprove: normalizeMemoryAutoApproveSettings(action.settings) });
    case "SET_MEMORY_DETECTION_SETTINGS":
      return touchAdventure(state, { memoryDetectionSettings: action.settings });
    case "SET_STATE_FLAG":
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          stateFlags: { ...state.activeState.stateFlags, [action.key]: action.value },
        },
      });
    case "SET_RESPONSE_LENGTH_HINT":
      return touchAdventure(state, {
        activeState: { ...state.activeState, responseLengthHint: action.hint },
      });
    case "RECORD_API_CALL": {
      const calls = state.activeState.apiCalls ?? [];
      const previous = calls.find(call => call.id === action.record.id);
      // Ignore duplicate/out-of-order start notifications.
      if (previous && (action.record.status === "started" || previous.status !== "started")) return state;
      const record = action.record;
      const old = state.activeState.apiCallTotals?.[record.purpose]
        ?? { requests: 0, failedRequests: 0, unreportedUsage: 0, promptTokens: 0, completionTokens: 0 };
      const totals = { requests: old.requests + (previous ? 0 : 1),
        failedRequests: old.failedRequests + (record.status === "failed" ? 1 : 0),
        unreportedUsage: old.unreportedUsage + (record.status !== "started" && !record.usage ? 1 : 0),
        promptTokens: old.promptTokens + (record.usage?.promptTokens ?? 0),
        completionTokens: old.completionTokens + (record.usage?.completionTokens ?? 0) };
      return touchAdventure(state, { activeState: { ...state.activeState,
        apiCalls: [record, ...calls.filter(call => call.id !== record.id)],
        apiCallTotals: { ...state.activeState.apiCallTotals, [record.purpose]: totals } } });
    }
    case "MARK_MEMORY_SOURCE_QUIET": {
      const source = state.messages.find(message => message.id === action.sourceId);
      const evaluation = source?.memoryEvaluation;
      if (!evaluation || evaluation.status !== "pending" || evaluation.attempts !== 0 || evaluation.inlineQuiet) return state;
      const next = touchAdventure(state, { messages: state.messages.map(message => message.id === action.sourceId
        ? { ...message, memoryEvaluation: { ...evaluation, inlineQuiet: true } } : message) });
      return adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
        id: createId("decision"), sourceId: action.sourceId, createdAt: nowIso(), stage: "inline", outcome: "evaluation_queued",
        reason: action.reason === "unreadable_notes" ? "Inline notes were unreadable; source is quiet and waits for a quiet streak."
          : "Inline reply had no notes; source is quiet and waits for a quiet streak.",
      } });
    }
    case "RESOLVE_QUIET_MEMORY_SOURCES": {
      const boundary = state.messages.findIndex(message => message.id === action.beforeSourceId);
      if (boundary < 0) return state;
      const resolved = state.messages.slice(0, boundary).filter(message => message.role === "assistant"
        && message.memoryEvaluation?.inlineQuiet && message.memoryEvaluation.status === "pending" && message.memoryEvaluation.attempts === 0);
      if (!resolved.length) return state;
      const ids = new Set(resolved.map(message => message.id));
      let next = touchAdventure(state, { messages: state.messages.map(message => ids.has(message.id)
        ? { ...message, memoryEvaluation: { ...message.memoryEvaluation!, status: "complete" as const, inlineQuiet: undefined } } : message) });
      for (const message of resolved) next = adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
        id: createId("decision"), sourceId: message.id, createdAt: nowIso(), stage: "inline", outcome: "evaluation_completed",
        reason: "Quiet inline turn accepted as nothing to save.",
      } });
      return next;
    }
    case "COUNT_INLINE_MEMORY_OUTCOME": {
      const stats = state.activeState.inlineMemoryStats ?? { notes: 0, quiet: 0, unreadable: 0, fallbacks: 0, noStoryReasks: 0 };
      return touchAdventure(state, { activeState: { ...state.activeState,
        inlineMemoryStats: { ...stats, [action.outcome]: stats[action.outcome] + 1 } } });
    }
    case "SCHEDULE_AUTONOMOUS_SUBJECTS":
      return touchAdventure(state, { activeState: { ...state.activeState,
        autonomousNextDueTurn: { ...state.activeState.autonomousNextDueTurn,
          ...Object.fromEntries(action.entries.map(entry => [entry.storyCardId, Math.max(0, Math.floor(entry.nextDueTurn))])) } } });
    case "ADVANCE_MEMORY_RECOVERY_TURN":
      return touchAdventure(state, { activeState: { ...state.activeState,
        memoryRecoveryStoryTurn: (state.activeState.memoryRecoveryStoryTurn ?? 0) + 1 } });
    case "QUEUE_MEMORY_RECOVERY":
      return touchAdventure(state, { messages: state.messages.map(message => message.id === action.messageId
        ? { ...message, memoryRecovery: { turn: action.turn, status: "pending" as const } } : message) });
    case "CLAIM_MEMORY_RECOVERY":
      return touchAdventure(state, { activeState: { ...state.activeState, lastMemoryRecoveryAttemptTurn: action.turn,
        lastMemoryRecoveryAttemptKind: action.sources?.some(source => state.messages.find(message => message.id === source.id)?.memoryRecovery?.failures) ? "retry" : "fresh" },
        messages: state.messages.map(message => action.sources?.some(source => source.id === message.id && source.content === message.content) && message.memoryRecovery?.status === "pending"
          ? { ...message, memoryRecovery: { ...message.memoryRecovery, lastAttemptTurn: action.turn,
            nextEligibleTurn: action.turn + memoryRecoveryInterval(state) } } : message) });
    case "FAIL_MEMORY_RECOVERY":
      return touchAdventure(state, { messages: state.messages.map(message => {
        if (message.memoryRecovery?.status !== "pending" || !action.sources.some(source => source.id === message.id && source.content === message.content)) return message;
        const failures = (message.memoryRecovery.failures ?? 0) + 1;
        return { ...message, memoryRecovery: { ...message.memoryRecovery, failures,
          status: failures >= MEMORY_RECOVERY_MAX_FAILURES ? "quarantined" as const : "pending" as const,
          nextEligibleTurn: action.turn + memoryRecoveryInterval(state) * Math.min(8, 2 ** failures),
          batchLimit: Math.max(1, Math.floor(Math.min(message.memoryRecovery.batchLimit ?? 10, action.sources.length) / 2)),
          lastError: action.error } };
      }) });
    case "COMPLETE_MEMORY_RECOVERY": {
      if (action.dependencies?.some(source => !state.messages.some(message => message.id === source.id && message.content === source.content))) return state;
      // A deleted, edited or regenerated source invalidates this result, including queued results.
      if (!action.sources.every(source => state.messages.some(message => message.id === source.id
        && message.content === source.content && message.memoryRecovery?.status === "pending"))) return state;
      const next = action.actions.reduce(adventureReducer, state);
      const ids = new Set(action.sources.map(source => source.id));
      return touchAdventure(next, { messages: next.messages.map(message => ids.has(message.id) && message.memoryRecovery
        ? { ...message, memoryRecovery: { ...message.memoryRecovery, status: "complete" as const } } : message) });
    }
    case "ACCUMULATE_BACKGROUND_TOKENS":
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          backgroundTokenUsage: {
            promptTokens: (state.activeState.backgroundTokenUsage?.promptTokens ?? 0) + action.promptTokens,
            completionTokens: (state.activeState.backgroundTokenUsage?.completionTokens ?? 0) + action.completionTokens,
          },
        },
      });
    case "SET_NEXT_TURN_NOTE": {
      const timestamp = nowIso();
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          nextTurnNote: {
            ...defaultNextTurnNote(),
            ...(state.activeState.nextTurnNote ?? {}),
            ...action.note,
            createdAt: state.activeState.nextTurnNote?.createdAt ?? timestamp,
            updatedAt: timestamp,
          },
        },
      });
    }
    case "CLEAR_NEXT_TURN_NOTE":
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          nextTurnNote: defaultNextTurnNote(),
        },
      });
    case "CONSUME_NEXT_TURN_NOTE":
      if (!state.activeState.nextTurnNote?.expiresAfterUse) return state;
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          nextTurnNote: {
            ...state.activeState.nextTurnNote,
            content: "",
            active: true,
            updatedAt: nowIso(),
          },
        },
      });
    case "QUEUE_PENDING_UPDATE":
      return touchAdventure(state, {
        activeState: {
          ...state.activeState,
          pendingUpdates: [...state.activeState.pendingUpdates, action.update],
        },
      });
    case "FLUSH_PENDING_UPDATES": {
      const pendingUpdates = state.activeState.pendingUpdates;
      if (pendingUpdates.length === 0) return state;
      let next = touchAdventure(state, {
        activeState: {
          ...state.activeState,
          pendingUpdates: [],
        },
      });
      for (const pending of pendingUpdates) {
        for (const pendingAction of pending.actions) {
          if (pendingAction.type === "QUEUE_PENDING_UPDATE" || pendingAction.type === "FLUSH_PENDING_UPDATES") continue;
          next = adventureReducer(next, pendingAction);
        }
      }
      return next;
    }
    case "RESET_RUNTIME_STATE":
      return touchAdventure(state, {
        messages: [],
        activeState: {
          ...state.activeState,
          turn: 0,
          forceIncludeNextTurn: [],
          triggerLog: [],
          evaluationLog: [],
          memoryProposals: [],
          pendingUpdates: [],
          storyUndoStack: [],
          storyRedoStack: [],
          nextTurnNote: defaultNextTurnNote(),
          stateFlags: {},
          challengeMode: false,
        },
        triggerRules: state.triggerRules.map((rule) => touch({ ...rule, lastFiredTurn: undefined })),
      });
    case "SET_AUTO_SAVE_SETTINGS":
      return touchAdventure(state, { autoSaveEnabled: action.autoSaveEnabled, autoSaveEveryNTurns: action.autoSaveEveryNTurns, autoSaveEveryNMinutes: action.autoSaveEveryNMinutes });
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}
