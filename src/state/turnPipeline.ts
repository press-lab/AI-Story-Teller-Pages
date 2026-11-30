import { MEMORY_DEBUG_LOGGING } from "../config/debugLogging";
import type { ResolveVectorCandidates } from "../retrieval/vectorService";
import { routeLooseMemoryOperations } from "../memory/looseMemoryRouter";
import { parseLooseMemoryOperations } from "../memory/looseMemoryParser";
import { storyMemoryMessages } from "../memory/memoryEvidenceWindow";
import { buildSinglePassMemoryMessages, prepareSinglePassMemoryBatch, type PreparedSinglePassMemoryBatch } from "../memory/singlePassMemory";
import { parseOnePassMemory } from "../memory/onePassMemory";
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
  memoryRecoverySourceId?: string;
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

export async function prepareNarrationContext(adventure: Adventure, mode: InputMode, options: NarrationContextOptions) {
  const context = buildContext(adventure, options);
  const settings = adventure.memoryDetectionSettings;
  const turn = (adventure.activeState.memoryRecoveryStoryTurn ?? 0) + 1;
  const sources = storyMemoryMessages(adventure).filter(message => message.role === "assistant");
  const source = sources.at(-1);
  if (mode === "comms" || !settings.enabled || settings.everyNTurns <= 0 || turn % settings.everyNTurns !== 0
    || source?.memoryEvaluation?.pipeline !== "singlePass" || source.memoryEvaluation.status !== "pending"
    || source.memoryEvaluation.attempts !== 0) return { context };

  const batch = await prepareSinglePassMemoryBatch(adventure, [source.id], { allowAutonomousDevelopment: true, autonomousSourceId: source.id });
  const [policy, data] = buildSinglePassMemoryMessages(batch);
  const input = JSON.parse(data.content) as unknown;
  const shared = new Map(context.sections.flatMap(section => section.items.map(entry => [entry.id, entry] as const)));
  // A shared reference must survive the final budget. Restore any references cut by the
  // combined prompt, then rebuild until every omitted copy has a real counterpart.
  for (;;) {
    function shareReference(_key: string, value: unknown): unknown {
      if (!value || typeof value !== "object" || Array.isArray(value)) return value;
      const ref = value as { id?: string; title?: string; role?: string; content?: string };
      const entry = ref.id ? shared.get(ref.id) : undefined;
      if (!entry || !ref.content || entry.content !== ref.content) return value;
      const { content, ...metadata } = ref;
      return { ...metadata, sharedContext: ref.role
        ? "Read the " + ref.role + " transcript message beginning " + JSON.stringify(content.slice(0, 80))
        : "Read the supplied context entry titled " + entry.title };
    }
    const formatted = JSON.stringify(input, shareReference);
    const combined = buildContext(adventure, { ...options, inlineMemoryInstruction:
      `[ONE-PASS MEMORY]
Write the next visible story scene first. Stop only the visible narration at the next playable beat. Then append exactly one hidden <memory_updates> block. Evaluate ONLY saved source S1 in the supplied references. The scene you just wrote and the newest player input are not evidence for S1. References with a sharedContext field point to text already supplied in this prompt. Write S1 on its own line, followed by the operations. After each operation except an explicitly authorized autonomous Lore operation, write Evidence: followed by a verbatim quote from the saved S1 narrator message. If nothing qualifies, write NONE after S1. Close with </memory_updates>.

${policy.content}

Memory input:
${formatted}` });
    const retained = new Map(combined.sections.flatMap(section => section.items.map(entry => [entry.id, entry.content] as const)));
    const removed = [...shared].filter(([id, entry]) => retained.get(id) !== entry.content);
    if (!removed.length) {
      return combined.totalEstimatedTokens <= adventure.tokenBudgetSettings.maxContextTokens
        ? { context: combined, batch } : { context };
    }
    for (const [id] of removed) shared.delete(id);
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
}: ApplyProviderResponseOptions): Promise<{ adventure: Adventure; responseContent: string; continuityCorrected: boolean; memoryRecoverySourceId?: string }> {
  let next = adventure;

  // Extract inline thought tags and memory tags from the response before the player sees it.
  const memory = parseOnePassMemory(response.content);
  if (response.memoryDiscarded) memory.error = "memory_draft_discarded: narration rewrite requires recovery of final story.";
  if (memory.error && ["length", "max_tokens"].includes(response.finishReason ?? "")) {
    memory.error = `provider_output_truncated: finish_reason=${response.finishReason}; ${memory.error}`;
  }
  const { cleanContent: thoughtCleanContent } = extractInlineThoughts(memory.story);
  if (!thoughtCleanContent.trim()) throw new Error("The model returned no visible story. No memory was applied.");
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

  let memoryRecoverySourceId: string | undefined;
  if (inlineMemoryBatch) {
    const { sourceId, checkpoint } = inlineMemoryBatch.checkpoints[0];
    const envelope = response.memoryDiscarded ? undefined : memory.envelope;
    const parsed = envelope ? parseLooseMemoryOperations(envelope, ["S1"], { inlineEvidence: true }) : undefined;
    const empty = /^S1\s+NONE[.!]?$/i.test(envelope ?? "");
    if (!parsed || parsed.incompleteSources.length || (!parsed.operations.length && !empty)) {
      memoryRecoverySourceId = sourceId;
    } else {
      const result = routeLooseMemoryOperations(next, inlineMemoryBatch, parsed, { requireEvidenceQuote: true });
      next = adventureReducer(next, { type: "CLAIM_SINGLE_PASS_MEMORY_BATCH", checkpoints: inlineMemoryBatch.checkpoints });
      next = adventureReducer(next, { type: "COMMIT_SINGLE_PASS_MEMORY_BATCH", batchId: inlineMemoryBatch.batchId,
        sources: [{ result: result.sources[0], checkpoint }] });
    }
  }
  return { adventure: next, responseContent: finalContent, continuityCorrected, memoryRecoverySourceId };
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
  const { context: preProviderContext, batch } = await prepareNarrationContext(next, mode, {
    providerConfig,
    semanticRetrieval,
    skipThoughtCapture: mode === "comms",
    currentInput: currentInputForContext ?? (recordUserInput ? text : undefined),
    latestModelOutput: latestAssistantOutput(next),
  });
  const providerPayload = providerCue
    ? [...preProviderContext.messages, { role: "user" as const, content: providerCue }]
    : preProviderContext.messages;
  const response = await sendChatCompletion(providerPayload, next, preProviderContext);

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
  });
  next = applied.adventure;

  return {
    adventure: next,
    preProviderContext,
    postTurnContext: buildContext(next, { providerConfig, latestModelOutput: applied.responseContent }),
    providerPayload,
    responseContent: applied.responseContent,
    continuityCorrected: applied.continuityCorrected,
    memoryRecoverySourceId: applied.memoryRecoverySourceId,
  };
}
