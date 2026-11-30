import { MEMORY_DEBUG_LOGGING } from "../config/debugLogging";
import type { ResolveVectorCandidates } from "../retrieval/vectorService";
import { parseOnePassMemory } from "../memory/onePassMemory";
import { buildContext, extractInlineThoughts } from "../contextBuilder/contextBuilder";
import { runContinuityCheck, scanForRiskyClaims } from "../continuityLint";
import { ALLOW_TURN_FOLLOW_UP_REQUESTS, CONTINUITY_CHECK_ENABLED } from "./turnRequestPolicy";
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

interface ApplyProviderResponseOptions {
  adventure: Adventure;
  response: MockableProviderResponse;
  mode: InputMode;
  providerConfig?: ProviderConfig;
  preProviderContext: ContextBuildResult;
  assistantMessageId?: string;
  createdAt?: string;
  incrementTurn?: boolean;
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
}: ApplyProviderResponseOptions): Promise<{ adventure: Adventure; responseContent: string; continuityCorrected: boolean }> {
  let next = adventure;

  // Extract inline thought tags and memory tags from the response before the player sees it.
  const memory = parseOnePassMemory(response.content);
  if (response.memoryDiscarded) memory.error = "memory_draft_discarded: narration rewrite requires recovery of final story.";
  if (memory.error && ["length", "max_tokens"].includes(response.finishReason ?? "")) {
    memory.error = `provider_output_truncated: finish_reason=${response.finishReason}; ${memory.error}`;
  }
  const { cleanContent: thoughtCleanContent } = extractInlineThoughts(memory.story);
  if (!thoughtCleanContent.trim()) throw new Error("The model returned no visible story. No memory was applied.");
  // Continuity lint: scan for risky claims and, if found, run a targeted LLM check.
  // Uses only the last 8 messages as context to keep tokens low.
  let finalContent = thoughtCleanContent;
  let generation = response.generation;
  let continuityCorrected = false;
  if (CONTINUITY_CHECK_ENABLED && mode !== "comms" && providerConfig && scanForRiskyClaims(thoughtCleanContent)) {
    const lintAccum = { promptTokens: 0, completionTokens: 0 };
    const lintResult = await runContinuityCheck(next, providerConfig, thoughtCleanContent, lintAccum);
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
  if (ALLOW_TURN_FOLLOW_UP_REQUESTS && mode !== "comms" && next.memoryDetectionSettings.enabled && next.memoryDetectionSettings.everyNTurns > 0) {
    next = adventureReducer(next, { type: "QUEUE_MEMORY_EVALUATION", sourceId: messageId,
      turn: next.activeState.turn + (incrementTurn ? 1 : 0) });
  } else {
    next = adventureReducer(next, { type: "RECORD_MEMORY_DIAGNOSTIC", entry: { id: createId("decision"), sourceId: messageId,
      createdAt: nowIso(), stage: "independent", outcome: "not_attempted",
      reason: mode === "comms" ? "Out-of-story communication." : !ALLOW_TURN_FOLLOW_UP_REQUESTS ? "Automatic memory is paused by the one-request turn policy." : !next.memoryDetectionSettings.enabled ? "Automatic memory is disabled." : "Automatic cadence is manual-only." } });
  }
  next = adventureReducer(next, { type: "CONSUME_NEXT_TURN_NOTE" });

  next = applyRuntimeEngines(next, { source: "output", text: finalContent });

  if (incrementTurn) {
    next = adventureReducer(next, { type: "INCREMENT_TURN" });
  }

  return { adventure: next, responseContent: finalContent, continuityCorrected };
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
  const preProviderContext = buildContext(next, {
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
  });
  next = applied.adventure;

  return {
    adventure: next,
    preProviderContext,
    postTurnContext: buildContext(next, { providerConfig, latestModelOutput: applied.responseContent }),
    providerPayload,
    responseContent: applied.responseContent,
    continuityCorrected: applied.continuityCorrected,
  };
}
