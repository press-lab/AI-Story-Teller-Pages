import { MEMORY_DEBUG_LOGGING } from "../config/debugLogging";
import type { ResolveVectorCandidates } from "../retrieval/vectorService";
import { routeLooseMemoryOperations } from "../memory/looseMemoryRouter";
import { parseLooseMemoryOperations } from "../memory/looseMemoryParser";
import { storyMemoryMessages } from "../memory/memoryEvidenceWindow";
import { buildInlineMemoryInstruction, inlineMemoryReferences, prepareSinglePassMemoryBatch, type PreparedSinglePassMemoryBatch } from "../memory/singlePassMemory";
import { AUTONOMOUS_SUBJECT_REF, ONE_PASS_MEMORY_ID, hasVisibleStory, splitLeadingMemoryNotes } from "../memory/onePassMemory";
import { autonomousScheduleEntries, narrationStoryCardIds, planAutonomousTurn } from "../memory/autonomousSchedule";
import { INLINE_NOTE_LIMIT } from "../memory/singlePassMemory";
import { buildContext, extractInlineThoughts } from "../contextBuilder/contextBuilder";
import { runContinuityCheck, scanForRiskyClaims } from "../continuityLint";
import { evaluateTriggerRules, type TriggerEvaluationEvent } from "../triggers/triggerEngine";
import type {
  Adventure,
  AdventureAction,
  ChatMessage,
  ContextBuildResult,
  InputMode,
  GenerationMetadata,
  ProviderConfig,
  ProviderUsage,
} from "../types/adventure";
import { createId, nowIso } from "../utils/id";
import { adventureReducer } from "./adventureReducer";

export interface MockableProviderResponse {
  generation?: GenerationMetadata;
  content: string;
  usage?: ProviderUsage;
  finishReason?: string;
  memoryDiscarded?: boolean;
  narrationRewritten?: boolean;
}

export interface RunTurnPipelineOptions {
  resolveVectorCandidates?: ResolveVectorCandidates;
  adventure: Adventure;
  text: string;
  mode?: InputMode;
  sendChatCompletion: (
    messages: ChatMessage[],
    adventureSnapshot: Adventure,
    context: ContextBuildResult,
  ) => Promise<MockableProviderResponse>;
  providerConfig?: ProviderConfig;
  userMessageId?: string;
  assistantMessageId?: string;
  createdAt?: string;
  recordUserInput?: boolean;
  providerCue?: string;
  currentInputForContext?: string;
  incrementTurn?: boolean;
}

export interface RunTurnPipelineResult {
  adventure: Adventure;
  preProviderContext: ContextBuildResult;
  postTurnContext: ContextBuildResult;
  providerPayload: ChatMessage[];
  responseContent: string;
  continuityCorrected?: boolean;
  /** Three quiet scenes in a row, oldest first. Empty unless a catch-up request is due. */
  memoryFallbackSourceIds: string[];
}

/** The reply carried notes but no story. Nothing is saved; the scene is re-asked once without memory. */
export class NoVisibleStoryError extends Error {
  constructor(readonly notesText: string) {
    super("The model returned no visible story. No memory was applied.");
  }
}

export const QUIET_STREAK_LENGTH = 3;

/** The newest unbroken run of quiet inline sources, oldest first, once it reaches the streak length. */
export function quietStreakSources(a: Adventure): string[] {
  const narrators = storyMemoryMessages(a).filter(message => message.role === "assistant").reverse();
  const quiet = (e: Adventure["messages"][number]["memoryEvaluation"]) => Boolean(e?.inlineQuiet && e.status === "pending" && e.attempts === 0);
  // The scene just written is still a plain pending source; it is not part of the streak.
  const newest = narrators[0]?.memoryEvaluation;
  const start = newest && !quiet(newest) && newest.status === "pending" && newest.attempts === 0 ? 1 : 0;
  const streak: string[] = [];
  for (const message of narrators.slice(start)) {
    if (!quiet(message.memoryEvaluation)) break;
    streak.push(message.id);
  }
  return streak.length >= QUIET_STREAK_LENGTH ? streak.slice(0, QUIET_STREAK_LENGTH).reverse() : [];
}

export function reduceActions(adventure: Adventure, actions: AdventureAction[]): Adventure {
  return actions.reduce((next, action) => adventureReducer(next, action), adventure);
}

export function applyRuntimeEngines(adventure: Adventure, event: TriggerEvaluationEvent): Adventure {
  const triggerResult = evaluateTriggerRules(adventure, event);
  return reduceActions(adventure, triggerResult.actions);
}

