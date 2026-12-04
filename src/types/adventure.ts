export interface MemoryDiagnostic {
  id: string;
  sourceId: string;
  createdAt: string;
  stage: "context" | "inline" | "candidate" | "reducer" | "recovery" | "independent";
  outcome: "context_selection" | "not_attempted" | "instruction_omitted" | "envelope_missing" | "envelope_malformed" | "draft_discarded"
    | "zero_candidates" | "candidates_produced" | "validation_accepted" | "validation_rejected"
    | "candidate_suppressed" | "candidate_merged" | "proposal_accepted" | "automatically_approved"
    | "proposal_approved" | "proposal_rejected" | "proposal_ignored"
    | "recovery_queued" | "recovery_attempted" | "recovery_validated" | "recovery_completed" | "recovery_failed"
    | "evaluation_queued" | "evaluation_started" | "evaluation_completed" | "evaluation_failed" | "evaluation_stale"
    | "finding_normalized" | "discovery_summary" | "candidate_awaiting_retry" | "checkpoint_invalidated" | "checkpoint_reused" | "work_skipped";
  retryable?: boolean;
  failureCategory?: "configuration" | "transport_api" | "invalid_model_output";
  failureCode?: string;
  fieldPath?: string;
  requestStage?: MemoryRequestAttribution["stage"];
  providerCode?: string;
  httpStatus?: number;
  targetId?: string;
  cardOperation?: "append" | "create";
  candidateIndex?: number;
  evaluationAttempt?: number;
  counts?: { returned: number; accepted: number; rejected: number; suppressed: number; retryPending: number; parsed?: number; routed?: number; proposed?: number; review?: number };
  group?: MemoryEvaluationGroup;
  origin?: "inline" | "recovery";
  instructionSupplied?: boolean;
  envelopeParsed?: boolean;
  candidateKinds?: string[];
  reason?: string;
  candidate?: { kind: string; title: string; content: string; evidence: string; rationale: string; targetId?: string };
  proposalId?: string;
  sourceIds?: string[];
  model?: string;
  transport?: "succeeded" | "failed";
  parsed?: boolean;
  usage?: { promptTokens: number; completionTokens: number };
}

export type ISODateString = string;
export type JsonObject = Record<string, unknown>;

export type MessageRole = "system" | "user" | "assistant";
export type MemoryPriorityMode = "userLocked" | "systemSuggested" | "hybrid";
export type ContextInclusionPolicy = "always" | "triggered" | "manual" | "systemSuggested";
export type InputMode = "do" | "story" | "comms";

export type MemoryEvaluationGroup = "plot" | "storyCards" | "brains" | "discovery";
export interface MemoryDiscoveryCandidate {
  title: string;
  content: string;
  storyCardType: StoryCardType | "event";
  targetId?: string;
  rationale?: string;
  evidenceMessageIds: string[];
  evidenceQuotes?: Array<{ messageId: string; quote: string }>;
  suggestedTriggers?: string[];
  memoryMode?: StoryCardMemoryMode;
  eventStatus?: "completed" | "ongoing" | "unresolved";
  candidateOnly?: boolean;
  eventMemory?: { participants?: string[]; recallCues?: string[]; kind?: string };
}

/** At most three drafts. This is retry metadata, never active memory or narrator context. */
export interface MemoryDiscoveryCheckpoint {
  version: 1;
  dependencies: Array<{ id: string; content: string }>;
  referenceFingerprint: string;
  candidates: Array<{
    candidate: MemoryDiscoveryCandidate;
    validationCache?: Record<string, string>;
    status: "accepted" | "rejected" | "suppressed" | "awaiting_retry";
    proposal?: MemoryProposal;
    reason?: string;
    failureCode?: string;
  }>;
}

export interface MemoryAssessmentDecision {
  targets: Array<{ id: string; delta: string; evidenceMessageIds: string[] }>;
  reason: string;
}
export interface MemoryAssessmentBatchSource {
  sourceId: string;
  sourceContent: string;
  sourceRevision?: string;
  evidence: Array<{ id: string; content: string }>;
  assessment: MemoryAssessmentCheckpoint;
}
export interface MemoryAssessmentCheckpoint {
  /** Exact dependencies, rebased only after a verified automatic memory write. */
  reusableState?: string;
  assessmentSourceFingerprint?: string;
  sourceFingerprint?: string;
  version: 1;
  fingerprints: Record<MemoryEvaluationGroup, string>;
  plot: MemoryAssessmentDecision;
  storyCards: MemoryAssessmentDecision;
  brains: MemoryAssessmentDecision;
  discovery: { needed: boolean; reason: string; evidenceMessageIds: string[] };
}
export interface MemoryWorkFailure {
  category: "configuration" | "transport_api" | "invalid_model_output";
  code: string;
  retryable: boolean;
  providerCode?: string;
  httpStatus?: number;
}
export interface MemoryWorkDraft {
  validationCache?: Record<string, string>;
  raw?: string;
  result?: { actions: AdventureAction[]; generated?: GeneratedContentPreview; rejected?: string; error?: string; failure?: MemoryWorkFailure };
}
export interface MemoryGroupWork {
  // Frozen automatic selection retained with the existing failed-work checkpoint.
  brainBatch?: { enqueue: PendingBrainDelta[]; consumeKeys: string[]; batches: PendingBrainDelta[][] };
  fingerprint: string;
  drafts: Record<string, MemoryWorkDraft>;
}
export type MemoryPipelineMode = "singlePass" | "legacy";
export interface SinglePassMemoryFinding {
  autonomous?: { provenance: AutonomousLoreProvenance; knownTo: string[]; thoughtDrafts?: AutonomousThoughtDraft[] };
  kind: "storyCard" | "brain" | "currentArcState" | "plotEssentials" | "activePressure" | "immediateMomentum";
  targetId: string | null;
  title: string;
  content?: string;
  brainPatch?: BrainPatch;
  reason: string;
  evidenceQuotes: Array<{ messageId: string; quote: string }>;
  candidateOnly: boolean;
  storyCardType?: StoryCardType;
  relationship?: RelationshipMetadata;
  operation?: "append" | "create" | "replace" | "patch";
  destinationCandidates?: string[];
  loreContinuation?: "identified" | "review";
  memoryMode?: StoryCardMemoryMode;
  eventStatus?: "completed" | "ongoing" | "unresolved";
  suggestedTriggers?: string[];
  participants?: string[];
  identityChange?: MemoryPlacementValidation["identityChange"];
}
export interface SinglePassMemorySourceResult {
  sourceId: string;
  parsedCount?: number;
  routedCount?: number;
  suppressedIndexes?: number[];
  findings: SinglePassMemoryFinding[];
  findingIndexes?: number[];
  diagnostics?: Array<{ index: number; reason: string }>;
  rejected: Array<{ index: number; reason: string }>;
  failureReason?: string;
  failureStack?: string;
}
export interface SinglePassMemoryBatchResult {
  sources: SinglePassMemorySourceResult[];
  usage?: ProviderUsage;
}
export interface AutonomousSubjectAuthorization {
  alias: string;
  cardId: string;
  snapshot: string;
}

