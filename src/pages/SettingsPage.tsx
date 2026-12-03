import { useState } from "react";
import { MEMORY_DEBUG_LOGGING, setMemoryDebugLogging } from "../config/debugLogging";
import { LocalModelSettings } from "./LocalModelSettings";
import { VectorRetrievalSettings } from "../components/VectorRetrievalSettings";
import type { useVectorRetrieval } from "../hooks/useVectorRetrieval";
import { localProviderDefaults } from "../providers/providerConfig";
import type {
  Adventure,
  AdventureAction,
  CloudSyncSettings,
  MemoryDetectionSettings,
  MemoryPriorityMode,
  OpenRouterProviderSort,
  ProviderRequestThrottle,
  SemanticEvaluationSettings,
  TokenBudgetSettings,
} from "../types/adventure";
import type { GlobalAdventureSettings, ProviderPreset, RuntimeProviderSettings, UiPreferences } from "./pageTypes";
import { defaultUiPreferences } from "./pageTypes";
import { CheckboxField, Field, JsonTextarea, NumberInput } from "./shared";
import { protectedRecentCount, recentEntriesSummary } from "../contextBuilder/contextBuilder";
import { autonomousSubjectsPerRequest } from "../memory/autonomousSchedule";
import {
  lightTokenBudgetPreset,
  defaultTokenBudgetSettings,
  heavyTokenBudgetPreset,
} from "../state/defaults";
import {
  createDevelopmentAdventureJson,
  createDevelopmentStoryCardsJson,
  developmentAdventureTitle,
} from "../dev/developmentAdventure";
import {
  createDispatchAdventureJson,
  createDispatchStoryCardsJson,
  dispatchAdventureTitle,
} from "../dev/dispatchAdventure";