export function latestAssistantOutput(adventure: Adventure): string | undefined {
  return [...adventure.messages].reverse().find((message) => message.role === "assistant")?.content;
}

type NarrationContextOptions = NonNullable<Parameters<typeof buildContext>[1]>;

export async function prepareNarrationContext(adventure: Adventure, mode: InputMode, options: NarrationContextOptions,
  random: () => number = Math.random) {
  const context = buildContext(adventure, options);
  const settings = adventure.memoryDetectionSettings;
  const turn = (adventure.activeState.memoryRecoveryStoryTurn ?? 0) + 1;
  const sources = storyMemoryMessages(adventure).filter(message => message.role === "assistant");
  const source = sources.at(-1);
  if (mode === "comms" || !settings.enabled || settings.everyNTurns <= 0 || turn % settings.everyNTurns !== 0
    || source?.memoryEvaluation?.pipeline !== "singlePass" || source.memoryEvaluation.status !== "pending"
    || source.memoryEvaluation.attempts !== 0) return { context };

  // Only due subjects are sent. A due subject already in the scene is skipped but counted.
  // Everything below is local: the turn still makes exactly one provider request.
  const onScreen = narrationStoryCardIds(context);
  const plan = planAutonomousTurn(adventure, turn, onScreen);
  let sendIds = plan.send;
  for (;;) {
    const batch = await prepareSinglePassMemoryBatch(adventure, [source.id], { allowAutonomousDevelopment: true,
      autonomousSourceId: source.id, autonomousSubjectIds: sendIds, autonomousOnScreen: onScreen });
    const inlineMemory = buildInlineMemoryInstruction(adventure, batch, context);
    const combined = buildContext(adventure, { ...options, inlineMemory, inlineMemorySource: source,
      inlineMemoryReferences: inlineMemoryReferences(adventure, batch) });
    // A subject cut for budget leaves the subject list too, and stays due.
    const systemIds = new Set(combined.sections.find(section => section.id === "system")?.items.map(item => item.id) ?? []);
    const kept = sendIds.filter(id => systemIds.has(ONE_PASS_MEMORY_ID + ":" + AUTONOMOUS_SUBJECT_REF + id));
    if (kept.length < sendIds.length) { sendIds = kept; continue; }
    if (combined.totalEstimatedTokens > adventure.tokenBudgetSettings.maxContextTokens) return { context };
    batch.autonomousSchedule = autonomousScheduleEntries(adventure, [...sendIds, ...plan.countedOnScreen], turn, random);
    return { context: combined, batch };
  }
}

interface ApplyProviderResponseOptions {
  adventure: Adventure;
  response: MockableProviderResponse;
  mode: InputMode;
  providerConfig?: ProviderConfig;
  preProviderContext: ContextBuildResult;
  assistantMessageId?: string;
  createdAt?: string;
  incrementTurn?: boolean;
  inlineMemoryBatch?: PreparedSinglePassMemoryBatch;
  /** Re-asks the scene once without memory instructions when a reply has notes but no story. */
  reask?: () => Promise<MockableProviderResponse>;
}

