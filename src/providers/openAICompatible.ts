import { generationMetadata } from "./generationMetadata";
import { assertLocalRequestFits, providerAuthHeaders, validateProviderConfig } from "./providerConfig";
import { memoryReasoningFields, assertMemoryReasoningDisabled } from "./memoryReasoning";
import { optionalProviderUsage, fetchWithAccounting, ProviderRequestTimeoutError } from "./apiCallAccounting";
import type { ApiCallPurpose, ChatMessage, GenerationMetadata, ProviderConfig, ProviderRequestThrottle, ProviderUsage } from "../types/adventure";

type CacheBlock = { type: "text"; text: string; cache_control?: { type: "ephemeral" } };
type CacheableContent = string | CacheBlock[];
type CacheableMessage = { role: string; content: CacheableContent };
type OpenRouterProviderPreferences = { sort?: "price" | "throughput" | "latency" };

/** Mark the last system message with an ephemeral cache breakpoint so stable context is reused. */
function applyPromptCaching(messages: ChatMessage[]): CacheableMessage[] {
  let lastSystemIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "system") { lastSystemIdx = i; break; }
  }
  return messages.map((msg, i) =>
    i === lastSystemIdx
      ? { role: msg.role, content: [{ type: "text" as const, text: msg.content, cache_control: { type: "ephemeral" as const } }] }
      : msg,
  );
}

/**
 * GLM 5.x models (e.g. z-ai/glm-5.3-flash) always reason before writing, and that hidden
 * reasoning is billed against max_tokens. With the app's tight story caps the model can
 * spend the whole budget thinking and return finish_reason "length" with null content.
 */
export function isGlmReasoningModel(config: Pick<ProviderConfig, "model">): boolean {
  return /(?:^|\/)glm-5(?:[.\-:]|$)/i.test(config.model.trim());
}

/** Extra max_tokens headroom for GLM hidden reasoning, on top of the visible-output cap. */
export const GLM_REASONING_RESERVE_TOKENS = 2048;
/** Larger headroom used for the single retry after a GLM reply ran out mid-reasoning. */
export const GLM_RETRY_REASONING_RESERVE_TOKENS = 8192;

export interface SendChatCompletionOptions {
  messages: ChatMessage[];
  config: ProviderConfig;
  signal?: AbortSignal;
  shouldSend?: () => boolean;
  responseFormat?: "json_object";
  thinking?: "enabled" | "disabled";
  memoryEvaluation?: boolean;
  purpose?: ApiCallPurpose;
  /** Recovery must be exactly one HTTP attempt even on reasoning-model exhaustion. */
  retry?: boolean;
}

export interface ProviderResponse {
  generation?: GenerationMetadata;
  content: string;
  raw: unknown;
  finishReason?: string;
  usage?: ProviderUsage;
}

let throttleQueue: Promise<void> = Promise.resolve();
let lastRequestStartedAt = 0;
let recentRequestStarts: number[] = [];

function isAnthropicFormat(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).pathname.includes("/anthropic");
  } catch {
    return baseUrl.includes("/anthropic");
  }
}

function openAIEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

function isOpenRouterProvider(config: Pick<ProviderConfig, "baseUrl">): boolean {
  try {
    const hostname = new URL(config.baseUrl).hostname.toLowerCase();
    return hostname === "openrouter.ai" || hostname.endsWith(".openrouter.ai");
  } catch {
    return config.baseUrl.toLowerCase().includes("openrouter.ai");
  }
}

function openRouterSessionId(config: ProviderConfig): string | undefined {
  if (!config.promptCaching || !config.sessionId || !isOpenRouterProvider(config)) return undefined;
  return config.sessionId.slice(0, 256);
}

function openRouterProviderPreferences(config: ProviderConfig): OpenRouterProviderPreferences | undefined {
  if (!isOpenRouterProvider(config) || !config.openRouterProviderSort) return undefined;
  return { sort: config.openRouterProviderSort };
}

function shouldApplyOpenAIMessageCacheControl(config: ProviderConfig): boolean {
  return Boolean(config.promptCaching && isOpenRouterProvider(config));
}

function anthropicEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/v1/messages")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/messages`;
  return `${trimmed}/v1/messages`;
}

function completionEndpoint(baseUrl: string): string {
  return isAnthropicFormat(baseUrl) ? anthropicEndpoint(baseUrl) : openAIEndpoint(baseUrl);
}