export interface SinglePassMemoryCheckpoint {
  autonomousSubjects?: AutonomousSubjectAuthorization[];
  autonomousCharacters?: Record<string, string>;
  autonomousCharactersOmitted?: number;
  batchId: string;
  sourceContent: string;
  sourceRevision?: string;
  evidence: Array<{ id: string; content: string }>;
  /** Versioned SHA-256 guard; legacy saves may contain the serialized inputs. */
  referenceState: string;
  arcReference?: string;
  status: "running" | "complete" | "failed";
  findings: SinglePassMemoryFinding[];
  dispositions: Array<{ index: number; status: "accepted" | "suppressed" | "rejected" | "review"; reason?: string; proposalId?: string }>;
  parsedCount?: number;
  routedCount?: number;
  proposedCount?: number;
  acceptedCount: number;
  rejectedCount: number;
  reviewCount: number;
  suppressedCount: number;
  failureReason?: string;
  failureStack?: string;
}

export interface MemoryEvaluationState {
  archivedMemoryHistoryId?: string;
  archivedFindingCount?: number;
  /** Detailed completed payload was omitted by configuration or explicit cleanup. */
  debugHistoryOmitted?: boolean;
  pipeline?: MemoryPipelineMode;
  singlePass?: SinglePassMemoryCheckpoint;
  assessment?: MemoryAssessmentCheckpoint;
  groupWork?: Partial<Record<MemoryEvaluationGroup, MemoryGroupWork>>;
  revision?: string;
  discoveryCheckpoint?: MemoryDiscoveryCheckpoint;
  turn: number;
  status: "pending" | "running" | "complete" | "failed" | "quarantined";
  attempts: number;
  completedGroups: MemoryEvaluationGroup[];
  /** The inline turn for this source returned no readable notes. Waits for a quiet streak. */
  inlineQuiet?: boolean;
  nextEligibleTurn?: number;
  lastError?: string;
}

export interface MemoryTargetSnapshot {
  kind: "brain" | "storyCard" | "component";
  id: string;
  /** Versioned SHA-256 guard; legacy serialized entries remain accepted. */
  value: string;
}

/** Credential-free identity of the API request that produced generated content. */
export interface GenerationMetadata {
  /** App build shown in the UI when this request ran; save-only, never model context. */
  appCommit?: string;
  provider?: string;
  api?: "chatCompletions" | "anthropicMessages" | "responses";
  model: string;
  responseModel?: string;
}

export interface Message {
  id: string;
  role: MessageRole;
  content: string;
  inputMode?: InputMode;
  usage?: ProviderUsage;
  generation?: GenerationMetadata;
  /** Persisted on the final narrative; old saves need no migration. */
  storyTime?: StoryTime;
  /** Local scanner version and source fingerprint; never a fictional timestamp. */
  storyCardScan?: { fingerprint: string };
  memoryRecovery?: { turn: number; status: "pending" | "complete" | "quarantined";
    failures?: number; nextEligibleTurn?: number; lastAttemptTurn?: number; batchLimit?: number; lastError?: string };
  /** Only new finalized story responses are queued automatically. Legacy history is never replayed on load. */
  memoryEvaluation?: MemoryEvaluationState;
  createdAt: ISODateString;
}

export type ArcIntensity = "dormant" | "background" | "foreground" | "dominant" | "executeNow";

export type ComponentType =
  | "currentArcPlan"
  | "currentArcState"
  | "narrationRules"
  | "aiInstructions"
  | "plotEssentials"

  | "activePressure"
  | "immediateMomentum"
  | "authorNote"
  | "memory"
  | "custom";

export type MemoryUpdateOperation = "create" | "replace" | "append" | "patch";
export type MemoryUpdateSource = "aiMemoryUpdate" | "memoryProposal";

export interface MemoryUpdateSnapshot {
  title: string;
  content: string;
  state: string;
  keys?: string[];
  type?: ComponentType | StoryCardType | LegacyStoryCardType;
  eventMemory?: EventMemory;
  lore?: LoreMetadata;
  relationship?: RelationshipMetadata;
  memoryMode?: StoryCardMemoryMode;
  compactKind?: StoryCardCompactKind;
  compactStatus?: StoryCardCompactStatus;
  coreFacts?: string[];
  currentFacts?: string[];
  recentDevelopments?: string[];
  sourceTurnIds?: string[];
  archivedFacts?: string;
}

export interface MemoryUpdateHistoryEntry {
  id: string;
  source: MemoryUpdateSource;
  operation: MemoryUpdateOperation;
  proposalId?: string;
  sourceTurnId?: string;
  previous: MemoryUpdateSnapshot | null;
  next: MemoryUpdateSnapshot;
  updatedAt: ISODateString;
}