export async function applyProviderResponse({
  adventure,
  response,
  mode,
  providerConfig,
  preProviderContext,
  assistantMessageId,
  createdAt,
  incrementTurn = true,
  inlineMemoryBatch,
  reask,
}: ApplyProviderResponseOptions): Promise<{ adventure: Adventure; responseContent: string; continuityCorrected: boolean; memoryFallbackSourceIds: string[] }> {
  let next = adventure;

  // Memory notes come first and never reach the player. A reply with notes but no
  // story keeps its notes for the old scene and re-asks the new scene once.
  const first = splitLeadingMemoryNotes(response.content);
  let story = extractInlineThoughts(first.story).cleanContent;
  let reasked = false;
  // A short reply is a valid story. Only a reply that spent itself on notes is re-asked.
  if (first.noteCount ? !hasVisibleStory(story) : !story.trim()) {
    if (!reask) throw new NoVisibleStoryError(first.notesText);
    response = await reask();
    story = extractInlineThoughts(splitLeadingMemoryNotes(response.content).story).cleanContent;
    reasked = true;
    if (!hasVisibleStory(story)) throw new Error("The model returned no visible story. No memory was applied.");
  }
  const thoughtCleanContent = story;
  const rawContentForLint = thoughtCleanContent;

  // Continuity lint: scan for risky claims and, if found, run a targeted LLM check.
  // Uses only the last 8 messages as context to keep tokens low.
  let finalContent = thoughtCleanContent;
  let generation = response.generation;
  let continuityCorrected = false;
  if (mode !== "comms" && providerConfig && scanForRiskyClaims(rawContentForLint)) {
    const lintAccum = { promptTokens: 0, completionTokens: 0 };
    const lintResult = await runContinuityCheck(next, providerConfig, rawContentForLint, lintAccum);
    if (lintResult.correctedText) {
      finalContent = lintResult.correctedText;
      generation = lintResult.generation;
      continuityCorrected = true;
    }
    if (lintAccum.promptTokens > 0 || lintAccum.completionTokens > 0) {
      next = adventureReducer(next, { type: "ACCUMULATE_BACKGROUND_TOKENS", ...lintAccum });
    }
  }

  const messageId = assistantMessageId ?? createId("message");
  next = adventureReducer(next, {
    type: "ADD_MESSAGE",
    role: "assistant",
    content: finalContent,
    inputMode: mode,
    id: messageId,
    createdAt,
    usage: response.usage,
    generation,
  });
  if (MEMORY_DEBUG_LOGGING && mode !== "comms") {
    const cardIds = new Set(adventure.storyCards.map(card => card.id));
    const sorted = (ids: string[]) => [...new Set(ids.filter(id => cardIds.has(id)))].sort();
    const summary = {
      matchedStoryCardIds: sorted(preProviderContext.triggeredThreadIds),
      includedStoryCardIds: sorted(preProviderContext.sections.filter(section => section.id === "storyCards").flatMap(section => section.items.map(item => item.id))),
      budgetDroppedStoryCardIds: sorted(preProviderContext.excludedItems.filter(item => item.reason === "budget_exceeded").map(item => item.id)),
      truncatedStoryCardIds: sorted(preProviderContext.decisions.filter(item => item.action === "truncated").map(item => item.itemId)),
      contextEstimatedTokens: preProviderContext.totalEstimatedTokens,
      contextBudgetTokens: adventure.tokenBudgetSettings.maxContextTokens,
      allowSystemToDropUnpinnedTriggeredCards: adventure.tokenBudgetSettings.allowSystemToDropUnpinnedTriggeredCards,
    };
    next = adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: {
      id: createId("decision"), sourceId: messageId, createdAt: nowIso(),
      stage: "context", outcome: "context_selection", reason: JSON.stringify(summary),
    } });
  }
  if (mode !== "comms" && incrementTurn) {
    next = adventureReducer(next, { type: "ADVANCE_MEMORY_RECOVERY_TURN" });
  }
  if (mode !== "comms" && next.memoryDetectionSettings.enabled && next.memoryDetectionSettings.everyNTurns > 0) {
    next = adventureReducer(next, { type: "QUEUE_MEMORY_EVALUATION", sourceId: messageId, pipeline: "singlePass",
      turn: next.activeState.turn + (incrementTurn ? 1 : 0) });
  } else {
    next = adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: { id: createId("decision"), sourceId: messageId,
      createdAt: nowIso(), stage: "independent", outcome: "not_attempted",
      reason: mode === "comms" ? "Out-of-story communication." : !next.memoryDetectionSettings.enabled ? "Automatic memory is disabled." : "Automatic cadence is manual-only." } });
  }
  next = adventureReducer(next, { type: "CONSUME_NEXT_TURN_NOTE" });

  next = applyRuntimeEngines(next, { source: "output", text: finalContent });

  if (incrementTurn) {
    next = adventureReducer(next, { type: "INCREMENT_TURN" });
  }

  if (reasked) next = adventureReducer(next, { type: "COUNT_INLINE_MEMORY_OUTCOME", outcome: "noStoryReasks" });
  if (inlineMemoryBatch) {
    const { sourceId, checkpoint } = inlineMemoryBatch.checkpoints[0];
    const parsed = parseLooseMemoryOperations(first.notesText, ["S1"], { inlineEvidence: true, tolerant: true });
    // Notes past the per-turn cap are recorded as rejected, never silently dropped.
    for (const op of parsed.operations.slice(INLINE_NOTE_LIMIT)) parsed.diagnostics.push({ sourceAlias: "S1", ordinal: op.ordinal,
      reason: "Inline note limit of " + INLINE_NOTE_LIMIT + " per turn reached." });
    parsed.operations = parsed.operations.slice(0, INLINE_NOTE_LIMIT);
    if (parsed.operations.length) {
      const result = routeLooseMemoryOperations(next, inlineMemoryBatch, parsed, { inferEvidence: true });
      next = adventureReducer(next, { type: "CLAIM_SINGLE_PASS_MEMORY_BATCH", checkpoints: inlineMemoryBatch.checkpoints });
      next = adventureReducer(next, { type: "COMMIT_SINGLE_PASS_MEMORY_BATCH", batchId: inlineMemoryBatch.batchId,
        sources: [{ result: result.sources[0], checkpoint }] });
      // An isolated quiet turn before readable notes means there was nothing to save.
      next = adventureReducer(next, { type: "RESOLVE_QUIET_MEMORY_SOURCES", beforeSourceId: sourceId });
      next = adventureReducer(next, { type: "COUNT_INLINE_MEMORY_OUTCOME", outcome: "notes" });
    } else {
      const unreadable = first.noteCount > 0;
      next = adventureReducer(next, { type: "MARK_MEMORY_SOURCE_QUIET", sourceId, reason: unreadable ? "unreadable_notes" : "no_notes" });
      next = adventureReducer(next, { type: "COUNT_INLINE_MEMORY_OUTCOME", outcome: unreadable ? "unreadable" : "quiet" });
    }
    // Subjects sent or counted roll their next due turn only after the turn succeeds.
    if (inlineMemoryBatch.autonomousSchedule?.length)
      next = adventureReducer(next, { type: "SCHEDULE_AUTONOMOUS_SUBJECTS", entries: inlineMemoryBatch.autonomousSchedule });
  }
  const memoryFallbackSourceIds = mode === "comms" ? [] : quietStreakSources(next);
  return { adventure: next, responseContent: finalContent, continuityCorrected, memoryFallbackSourceIds };
}