function normalizedThrottle(config: ProviderConfig): ProviderRequestThrottle {
  return {
    enabled: config.requestThrottle?.enabled ?? false,
    minSecondsBetweenRequests: Math.max(0, config.requestThrottle?.minSecondsBetweenRequests ?? 0),
    maxRequestsPerMinute: Math.max(0, Math.floor(config.requestThrottle?.maxRequestsPerMinute ?? 0)),
  };
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error("Provider request was aborted."));
      return;
    }
    const timeout = globalThis.setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        globalThis.clearTimeout(timeout);
        reject(signal.reason instanceof Error ? signal.reason : new Error("Provider request was aborted."));
      },
      { once: true },
    );
  });
}

export async function waitForProviderThrottle(config: ProviderConfig, signal?: AbortSignal): Promise<void> {
  const throttle = normalizedThrottle(config);
  if (!throttle.enabled) return;

  const run = throttleQueue.then(async () => {
    const now = Date.now();
    let waitMs = 0;
    const minIntervalMs = throttle.minSecondsBetweenRequests * 1000;
    if (minIntervalMs > 0 && lastRequestStartedAt > 0) {
      waitMs = Math.max(waitMs, lastRequestStartedAt + minIntervalMs - now);
    }
    if (throttle.maxRequestsPerMinute > 0) {
      recentRequestStarts = recentRequestStarts.filter((startedAt) => now - startedAt < 60_000);
      if (recentRequestStarts.length >= throttle.maxRequestsPerMinute) {
        waitMs = Math.max(waitMs, recentRequestStarts[0] + 60_000 - now);
      }
    }

    await wait(waitMs, signal);
    const startedAt = Date.now();
    lastRequestStartedAt = startedAt;
    recentRequestStarts = [...recentRequestStarts.filter((timestamp) => startedAt - timestamp < 60_000), startedAt];
  });

  throttleQueue = run.catch(() => undefined);
  await run;
}

export function resetProviderThrottleForTests(): void {
  throttleQueue = Promise.resolve();
  lastRequestStartedAt = 0;
  recentRequestStarts = [];
}

function isOpenRouterDeepSeekFlash(config: ProviderConfig): boolean {
  return config.model === "deepseek/deepseek-v4.1-flash-1017" && isOpenRouterProvider(config);
}

/**
 * Reasoning controls for the OpenAI-format body. Non-GLM models keep the plain `thinking`
 * passthrough. GLM on OpenRouter uses OpenRouter's `reasoning` field (it ignores `thinking`)
 * and asks for low effort unless the caller explicitly wants thinking.
 */
function openAIReasoningFields(
  config: ProviderConfig,
  thinking: SendChatCompletionOptions["thinking"],
): Record<string, unknown> {
  if (config.memoryReasoningControl) return memoryReasoningFields(config);
  if (config.connectionType === "local") return config.localRuntime === "llamaCpp"
    ? { chat_template_kwargs: { enable_thinking: false } } : {};
  if (isGlmReasoningModel(config) && isOpenRouterProvider(config)) {
    return { reasoning: { effort: thinking === "enabled" ? "medium" : "low" } };
  }
  if (thinking === "disabled" && isOpenRouterDeepSeekFlash(config)) {
    return { reasoning: { enabled: false } };
  }
  return thinking ? { thinking: { type: thinking } } : {};
}

function addUsage(a: ProviderUsage | undefined, b: ProviderUsage | undefined): ProviderUsage | undefined {
  if (!a || !b) return undefined;
  const sumOptional = (x?: number, y?: number) => (x === undefined || y === undefined ? undefined : x + y);
  return {
    reasoningTokens: a.reasoningTokens !== undefined && b.reasoningTokens !== undefined ? a.reasoningTokens + b.reasoningTokens : undefined,
    reportedCostUsd: a.reportedCostUsd !== undefined && b.reportedCostUsd !== undefined ? a.reportedCostUsd + b.reportedCostUsd : undefined,
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    cacheReadTokens: sumOptional(a.cacheReadTokens, b.cacheReadTokens),
    cacheCreationTokens: sumOptional(a.cacheCreationTokens, b.cacheCreationTokens),
  };
}