export interface ComponentEntry {
  id: string;
  title: string;
  type: ComponentType;
  arcIntensity?: ArcIntensity;
  content: string;
  priority: number;
  alwaysOn: boolean;
  active: boolean;
  pinned: boolean;
  protected: boolean;
  inclusionPolicy: ContextInclusionPolicy;
  state: string;
  tokenBudget?: number;
  autoUpdate?: boolean;
  lastAutoUpdateTurn?: number;
  lastMemoryUpdatedAt?: ISODateString;
  memoryUpdateHistory?: MemoryUpdateHistoryEntry[];
  autoUpdateCooldownTurns?: number;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export type PrimaryStoryCardType = "character" | "location" | "faction" | "object" | "lore" | "relationship" | "custom";
/** Read compatibility only; normalized cards always use a primary type. */
export type LegacyStoryCardType = "plot" | "event";
export type StoryCardType = PrimaryStoryCardType;

export interface StoryTime {
  /** In-world text, including fantasy calendars and uncertain/relative dates. Never a wall-clock timestamp. */
  text: string;
  precision: "unknown" | "relative" | "approximate" | "year" | "month" | "day" | "time";
  /** Gregorian date only when explicitly supported by the text. */
  date?: string;
}
export interface StoryClock {
  /** Ambiguous progression awaits a user correction; current date is retained. */
  pendingReference?: string;
  origin?: "established" | "assumed";
  current?: StoryTime;
  /** Explicit user clock anchor, retained when replaying edited date evidence. */
  anchor?: StoryTime;
  sourceMessageId?: string;
  /** Last existing message at an explicit user clock correction. */
  anchorMessageId?: string;
}
export interface RelationshipMetadata {
  characterIds: string[];
}

export interface AutonomousThoughtDraft {
  characterCardId: string;
  basis: "participated" | "witnessed" | "was_told" | "experienced_consequence";
  eventEvidence: string;
  thought: string;
}

export interface AutonomousThoughtOrigin {
  loreCardId: string;
  characterCardId: string;
  eventFingerprint: string;
  basis: AutonomousThoughtDraft["basis"];
  eventEvidence: string;
}

export interface AutonomousLoreProvenance {
  origin: "autonomous";
  subjectCardIds: string[];
  generationSourceId: string;
  generationSourceRevision?: string;
  generationBatchId: string;
}

export interface LoreMetadata {
  autonomous?: AutonomousLoreProvenance;
  occurredAt?: StoryTime;
  lastChangedAt?: StoryTime;
  status: "completed" | "ongoing" | "unresolved" | "superseded";
  sourceMessageIds: string[];
  /** Omitted means unspecified knowledge, never automatic public knowledge. */
  knownTo?: string[];
}

/** Legacy save metadata; no longer offered in the UI or used to gate updates. */
export type StoryCardMemoryMode = "static" | "living" | "historical";
export type StoryCardCompactKind =
  | "pact"
  | "promise"
  | "coverStory"
  | "alliance"
  | "debt"
  | "secret"
  | "truce";
export type StoryCardCompactStatus = "active" | "strained" | "broken" | "resolved" | "superseded";

export interface EventMemory {
  /** Exact Chronicle messages supporting this completed event. */
  sourceMessageIds: string[];
  /** Character names/aliases; candidate links, not unconditional triggers. */
  participants: string[];
  /** Phrases describing situations where this event may be relevant. */
  recallCues: string[];
  kind: "first" | "commitment" | "revelation" | "choice" | "sharedExperience";
}

export interface StoryCard {
  /** Author permission to generate independent off-screen developments involving this subject. */
  autonomousDevelopment?: boolean;
  /** Consider this subject every minTurns to maxTurns story turns, chosen at random. Missing means every turn. */
  autonomousFrequency?: { minTurns: number; maxTurns: number };
  /** Cards linked to this one. Recall treats links as two-way; stored once. Never changes the model request. */
  linkedCardIds?: string[];
  /** Character only. At most one per adventure. Never auto-linked. */
  isPlayer?: boolean;
  id: string;
  title: string;
  keys: string[];
  matchType: TriggerMatchType;
  content: string;
  type: StoryCardType;
  eventMemory?: EventMemory;
  lore?: LoreMetadata;
  relationship?: RelationshipMetadata;
  /**
   * static: always-true reference facts; living: current evolving subject whose
   * updates merge/archive; historical: past event or completed arc record.
   */
  memoryMode: StoryCardMemoryMode;
  active: boolean;
  pinned: boolean;
  protected: boolean;
  inclusionPolicy: ContextInclusionPolicy;
  priority: number;
  state: string;
  /** Token cap for this card's live content; overflow is moved to archivedFacts. 0/undefined = default. */
  tokenBudget?: number;
  /** Structured compact memory type for pacts, promises, cover stories, debts, and similar ongoing constraints. */
  compactKind?: StoryCardCompactKind;
  /** Lifecycle for compact memory. Active/strained/broken compacts stay prominent; resolved/superseded compacts can age out. */
  compactStatus?: StoryCardCompactStatus;
  /** Non-prunable compact terms. These are rendered before current/recent compact facts in context. */
  coreFacts?: string[];
  /** Current operating facts for the compact. */
  currentFacts?: string[];
  /** Recent compact developments. Budgeted lower than core/current facts. */
  recentDevelopments?: string[];
  /** Source turns that produced compact facts, when known. */
  sourceTurnIds?: string[];
  /** Superseded facts pruned out of live content so they stay on record without bloating context. Never injected. */
  archivedFacts?: string;
  /** When true, the LLM will automatically update this card after relevant scenes. */
  autoUpdate: boolean;
  /** Minimum turns between AI-generated updates or proposals for this card. */
  autoUpdateCooldownTurns: number;
  lastAutoUpdateTurn?: number;
  lastMemoryUpdatedAt?: ISODateString;
  memoryUpdateHistory?: MemoryUpdateHistoryEntry[];
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface BrainEntry {
  id: string;
  characterName: string;
  triggers: string[];
  source?: "manual" | "imported" | "generated";
  currentState: string;
  thoughts: Record<string, string>;
  archivedThoughts: Record<string, string>;
  linkedStoryCardId?: string;
  relationshipPressure: string;
  emotionalInterpretation: string;
  recentDevelopments: string;
  notes: string;
  condenseThreshold?: number;
  active: boolean;
  pinned: boolean;
  protected: boolean;
  inclusionPolicy: ContextInclusionPolicy;
  priority: number;
  tokenBudget?: number;
  updateCondition: string;
  updatePrompt: string;
  updateMode: "replace" | "append";
  autoUpdateCooldownTurns?: number;
  lastUpdatedTurn?: number;
  lastUpdatedAt?: ISODateString;
  lastGeneratedUpdatePreview?: string;
  /** When true, thought tags captured from this character are appended visibly to the story output. */
  printThoughts?: boolean;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}


export type TriggerSource = "input" | "output" | "both";
export type TriggerMatchType = "keyword" | "phrase" | "regex";
export type TriggerEvaluationMode = "semantic" | "keyword" | "regex";

export interface TriggerCondition {
  field: "turn" | "stateFlag";
  operator: "equals" | "notEquals" | "gte" | "lte" | "includes";
  value: string | number | boolean;
  key?: string;
}

export type TriggerAction =
  | { type: "activateComponent"; componentId: string }
  | { type: "deactivateComponent"; componentId: string }
  | { type: "pinComponent"; componentId: string }
  | { type: "unpinComponent"; componentId: string }
  | { type: "updateComponent"; componentId: string; patch?: Partial<ComponentEntry> }
  | { type: "updateComponentPressure"; componentId: string }
  | { type: "updateComponentMomentum"; componentId: string }
  | { type: "activateStoryCard"; storyCardId: string }
  | { type: "deactivateStoryCard"; storyCardId: string }
  | { type: "pinStoryCard"; storyCardId: string }
  | { type: "unpinStoryCard"; storyCardId: string }
  | { type: "updateStoryCard"; storyCardId: string; patch?: Partial<StoryCard> }
  | { type: "activateBrain"; brainId: string }
  | { type: "deactivateBrain"; brainId: string }
  | { type: "updateBrain"; brainId: string }
  | { type: "appendBrain"; brainId: string }
  | { type: "appendBrainState"; brainId: string; field?: BrainStateField; text: string }
  | { type: "replaceBrainState"; brainId: string; field?: BrainStateField; text: string }
  | { type: "forceIncludeNextTurn"; targetType: ForceIncludeTargetType; targetId: string };

export interface TriggerRule {
  id: string;
  name: string;
  enabled: boolean;
  source: TriggerSource;
  evaluationMode: TriggerEvaluationMode;
  condition: string;
  updatePrompt: string;
  matchType: TriggerMatchType;
  patterns: string[];
  conditions: TriggerCondition[];
  actions: TriggerAction[];
  priority: number;
  cooldownTurns: number;
  lastFiredTurn?: number;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface TokenBudgetSettings {
  maxContextTokens: number;
  maxRecentMessages: number;
  memoryPriorityMode: MemoryPriorityMode;
  allowSystemToPrioritizeMemory: boolean;
  allowSystemToDropUnpinnedTriggeredCards: boolean;
  recentMessageWindow: number;
  /** The newest N entries are never dropped for budget. Minimum 1, the player's newest action. */
  protectedRecentMessages?: number;
  /** Most autonomous subjects sent in one request. Other due subjects stay due. Minimum 1, default 1. */
  autonomousSubjectsPerRequest?: number;
  sectionBudgets: Partial<Record<ContextSectionKind, number>>;
}

export interface InlineMemoryStats { notes: number; quiet: number; unreadable: number; fallbacks: number; noStoryReasks: number }

export interface MemoryRequestAttribution {
  batchSourceIds?: string[];
  batchId?: string;
  sourceId: string;
  group?: MemoryEvaluationGroup;
  stage: "singlePass" | "assessment" | "generation" | "discovery" | "validation" | "repair" | "brainMaintenance" | "fallback";
  attempt: number;
}
export interface ProviderConfig {
  connectionType?: "online" | "local";
  authMode?: "none" | "apiKey";
  /** Local runtime profile. Custom endpoints omit llama.cpp-specific fields. */
  localRuntime?: "llamaCpp" | "compatible";
  localPromptCaching?: boolean;
  contextWindowTokens?: number;
  requestTimeoutMs?: number;
  /** Runtime only; never credentials or prompt text. */
  memoryRequest?: MemoryRequestAttribution;
  memoryReasoningControl?: import("../providers/memoryReasoning").MemoryReasoningControl;
  name: string;
  baseUrl: string;
  apiKey?: string;
  model: string;
  temperature: number;
  maxOutputTokens: number;
  /** Nucleus sampling — only sample from tokens whose cumulative probability ≥ this (e.g. 0.95). */
  topP?: number;
  /** Only consider the K most-likely tokens. Not supported by all providers (DeepSeek rejects it). */
  topK?: number;
  /** Flat penalty on any token that has already appeared — pushes toward new words/ideas (e.g. 0.8). */
  presencePenalty?: number;
  /** Penalty scaled by how often a token has appeared. */
  frequencyPenalty?: number;
  requestThrottle?: ProviderRequestThrottle;
  /** When true, enable provider prompt-cache hints and OpenRouter sticky routing where supported. */
  promptCaching?: boolean;
  /** Runtime-only OpenRouter session key. Not persisted into adventure saves. */
  sessionId?: string;
  /** OpenRouter-only provider routing preference. Empty/undefined keeps OpenRouter's balanced default. */
  openRouterProviderSort?: OpenRouterProviderSort;
}

export interface ProviderRequestThrottle {
  enabled: boolean;
  minSecondsBetweenRequests: number;
  maxRequestsPerMinute: number;
}

export type OpenRouterProviderSort = "price" | "throughput" | "latency";

/** Target word count for AI responses (50–200). Injected into every turn as a RESPONSE LENGTH instruction. */
export type ResponseLengthHint = number;

export interface ProviderUsage {
  reasoningTokens?: number;
  reportedCostUsd?: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Tokens served from the prompt cache (saved cost). */
  cacheReadTokens?: number;
  /** Tokens written into the prompt cache this request (cache creation cost). */
  cacheCreationTokens?: number;
}

export interface BackgroundProviderConfig {
  localPromptCaching?: boolean;
  connectionType?: ProviderConfig["connectionType"];
  authMode?: ProviderConfig["authMode"];
  localRuntime?: ProviderConfig["localRuntime"];
  contextWindowTokens?: number;
  requestTimeoutMs?: number;
  maxOutputTokens?: number;
  memoryReasoningControl?: import("../providers/memoryReasoning").MemoryReasoningControl;
  baseUrl: string;
  apiKey?: string;
  model: string;
}

export interface SemanticEvaluationSettings {
  /** Memory-only transport; other background tasks keep their existing provider path. */
  memoryEvaluationApi?: "chat" | "openaiResponses";
  evaluationModel: string;
  messagesIncluded: number;
  enabled: boolean;
  showLog: boolean;
  maxParallelUpdateCalls: number;
  /** When set, background evaluation and memory calls use this provider instead of the active preset. */
  backgroundProviderConfig?: BackgroundProviderConfig;
  /** Global cooldown: skip story-card update conditions if any card was updated within this many turns. 0 or undefined = no global limit. */
  storyCardCooldownTurns?: number;
  /** How often to run semantic evaluation (quests, triggers, auto-cards). 0 = disabled, 1 = every turn. Default 1. */
  semanticEvalEveryNTurns: number;
}


export interface MemoryDetectionSettings {
  pipeline?: MemoryPipelineMode;
  /** Legacy narrator/dedicated values remain readable; independent evaluation now owns normal play. */
  evaluator?: "independent" | "narrator" | "dedicated";
  enabled: boolean;
  generateContent: boolean;
  everyNTurns: number;
}

export type ForceIncludeTargetType = "component" | "storyCard" | "brain";

export interface ForceIncludeEntry {
  id: string;
  targetType: ForceIncludeTargetType;
  targetId: string;
  expiresTurn: number;
  createdAt: ISODateString;
}

export interface TriggerLogEntry {
  id: string;
  triggerRuleId: string;
  triggerName: string;
  source: "input" | "output";
  turn: number;
  matchedPattern?: string;
  textSnippet: string;
  actionCount: number;
  createdAt: ISODateString;
}

export interface RawImportEntry {
  id: string;
  source: "json" | "manual";
  type: "raw";
  title: string;
  content: string;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

/** Categories for inline memory tagging (zero-cost, piggybacks on story generation). */
export type InlineMemoryCategory = "relationship" | "world_fact" | "character_reveal" | "plot_beat" | "status_change";

export interface SystemTriggerSettings {
  /** When false, no <memory> tag instructions are injected and no proposals are generated. */
  enabled: boolean;
  /** Per-category opt-out. All true by default. */
  categories: Record<InlineMemoryCategory, boolean>;
}

export type MemoryProposalType =
  | "componentDraft"
  | "storyCard"
  | "brainUpdate"
  | "currentArcStateUpdate"
  | "plotEssentialsUpdate"
  | "plotPressureUpdate"
  | "plotMomentumUpdate"
  | "ignore";

export type MemoryProposalStatus = "pending" | "approved" | "rejected" | "ignored";

export interface StoryCardSuggestionReview {
  /** Compatibility catch-up findings can cite several completed exchanges. */
  additionalSources?: Array<{ id: string; content: string }>;
  evidenceQuotes?: Array<{ messageId: string; quote: string }>;
  operation?: "create" | "update";
  origin: "model" | "deterministic" | "both";
  candidateOnly: boolean;
  eventKind?: string;
  participants: string[];
  targetCandidates: string[];
  suggestedTitle: string;
  sourceMessageId: string;
  sourceContent: string;
  playerMessageId?: string;
  playerContent?: string;
}

export type MemoryPlacementKind = "append" | "create" | "identity" | "historicalLore" | "ongoingLore" | "referenceLore" | "brain" | "none";

/** A semantic review, bound to the exact draft and evidence. Never part of narrator context. */
export interface MemoryPlacementValidation {
  version: 1 | 2 | 3;
  kind: MemoryPlacementKind;
  reason: string;
  newFact: string;
  fingerprint: string;
  sources: Array<{ id: string; content: string }>;
  target?: MemoryTargetSnapshot;
  loreOriginalSourceId?: string;
  identityChange?: { targetId: string; kind: "correction" | "transformation" | "profile"; fact: string; reason?: string;
    evidenceQuotes: Array<{ messageId: string; quote: string }>; supportingLore?: string };
}

export interface MemoryProposal {
  /** Local links added when this proposal commits to a Story Card. Added, never removed, by automatic memory. */
  linkedCardIds?: string[];
  autonomousThoughtDrafts?: AutonomousThoughtDraft[];
  autonomousThoughtEventFingerprint?: string;
  autonomousThoughtOrigin?: AutonomousThoughtOrigin;
  /** Explicit authoring only; never inferred from an automatic model response. */
  manualDraft?: {
    componentType?: DraftComponentType;
    inclusionPolicy?: ContextInclusionPolicy;
    targetSnapshot?: string;
    context: MemoryDraftContext;
    /** Set only by a card's Update Now button. */
    oneClickUpdate?: boolean;
  };
  brainUpdateMode?: "append" | "replace";
  approvalFeedback?: string;
  archivedMemoryHistoryId?: string;
  /** Generated card memory only appends a factual delta or creates a new card. */
  cardOperation?: "append" | "create";
  placementValidation?: MemoryPlacementValidation;
  arcReference?: string;
  /** Independent evaluation evidence and destination at generation time. */
  evaluationSource?: { messages: Array<{ id: string; content: string }>; target?: MemoryTargetSnapshot };
  storyCardReview?: StoryCardSuggestionReview;
  /** Consequential automatic changes require explicit review, regardless of generic auto-approval. */
  requiresReview?: boolean;
  /** Set by explicit authoring controls, never parsed from model updates. */
  userInitiated?: boolean;
  id: string;
  sourceTurnId: string;
  sourceText: string;
  proposedType: MemoryProposalType;
  title: string;
  content: string;
  suggestedTriggers: string[];
  confidence: number;
  rationale: string;
  status: MemoryProposalStatus;
  targetId?: string;
  appendContent?: boolean;
  memoryMode?: StoryCardMemoryMode;
  storyCardType?: StoryCardType | LegacyStoryCardType;
  eventMemory?: EventMemory;
  lore?: LoreMetadata;
  relationship?: RelationshipMetadata;
  autoUpdate?: boolean;
  autoUpdateCooldownTurns?: number;
  storyCardPatch?: Partial<Pick<StoryCard, "active" | "pinned" | "protected" | "inclusionPolicy" | "priority" | "state" | "compactKind" | "compactStatus">>;
  componentPatch?: Partial<Pick<ComponentEntry, "active" | "pinned" | "protected" | "inclusionPolicy" | "priority" | "state" | "autoUpdate" | "autoUpdateCooldownTurns">>;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface MemoryReconcileRequest {
  directive?: string;
  entryCount: number;
  includeBrains: boolean;
}

export type DraftComponentType = "currentArcPlan" | "currentArcState" | "narrationRules" | "aiInstructions" | "plotEssentials" | "custom";

export interface MemoryDraftContext {
  components: "none" | "all" | "selected";
  componentIds: string[];
  storyCardIds: string[];
  recentEntryCount: number;
}

export interface MemoryDraftRequest {
  /** Set only by a card's Update Now button; lets the result follow the adventure's auto-approve switches. */
  oneClickUpdate?: boolean;
  /** Explicit additional update scope for a recent-play card review. */
  reviewSelectedCards?: boolean;
  action: "draft" | "suggest";
  destination: "component" | "storyCard";
  componentType: DraftComponentType;
  storyCardType: StoryCardType;
  relationship?: RelationshipMetadata;
  intent: StoryCardAIBuilderIntent;
  targetId?: string;
  description: string;
  inclusionPolicy: ContextInclusionPolicy;
  context: MemoryDraftContext;
}

export type StoryCardAIBuilderIntent =
  | "auto"
  | "relationship"
  | "character"
  | "location"
  | "faction"
  | "object"
  | "secret"
  | "rule"
  | "subplot"
  | "event";

export interface StoryCardAIBuilderRequest {
  description: string;
  intent: StoryCardAIBuilderIntent;
  memoryMode?: StoryCardMemoryMode;
  recentMessageCount?: number;
  targetCardId?: string;
  autoUpdate?: boolean;
  autoUpdateCooldownTurns?: number;
}

export type PlotAIBuilderTarget = "plotEssentials" | "activePressure";

export interface PlotAIBuilderRequest {
  description: string;
  target: PlotAIBuilderTarget;
  targetComponentId?: string;
  useRecentStory: boolean;
}


export interface EvaluatedCondition {
  sourceType: "triggerRule" | "brain" | "component" | "storyCard";
  id: string;
  label: string;
  condition: string;
}

export interface GeneratedContentPreview {
  targetType: "brain" | "component" | "storyCard";
  targetId?: string;
  title: string;
  preview: string;
}

export interface EvaluationLogEntry {
  id: string;
  turn: number;
  createdAt: ISODateString;
  conditionsEvaluated: EvaluatedCondition[];
  conditionsFired: string[];
  actionsExecuted: string[];
  generatedContent: GeneratedContentPreview[];
  errors: string[];
}

export interface PendingAdventureUpdate {
  id: string;
  createdAt: ISODateString;
  source: "semanticEvaluation" | "memoryCycle" | "manual";
  actions: AdventureAction[];
}

export interface NextTurnNote {
  content: string;
  active: boolean;
  pinned: boolean;
  protected: boolean;
  priority: number;
  expiresAfterUse: boolean;
  createdAt?: ISODateString;
  updatedAt?: ISODateString;
}

export type StoryEditPatch =
  | { type: "insertMessage"; message: Message; index?: number }
  | { type: "deleteMessage"; messageId: string }
  | { type: "updateMessage"; messageId: string; content: string }
  | { type: "updateOpeningScene"; content: string };

export interface StoryEditHistoryEntry {
  id: string;
  label: string;
  createdAt: ISODateString;
  undo: StoryEditPatch;
  redo: StoryEditPatch;
}

export type ApiCallPurpose = "narration" | "correction" | "continuityCheck" | "memoryEvaluation" | "memoryRecovery" | "otherBackground";
export interface ApiCallRecord extends GenerationMetadata {
  elapsedMs?: number;
  localTimings?: { promptMs?: number; generationMs?: number; cachedTokens?: number; processedPromptTokens?: number };
  partialUsage?: Pick<ProviderUsage, "reasoningTokens" | "reportedCostUsd" | "cacheReadTokens"> & { inputTokens?: number; outputTokens?: number };
  httpStatus?: number;
  memoryRequest?: MemoryRequestAttribution;
  id: string;
  sessionId?: string;
  purpose: ApiCallPurpose;
  outputTokenLimit?: number;
  memoryInstructionPresent?: boolean;
  memoryEnvelope?: "present" | "missing" | "incomplete";
  finishReason?: string;
  startedAt: string;
  status: "started" | "succeeded" | "failed";
  usage?: ProviderUsage;
}
export interface ApiCallTotals {
  requests: number;
  failedRequests: number;
  unreportedUsage: number;
  promptTokens: number;
  completionTokens: number;
}

export interface PendingBrainDelta {
  brainId: string;
  sourceId: string;
  sourceTurn: number;
  sourceContent: string;
  delta: string;
  evidenceMessageIds: string[];
}

/** Immutable portable blocks. Unknown versions remain preserved, with explicit decode errors. */
export interface CompressedMemoryHistoryBlock {
  id: string;
  format: "aist-memory-history";
  version: 1;
  encoding: "typed-json-gzip-base64";
  kind: "proposal" | "evaluation";
  recordId: string;
  decodedBytes: number;
  sha256: string;
  data: string;
}
export type MemoryHistoryRecord = { kind: "proposal"; id: string; value: MemoryProposal }
  | { kind: "evaluation"; id: string; value: MemoryEvaluationState };
export type HistoricalProposalAction = Extract<AdventureAction, { type: "APPROVE_MEMORY_PROPOSAL" | "UPDATE_MEMORY_PROPOSAL" | "REJECT_MEMORY_PROPOSAL" | "IGNORE_MEMORY_PROPOSAL" }>;
export interface ActiveState {
  /** Explicit cleanup epoch; prevents old worker/save archive merges undoing cleanup. */
  debugHistoryGeneration?: number;
  /** Compact legacy source-edit markers, including sources temporarily held in undo history. */
  legacyMemoryEvaluationSourceIds?: string[];
  compressedMemoryHistory?: { version: 1; blocks: Record<string, CompressedMemoryHistoryBlock> };
  pendingBrainDeltas?: PendingBrainDelta[];
  /** Character list display order; does not change context priorities or Brain content. */
  brainOrder?: string[];
  turn: number;
  forceIncludeNextTurn: ForceIncludeEntry[];
  triggerLog: TriggerLogEntry[];
  memoryDiagnostics?: MemoryDiagnostic[];
  evaluationLog: EvaluationLogEntry[];
  memoryProposals: MemoryProposal[];
  pendingUpdates: PendingAdventureUpdate[];
  storyUndoStack: StoryEditHistoryEntry[];
  storyRedoStack: StoryEditHistoryEntry[];
  nextTurnNote: NextTurnNote;
  rawImports: RawImportEntry[];
  stateFlags: Record<string, string | number | boolean>;
  /** Per-adventure response length preference — injected as a length instruction into every turn. */
  responseLengthHint: ResponseLengthHint;
  /** Cumulative token usage for background calls (brain updates and evaluation). */
  backgroundTokenUsage: { promptTokens: number; completionTokens: number };
  /** Set when the player's input matches a continuity challenge phrase. Consumed after one turn. */
  challengeMode: boolean;
  /** Turn number when the memory cycle last ran for this adventure. */
  lastMemoryCycleTurn?: number;
  /** Persist before sending recovery; failures/reloads wait for the next batch interval. */
  lastMemoryRecoveryAttemptTurn?: number;
  lastMemoryRecoveryAttemptKind?: "fresh" | "retry";
  /** Successful story turns only: OOC messages and regeneration do not advance recovery. */
  memoryRecoveryStoryTurn?: number;
  /** Story turn at which each autonomous subject is next due. Missing means due now. */
  autonomousNextDueTurn?: Record<string, number>;
  /** Inline note outcomes, shown in Memory Suggestions → Decisions. */
  inlineMemoryStats?: InlineMemoryStats;
  apiCalls?: ApiCallRecord[];
  apiCallTotals?: Partial<Record<ApiCallPurpose, ApiCallTotals>>;
  /** Turn number when semantic evaluation last ran. */
  lastSemanticEvalTurn?: number;
}

export interface Adventure {
  /** Optional explicitly verified USD tariffs; never inferred from a model name. */
  verifiedApiTariffs?: import("../providers/memoryCostSummary").VerifiedTariff[];
  id: string;
  title: string;
  openingScene: string;
  storyClock?: StoryClock;
  createdAt: ISODateString;
  updatedAt: ISODateString;
  metadata: JsonObject;
  autoSaveEnabled: boolean;
  autoSaveEveryNTurns: number;
  autoSaveEveryNMinutes?: number;
  components: ComponentEntry[];
  storyCards: StoryCard[];
  brains: BrainEntry[];
  triggerRules: TriggerRule[];
  messages: Message[];
  activeState: ActiveState;
  tokenBudgetSettings: TokenBudgetSettings;
  modelConfig: ProviderConfig;
  semanticEvaluationSettings: SemanticEvaluationSettings;
  memorySuggestionsEnabled?: boolean;
  memoryAutoApprove: MemoryAutoApproveSettings;
  memoryDetectionSettings: MemoryDetectionSettings;
  systemTriggers: SystemTriggerSettings;
}

export interface MemoryAutoApproveSettings {
  autonomousLoreStoryCard?: boolean;
  plotEssentialsUpdate: boolean;
  currentArcStateUpdate?: boolean;
  plotPressureUpdate: boolean;
  brainUpdate: boolean;
  loreStoryCard: boolean;
  relationshipStoryCard: boolean;
  otherStoryCard: boolean;
}

export interface AdventureThumbnailImage {
  dataUrl: string;
  name?: string;
  altText?: string;
  mimeType?: string;
  updatedAt?: ISODateString;
}

export interface NewAdventureSetup {
  title: string;
  openingScene: string;
  components: ComponentEntry[];
  storyCards: StoryCard[];
  thumbnailImage?: AdventureThumbnailImage;
}

export interface CloudSyncSettings {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  path: string;
  createPrivateRepoIfMissing: boolean;
}

export interface GitHubSaveSettings {
  savesBasePath: string;
}

export interface GitHubSaveSlot {
  saveId: string;
  adventureId: string;
  title: string;
  savedAt: ISODateString;
  turnCount: number;
  saveType: "manual" | "auto";
}

export type ContextSectionKind =
  | "system"          // A. System Shell
  | "aiInstructions"  // B. AI Instructions components
  | "plotEssentials"  // C. Plot Essentials components
  | "components"      // E. General always-on / pinned components
  | "storyCards"      // F. Story Cards + Auto-Cards (triggered / pinned)
  | "brains"          // G. Brain entries
  | "nextTurnNote"    // J. Next Output Bias
  | "recentMessages"  // K. Recent Messages
  | "challengeMode";  // M. Continuity Challenge — one-turn verification instruction

export type ExcludedReason = "relationship_members_missing" | "relationship_invalid_links" | "budget_exceeded" | "inactive" | "cooldown" | "not_triggered";

export interface ContextItem {
  id: string;
  sourceType:
    | "system"
    | "component"
    | "storyCard"
    | "brain"
    | "nextTurnNote"
    | "message";
  title: string;
  content: string;
  priority: number;
  tokenEstimate: number;
  protected: boolean;
  pinned: boolean;
  active: boolean;
  inclusionPolicy: ContextInclusionPolicy;
  generatedBy: "user" | "system" | "ai";
}

export interface ContextSection {
  id: ContextSectionKind;
  label: string;
  order: number;
  items: ContextItem[];
  content: string;
  tokenEstimate: number;
}

export interface ExcludedContextItem {
  id: string;
  sourceType: ContextItem["sourceType"];
  title: string;
  reason: ExcludedReason;
  detail?: string;
}

export interface ContextBuildDecision {
  itemId: string;
  sourceType: ContextItem["sourceType"];
  title: string;
  action: "included" | "excluded" | "dropped" | "truncated" | "ordered";
  reason: string;
  detail: string;
}

export interface ChatMessage {
  role: MessageRole;
  content: string;
}

export interface ContextBuildResult {
  semanticRetrieval?: import("../retrieval/vectorTypes").RetrievalDiagnostics;
  semanticDecisions?: Array<import("../retrieval/vectorTypes").VectorCandidate & {
    title: string;
    ordinaryReasons: string[];
    included: boolean;
    exclusionReason?: ExcludedContextItem["reason"];
    exclusion?: string;
  }>;
  localCacheComparison?: { firstChangedSection?: ContextSectionKind; commonPrefixCharacters: number; previousRequest: boolean };
  messages: ChatMessage[];
  sections: ContextSection[];
  totalEstimatedTokens: number;
  excludedItems: ExcludedContextItem[];
  decisions: ContextBuildDecision[];
  /** Story Card / Brain ids whose trigger patterns matched current turn text. */
  triggeredThreadIds: string[];
  /** Pending Memory Proposals — not in model context; shown in preview for user review. */
  pendingProposals: MemoryProposal[];
}

export type BrainStateField =
  | "currentState"
  | "thoughts"
  | "relationshipPressure"
  | "emotionalInterpretation"
  | "recentDevelopments"
  | "notes";

/** Patch produced by AI brain updates. thoughts is a Record where null values archive that key. */
export type BrainPatch = {
  currentState?: string;
  relationshipPressure?: string;
  emotionalInterpretation?: string;
  recentDevelopments?: string;
  notes?: string;
  thoughts?: Record<string, string | null>;
};

export type AdventureAction =
  | { type: "MERGE_MEMORY_HISTORY_PROGRESS"; baseline: Adventure; latest: Adventure }
  | { type: "SET_MEMORY_SUGGESTIONS_ENABLED"; enabled: boolean }
  | { type: "CLEAR_SUGGESTION_HISTORY" }
  | { type: "CLEAR_DECISION_HISTORY" }
  | { type: "PRUNE_DEBUG_HISTORY" }
  | { type: "ARCHIVE_MEMORY_HISTORY"; adventureId: string; record: MemoryHistoryRecord; block: CompressedMemoryHistoryBlock }
  | { type: "APPLY_ARCHIVED_PROPOSAL_ACTION"; adventureId: string; archiveId: string; proposal: MemoryProposal; action: HistoricalProposalAction }
  | { type: "CLAIM_SINGLE_PASS_MEMORY_BATCH"; checkpoints: Array<{ sourceId: string; checkpoint: SinglePassMemoryCheckpoint }>; manual?: boolean }
  | { type: "COMMIT_SINGLE_PASS_MEMORY_BATCH"; batchId: string; sources: Array<{ result: SinglePassMemorySourceResult; checkpoint: SinglePassMemoryCheckpoint }> }
  | { type: "FAIL_SINGLE_PASS_MEMORY_BATCH"; batchId: string; sourceIds: string[]; reason: string; stack?: string }