/** Continue sends a cue as the final user message. With inline memory, the reminder rides on it. */
export function withProviderCue(messages: ChatMessage[], cue: string | undefined, inlineReminderLast: boolean): ChatMessage[] {
  if (!cue) return messages;
  const last = messages.at(-1);
  if (inlineReminderLast && last?.role === "user") return [...messages.slice(0, -1), { role: "user", content: cue + "\n\n" + last.content }];
  return [...messages, { role: "user", content: cue }];
}

export function beginVectorRetrieval(
  resolver: ResolveVectorCandidates | undefined, adventure: Adventure, input?: string, mode?: InputMode,
) {
  try { return resolver?.(adventure, input, mode)?.catch(() => undefined); }
  catch { return undefined; }
}

export async function runTurnPipeline({
  adventure,
  text,
  mode = "story",
  sendChatCompletion,
  providerConfig,
  userMessageId,
  assistantMessageId,
  createdAt,
  recordUserInput = true,
  providerCue,
  currentInputForContext,
  incrementTurn = true,
  resolveVectorCandidates,
}: RunTurnPipelineOptions): Promise<RunTurnPipelineResult> {
  let next = adventure;
  if (recordUserInput) {
    next = adventureReducer(adventure, {
      type: "ADD_MESSAGE",
      role: "user",
      content: text,
      inputMode: mode,
      id: userMessageId,
      createdAt,
    });
    next = applyRuntimeEngines(next, { source: "input", text });
  }

  const vectorInput = currentInputForContext ?? (recordUserInput ? text : undefined);
  const retrieval = beginVectorRetrieval(resolveVectorCandidates, next, vectorInput, mode);
  const semanticRetrieval = retrieval ? await retrieval : undefined;
  const contextOptions: NarrationContextOptions = {
    providerConfig,
    semanticRetrieval,
    skipThoughtCapture: mode === "comms",
    currentInput: currentInputForContext ?? (recordUserInput ? text : undefined),
    latestModelOutput: latestAssistantOutput(next),
  };
  const { context: preProviderContext, batch } = await prepareNarrationContext(next, mode, contextOptions);
  const providerPayload = withProviderCue(preProviderContext.messages, providerCue, Boolean(batch));
  const response = await sendChatCompletion(providerPayload, next, preProviderContext);
  const snapshot = next;
  const reask = batch ? async () => {
    const plain = buildContext(snapshot, contextOptions);
    return sendChatCompletion(withProviderCue(plain.messages, providerCue, false), snapshot, plain);
  } : undefined;

  const applied = await applyProviderResponse({
    adventure: next,
    response,
    mode,
    providerConfig,
    preProviderContext,
    assistantMessageId,
    createdAt,
    incrementTurn,
    inlineMemoryBatch: batch,
    reask,
  });
  next = applied.adventure;

  return {
    adventure: next,
    preProviderContext,
    postTurnContext: buildContext(next, { providerConfig, latestModelOutput: applied.responseContent }),
    providerPayload,
    responseContent: applied.responseContent,
    continuityCorrected: applied.continuityCorrected,
    memoryFallbackSourceIds: applied.memoryFallbackSourceIds,
  };
}