async function sendOpenAIRequest(
  endpoint: string,
  messages: ChatMessage[],
  config: ProviderConfig,
  signal?: AbortSignal,
  responseFormat?: SendChatCompletionOptions["responseFormat"],
  thinking?: SendChatCompletionOptions["thinking"],
  purpose: ApiCallPurpose = "otherBackground",
  allowRetry = true,
): Promise<ProviderResponse> {
  const isOpenRouterDeepSeekFlashNarration = purpose === "narration" && isOpenRouterDeepSeekFlash(config);
  if (config.connectionType === "local" || config.memoryReasoningControl || isNativeDeepSeekProvider(config) || !allowRetry
    || (!isGlmReasoningModel(config) && !isOpenRouterDeepSeekFlashNarration)) {
    const result = await sendOpenAIRequestOnce(endpoint, messages, config, 0, signal, responseFormat, thinking, purpose);
    if (result.content == null) throw new Error(`Provider returned no content. Body: ${result.rawText.slice(0, 300)}`);
    return { content: result.content, raw: result.raw, finishReason: result.finishReason, usage: result.usage };
  }

  // Reserve room for hidden reasoning, and retry once with more room if the reply
  // still ran out of tokens before any visible text was written.
  const first = await sendOpenAIRequestOnce(endpoint, messages, config, GLM_REASONING_RESERVE_TOKENS, signal, responseFormat, thinking, purpose);
  if (first.content?.trim()) return { content: first.content, raw: first.raw, finishReason: first.finishReason, usage: first.usage };
  if (first.finishReason !== "length") {
    throw new Error(`Provider returned no content. Body: ${first.rawText.slice(0, 300)}`);
  }

  const retry = await sendOpenAIRequestOnce(endpoint, messages, config, GLM_RETRY_REASONING_RESERVE_TOKENS, signal, responseFormat, thinking, purpose);
  const usage = addUsage(first.usage, retry.usage);
  if (retry.content?.trim()) return { content: retry.content, raw: retry.raw, finishReason: retry.finishReason, usage };
  if (isOpenRouterDeepSeekFlashNarration) {
    const provider = (retry.raw as { provider?: unknown } | null)?.provider;
    const providerDetail = typeof provider === "string" && provider.trim() ? " via " + provider : "";
    const completionDetail = retry.usage ? ", completion tokens: " + retry.usage.completionTokens : "";
    const reasoningDetail = retry.usage?.reasoningTokens === undefined ? "" : ", reasoning tokens: " + retry.usage.reasoningTokens;
    throw new Error(
      "Provider returned no content after retry. " + config.model + providerDetail +
      " (finish reason: " + (retry.finishReason ?? "unknown") +
      ", max_tokens: " + (config.maxOutputTokens + GLM_RETRY_REASONING_RESERVE_TOKENS) +
      completionDetail + reasoningDetail + ").",
    );
  }
  throw new Error(
    `Provider returned no content. ${config.model} used its whole output budget on hidden reasoning ` +
      `(finish reason: ${retry.finishReason ?? "unknown"}, max_tokens: ${config.maxOutputTokens + GLM_RETRY_REASONING_RESERVE_TOKENS}). ` +
      `Try again, raise Max Output Tokens, or pick a non-reasoning model. Body: ${retry.rawText.slice(0, 300)}`,
  );
}