function downloadJson(filename: string, text: string) {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

const fallbackThrottle: ProviderRequestThrottle = {
  enabled: false,
  minSecondsBetweenRequests: 2,
  maxRequestsPerMinute: 20,
};

interface SettingsPageProps {
  vectorRetrieval?: ReturnType<typeof useVectorRetrieval>;
  adventure?: Adventure;
  dispatch: (action: AdventureAction) => void;
  providerPresets: ProviderPreset[];
  activePresetId: string;
  onProviderPresetsChange: (presets: ProviderPreset[]) => void;
  onSelectPreset: (id: string) => void;
  uiPreferences: UiPreferences;
  onUiPreferencesChange: (prefs: UiPreferences) => void;
  globalAdventureSettings: GlobalAdventureSettings;
  onGlobalAdventureSettingsChange: (settings: GlobalAdventureSettings) => void;
  cloudSyncSettings?: CloudSyncSettings;
  cloudSyncStatus?: string;
  onCloudSyncSettingsChange?: (settings: CloudSyncSettings) => void;
  onPushCloudSync?: () => Promise<void>;
  onPullCloudSync?: () => Promise<void>;
  onLoadDevelopmentAdventure?: () => Promise<void>;
  onLoadDispatchAdventure?: () => Promise<void>;
}

export function SettingsPage({
  vectorRetrieval,
  adventure,
  dispatch,
  providerPresets,
  activePresetId,
  onProviderPresetsChange,
  onSelectPreset,
  uiPreferences,
  onUiPreferencesChange,
  globalAdventureSettings,
  onGlobalAdventureSettingsChange,
  cloudSyncSettings,
  cloudSyncStatus,
  onCloudSyncSettingsChange,
  onPushCloudSync,
  onPullCloudSync,
  onLoadDevelopmentAdventure,
  onLoadDispatchAdventure,
}: SettingsPageProps) {
  const advanced = uiPreferences.showAdvancedSettings;
  const [expandedPresetId, setExpandedPresetId] = useState<string | null>(null);
  const [addingModel, setAddingModel] = useState(false);
  const [debugLogging, setDebugLogging] = useState(MEMORY_DEBUG_LOGGING);

  const activePreset = providerPresets.find((p) => p.id === activePresetId) ?? providerPresets[0];

  function updateUi(patch: Partial<UiPreferences>) {
    onUiPreferencesChange({ ...uiPreferences, ...patch });
  }

  function updateCloudSync(patch: Partial<CloudSyncSettings>) {
    if (!cloudSyncSettings || !onCloudSyncSettingsChange) return;
    onCloudSyncSettingsChange({ ...cloudSyncSettings, ...patch });
  }

  function updatePreset(id: string, patch: Partial<ProviderPreset>) {
    const updated = providerPresets.map((p) => (p.id === id ? { ...p, ...patch } : p));
    onProviderPresetsChange(updated);
    if (adventure && id === activePresetId) {
      const next = updated.find((p) => p.id === id)!;
      dispatch({ type: "SET_MODEL_CONFIG", config: next });
    }
  }

  function updatePresetApiKey(id: string, apiKey: string) {
    onProviderPresetsChange(providerPresets.map((p) => (p.id === id ? { ...p, apiKey } : p)));
  }

  function updateThrottle(id: string, patch: Partial<ProviderRequestThrottle>) {
    const preset = providerPresets.find((p) => p.id === id);
    if (!preset) return;
    const current = preset.requestThrottle ?? fallbackThrottle;
    updatePreset(id, { requestThrottle: { ...current, ...patch } });
  }

  function addPreset(connectionType: "online" | "local") {
    const base = activePreset ?? providerPresets[0];
    const newId = `preset-${Date.now()}`;
    const newPreset: ProviderPreset = { ...(base ?? { name: "", baseUrl: "", model: "", apiKey: "", temperature: 0.7, maxOutputTokens: 2048, topP: 0.95, presencePenalty: 0.8, frequencyPenalty: 0 }),
      ...(connectionType === "local" ? localProviderDefaults : { connectionType: "online" as const, authMode: "apiKey" as const, localRuntime: undefined, contextWindowTokens: undefined, requestTimeoutMs: undefined, memoryReasoningControl: undefined }),
      id: newId, label: connectionType === "local" ? "Local Qwen" : "New Model", apiKey: "",
      ...(connectionType === "online" && base?.connectionType === "local" ? { name: "", baseUrl: "", model: "" } : {}),
    };
    onProviderPresetsChange([...providerPresets, newPreset]);
    setExpandedPresetId(newId);
    setAddingModel(false);
  }

  function deletePreset(id: string) {
    const remaining = providerPresets.filter((p) => p.id !== id);
    onProviderPresetsChange(remaining);
    if (id === activePresetId && remaining.length > 0) onSelectPreset(remaining[0].id);
    if (expandedPresetId === id) setExpandedPresetId(remaining[0]?.id ?? null);
  }

  function updateBudget(patch: Partial<TokenBudgetSettings>) {
    if (adventure) { dispatch({ type: "SET_TOKEN_BUDGET_SETTINGS", settings: { ...adventure.tokenBudgetSettings, ...patch } }); return; }
    onGlobalAdventureSettingsChange({ ...globalAdventureSettings, tokenBudgetSettings: { ...activeSettings.tokenBudgetSettings, ...patch } });
  }

  function updateSemanticSettings(patch: Partial<SemanticEvaluationSettings>) {
    if (adventure) { dispatch({ type: "SET_SEMANTIC_EVALUATION_SETTINGS", settings: { ...adventure.semanticEvaluationSettings, ...patch } }); return; }
    onGlobalAdventureSettingsChange({ ...globalAdventureSettings, semanticEvaluationSettings: { ...activeSettings.semanticEvaluationSettings, ...patch } });
  }

  function updateMemoryDetection(patch: Partial<MemoryDetectionSettings>) {
    onGlobalAdventureSettingsChange({ ...globalAdventureSettings, memoryDetectionSettings: { ...globalAdventureSettings.memoryDetectionSettings, ...patch } });
  }


  const activeSettings: GlobalAdventureSettings = adventure ? {
    tokenBudgetSettings: adventure.tokenBudgetSettings,
    semanticEvaluationSettings: adventure.semanticEvaluationSettings,
    memoryDetectionSettings: adventure.memoryDetectionSettings,
  } : globalAdventureSettings;
  const activeModelLabel = activePreset?.label || activePreset?.model || "No model";
  const backgroundStatus = activeSettings.semanticEvaluationSettings.enabled
    ? `every ${activeSettings.semanticEvaluationSettings.semanticEvalEveryNTurns ?? 1} turns`
    : "off";

  return (
    <section className="page editor-surface settings-page">
      <div className="editor-page-summary">
        <p className="muted">
          App-wide controls for reading comfort, model routing, background cost, memory detection, and sync.
          The common controls stay first; advanced controls stay grouped below.
        </p>
        <div className="editor-stat-row" aria-label="Settings summary">
          <span>{uiPreferences.density}</span>
          <span>{uiPreferences.darkMode ? "dark" : "light"}</span>
          <span>{activeModelLabel}</span>
          <span>background {backgroundStatus}</span>
          {advanced && <span>advanced</span>}
        </div>
      </div>

      <div className="settings-section-grid">
        {vectorRetrieval && <VectorRetrievalSettings retrieval={vectorRetrieval} />}

        {/* ── Interface ─────────────────────────────── */}
        <article className="panel settings-card settings-interface-panel">
          <h3>Interface</h3>
          <CheckboxField label="Dark mode" checked={uiPreferences.darkMode} onChange={(darkMode) => updateUi({ darkMode })} />
          <div className="grid two">
            <Field label="Dark mode text color">
              <input
                type="color"
                value={uiPreferences.darkModeTextColor || defaultUiPreferences.darkModeTextColor}
                onChange={(e) => updateUi({ darkModeTextColor: e.target.value })}
              />
            </Field>
            <Field label="Reset text color">
              <button type="button" onClick={() => updateUi({ darkModeTextColor: defaultUiPreferences.darkModeTextColor })}>
                Reset
              </button>
            </Field>
          </div>
          <Field label="Density">
            <select
              value={uiPreferences.density}
              onChange={(e) => updateUi({ density: e.target.value as "compact" | "comfortable" })}
            >
              <option value="comfortable">Comfortable</option>
              <option value="compact">Compact</option>
            </select>
          </Field>
          <div className="grid two">
            <Field label="Story text size (px)">
              <NumberInput min={12} max={24} value={uiPreferences.storyFontSize} onChange={(storyFontSize) => updateUi({ storyFontSize })} />
            </Field>
            <Field label="Story box width (px)">
              <NumberInput min={520} max={1800} value={uiPreferences.storyContentWidth} onChange={(storyContentWidth) => updateUi({ storyContentWidth })} />
            </Field>
            <Field label="Story box position">
              <select
                value={uiPreferences.storyContentAlign}
                onChange={(e) => updateUi({ storyContentAlign: e.target.value as UiPreferences["storyContentAlign"] })}
              >
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
            </Field>
            <Field label="Max content width (px)">
              <NumberInput min={600} max={1800} value={uiPreferences.maxContentWidth} onChange={(maxContentWidth) => updateUi({ maxContentWidth })} />
            </Field>
          </div>
          <CheckboxField
            label="Show token estimates in play"
            checked={uiPreferences.showTokenEstimates}
            onChange={(showTokenEstimates) => updateUi({ showTokenEstimates })}
          />
          <CheckboxField
            label="Show advanced settings"
            checked={uiPreferences.showAdvancedSettings}
            onChange={(showAdvancedSettings) => updateUi({ showAdvancedSettings })}
          />
        </article>

        {/* ── Models ────────────────────────────────── */}
        <article className="panel settings-card settings-models-panel">
          <div className="preset-list-header">
            <h3 style={{ margin: 0 }}>Models</h3>
            <button type="button" onClick={() => setAddingModel(!addingModel)}>+ Add Model</button>
          </div>
          {addingModel && <div className="button-row" aria-label="New model connection type">
            <button type="button" onClick={() => addPreset("online")}>Online</button>
            <button type="button" onClick={() => addPreset("local")}>Local (this device)</button>
          </div>}
          {providerPresets.map((preset) => {
            const isActive = preset.id === activePresetId;
            const isExpanded = expandedPresetId === preset.id;
            return (
              <div key={preset.id} className="preset-item">
                <div className="preset-item-header">
                  <button
                    type="button"
                    className="preset-item-toggle"
                    onClick={() => setExpandedPresetId(isExpanded ? null : preset.id)}
                  >
                    <strong>{preset.label || "(unnamed)"}</strong>
                    <span className="muted preset-item-model"> · {preset.model || "no model set"}</span>
                    <span className="preset-item-caret">{isExpanded ? " ▲" : " ▼"}</span>
                  </button>
                  <div className="preset-item-actions">
                    {isActive ? (
                      <span className="status-pill">Active</span>
                    ) : (
                      <button type="button" onClick={() => onSelectPreset(preset.id)}>Use</button>
                    )}
                    {providerPresets.length > 1 && (
                      <button type="button" className="danger" onClick={() => deletePreset(preset.id)}>Delete</button>
                    )}
                  </div>
                </div>
                {isExpanded && (
                  <div className="preset-item-form">
                    <p>Connection: <strong>{preset.connectionType === "local" ? "Local (this device)" : "Online"}</strong></p>
                    <div className="grid two">
                      <Field label="Label">
                        <input value={preset.label} onChange={(e) => updatePreset(preset.id, { label: e.target.value })} />
                      </Field>
                      <Field label="Provider Name">
                        <input value={preset.name} onChange={(e) => updatePreset(preset.id, { name: e.target.value })} />
                      </Field>
                    </div>
                    <Field label="Base URL">
                      <input value={preset.baseUrl} onChange={(e) => updatePreset(preset.id, { baseUrl: e.target.value })} />
                    </Field>
                    <Field label="Model">
                      <input value={preset.model} onChange={(e) => updatePreset(preset.id, { model: e.target.value })} />
                    </Field>
                    {preset.connectionType === "local" && <Field label="Authentication"><select value={preset.authMode ?? "none"} onChange={event => updatePreset(preset.id, { authMode: event.target.value as "none" | "apiKey" })}>
                      <option value="none">None (loopback server)</option><option value="apiKey">API key</option>
                    </select></Field>}
                    {(preset.connectionType !== "local" || preset.authMode === "apiKey") && <Field label="API Key">
                      <input
                        type="password"
                        value={preset.apiKey}
                        onChange={(e) => updatePresetApiKey(preset.id, e.target.value)}
                        placeholder="Stored only in localStorage"
                      />
                    </Field>}
                    {preset.connectionType === "local" && <LocalModelSettings preset={preset} onChange={patch => updatePreset(preset.id, patch)} />}
                    <div className="grid two">
                      <Field label="Temperature">
                        <NumberInput value={preset.temperature} onChange={(temperature) => updatePreset(preset.id, { temperature })} />
                      </Field>
                      <Field label="Max Output Tokens">
                        <NumberInput min={1} value={preset.maxOutputTokens} onChange={(maxOutputTokens) => updatePreset(preset.id, { maxOutputTokens })} />
                      </Field>
                      <Field label="Top P (nucleus; 1 = off)">
                        <NumberInput min={0} max={1} value={preset.topP ?? 1} onChange={(topP) => updatePreset(preset.id, { topP })} />
                      </Field>
                      <Field label="Top K (0 = off; unsupported on DeepSeek)">
                        <NumberInput min={0} value={preset.topK ?? 0} onChange={(topK) => updatePreset(preset.id, { topK: topK || undefined })} />
                      </Field>
                      <Field label="Presence Penalty (reduces looping; 0–2)">
                        <NumberInput min={0} value={preset.presencePenalty ?? 0} onChange={(presencePenalty) => updatePreset(preset.id, { presencePenalty })} />
                      </Field>
                      <Field label="Frequency Penalty (0–2)">
                        <NumberInput min={0} value={preset.frequencyPenalty ?? 0} onChange={(frequencyPenalty) => updatePreset(preset.id, { frequencyPenalty })} />
                      </Field>
                    </div>
                    <p className="muted" style={{ fontSize: "0.8em", margin: "0.25rem 0 0" }}>
                      Storytelling profile (AID-style): Temp ~0.7, Top P 0.95, Presence ~0.8. Lower temp + a presence
                      penalty keeps prose coherent without looping. Top K only works on providers that support it.
                    </p>
                    {advanced && (
                      <>
                        {preset.connectionType !== "local" && <>
                        <CheckboxField
                          label="Enable prompt caching / sticky sessions"
                          checked={preset.promptCaching ?? false}
                          onChange={(promptCaching) => updatePreset(preset.id, { promptCaching })}
                        />
                        <Field label="OpenRouter routing preference">
                          <select
                            value={preset.openRouterProviderSort ?? ""}
                            onChange={(e) =>
                              updatePreset(preset.id, {
                                openRouterProviderSort: (e.target.value || undefined) as OpenRouterProviderSort | undefined,
                              })
                            }
                          >
                            <option value="">Balanced default</option>
                            <option value="price">Lowest price</option>
                            <option value="latency">Lowest latency</option>
                            <option value="throughput">Highest throughput</option>
                          </select>
                        </Field>
                        <p className="muted">
                          OpenRouter's default already weighs lower price with uptime. Lowest price disables that
                          load balancing; use latency or throughput if the model is feeling slow.
                        </p>
                        </>}
                        <h4>API Throttle</h4>
                        <CheckboxField
                          label="Enable API request throttle"
                          checked={preset.requestThrottle?.enabled ?? fallbackThrottle.enabled}
                          onChange={(enabled) => updateThrottle(preset.id, { enabled })}
                        />
                        <div className="grid two">
                          <Field label="Minimum seconds between API calls">
                            <NumberInput
                              min={0}
                              value={preset.requestThrottle?.minSecondsBetweenRequests ?? fallbackThrottle.minSecondsBetweenRequests}
                              onChange={(minSecondsBetweenRequests) => updateThrottle(preset.id, { minSecondsBetweenRequests })}
                            />
                          </Field>
                          <Field label="Max API calls per minute">
                            <NumberInput
                              min={0}
                              value={preset.requestThrottle?.maxRequestsPerMinute ?? fallbackThrottle.maxRequestsPerMinute}
                              onChange={(maxRequestsPerMinute) => updateThrottle(preset.id, { maxRequestsPerMinute })}
                            />
                          </Field>
                        </div>
                        <p className="muted">Enforced before every provider call. Use 0 for no per-minute cap.</p>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <p className="muted" style={{ marginTop: "0.5rem" }}>API keys are not written to adventure JSON or IndexedDB saves.</p>
          <p className="muted">Narration: {activePreset?.connectionType === "local" ? "Local" : "Online"} · {activePreset?.baseUrl || "not configured"} · {activePreset?.model || "no model"}.</p>
          <p className="muted">Background tasks: {activeSettings.semanticEvaluationSettings.backgroundProviderConfig?.baseUrl?.trim()
            ? `Separate endpoint · ${activeSettings.semanticEvaluationSettings.backgroundProviderConfig.baseUrl} · ${activeSettings.semanticEvaluationSettings.backgroundProviderConfig.model || activeSettings.semanticEvaluationSettings.evaluationModel || activePreset?.model || "no model"}`
            : `Active connection · ${activeSettings.semanticEvaluationSettings.backgroundProviderConfig?.model || activeSettings.semanticEvaluationSettings.evaluationModel || activePreset?.model || "no model"}`}.
            {activeSettings.semanticEvaluationSettings.memoryEvaluationApi === "openaiResponses" ? " Memory uses Responses; local presets require the compatible Chat API." : " Memory uses the compatible Chat API."}</p>
          <Field label="Set background connection from a model preset"><select value="" onChange={event => {
            if (event.target.value === "active") updateSemanticSettings({ backgroundProviderConfig: undefined, evaluationModel: "", memoryEvaluationApi: "chat" });
            else {
              const selected = providerPresets.find(p => p.id === event.target.value);
              if (selected) updateSemanticSettings({ backgroundProviderConfig: { baseUrl: selected.baseUrl, model: selected.model, apiKey: selected.apiKey,
                connectionType: selected.connectionType ?? "online", authMode: selected.authMode, localRuntime: selected.localRuntime, localPromptCaching: selected.localPromptCaching,
                contextWindowTokens: selected.contextWindowTokens, requestTimeoutMs: selected.requestTimeoutMs, maxOutputTokens: selected.maxOutputTokens, memoryReasoningControl: selected.memoryReasoningControl },
                memoryEvaluationApi: selected.connectionType === "local" ? "chat" : activeSettings.semanticEvaluationSettings.memoryEvaluationApi });
            }
          }}><option value="">Choose… (copies settings; later preset edits are separate)</option><option value="active">Use active connection and model</option>
            {providerPresets.map(p => <option key={p.id} value={p.id}>{p.label} ({p.connectionType ?? "online"})</option>)}
          </select></Field>
        </article>

        <article className="panel settings-card settings-section-full">
          <h3>Automatic Memory Evaluation</h3>
          <CheckboxField label="Automatic memory evaluation" checked={globalAdventureSettings.memoryDetectionSettings.enabled} onChange={(enabled) => updateMemoryDetection({ enabled })} />
          <CheckboxField label="Keep detailed memory decisions (debug)" checked={debugLogging}
            onChange={enabled => { setMemoryDebugLogging(enabled); setDebugLogging(enabled); }} />
          <p className="muted">Turn on before an important moment. New scenes keep every memory note's decision and rejection reason on the Memory Decisions page. Saves grow larger while this is on. Earlier scenes are not recovered.</p>
          <Field label="Evaluate every N story turns">
            <NumberInput min={0} max={100} value={globalAdventureSettings.memoryDetectionSettings.everyNTurns}
              onChange={everyNTurns => updateMemoryDetection({ everyNTurns: Math.max(0, Math.min(100, Math.floor(everyNTurns))) })} />
          </Field>
          <p className="muted">0: Manual evaluation only. 1: Evaluate the previous saved scene on every story request. Higher values evaluate that scene on the selected turn interval.</p>
          <p className="muted">This setting applies to Components, Story Cards, and Brains. Each memory type has separate eligibility rules. Approval settings determine when an update becomes active memory.</p>
        </article>
        {/* ── Context Budget (advanced) ─────────────── */}
        {advanced && (
          <article className="panel settings-card settings-section-full" style={{ gridColumn: "1 / -1" }}>
            <h3>Context Budget</h3>
            <div className="toolbar" style={{ marginBottom: "0.75rem" }}>
              <button type="button" title="8k tokens, 15 messages, tight section budgets" onClick={() => updateBudget(lightTokenBudgetPreset)}>Light</button>
              <button type="button" title="16k tokens, 40 messages — balanced default" onClick={() => updateBudget(defaultTokenBudgetSettings)}>Normal</button>
              <button type="button" title="32k tokens, 80 messages, large section budgets — maximum context" onClick={() => updateBudget(heavyTokenBudgetPreset)}>Heavy</button>
            </div>
            <div className="grid two">
              <Field label="Max Context Tokens">
                <NumberInput
                  min={512}
                  value={activeSettings.tokenBudgetSettings.maxContextTokens}
                  onChange={(value) => updateBudget({ maxContextTokens: value })}
                />
              </Field>
              <Field label="Max Recent Messages">
                <NumberInput
                  min={0}
                  value={activeSettings.tokenBudgetSettings.maxRecentMessages}
                  onChange={(value) => updateBudget({ maxRecentMessages: value })}
                />
              </Field>
              <Field label="Protected Recent Messages">
                <NumberInput
                  min={1}
                  value={protectedRecentCount(activeSettings.tokenBudgetSettings)}
                  onChange={(value) => updateBudget({ protectedRecentMessages: Math.max(1, value) })}
                />
              </Field>
              <Field label="Autonomous Subjects Per Request">
                <NumberInput
                  min={1}
                  value={autonomousSubjectsPerRequest(activeSettings.tokenBudgetSettings)}
                  onChange={(value) => updateBudget({ autonomousSubjectsPerRequest: Math.max(1, value) })}
                />
              </Field>
              <Field label="Memory Priority Mode">
                <select
                  value={activeSettings.tokenBudgetSettings.memoryPriorityMode}
                  onChange={(e) => updateBudget({ memoryPriorityMode: e.target.value as MemoryPriorityMode })}
                >
                  <option value="userLocked">userLocked</option>
                  <option value="systemSuggested">systemSuggested</option>
                  <option value="hybrid">hybrid</option>
                </select>
              </Field>
              <Field label="Trigger Recent Message Window">
                <NumberInput
                  min={0}
                  value={activeSettings.tokenBudgetSettings.recentMessageWindow}
                  onChange={(value) => updateBudget({ recentMessageWindow: value })}
                />
              </Field>
            </div>
            <div className="grid two" style={{ marginTop: "0.5rem" }}>
              <div>
                <CheckboxField
                  label="Allow system to prioritize memory"
                  checked={activeSettings.tokenBudgetSettings.allowSystemToPrioritizeMemory}
                  onChange={(allowSystemToPrioritizeMemory) => updateBudget({ allowSystemToPrioritizeMemory })}
                />
                <CheckboxField
                  label="Allow system to drop unpinned triggered cards"
                  checked={activeSettings.tokenBudgetSettings.allowSystemToDropUnpinnedTriggeredCards}
                  onChange={(allowSystemToDropUnpinnedTriggeredCards) => updateBudget({ allowSystemToDropUnpinnedTriggeredCards })}
                />
              </div>
              <div>
                <p className="muted">{recentEntriesSummary(activeSettings.tokenBudgetSettings)} Local model capacity can impose a lower limit.</p>
                <Field label="Section Budgets JSON">
                  <JsonTextarea
                    value={Object.fromEntries(Object.entries(activeSettings.tokenBudgetSettings.sectionBudgets).filter(([key]) => key !== "recentMessages"))}
                    onValidChange={(sectionBudgets) => updateBudget({ sectionBudgets })}
                  />
                </Field>
              </div>
            </div>
          </article>
        )}

        {/* ── LLM Evaluation (advanced) ─────────────── */}
        {advanced && (
          <article className="panel settings-card">
            <h3>LLM Evaluation</h3>
            <Field label="Evaluation Model Override">
              <input
                value={activeSettings.semanticEvaluationSettings.evaluationModel}
                placeholder={activePreset?.model ?? ""}
                onChange={(e) => updateSemanticSettings({ evaluationModel: e.target.value })}
              />
            </Field>
            <h4>Custom Semantic Automations</h4>
            <Field label="Recent messages for custom rules">
              <NumberInput
                min={1}
                value={activeSettings.semanticEvaluationSettings.messagesIncluded}
                onChange={(messagesIncluded) => updateSemanticSettings({ messagesIncluded })}
              />
            </Field>
            <Field label="Check custom semantic rules every N turns">
              <NumberInput
                min={0}
                value={activeSettings.semanticEvaluationSettings.semanticEvalEveryNTurns ?? 1}
                onChange={(semanticEvalEveryNTurns) => updateSemanticSettings({ semanticEvalEveryNTurns })}
              />
            </Field>
            <CheckboxField
              label="Enable custom semantic rules"
              checked={activeSettings.semanticEvaluationSettings.enabled}
              onChange={(enabled) => updateSemanticSettings({ enabled })}
            />
            <p className="muted">These controls apply to custom semantic automation rules. They do not set the automatic memory evaluation interval.</p>
            <CheckboxField
              label="Show evaluation log on Automations page"
              checked={activeSettings.semanticEvaluationSettings.showLog}
              onChange={(showLog) => updateSemanticSettings({ showLog })}
            />
            <h4>Generated Updates</h4>
            <Field label="Maximum parallel generated update calls">
              <NumberInput
                min={1}
                value={activeSettings.semanticEvaluationSettings.maxParallelUpdateCalls}
                onChange={(maxParallelUpdateCalls) => updateSemanticSettings({ maxParallelUpdateCalls })}
              />
            </Field>
            <p className="muted">This setting limits concurrent update requests. It does not set the evaluation interval.</p>
            <h4>Background Provider</h4>
            <p className="muted">
              Route background tasks through a separate provider. Leave blank to use the active preset.
              The Evaluation Model Override and Background Provider settings can also affect independent memory evaluation.
            </p>
            <Field label="Base URL">
              <input
                value={activeSettings.semanticEvaluationSettings.backgroundProviderConfig?.baseUrl ?? ""}
                placeholder="https://api.groq.com/openai/v1"
                onChange={(e) =>
                  updateSemanticSettings({
                    backgroundProviderConfig: {
                      ...activeSettings.semanticEvaluationSettings.backgroundProviderConfig,
                      baseUrl: e.target.value,
                      model: activeSettings.semanticEvaluationSettings.backgroundProviderConfig?.model ?? "",
                    },
                  })
                }
              />
            </Field>
            <Field label="API Key">
              <input
                type="password"
                value={activeSettings.semanticEvaluationSettings.backgroundProviderConfig?.apiKey ?? ""}
                placeholder="gsk_..."
                onChange={(e) =>
                  updateSemanticSettings({
                    backgroundProviderConfig: {
                      ...activeSettings.semanticEvaluationSettings.backgroundProviderConfig,
                      baseUrl: activeSettings.semanticEvaluationSettings.backgroundProviderConfig?.baseUrl ?? "",
                      model: activeSettings.semanticEvaluationSettings.backgroundProviderConfig?.model ?? "",
                      apiKey: e.target.value,
                    },
                  })
                }
              />
            </Field>
            <Field label="Model">
              <input
                value={activeSettings.semanticEvaluationSettings.backgroundProviderConfig?.model ?? ""}
                placeholder="llama-3.3-70b-versatile"
                onChange={(e) =>
                  updateSemanticSettings({
                    backgroundProviderConfig: {
                      ...activeSettings.semanticEvaluationSettings.backgroundProviderConfig,
                      baseUrl: activeSettings.semanticEvaluationSettings.backgroundProviderConfig?.baseUrl ?? "",
                      model: e.target.value,
                    },
                  })
                }
              />
            </Field>
          </article>
        )}

        {/* ── Memory Detection (advanced) ───────────── */}
        {advanced && (
          <article className="panel settings-card">
            <h3>Memory Detection</h3>
            <p className="muted">Memory notes ride along with each story request. If three scenes in a row produce no notes, AIST sends one catch-up request for those scenes (up to 9 changes). Loading an adventure makes no memory requests.</p>
            <Field label="Memory evaluation API">
              <select value={activeSettings.semanticEvaluationSettings.memoryEvaluationApi ?? "chat"}
                onChange={e => updateSemanticSettings({ memoryEvaluationApi: e.target.value as "chat" | "openaiResponses" })}>
                <option value="chat">Existing compatible provider</option>
                <option value="openaiResponses">OpenAI Responses with strict Structured Outputs</option>
              </select>
            </Field>
            {activeSettings.semanticEvaluationSettings.memoryEvaluationApi === "openaiResponses" &&
              <p className="muted">Use a Responses-compatible Background Provider and a model that supports disabling reasoning. Models requiring reasoning produce a configuration error. Only supplied story evidence and canon reach evaluation.</p>}
            <Field label="Memory evaluator non-thinking control">
              <select value={activeSettings.semanticEvaluationSettings.backgroundProviderConfig?.memoryReasoningControl ?? "auto"}
                onChange={event => updateSemanticSettings({ backgroundProviderConfig: {
                  baseUrl: activeSettings.semanticEvaluationSettings.backgroundProviderConfig?.baseUrl ?? "",
                  model: activeSettings.semanticEvaluationSettings.backgroundProviderConfig?.model ?? "",
                  ...activeSettings.semanticEvaluationSettings.backgroundProviderConfig,
                  memoryReasoningControl: event.target.value as import("../providers/memoryReasoning").MemoryReasoningControl,
                } })}>
                <option value="auto">Provider default capability (error when unknown)</option>
                <option value="omit">Provider has no default reasoning (omit fields)</option>
                <option value="none">This model documents support for reasoning effort none</option>
                <option value="thinkingDisabled">Provider supports Chat/Messages thinking disabled</option>
                <option value="openRouterDisabled">OpenRouter reasoning disabled</option>
                <option value="required">Model requires reasoning (evaluation unavailable)</option>
              </select>
            </Field>
            <p className="muted">Memory evaluation never enables reasoning. For custom endpoints, select only a control documented by that provider.</p>
          </article>
        )}

        {/* ── Cloud Sync ────────────────────────────── */}
        {cloudSyncSettings && onCloudSyncSettingsChange && (
          <article className="panel settings-card settings-section-full cloud-sync-panel" style={{ gridColumn: "1 / -1" }}>
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Personal Cloud Sync</p>
                <h3>Switch between phone and computer</h3>
                <p className="muted">
                  Sync all local adventures through a private GitHub repo. Token is stored only in localStorage.
                </p>
              </div>
            </div>

            <div className="grid three">
              <Field label="GitHub token">
                <input
                  type="password"
                  value={cloudSyncSettings.token}
                  onChange={(e) => updateCloudSync({ token: e.target.value })}
                  placeholder="Fine-grained token with repo contents access"
                />
              </Field>
              <Field label="Owner / username">
                <input
                  value={cloudSyncSettings.owner}
                  onChange={(e) => updateCloudSync({ owner: e.target.value })}
                  placeholder="Leave blank to use token owner"
                />
              </Field>
              <Field label="Private repo">
                <input
                  value={cloudSyncSettings.repo}
                  onChange={(e) => updateCloudSync({ repo: e.target.value })}
                />
              </Field>
            </div>

            <div className="grid three">
              <Field label="Branch">
                <input
                  value={cloudSyncSettings.branch}
                  onChange={(e) => updateCloudSync({ branch: e.target.value })}
                />
              </Field>
              <Field label="Sync file path">
                <input
                  value={cloudSyncSettings.path}
                  onChange={(e) => updateCloudSync({ path: e.target.value })}
                />
              </Field>
              <CheckboxField
                label="Create private repo if missing"
                checked={cloudSyncSettings.createPrivateRepoIfMissing}
                onChange={(createPrivateRepoIfMissing) => updateCloudSync({ createPrivateRepoIfMissing })}
              />
            </div>

            <div className="toolbar">
              <button type="button" disabled={!onPullCloudSync} onClick={onPullCloudSync}>
                Pull From GitHub
              </button>
              <button type="button" disabled={!onPushCloudSync} onClick={onPushCloudSync}>
                Push To GitHub
              </button>
              {cloudSyncStatus && <span className="status-pill">{cloudSyncStatus}</span>}
            </div>
            <p className="notice">
              Sync merges by adventure ID and keeps the newest <code>updatedAt</code> copy. It does not sync provider API keys.
            </p>
          </article>
        )}

        {/* ── Dev Adventure (advanced) ──────────────── */}
        {advanced && onLoadDevelopmentAdventure && (
          <details className="panel settings-card settings-section-full dev-adventure-panel" style={{ gridColumn: "1 / -1" }}>
            <summary>Developer Test Adventure</summary>
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Playtest Seed</p>
                <h3>{developmentAdventureTitle}</h3>
                <p className="muted">
                  Loads a complete adult Fire Nation AU scenario with World Blocks, Story Cards, Characters,
                  semantic triggers, a quest, and one opening message.
                </p>
              </div>
            </div>
            <div className="toolbar">
              <button type="button" onClick={onLoadDevelopmentAdventure}>
                Load Development Adventure
              </button>
              <button
                type="button"
                onClick={() => downloadJson("ai-story-teller-dev-adventure.json", createDevelopmentAdventureJson())}
              >
                Download Adventure JSON
              </button>
              <button
                type="button"
                onClick={() => downloadJson("ai-story-teller-dev-story-cards.json", createDevelopmentStoryCardsJson())}
              >
                Download Story Cards JSON
              </button>
            </div>
            <p className="notice">
              The full adventure JSON can be re-uploaded through Import / Export. The Story Cards JSON can be
              pasted or uploaded in New Adventure setup or the Story Cards editor.
            </p>
          </details>
        )}

        {advanced && onLoadDispatchAdventure && (
          <details className="panel settings-card settings-section-full dev-adventure-panel" style={{ gridColumn: "1 / -1" }}>
            <summary>Developer Test Adventure — Dispatch (Supers)</summary>
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Playtest Seed</p>
                <h3>{dispatchAdventureTitle}</h3>
                <p className="muted">
                  Loads the SDN superhero dispatch scenario: Seth / Titan (Absolute Adaptation), Z-Team, a
                  five-way romantic tangle, a mission loop, and preloaded brains
                  pointed at Shroud and the Red Ring.
                </p>
              </div>
            </div>
            <div className="toolbar">
              <button type="button" onClick={onLoadDispatchAdventure}>
                Load Dispatch Adventure
              </button>
              <button
                type="button"
                onClick={() => downloadJson("ai-story-teller-dispatch-adventure.json", createDispatchAdventureJson())}
              >
                Download Adventure JSON
              </button>
              <button
                type="button"
                onClick={() => downloadJson("ai-story-teller-dispatch-story-cards.json", createDispatchStoryCardsJson())}
              >
                Download Story Cards JSON
              </button>
            </div>
            <p className="notice">
              The full adventure JSON can be re-uploaded through Import / Export. The Story Cards JSON can be
              pasted or uploaded in New Adventure setup or the Story Cards editor.
            </p>
          </details>
        )}

      </div>
    </section>
  );
}