  | { type: "RECORD_MEMORY_DIAGNOSTIC"; entry: MemoryDiagnostic }
  | { type: "QUEUE_MEMORY_EVALUATION"; sourceId: string; turn: number; pipeline?: MemoryPipelineMode }
  | { type: "STORE_MEMORY_ASSESSMENT_BATCH"; sources: MemoryAssessmentBatchSource[] }
  | { type: "CLAIM_MEMORY_EVALUATION"; sourceId: string; turn: number; manual?: boolean }
  | { type: "COMMIT_MEMORY_EVALUATION_GROUP"; source: { id: string; content: string }; group: MemoryEvaluationGroup; dependencies: Array<{ id: string; content: string }>; targets: MemoryTargetSnapshot[]; actions: AdventureAction[]; error?: string; revision?: string; discoveryCheckpoint?: MemoryDiscoveryCheckpoint; assessment?: MemoryAssessmentCheckpoint; groupWork?: MemoryGroupWork; decisionState?: string; brainBatch?: { enqueue: PendingBrainDelta[]; consumeKeys: string[] } }
  | { type: "SCAN_STORY_CARD_EXCHANGE"; sourceMessageId: string; manual?: boolean }
  | { type: "SET_STORY_CLOCK"; clock: StoryClock }
  | { type: "SET_TITLE"; title: string }
  | { type: "SET_OPENING_SCENE"; content: string }
  | { type: "UPDATE_METADATA"; metadata: JsonObject }
  | { type: "ADD_MESSAGE"; role: MessageRole; content: string; id?: string; createdAt?: ISODateString; inputMode?: InputMode; usage?: ProviderUsage; generation?: GenerationMetadata }
  | { type: "UPDATE_MESSAGE"; messageId: string; content: string }
  | { type: "DELETE_MESSAGE"; messageId: string }
  | { type: "DELETE_LAST_MESSAGE" }
  | { type: "REMOVE_LAST_ASSISTANT_MESSAGE" }
  | { type: "UNDO_STORY_EDIT" }
  | { type: "REDO_STORY_EDIT" }
  | { type: "INCREMENT_TURN" }
  | { type: "CONVERT_ARC_STATE_TO_LORE"; componentId: string }
  | { type: "UPSERT_COMPONENT"; component: ComponentEntry }
  | { type: "DELETE_COMPONENT"; componentId: string }
  | { type: "ACTIVATE_COMPONENT"; componentId: string }
  | { type: "DEACTIVATE_COMPONENT"; componentId: string }
  | { type: "PIN_COMPONENT"; componentId: string }
  | { type: "UNPIN_COMPONENT"; componentId: string }
  | { type: "UPDATE_COMPONENT"; componentId: string; patch: Partial<ComponentEntry> }
  | { type: "APPLY_COMPONENT_UPDATE"; componentId: string; content: string }
  | { type: "REORDER_COMPONENT"; componentId: string; direction: "up" | "down" }
  | { type: "IMPORT_STORY_CARDS"; storyCards: StoryCard[] }
  | { type: "UPSERT_STORY_CARD"; storyCard: StoryCard }
  | { type: "DELETE_STORY_CARD"; storyCardId: string }
  | { type: "ACTIVATE_STORY_CARD"; storyCardId: string }
  | { type: "DEACTIVATE_STORY_CARD"; storyCardId: string }
  | { type: "PIN_STORY_CARD"; storyCardId: string }
  | { type: "UNPIN_STORY_CARD"; storyCardId: string }
  | { type: "UPDATE_STORY_CARD"; storyCardId: string; patch: Partial<StoryCard> }
  | { type: "APPLY_STORY_CARD_UPDATE"; storyCardId: string; content?: string; patch?: Partial<Pick<StoryCard, "keys" | "state">> }
  | { type: "MARK_STORY_CARD_UPDATED"; storyCardId: string; turn: number; proposalId?: string }
  | { type: "MARK_COMPONENT_UPDATED"; componentId: string; turn: number }
  | { type: "REORDER_STORY_CARD"; storyCardId: string; direction: "up" | "down" }
  | { type: "UPSERT_BRAIN"; brain: BrainEntry }
  | { type: "REORDER_BRAIN"; brainId: string; direction: "up" | "down"; neighborId?: string }
  | { type: "DELETE_BRAIN"; brainId: string }
  | { type: "ACTIVATE_BRAIN"; brainId: string }
  | { type: "DEACTIVATE_BRAIN"; brainId: string }
  | { type: "PIN_BRAIN"; brainId: string }
  | { type: "UNPIN_BRAIN"; brainId: string }
  | { type: "UPDATE_BRAIN"; brainId: string; patch: Partial<BrainEntry> }
  | { type: "APPEND_BRAIN_STATE"; brainId: string; field?: BrainStateField; text: string }
  | { type: "REPLACE_BRAIN_STATE"; brainId: string; field?: BrainStateField; text: string }
  | { type: "APPLY_BRAIN_UPDATE"; diagnosticSourceId?: string; brainId: string; patch: BrainPatch; mode?: "replace" | "append"; turn?: number; preview?: string }
  | { type: "UPSERT_TRIGGER_RULE"; triggerRule: TriggerRule }
  | { type: "DELETE_TRIGGER_RULE"; triggerRuleId: string }
  | { type: "UPDATE_TRIGGER_RULE"; triggerRuleId: string; patch: Partial<TriggerRule> }
  | { type: "MARK_TRIGGER_FIRED"; triggerRuleId: string; turn: number }
  | { type: "LOG_TRIGGER_FIRE"; entry: TriggerLogEntry }
  | { type: "LOG_EVALUATION_RESULT"; entry: EvaluationLogEntry }
  | { type: "FORCE_INCLUDE_NEXT_TURN"; targetType: ForceIncludeTargetType; targetId: string }
  | { type: "ADD_RAW_IMPORT"; rawImport: RawImportEntry }
  | { type: "UPDATE_RAW_IMPORT"; rawImportId: string; patch: Partial<RawImportEntry> }
  | { type: "DELETE_RAW_IMPORT"; rawImportId: string }
  | { type: "ADD_MEMORY_PROPOSAL"; proposal: MemoryProposal }
  | { type: "UPDATE_MEMORY_PROPOSAL"; proposalId: string; patch: Partial<MemoryProposal>; expectedFingerprint?: string }
  | { type: "APPROVE_MEMORY_PROPOSAL"; proposalId: string; editedProposal?: Partial<MemoryProposal>; automatic?: boolean }
  | { type: "REJECT_MEMORY_PROPOSAL"; proposalId: string }
  | { type: "IGNORE_MEMORY_PROPOSAL"; proposalId: string }
  | { type: "SET_TOKEN_BUDGET_SETTINGS"; settings: TokenBudgetSettings }
  | { type: "SET_SYSTEM_TRIGGER_SETTINGS"; settings: SystemTriggerSettings }
  | { type: "SET_MODEL_CONFIG"; config: ProviderConfig }
  | { type: "SET_SEMANTIC_EVALUATION_SETTINGS"; settings: SemanticEvaluationSettings }
  | { type: "SET_MEMORY_AUTO_APPROVE"; settings: MemoryAutoApproveSettings }
  | { type: "SET_MEMORY_DETECTION_SETTINGS"; settings: MemoryDetectionSettings }
  | { type: "SET_STATE_FLAG"; key: string; value: string | number | boolean }
  | { type: "SET_RESPONSE_LENGTH_HINT"; hint: number }
  | { type: "RECORD_API_CALL"; record: ApiCallRecord }
  | { type: "ADVANCE_MEMORY_RECOVERY_TURN" }
  | { type: "SCHEDULE_AUTONOMOUS_SUBJECTS"; entries: { storyCardId: string; nextDueTurn: number }[] }
  | { type: "MARK_MEMORY_SOURCE_QUIET"; sourceId: string; reason: "no_notes" | "unreadable_notes" }
  | { type: "RESOLVE_QUIET_MEMORY_SOURCES"; beforeSourceId: string }
  | { type: "COUNT_INLINE_MEMORY_OUTCOME"; outcome: keyof InlineMemoryStats }
  | { type: "QUEUE_MEMORY_RECOVERY"; messageId: string; turn: number; cause?: string }
  | { type: "CLAIM_MEMORY_RECOVERY"; turn: number; sources?: Array<{ id: string; content: string }> }
  | { type: "FAIL_MEMORY_RECOVERY"; sources: Array<{ id: string; content: string }>; turn: number; error: string }
  | { type: "COMPLETE_MEMORY_RECOVERY"; sources: Array<{ id: string; content: string }>; dependencies?: Array<{ id: string; content: string }>; actions: AdventureAction[] }
  | { type: "ACCUMULATE_BACKGROUND_TOKENS"; promptTokens: number; completionTokens: number }
  | { type: "SET_NEXT_TURN_NOTE"; note: Partial<NextTurnNote> }
  | { type: "CLEAR_NEXT_TURN_NOTE" }
  | { type: "CONSUME_NEXT_TURN_NOTE" }
  | { type: "QUEUE_PENDING_UPDATE"; update: PendingAdventureUpdate }
  | { type: "FLUSH_PENDING_UPDATES" }
  | { type: "SET_CHALLENGE_MODE" }
  | { type: "SET_LAST_MEMORY_CYCLE_TURN"; turn: number }
  | { type: "SET_LAST_SEMANTIC_EVAL_TURN"; turn: number }
  | { type: "RESET_RUNTIME_STATE" }
  | { type: "SET_AUTO_SAVE_SETTINGS"; autoSaveEnabled: boolean; autoSaveEveryNTurns: number; autoSaveEveryNMinutes?: number };