async function sendOpenAIRequestOnce(
  endpoint: string,
  messages: ChatMessage[],
  config: ProviderConfig,
  reasoningReserveTokens: number,
  signal?: AbortSignal,
  responseFormat?: SendChatCompletionOptions["responseFormat"],
  thinking?: SendChatCompletionOptions["thinking"],
  purpose: ApiCallPurpose = "otherBackground",
): Promise<{ content: string | null | undefined; finishReason?: string; raw: unknown; rawText: string; usage?: ProviderUsage }> {
  const outMessages = shouldApplyOpenAIMessageCacheControl(config) ? applyPromptCaching(messages) : messages;
  const sessionId = openRouterSessionId(config);
  const provider = openRouterProviderPreferences(config);
  let response: Awaited<ReturnType<typeof fetchWithAccounting>>;
  try {
    response = await fetchWithAccounting(endpoint, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        ...providerAuthHeaders(config),
      },
      body: JSON.stringify({
        model: config.model,
        messages: outMessages,
        ...(config.connectionType === "local" && config.localRuntime === "llamaCpp" ? { cache_prompt: config.localPromptCaching ?? true } : {}),
        temperature: config.temperature,
        max_tokens: config.maxOutputTokens + reasoningReserveTokens,
        ...(config.topP !== undefined ? { top_p: config.topP } : {}),
        ...(config.topK !== undefined && config.topK > 0 ? { top_k: config.topK } : {}),
        ...(config.presencePenalty !== undefined ? { presence_penalty: config.presencePenalty } : {}),
        ...(config.frequencyPenalty !== undefined ? { frequency_penalty: config.frequencyPenalty } : {}),
        ...(responseFormat ? { response_format: { type: responseFormat } } : {}),
        ...openAIReasoningFields(config, thinking),
        ...(sessionId ? { session_id: sessionId } : {}),
        ...(provider ? { provider } : {}),
      }),
    }, config, purpose);
  } catch (err) {
    if (err instanceof ProviderRequestTimeoutError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (signal?.aborted) throw signal.reason ?? err;
    throw new Error(config.connectionType === "local"
      ? "Local server could not be reached. Start the inference server, check its port and allowed AIST origin, and allow local network access in your browser. No online fallback was used."
      : `Network error (${endpoint}): ${msg}. If using a local server, check CORS headers and that the server is reachable.`);
  }

  const rawText = await response.text().catch(() => "");
  let raw: { error?: { message?: string }; choices?: Array<{ finish_reason?: string; message?: { content?: string | Array<{ type: string; text?: string }> | null } }>; usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } } };
  try {
    raw = JSON.parse(rawText) as typeof raw;
  } catch {
    raw = {};
  }

  if (!response.ok) {
    if (config.memoryReasoningControl || purpose === "memoryEvaluation") {
      // Only persist fixed classifications. Never propagate provider text or URLs
      // into recovery diagnostics, and do not infer a cause from HTTP status alone.
      const error = raw.error as { param?: unknown; message?: unknown } | undefined;
      const param = typeof error?.param === "string" ? error.param : "";
      const message = typeof error?.message === "string" ? error.message : "";
      const rejected = /unsupported|not supported|invalid|cannot|must|reject|not allowed/i.test(message);
      const reasoning = /^(reasoning(?:[._].*)?|thinking(?:[._].*)?)$/.test(param)
        || (rejected && /reasoning|thinking/i.test(message));
      const format = /^(response_format|json_schema)(?:[.].*)?$/.test(param)
        || (rejected && /response_format|json_schema/i.test(message));
      const cause = reasoning && !format ? "reasoning_control" : format && !reasoning ? "response_format" : "unknown_parameter";
      throw new Error(`memory_provider_http_${response.status}_${cause}: Provider rejected the memory request.`);
    }
    const detail = raw.error?.message ?? rawText.slice(0, 300) ?? `HTTP ${response.status}`;
    throw new Error(`Provider error ${response.status} (${endpoint}): ${detail}`);
  }

  const suppliedContent = raw.choices?.[0]?.message?.content;
  const content = Array.isArray(suppliedContent)
    ? suppliedContent.filter(block => block.type === "text").map(block => block.text ?? "").join("")
    : suppliedContent;
  const finishReason = raw.choices?.[0]?.finish_reason;

  const usage: ProviderUsage | undefined = raw.usage && Number.isFinite(raw.usage.prompt_tokens) && Number.isFinite(raw.usage.completion_tokens)
    ? {
        ...optionalProviderUsage(raw.usage),
        promptTokens: raw.usage.prompt_tokens ?? 0,
        completionTokens: raw.usage.completion_tokens ?? 0,
        totalTokens: raw.usage.total_tokens ?? (raw.usage.prompt_tokens ?? 0) + (raw.usage.completion_tokens ?? 0),
        cacheReadTokens: raw.usage.cache_read_input_tokens ?? raw.usage.prompt_tokens_details?.cached_tokens,
        cacheCreationTokens: raw.usage.cache_creation_input_tokens ?? raw.usage.prompt_tokens_details?.cache_write_tokens,
      }
    : undefined;

  return { content, finishReason, raw, rawText, usage };
}

async function sendAnthropicRequest(
  endpoint: string,
  messages: ChatMessage[],
  config: ProviderConfig,
  signal?: AbortSignal,
  thinking?: SendChatCompletionOptions["thinking"],
  purpose: ApiCallPurpose = "otherBackground",
): Promise<ProviderResponse> {
  const systemParts = messages.filter((m) => m.role === "system").map((m) => m.content);
  const chatMessages = messages.filter((m) => m.role !== "system");
  const systemText = systemParts.join("\n\n");
  const systemParam = systemParts.length === 0
    ? undefined
    : config.promptCaching
      ? [{ type: "text", text: systemText, cache_control: { type: "ephemeral" } }]
      : systemText;

  let response: Awaited<ReturnType<typeof fetchWithAccounting>>;
  try {
    response = await fetchWithAccounting(endpoint, {
      method: "POST",
      signal,
      headers: {
        "Content-Type": "application/json",
        ...providerAuthHeaders(config),
        "anthropic-version": "2023-06-01",
        ...(config.promptCaching ? { "anthropic-beta": "prompt-caching-2024-07-31" } : {}),
      },
      body: JSON.stringify({
        model: config.model,
        ...(systemParam !== undefined ? { system: systemParam } : {}),
        messages: chatMessages,
        temperature: config.temperature,
        max_tokens: config.maxOutputTokens,
        // Anthropic supports top_p / top_k but NOT presence/frequency penalties.
        ...(config.topP !== undefined ? { top_p: config.topP } : {}),
        ...(config.topK !== undefined && config.topK > 0 ? { top_k: config.topK } : {}),
        ...(config.memoryReasoningControl
          ? memoryReasoningFields(config, "messages")
          : isNativeDeepSeekProvider(config) ? { thinking: { type: thinking ?? "disabled" } } : {}),
      }),
    }, config, purpose);
  } catch (err) {
    if (err instanceof ProviderRequestTimeoutError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Network error (${endpoint}): ${msg}.`);
  }

  const rawText = await response.text().catch(() => "");
  let raw: { stop_reason?: string; error?: { message?: string }; content?: Array<{ type: string; text?: string }>; usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } };
  try {
    raw = JSON.parse(rawText) as typeof raw;
  } catch {
    raw = {};
  }

  if (!response.ok) {
    const detail = raw.error?.message ?? rawText.slice(0, 300) ?? `HTTP ${response.status}`;
    throw new Error(`Provider error ${response.status} (${endpoint}): ${detail}`);
  }

  const content = raw.content?.filter(c => c.type === "text").map(c => c.text ?? "").join("");
  if (content == null) throw new Error(`Provider returned no content. Body: ${rawText.slice(0, 300)}`);

  const usage: ProviderUsage | undefined = raw.usage && Number.isFinite(raw.usage.input_tokens) && Number.isFinite(raw.usage.output_tokens)
    ? {
        ...optionalProviderUsage(raw.usage),
        promptTokens: raw.usage.input_tokens ?? 0,
        completionTokens: raw.usage.output_tokens ?? 0,
        totalTokens: (raw.usage.input_tokens ?? 0) + (raw.usage.output_tokens ?? 0),
        cacheReadTokens: raw.usage.cache_read_input_tokens,
        cacheCreationTokens: raw.usage.cache_creation_input_tokens,
      }
    : undefined;

  return { content, raw, finishReason: raw.stop_reason, usage };
}

export async function sendOpenAICompatibleChatCompletion({
  messages,
  config,
  signal,
  responseFormat,
  thinking,
  purpose = "otherBackground",
  retry = true,
  memoryEvaluation = false,
  shouldSend,
}: SendChatCompletionOptions): Promise<ProviderResponse> {
  validateProviderConfig(config);
  assertLocalRequestFits(config, messages);
  if (config.connectionType === "local" && isAnthropicFormat(config.baseUrl)) {
    throw new Error("Local presets require a Chat Completions Base URL, not an Anthropic endpoint.");
  }

  if (!memoryEvaluation && config.memoryReasoningControl) {
    const { memoryReasoningControl: _memoryOnlyControl, ...narratorConfig } = config;
    config = narratorConfig;
  }
  let memoryUsesLowReasoning = false;
  if (memoryEvaluation) {
    const fields = memoryReasoningFields(config, isAnthropicFormat(config.baseUrl) ? "messages" : "chat"); // Fail before accounting or issuing a request.
    memoryUsesLowReasoning = (fields.reasoning as { effort?: string } | undefined)?.effort === "low";
    config = { ...config, memoryReasoningControl: config.memoryReasoningControl ?? "auto" };
    retry = false;
  }
  await waitForProviderThrottle(config, signal);
  if (shouldSend && !shouldSend()) throw new Error("memory_work_cancelled");

  const endpoint = completionEndpoint(config.baseUrl);
  const result = isAnthropicFormat(config.baseUrl)
    ? await sendAnthropicRequest(endpoint, messages, config, signal, thinking, purpose)
    : await sendOpenAIRequest(endpoint, messages, config, signal, responseFormat, thinking, purpose, retry);
  if (config.connectionType === "local" && !result.content.trim()) throw new Error("Local server returned an empty completion. Check model loading, output limits and the chat template.");
  if (memoryEvaluation && !memoryUsesLowReasoning) assertMemoryReasoningDisabled(result.raw);
  return { ...result, generation: generationMetadata(endpoint, config, result.raw) };
}

export function isNativeDeepSeekProvider(config: Pick<ProviderConfig, "baseUrl">): boolean {
  try {
    const hostname = new URL(config.baseUrl).hostname.toLowerCase();
    return hostname === "deepseek.com" || hostname.endsWith(".deepseek.com");
  } catch {
    return config.baseUrl.toLowerCase().includes("deepseek.com");
  }
}
