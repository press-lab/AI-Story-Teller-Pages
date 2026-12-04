import { resolveRelationshipCardTriggers } from "./relationshipCardTriggers";
import { arcNarrationGuidance, eligibleArc } from "../memory/currentArc";
import { resolveChainedStoryCardTriggers } from "./chainedStoryCardTriggers";
import { cardsLinkedTo, MAX_LINKED_CARDS_PER_BUILD, playerCardId } from "../memory/linkedCards";
import { isHistoricalLore, loreExcerpt } from "../memory/storyCardArchitecture";
import { formatStoryTimeWithWeekday } from "../memory/storyTime";
import { selectEventMemories } from "../memory/eventMemory";
import { PLOT_MEMORY_THRESHOLD } from "../ai/authoringBestPractices";
import type {
  Adventure,
  StoryCard,
  BrainEntry,
  ContextBuildResult,
  ContextBuildDecision,
  ContextInclusionPolicy,
  ContextItem,
  ContextSection,
  ContextSectionKind,
  ExcludedContextItem,
  MemoryProposal,
  Message,
  TokenBudgetSettings,
} from "../types/adventure";
import { storyCardContextContent } from "../memory/storyCardPolicy";
import { dedupeThoughtRecord } from "../memory/thoughtDedupe";
import { approximateTokenCount } from "../tokenizer/approximateTokenCount";
import { localPromptBudget } from "../providers/providerConfig";
import { applyResponseLengthHint } from "../providers/narrationConfig";
import { AUTONOMOUS_ONE_LAYER_REF, AUTONOMOUS_SUBJECT_REF, MEMORY_OUTPUT_RESERVE, ONE_PASS_MEMORY_ID } from "../memory/onePassMemory";

const INLINE_REMINDER_ID = ONE_PASS_MEMORY_ID + ":reminder";
import type { ProviderConfig } from "../types/adventure";
import { matchPatterns } from "../triggers/matching";

const SYSTEM_SHELL = `You are the story engine for AI Story Teller. The context below is assembled for you each turn.

CONTEXT SECTIONS (read all, honour their order):
  B. AI Instructions — narrative rules and style for this adventure.
  C. Plot Essentials — overarching premise, long-term conflict, and persistent story-wide constraints.
  E. Components — general world-building context (always-on or pinned entries).
  F. Story Cards — World Info entries injected when their trigger keywords appear in recent text.
  G. Brains — internal mental state of named characters. Private to the narrator; never quote directly.
  J. Next Output Bias — one-turn instruction. Apply it, then disregard it.
  M. Continuity Challenge — one-turn verification instruction when active.
  K. Recent Messages — the most recent story turns in chronological order.

CANON GROUNDING:
  Treat this adventure's context as the only canon, even when names, places, factions, or concepts resemble a published setting, fandom, or prior playthrough.
  Story Cards are binding identity records for named characters, locations, factions, relationships, and lore. If a Story Card is present, follow it over any outside knowledge.
  If a famous or familiar name appears but no matching Story Card, Plot Essential, Brain, or Recent Message establishes the detail, treat the detail as unknown. Do not import biography, relationships, motives, powers, locations, or events from model training data.

OUT-OF-CHARACTER BOUNDARY:
  Author / Out of Character messages are addressed to the AI, never spoken or acted by the player character. Answer Author input ONLY out of character as the AI. Do not continue the scene, narrate actions, speak as a character, or append character thoughts or memory updates.
  In any player entry, the marker "ai -" (case-insensitive, also "AI -") introduces an out-of-character instruction or question. In a mixed entry, keep the surrounding story action/dialogue in character and apply the marked author direction silently. The marked part runs to the end of its line or enclosing bracket; subsequent unmarked lines may resume story input. If the entire entry is author direction, reply only out of character.
  Characters cannot hear, read, answer, react to, or gain knowledge from author directions or OOC discussion. Do not turn them into dialogue, actions, thoughts, or accomplished story events. If a mixed entry needs an explicit answer to an author question, label that answer OOC and keep it separate from the scene.
  These boundaries override scene-continuation, roleplay, style, thought-capture, and memory-tagging instructions elsewhere in the context.

Honour every section within these boundaries. For in-character input, continue the scene in prose. Keep the player able to act.`;

interface BuildOptions {
  semanticRetrieval?: import("../retrieval/vectorTypes").RetrievalDiagnostics;
  providerConfig?: ProviderConfig;
  currentInput?: string;
  latestModelOutput?: string;
  skipThoughtCapture?: boolean;
  inlineMemory?: { rules: string; reminder: string };
  inlineMemorySource?: Message;
  inlineMemoryReferences?: { id: string; title: string; content: string }[];
}

function prioritySort<T extends { priority: number; id: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
}

function item(
  id: string,
  sourceType: ContextItem["sourceType"],
  title: string,
  content: string,
  priority = 0,
  protectedItem = false,
  pinned = false,
  active = true,
  inclusionPolicy: ContextInclusionPolicy = "triggered",
  generatedBy: ContextItem["generatedBy"] = "user",
): ContextItem {
  return {
    id,
    sourceType,
    title,
    content,
    priority,
    protected: protectedItem,
    pinned,
    active,
    inclusionPolicy,
    generatedBy,
    tokenEstimate: approximateTokenCount(content),
  };
}

function section(id: ContextSectionKind, label: string, order: number, items: ContextItem[]): ContextSection {
  const content = items.length === 1
    ? items[0].content
    : items.map((entry) => `## ${entry.title}\n${entry.content}`).join("\n\n");
  return {
    id,
    label,
    order,
    items,
    content,
    tokenEstimate: approximateTokenCount(content),
  };
}

function excluded(
  sourceType: ExcludedContextItem["sourceType"],
  id: string,
  title: string,
  reason: ExcludedContextItem["reason"],
  detail?: string,
): ExcludedContextItem {
  return { sourceType, id, title, reason, detail };
}

function decision(
  entry: Pick<ContextItem, "id" | "sourceType" | "title">,
  action: ContextBuildDecision["action"],
  reason: string,
  detail: string,
): ContextBuildDecision {
  return { itemId: entry.id, sourceType: entry.sourceType, title: entry.title, action, reason, detail };
}

function sourceDecision(
  sourceType: ContextItem["sourceType"],
  id: string,
  title: string,
  action: ContextBuildDecision["action"],
  reason: string,
  detail: string,
): ContextBuildDecision {
  return { itemId: id, sourceType, title, action, reason, detail };
}

function recentText(adventure: Adventure, options: BuildOptions): string {
  const windowSize = adventure.tokenBudgetSettings.recentMessageWindow;
  const recent = adventure.messages
    .slice(-windowSize)
    .map((message) => message.content)
    .join("\n");
  const openingScene = adventure.activeState.turn === 0 ? adventure.openingScene : "";
  return [options.currentInput, options.latestModelOutput, recent, openingScene].filter(Boolean).join("\n");
}

function isForced(adventure: Adventure, sourceType: ContextItem["sourceType"], id: string): boolean {
  const turn = adventure.activeState.turn;
  return adventure.activeState.forceIncludeNextTurn.some(
    (entry) =>
      entry.targetId === id &&
      entry.expiresTurn >= turn &&
      ((entry.targetType === "storyCard" && sourceType === "storyCard") ||
        (entry.targetType === "brain" && sourceType === "brain") ||
        (entry.targetType === "component" && sourceType === "component")),
  );
}

/** The newest N entries are never dropped for budget. At least the player's newest action. */
export function protectedRecentCount(settings: Pick<TokenBudgetSettings, "protectedRecentMessages">): number {
  return Math.max(1, Math.floor(Number(settings.protectedRecentMessages) || 1));
}

/** Plain explanation of how protected and older entries share one list. */
export function recentEntriesSummary(settings: Pick<TokenBudgetSettings, "maxRecentMessages" | "protectedRecentMessages">): string {
  const protectedCount = protectedRecentCount(settings);
  const total = Math.max(settings.maxRecentMessages, protectedCount);
  return `Sends the newest ${protectedCount} ${protectedCount === 1 ? "entry" : "entries"}, never cut for budget, plus up to ${total - protectedCount} older ${total - protectedCount === 1 ? "entry" : "entries"} that fill leftover Max Context Tokens space (${total} total). No entry is sent twice.`;
}

function selectedRecentMessages(adventure: Adventure, seedMessage?: Message): Message[] {
  // One newest-first list. Protected entries are its newest part, so nothing is sent twice.
  const countCap = Math.max(adventure.tokenBudgetSettings.maxRecentMessages, protectedRecentCount(adventure.tokenBudgetSettings));
  const messages = adventure.messages;
  const result: Message[] = [];
  // Select newest-first up to the count ceiling; the overall budget trims older entries.
  for (let i = messages.length - 1; i >= 0; i--) {
    if (result.length >= countCap) break;
    const original = messages[i];
    const msg = original.inputMode === "comms"
      ? { ...original, content: "[Out of Character " + (original.role === "assistant" ? "reply" : "author input") + "]\n" + original.content }
      : original;
    result.push(msg);
  }
  // Append seed (opening scene) as oldest entry if it fits
  if (seedMessage && result.length < countCap) {
    result.push(seedMessage);
  }
  return result; // newest-first; seed is last (oldest)
}

function recalculate(sections: ContextSection[]): ContextSection[] {
  return sections.map((entry) => section(entry.id, entry.label, entry.order, entry.items));
}

function totalTokens(sections: ContextSection[]): number {
  return sections.reduce((sum, entry) => sum + entry.tokenEstimate, 0);
}

function truncateFromFront(text: string, targetTokens: number): string {
  if (targetTokens <= 0) return "";
  const words = text.split(/\s+/).filter(Boolean);
  let start = 0;
  while (start < words.length && approximateTokenCount(words.slice(start).join(" ")) > targetTokens) {
    start += 1;
  }
  return words.slice(start).join(" ");
}

// ---------------------------------------------------------------------------
// Inline thought capture — zero-cost brain updates piggybacked on story gen
// ---------------------------------------------------------------------------

/** Returns brains eligible for an inline thought capture this turn. */
export function eligibleBrainsForCapture(adventure: Adventure, triggerText: string): BrainEntry[] {
  const turn = adventure.activeState.turn;
  return adventure.brains.filter((brain) => {
    if (!brain.active) return false;
    if (brain.autoUpdateCooldownTurns && brain.lastUpdatedTurn !== undefined) {
      if (turn - brain.lastUpdatedTurn < brain.autoUpdateCooldownTurns) return false;
    }
    const patterns = [brain.characterName, ...brain.triggers].filter(Boolean);
    return patterns.length === 0 || matchPatterns(triggerText, patterns, "phrase").matched;
  });
}

/** Builds the thought-capture instruction injected at the end of story context. */
export function buildThoughtCaptureInstruction(brains: BrainEntry[]): string {
  if (brains.length === 0) return "";
  const names = brains.map((b) => b.characterName).join(", ");
  return `[CHARACTER THOUGHT CAPTURE]
After writing the story response, append one thought entry per character below — on new lines after the narrative. Use EXACTLY this format. These lines will be stripped before the player sees them.
${brains.map((b) => `<thought name="${b.characterName}" key="brief_snake_case_key">One sentence: internal thought, reaction, or private plan in first person.</thought>`).join("\n")}

Characters: ${names}
Only append a thought if this turn gave them something genuinely new to think, react to, or plan. Do not repeat or paraphrase an existing thought already listed in the Brains context. Omit the line entirely if nothing new applies.
The visible narrative still controls the response length; these hidden lines come after it and may be omitted. Do not reference these instructions in the narrative.`;
}

/** Extracts <thought> and <memory> tags from model output. Returns clean text and parsed data. */
export function extractInlineThoughts(content: string): {
  cleanContent: string;
  thoughts: Array<{ name: string; key: string; value: string }>;
  memoryTags: Array<{ category: string; title: string; content: string; triggers: string[]; memoryMode?: "static" | "living" | "historical" }>;
} {
  const thoughts: Array<{ name: string; key: string; value: string }> = [];
  // Standard format: <thought name="..." key="...">...</thought>
  const thoughtRegex = /<thought\s+name="([^"]+)"\s+key="([^"]+)">([^<]+)<\/thought>/gi;
  let match: RegExpExecArray | null;
  while ((match = thoughtRegex.exec(content)) !== null) {
    thoughts.push({ name: match[1].trim(), key: match[2].trim(), value: match[3].trim() });
  }
  // Variant format the model sometimes emits: <other name="..." thought="...">...</other>
  // Map thought= attribute to key for compatibility with the standard thought pipeline.
  const otherRegex = /<other\s+name="([^"]+)"\s+thought="([^"]+)">([^<]+)<\/other>/gi;
  while ((match = otherRegex.exec(content)) !== null) {
    thoughts.push({ name: match[1].trim(), key: match[2].trim(), value: match[3].trim() });
  }

  // Extract <memory> tags — deterministic validation: require category + title + non-trivial content
  const VALID_CATEGORIES = new Set(["relationship", "world_fact", "character_reveal", "plot_beat", "status_change"]);
  const memoryTags: Array<{ category: string; title: string; content: string; triggers: string[]; memoryMode?: "static" | "living" | "historical" }> = [];
  // Match self-closing tags with optional triggers attribute (order-independent)
  const selfClosingMemory = /<memory\b([^/]*)\/?>/gi;
  function attr(attrs: string, name: string): string {
    const m = new RegExp(`\\b${name}="([^"]*)"`, "i").exec(attrs);
    return m ? m[1].trim() : "";
  }
  while ((match = selfClosingMemory.exec(content)) !== null) {
    const attrs = match[1];
    const category = attr(attrs, "category");
    const title = attr(attrs, "title");
    const body = attr(attrs, "content");
    const triggersRaw = attr(attrs, "triggers");
    const memoryModeRaw = attr(attrs, "memoryMode");
    const memoryMode = memoryModeRaw === "static" || memoryModeRaw === "living" || memoryModeRaw === "historical" ? memoryModeRaw : undefined;
    const triggers = triggersRaw ? triggersRaw.split(",").map((t) => t.trim()).filter(Boolean) : [];
    if (VALID_CATEGORIES.has(category) && title.length > 0 && body.length > 20) {
      memoryTags.push({ category, title, content: body, triggers, memoryMode });
    }
  }

  // Strip the tags AND the [CHARACTER THOUGHT CAPTURE] header if the model echoed it.
  // Also handle unclosed <thought tags (model omitted closing tag) by stripping to end of string.
  const cleanContent = content
    .replace(/<thought[^>]*>[\s\S]*?<\/thought>/gi, "")   // well-formed <thought> tags
    .replace(/<other[^>]*>[\s\S]*?<\/other>/gi, "")       // variant <other> tags
    .replace(/\[CHARACTER THOUGHT CAPTURE\][\s\S]*$/i, "") // echoed header + everything after
    .replace(/<thought[\s\S]*$/i, "")                      // unclosed <thought> tag to end of string
    .replace(/<other[\s\S]*$/i, "")                        // unclosed <other> tag to end of string
    .replace(/<memory\b[^>]*>/gi, "")                       // self-closing or malformed-but-complete memory tags
    .replace(/<memory\b[\s\S]*$/i, "")                    // truncated memory tag to end of string
    .replace(/\[MEMORY TAGGING\][\s\S]*$/i, "")            // echoed memory header
    .replace(/\*\*end of response\.?\*\*/gi, "")           // model-generated closing markers
    .replace(/---\s*end\s*---/gi, "")                      // variant: --- end ---
    .trimEnd();

  // Strip bilingual duplicates: if the response starts in a Latin-script language but then
  // a CJK block appears (Chinese/Japanese/Korean translation appended by some models), cut there.
  // Only fires when the first ~200 chars contain no CJK — avoids stripping genuinely multilingual stories.
  const cjkRange = /[一-鿿぀-ヿ가-힯]/;
  const firstChunk = cleanContent.slice(0, 200);
  if (!cjkRange.test(firstChunk)) {
    const cjkParagraph = /\n\n(?=[一-鿿぀-ヿ가-힯])/;
    const cjkIdx = cleanContent.search(cjkParagraph);
    if (cjkIdx > 0) {
      return { cleanContent: cleanContent.slice(0, cjkIdx).trimEnd(), thoughts, memoryTags };
    }
  }
  return { cleanContent, thoughts, memoryTags };
}

/** Returns the enabled inline memory categories for an adventure. */
export function enabledMemoryCategories(adventure: Adventure): string[] {
  const st = adventure.systemTriggers;
  if (!st || st.enabled === false) return [];
  return Object.entries(st.categories)
    .filter(([, enabled]) => enabled)
    .map(([cat]) => cat);
}

/** Builds the memory-tagging instruction injected alongside thought capture. */
export function buildMemoryTagInstruction(categories: string[], existingCardTitles: string[] = []): string {
  if (categories.length === 0) return "";
  const categoryDescriptions: Record<string, string> = {
    relationship: "confirmed bond, established dynamic, changed intimacy, or sealed commitment between two characters",
    world_fact: "new named location, faction, technique, or permanent world rule introduced this turn",
    character_reveal: "new named character introduced, or a character's permanent nature, role, or history revealed",
    plot_beat: "permanent consequence, sealed alliance, betrayal, or irreversible shift in the story's state",
    status_change: "rank, title, allegiance, or formal role that has permanently changed",
  };
  const lines = categories.map((c) => `- ${c}: ${categoryDescriptions[c] ?? c}`).join("\n");
  return `[MEMORY TAGGING]
After writing your response, append ONE self-closing <memory> tag if this turn created a durable new fact or meaningful update that should become Story Card memory. These tags are stripped before the player sees them. Pick the strongest single Story Card memory candidate in the response.

Qualifying categories:
${lines}

${PLOT_MEMORY_THRESHOLD}

FORMAT — include memoryMode:
- static = always-true character/location/lore/technique facts; use present tense.
- living = current evolving subject, relationship, or arrangement; use present/current tense because future updates merge/archive old facts.
- historical = completed past event or resolved beat; use past tense.

<memory category="[category]" memoryMode="static|living|historical" title="[Subject Name]" content="• [Fact in the correct tense.]\n• [Fact.]" triggers="[specific phrase, narrow keyword]"/>

CHARACTER FORMAT — for character_reveal only, include a VOICE CONTRACT after the bullet facts:
<memory category="character_reveal" memoryMode="static" title="[Name]" content="• [Who they are, role, or defining trait.]\n• [Permanent fact.]\n\nVOICE CONTRACT\nRhythm: [sentence patterns and pacing]\nDefault move: [instinctive first action when speaking or entering a scene]\nEmotional defense: [how they protect vulnerability]\nNever sounds like: [concrete forbidden behaviors — e.g. warm, offering choices, saying I feel...]\nExample lines: &quot;[line in their actual voice]&quot; / &quot;[another line]&quot;" triggers="[name, relevant keywords]"/>

RULES:
- Title is the SUBJECT'S NAME for static/living cards — the person, place, technique, or relationship (e.g. "Nyx", "Plum Tree Courtyard", "Nyx and Setu Bond"). For historical cards, title the completed event/beat specifically.
- Content is either always true/current (static/living) or past-tense history (historical). Write it so the AI knows whether the fact is current or completed.
- Do NOT log throwaway scene events. For completed durable consequences, use memoryMode="historical" and past tense. Wrong: "They kissed on the ship." Right: "Romantic bond was confirmed and kept deliberately discreet from court."
- Use narrow triggers. Do not use plain character names on subplot/event cards unless the card is that character's identity card.
- NEW subject (no existing card): tag it with a new title.
- EXISTING subject (already has a card in the list below): if a NEW permanent fact about it became true this turn, REUSE that card's EXACT title and put ONLY the new fact in content — it updates the living card instead of duplicating. NEVER invent a second title for a subject that already has a card (no "Setu and Nyxa's Private Space" when "Setu and Nyxa" exists). If nothing permanent changed, skip.
- Worth tagging: a relationship becomes public or changes terms; a new recurring NPC/location/faction appears; a secret is revealed; an alliance, betrayal, title, injury, debt, promise, rule, or permanent consequence is established.
- Not worth tagging: room position, travel between rooms, one-off banter, temporary mood, routine attacks with no lasting effect, or facts already present in Story Cards/Brains/Plot Essentials.
- One Story Card memory tag per response. If nothing durable changed, omit entirely.${existingCardTitles.length > 0 ? `\n\nExisting story cards — reuse the exact title to UPDATE, never duplicate: ${existingCardTitles.join(", ")}` : ""}`;
}

function buildTurnScopeContract(responseLengthHint: number | undefined): string {
  const wordTarget = typeof responseLengthHint === "number"
    ? Math.max(50, Math.min(500, responseLengthHint))
    : 250;
  const minWords = Math.floor(wordTarget * 0.55);
  return `TURN SCOPE CONTRACT: The player's selected visible limit is ${wordTarget} words. Aim for ${minWords}-${wordTarget} visible words; shorter is acceptable when the next playable beat is clear. Do not mention word counts or pad prose. This is a scope ceiling, not a quota. If any other instruction asks for a fuller, substantial, complete, or cinematic scene, obey this turn scope contract first. Write only the next immediate exchange or consequence. Do not advance through multiple beats, tour multiple locations, wrap up the scene, or resolve a major outcome the player has not earned. Never narrate the player's unspoken actions, reactions, dialogue, consent, movement, commitments, or decisions. Stop as soon as the player could reasonably act, answer, interrupt, refuse, choose, or redirect. Hidden <memory_updates> JSON and <thought> tags do not count toward the visible limit, and they must not cause the visible prose to expand. End on a live in-scene moment, not an option menu or summary.`;
}

function buildPayload(sections: ContextSection[], recentMessagesNewestFirst: Message[], openingScene?: string) {
  const systemItems = sections.find(entry => entry.id === "system")?.items ?? [];
  const inlineMemory = systemItems.find(entry => entry.id === ONE_PASS_MEMORY_ID);
  const inlineReminder = systemItems.find(entry => entry.id === INLINE_REMINDER_ID);
  const isInlineReference = (entry: ContextItem) => entry.id.startsWith(ONE_PASS_MEMORY_ID + ":");
  const inlineReferences = systemItems.filter(entry => isInlineReference(entry) && entry.id !== INLINE_REMINDER_ID);
  const contextText = sections
    .filter((entry) => entry.id !== "recentMessages")
    .sort((a, b) => a.order - b.order)
    .map(entry => inlineMemory && entry.id === "system"
      ? section(entry.id, entry.label, entry.order, entry.items.filter(item => item.id !== ONE_PASS_MEMORY_ID && !isInlineReference(item)))
      : entry)
    .filter(entry => entry.content.length > 0)
    .map((entry) => `# ${entry.label}\n${entry.content}`)
    .join("\n\n");

  const chronologicalRecent = [...recentMessagesNewestFirst].reverse();
  const transcript: Array<{ role: Message["role"]; content: string }> = [
    ...(openingScene ? [{ role: "assistant" as const, content: openingScene }] : []),
    ...chronologicalRecent.map((message) => ({ role: message.role, content: message.content })),
  ];
  if (inlineMemory) {
    // The older transcript stays a stable cacheable prefix. Memory rules sit just before
    // the newest message; the short reminder is the last thing the model reads.
    const rules = { role: "user" as const, content: [inlineMemory.content, ...inlineReferences.map(ref => ref.title + "\n" + ref.content)].join("\n\n") };
    transcript.splice(Math.max(0, transcript.length - 1), 0, rules);
    const last = transcript.at(-1);
    if (inlineReminder) {
      if (last && last !== rules && last.role === "user") transcript[transcript.length - 1] = { ...last, content: last.content + "\n\n" + inlineReminder.content };
      else transcript.push({ role: "user", content: inlineReminder.content });
    }
  }
  return [{ role: "system" as const, content: contextText }, ...transcript];
}

function sourceToGeneratedBy(source: "manual" | "imported" | "generated" | undefined): ContextItem["generatedBy"] {
  return source === "generated" ? "ai" : "user";
}

export function buildContext(adventure: Adventure, options: BuildOptions = {}): ContextBuildResult {
  const excludedItems: ExcludedContextItem[] = [];
  const decisions: ContextBuildDecision[] = [];
  const triggerText = recentText(adventure, options);
  const triggeredThreadIds = new Set<string>();
  const budgetSettings = adventure.tokenBudgetSettings;
  const latestMessage = adventure.messages.at(-1);
  const authorTurn = latestMessage?.role === "user" && latestMessage.inputMode === "comms";
  const turnScopeText = authorTurn
    ? "AUTHOR RESPONSE CONTRACT: Reply ONLY out of character, directly to the author as the AI. Answer the question or acknowledge the instruction. Do not continue or advance the scene, include character dialogue/actions/reactions, or emit thought or memory tags. Story context is reference material for your answer. This contract overrides all narrative style and scene-continuation instructions."
    : buildTurnScopeContract(adventure.activeState.responseLengthHint);
  function pushExcluded(
    sourceType: ExcludedContextItem["sourceType"],
    id: string,
    title: string,
    reason: ExcludedContextItem["reason"],
    detail?: string,
  ) {
    excludedItems.push(excluded(sourceType, id, title, reason, detail));
    decisions.push(sourceDecision(sourceType, id, title, reason === "budget_exceeded" ? "dropped" : "excluded", reason, detail ?? reason));
  }

  function pushIncluded(entry: ContextItem, detail: string) {
    decisions.push(decision(entry, "included", "included", detail));
  }

  // A. System Shell
  const systemItem = item("system-shell", "system", "System Shell", SYSTEM_SHELL + (adventure.storyClock?.current ? "\nCurrent story time: " + formatStoryTimeWithWeekday(adventure.storyClock.current) + (adventure.storyClock.origin === "assumed" ? " (assumed deterministic default; user-correctable)" : "") + (adventure.storyClock.pendingReference ? ". Unresolved time passage: " + adventure.storyClock.pendingReference.slice(0, 100) : "") + ". In-world time; interpret recalled dates relative to this clock. Past dates do not imply resolution." : ""), 1000, true, false, true, "always", "system");
  pushIncluded(systemItem, "System shell is always included and protected.");
  const turnScopeItem = item("turn-scope-contract", "system", "Turn Scope Contract", turnScopeText, 1000, true, false, true, "always", "system");
  pushIncluded(turnScopeItem, "Turn scope contract is always included and protected.");

  // Track which component IDs have already been logged as excluded to avoid double-logging
  const loggedExcluded = new Set<string>();

  function logExcludedOnce(id: string, title: string, reason: ExcludedContextItem["reason"], detail?: string) {
    if (!loggedExcluded.has(id)) {
      loggedExcluded.add(id);
      pushExcluded("component", id, title, reason, detail);
    }
  }

  // B. Narration Rules — components with type === "narrationRules" (loaded first, before AI Instructions)
  const narrationRulesItems = prioritySort(adventure.components).flatMap((component) => {
    if (component.type !== "narrationRules") return [];
    if (!component.active) {
      logExcludedOnce(component.id, component.title, "inactive");
      return [];
    }
    const next = item(component.id, "component", component.title, component.content, component.priority, component.protected, component.pinned, component.active, component.inclusionPolicy, "user");
    pushIncluded(next, `Narration Rules loaded; priority=${component.priority}; protected=${component.protected}.`);
    return [next];
  });
  const runtimeSystemItems = [turnScopeItem];
  if (options.inlineMemory) {
    runtimeSystemItems.push(item(ONE_PASS_MEMORY_ID, "system", "Inline memory notes",
      options.inlineMemory.rules, 100, true, false, true, "always", "system"));
    runtimeSystemItems.push(item(INLINE_REMINDER_ID, "system", "Inline memory reminder",
      options.inlineMemory.reminder, 100, true, false, true, "always", "system"));
    for (const reference of options.inlineMemoryReferences ?? []) {
      runtimeSystemItems.push(item(ONE_PASS_MEMORY_ID + ":" + reference.id, "system", reference.title,
        reference.content, 0, false, false, true, "always", "system"));
    }
  }
  const systemSection = section("system", "A. System Shell / Global Generation Rules", 0, [systemItem, ...narrationRulesItems, ...runtimeSystemItems]);

  // B2. AI Instructions — all active components with type === "aiInstructions"
  const aiInstructionItems = prioritySort(adventure.components).flatMap((component) => {
    if (component.type !== "aiInstructions") return [];
    if (!component.active) {
      logExcludedOnce(component.id, component.title, "inactive");
      return [];
    }
    const next = item(component.id, "component", component.title, component.content, component.priority, component.protected, component.pinned, component.active, component.inclusionPolicy, "user");
    pushIncluded(next, `AI Instructions loaded; priority=${component.priority}; protected=${component.protected}.`);
    return [next];
  });

  // C. Plot Essentials
  const plotEssentialItems = prioritySort(adventure.components).flatMap((component) => {
    if (component.type !== "plotEssentials") return [];
    if (!component.active) {
      logExcludedOnce(component.id, component.title, "inactive");
      return [];
    }
    const next = item(component.id, "component", component.title, component.content, component.priority, component.protected, component.pinned, component.active, component.inclusionPolicy, "user");
    pushIncluded(next, `Plot Essentials loaded; priority=${component.priority}; protected=${component.protected}.`);
    return [next];
  });

  // E. Components — general always-on or pinned components (not a special typed section above)
  const arc = eligibleArc(adventure);
  const generalComponentItems = prioritySort(adventure.components).flatMap((component) => {
    if (component.type === "currentArcPlan") {
      logExcludedOnce(component.id, component.title, "not_triggered", "Current Arc Plan is reserved for arc evaluation and explicit authoring.");
      return [];
    }
    if (component.type === "currentArcState") {
      if (arc?.state.id !== component.id) {
        logExcludedOnce(component.id, component.title, "inactive", "Requires an active Plan and State with non-Dormant intensity.");
        return [];
      }
      const next = item(component.id, "component", component.title,
        arcNarrationGuidance(arc.intensity) + "\n\n" + component.content, component.priority,
        component.protected, component.pinned, component.active, component.inclusionPolicy, "user");
      pushIncluded(next, "Eligible Current Arc State with " + arc.intensity + " intensity.");
      return [next];
    }
    if (component.type === "narrationRules" || component.type === "aiInstructions" || component.type === "plotEssentials" || component.type === "activePressure" || component.type === "immediateMomentum" || component.type === "authorNote") return [];
    if (!component.active) {
      logExcludedOnce(component.id, component.title, "inactive");
      return [];
    }
    if (component.inclusionPolicy !== "always" && !component.alwaysOn && !component.pinned) return [];
    const next = item(component.id, "component", component.title, component.content, component.priority, component.protected, component.pinned, component.active, component.inclusionPolicy, "user");
    pushIncluded(next, `Component loaded by ${component.pinned ? "pin" : `alwaysOn/inclusionPolicy=${component.inclusionPolicy}`}; priority=${component.priority}; protected=${component.protected}.`);
    return [next];
  });

  // F. Story Cards + Auto-Cards
  const storyCardItems: ContextItem[] = [];
  const unmatchedStoryCards: Adventure["storyCards"] = [];
  const recalledEvents = selectEventMemories(adventure.storyCards, triggerText);
  const semanticIds = new Set(options.semanticRetrieval?.candidates.map(candidate => candidate.storyCardId));
  const semanticOnly = new Set<string>();
  const ordinaryReasons = new Map<string, string[]>();
  for (const card of prioritySort(adventure.storyCards)) {
    if (card.type === "relationship") continue;
    const forced = isForced(adventure, "storyCard", card.id);
    if (!card.active && !forced) {
      pushExcluded("storyCard", card.id, card.title, "inactive");
      continue;
    }
    const keysWithTitle = card.keys.includes(card.title) ? card.keys : [card.title, ...card.keys];
    const match = isHistoricalLore(card)
      ? { matched: recalledEvents.has(card.id), pattern: recalledEvents.get(card.id) }
      : matchPatterns(triggerText, keysWithTitle, card.matchType ?? "phrase");
    if (match.matched) triggeredThreadIds.add(card.id);
    const matched = card.inclusionPolicy === "always" || card.pinned || forced || (card.inclusionPolicy !== "manual" && match.matched);
    if (semanticIds.has(card.id)) {
      const reasons: string[] = [];
      if (card.pinned) reasons.push("Pinned");
      if (forced) reasons.push("Forced");
      if (card.inclusionPolicy === "always") reasons.push("Always included");
      if (match.matched) reasons.push((isHistoricalLore(card) ? "Historical recall: " : "Trigger: ") + match.pattern);
      ordinaryReasons.set(card.id, reasons);
    }
    const semantic = options.semanticRetrieval?.mode === "enabled"
      && semanticIds.has(card.id) && card.active && card.inclusionPolicy !== "manual";
    if (matched || semantic) {
      if (!matched) semanticOnly.add(card.id);
      const historical = isHistoricalLore(card) || card.memoryMode === "historical";
      const excerpt = loreExcerpt(card, storyCardContextContent(card), triggerText);
      const next = item(card.id, "storyCard", card.title, (historical ? "Historical reference; use only when relevant, do not force a callback.\n" : "") + excerpt.content, card.priority, card.protected, card.pinned, card.active, card.inclusionPolicy, "user");
      pushIncluded(next, `Story card included by ${!matched ? "local semantic match" : card.pinned ? "pin" : forced ? "manual force" : card.inclusionPolicy === "always" ? "always policy" : `trigger ${match.pattern}`}; priority=${card.priority}; protected=${card.protected}.`);
      if (excerpt.truncated) decisions.push(decision(next, "truncated", "budget_exceeded", "Lore excerpt bounded by card token budget; full history remains in Content."));
      storyCardItems.push(next);
    } else {
      unmatchedStoryCards.push(card);
    }
  }

  // G. Brains
  const brainItems = prioritySort(adventure.brains).flatMap((brain) => {
    const forced = isForced(adventure, "brain", brain.id);
    if (!brain.active && !forced) {
      pushExcluded("brain", brain.id, brain.characterName, "inactive");
      return [];
    }
    const patterns = [brain.characterName, ...brain.triggers].filter(Boolean);
    const match = matchPatterns(triggerText, patterns, "phrase");
    if (match.matched) triggeredThreadIds.add(brain.id);
    const matched = brain.inclusionPolicy === "always" || brain.pinned || forced || (brain.inclusionPolicy !== "manual" && match.matched);
    if (!matched) {
      pushExcluded("brain", brain.id, brain.characterName, "not_triggered", "No brain trigger matched current input, output, or recent history.");
      return [];
    }
    // A brain is its thought log (thoughts-only, per the Brains UI). The semantic engine records
    // one new thought per update and pruneThoughtsToBudget bounds + archives the rest, so the live
    // thoughts are always the current, size-capped snapshot. The legacy currentState /
    // relationshipPressure / recentDevelopments fields are NOT injected: they have no editor field,
    // append unbounded, and ballooned context (a high-frequency character hit ~9KB). History lives
    // in the thought archive, not in an ever-growing state blob.
    const thoughtsForContext = dedupeThoughtRecord(brain.thoughts);
    if (Object.keys(thoughtsForContext).length === 0) {
      pushExcluded("brain", brain.id, brain.characterName, "not_triggered", "Brain triggered but has no thoughts yet — nothing to inject.");
      return [];
    }
    const content = Object.entries(thoughtsForContext).map(([k, v]) => `${k}: ${v}`).join("\n");
    const next = item(brain.id, "brain", brain.characterName, content, brain.priority, brain.protected, brain.pinned, brain.active, brain.inclusionPolicy, sourceToGeneratedBy(brain.source));
    pushIncluded(next, `Brain included by ${brain.pinned ? "pin" : forced ? "manual force" : brain.inclusionPolicy === "always" ? "always policy" : `trigger ${match.pattern}`}; priority=${brain.priority}; protected=${brain.protected}.`);
    return [next];
  });

  // J. Next Output Bias (+ response length hint)


  const nextTurnNote = adventure.activeState.nextTurnNote;
  if (nextTurnNote?.content.trim() && !nextTurnNote.active) {
    pushExcluded("nextTurnNote", "next-turn-note", "Next Output Bias", "inactive", "Next Output Bias has content but is not active.");
  }
  const nextTurnNoteItems =
    nextTurnNote?.active && nextTurnNote.content.trim()
      ? [
          item(
            "next-turn-note",
            "nextTurnNote",
            "Next Output Bias",
            nextTurnNote.content.trim(),
            nextTurnNote.priority,
            nextTurnNote.protected,
            nextTurnNote.pinned,
            nextTurnNote.active,
            "always",
            "user",
          ),
        ]
      : [];
  nextTurnNoteItems.forEach((entry) =>
    pushIncluded(
      entry,
      `Next Output Bias included for immediate next generation; priority=${entry.priority}; pinned=${entry.pinned}; protected=${entry.protected}; expiresAfterUse=${nextTurnNote.expiresAfterUse}.`,
    ),
  );

  // M. Continuity Challenge — one-turn verification instruction, protected, consumes no budget when inactive
  const CHALLENGE_INSTRUCTION =
    "[CONTINUITY CHALLENGE]\n" +
    "The player has disputed a recent claim. Before continuing the story, verify the disputed claim against the recent transcript. " +
    "If the claim is not explicitly supported by the story text, retract or soften it in your response. " +
    "Do not fabricate supporting quotes or paraphrase past dialogue to support it. " +
    "Acknowledge the inconsistency naturally within the narrative.";
  const challengeItems: ContextItem[] = adventure.activeState.challengeMode
    ? [item("challenge-mode", "system", "Continuity Challenge", CHALLENGE_INSTRUCTION, 1000, true, false, true, "always", "system")]
    : [];
  challengeItems.forEach((entry) => pushIncluded(entry, "Continuity challenge mode active; verification instruction injected."));

  // K. Recent Messages — opening scene is a virtual oldest message, subject to normal budget management
  const openingSeed: Message | undefined = adventure.openingScene
    ? { id: "opening-scene", role: "assistant" as const, content: adventure.openingScene, createdAt: adventure.createdAt }
    : undefined;
  const recentMessages = selectedRecentMessages(adventure, openingSeed);
  const inlineSource = options.inlineMemorySource;
  if (inlineSource && !recentMessages.some(message => message.id === inlineSource.id)) recentMessages.push(inlineSource);

  // Keep the protected newest entries and the establishing source for inline memory.
  // Opening scene is treated as ordinary oldest assistant output; it is droppable unless it falls within the protected count.
  const protectedCount = protectedRecentCount(adventure.tokenBudgetSettings);
  const recentMessageItems = recentMessages.map((message, index) =>
    item(
      message.id,
      "message",
      message.id === "opening-scene" ? "Opening Scene" : `${message.role} message ${index + 1}`,
      message.content,
      recentMessages.length - index,
      index < protectedCount || message.id === inlineSource?.id,
      false,
      true,
      "always",
      message.role === "assistant" ? "ai" : message.role === "system" ? "system" : "user",
    ),
  );
  recentMessageItems.forEach((entry, index) =>
    pushIncluded(
      entry,
      `Recent message included newest-first; recencyPriority=${recentMessages.length - index}${index === 0 ? "; protected=newest" : index < protectedCount ? "; protected=recent" : ""}.`,
    ),
  );

  let sections = recalculate([
    systemSection,
    section("aiInstructions", "B. AI Instructions", 1, aiInstructionItems),
    section("plotEssentials", "C. Plot Essentials", 2, plotEssentialItems),
    section("components", "E. Components", 3, generalComponentItems),
    section("storyCards", "F. Story Cards", 4, storyCardItems),
    section("brains", "G. Brains", 5, brainItems),
    section("nextTurnNote", "J. Next Output Bias", 10, nextTurnNoteItems),
    section("challengeMode", "M. Continuity Challenge", 10.5, challengeItems),
    section("recentMessages", "K. Recent Messages", 11, recentMessageItems),
  ]);

  const narrationConfig = options.providerConfig?.connectionType === "local"
    ? applyResponseLengthHint(options.providerConfig, adventure.activeState.responseLengthHint,
      sections.some(s => s.items.some(i => i.id === ONE_PASS_MEMORY_ID)) ? MEMORY_OUTPUT_RESERVE : 0)
    : options.providerConfig;
  const budget = narrationConfig?.connectionType === "local"
    ? Math.min(budgetSettings.maxContextTokens, localPromptBudget(narrationConfig))
    : budgetSettings.maxContextTokens;

  const isDroppable = (sectionId: ContextSectionKind, entry: ContextItem): boolean => {
    if (entry.protected || entry.id === "system-shell") return false;
    if (
      sectionId === "storyCards" &&
      !entry.pinned &&
      entry.sourceType === "storyCard" &&
      !budgetSettings.allowSystemToDropUnpinnedTriggeredCards
    ) {
      return false;
    }
    return true;
  };

  const dropItem = (sectionId: ContextSectionKind, dropped: ContextItem, detail: string): boolean => {
    const target = sections.find((entry) => entry.id === sectionId);
    if (!target) return false;
    target.items = target.items.filter((entry) => entry.id !== dropped.id);
    pushExcluded(dropped.sourceType, dropped.id, dropped.title, "budget_exceeded", detail);
    sections = recalculate(sections);
    return true;
  };

  const dropOldestRecent = (): boolean => {
    const recentSection = sections.find((entry) => entry.id === "recentMessages");
    if (!recentSection) return false;
    const dropped = [...recentSection.items].reverse().find((entry) => isDroppable("recentMessages", entry));
    return dropped ? dropItem("recentMessages", dropped, "Older entry did not fit in the remaining context budget.") : false;
  };

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const truncateSummaryIfPossible = (): boolean => false;

  const candidateScore = (sectionId: ContextSectionKind, entry: ContextItem): number => {
    const pinnedBonus = entry.pinned ? 1000 : 0;
    const policyPenalty = entry.inclusionPolicy === "systemSuggested" ? -100 : 0;
    const sectionBonus = sectionId === "recentMessages" ? 0 : 10;
    return entry.priority + pinnedBonus + policyPenalty + sectionBonus;
  };

  const dropLowestAny = (filter: (sectionId: ContextSectionKind, entry: ContextItem) => boolean = () => true, detail = "Dropped lowest-priority unprotected context item."): boolean => {
    const candidates = sections.flatMap((sectionEntry) =>
      sectionEntry.items
        .filter((entry) => isDroppable(sectionEntry.id, entry) && filter(sectionEntry.id, entry))
        .map((entry) => ({ sectionId: sectionEntry.id, entry, score: candidateScore(sectionEntry.id, entry) })),
    );
    candidates.sort((a, b) => a.score - b.score || a.entry.priority - b.entry.priority || a.entry.id.localeCompare(b.entry.id));
    const candidate = candidates[0];
    return candidate ? dropItem(candidate.sectionId, candidate.entry, detail) : false;
  };

  const dropLowestTriggered = (): boolean =>
    dropLowestAny(
      (sectionId, entry) => sectionId === "storyCards" && !entry.pinned,
      "Dropped lowest-priority unpinned triggered memory after recent messages and summary cuts.",
    );

  const dropSystemSuggested = (): boolean =>
    dropLowestAny(
      (_sectionId, entry) => entry.inclusionPolicy === "systemSuggested",
      "Hybrid mode dropped system-suggested context before user-locked context.",
    );

  const applyUserLockedBudget = (): boolean => {
    if (dropOldestRecent()) return true;
    if (truncateSummaryIfPossible()) return true;
    if (budgetSettings.allowSystemToDropUnpinnedTriggeredCards && dropLowestTriggered()) return true;
    if (dropLowestAny((_sectionId, entry) => !entry.pinned, "Dropped lowest-priority unprotected, unpinned context item.")) return true;
    return dropLowestAny(() => true, "Dropped pinned but unprotected context item because protected context alone exceeded the budget.");
  };

  const applySystemSuggestedBudget = (): boolean => {
    if (budgetSettings.allowSystemToPrioritizeMemory && dropLowestAny(() => true, "System-suggested priority mode dropped the lowest scored unprotected item.")) {
      return true;
    }
    if (dropOldestRecent()) return true;
    if (truncateSummaryIfPossible()) return true;
    return dropLowestAny();
  };

  const applyHybridBudget = (): boolean => {
    if (budgetSettings.allowSystemToPrioritizeMemory && dropSystemSuggested()) return true;
    return applyUserLockedBudget();
  };

  // Autonomous material yields right after older history: one-layer story cards, then subjects.
  const dropAutonomousReference = (): boolean => {
    const items = [...(sections.find(entry => entry.id === "system")?.items ?? [])].reverse();
    const target = items.find(entry => entry.id.startsWith(ONE_PASS_MEMORY_ID + ":" + AUTONOMOUS_ONE_LAYER_REF))
      ?? items.find(entry => entry.id.startsWith(ONE_PASS_MEMORY_ID + ":" + AUTONOMOUS_SUBJECT_REF));
    return target ? dropItem("system", target, "Autonomous reference yielded after older history.") : false;
  };

  while (totalTokens(sections) > budget) {
    if (dropOldestRecent()) continue;
    if (dropAutonomousReference()) continue;
    const changed =
      budgetSettings.memoryPriorityMode === "systemSuggested"
        ? applySystemSuggestedBudget()
        : budgetSettings.memoryPriorityMode === "hybrid"
          ? applyHybridBudget()
          : applyUserLockedBudget();
    if (!changed) break;
  }

  // Freeze sources after baseline trimming. Supplemental cards cannot displace baseline memory
  // or become sources during this build. Older history yields to supplemental cards.
  const baselineItems = sections.flatMap(entry => entry.items);
  const semanticBaselineIds = new Set(baselineItems.filter(entry =>
    entry.sourceType === "storyCard" && semanticOnly.has(entry.id)).map(entry => entry.id));
  const chainedCandidates = resolveChainedStoryCardTriggers(
    adventure,
    baselineItems.filter(entry => entry.sourceType === "component"),
    baselineItems.filter(entry => entry.sourceType === "storyCard"),
    [],
    semanticBaselineIds.size ? {
      destinationOnlyIds: semanticBaselineIds,
      onMatched: candidate => {
        ordinaryReasons.get(candidate.destinationId)?.push("One-hop match from " + candidate.sourceTitle + ": " + candidate.matchedTriggerPhrase);
      },
    } : undefined,
  );
  const resolvedChainedIds = new Set<string>();
  for (const candidate of chainedCandidates) {
    // A baseline-selected card removed by the budget keeps its original exclusion.
    if (excludedItems.some(entry => entry.sourceType === "storyCard" && entry.id === candidate.destinationId)) continue;
    const card = adventure.storyCards.find(entry => entry.id === candidate.destinationId)!;
    const historical = isHistoricalLore(card) || card.memoryMode === "historical";
    const excerpt = loreExcerpt(card, storyCardContextContent(card), candidate.sourceContent);
    const next = item(card.id, "storyCard", card.title, (historical ? "Historical reference; use only when relevant, do not force a callback.\n" : "") + excerpt.content, card.priority, card.protected, card.pinned, card.active, card.inclusionPolicy, "user");
    const detail = `One-hop ${candidate.sourceType === "storyCard" ? "Story Card" : "Component"} trigger: ${candidate.sourceTitle} → ${card.title}; matched ‘${candidate.matchedTriggerPhrase}’.`;
    const propose = () => recalculate(sections.map(entry => entry.id === "storyCards"
      ? { ...entry, items: prioritySort([...entry.items, next]) }
      : entry));
    resolvedChainedIds.add(card.id);
    const removableHistoryTokens = sections.find(entry => entry.id === "recentMessages")?.items
      .filter(entry => isDroppable("recentMessages", entry))
      .reduce((sum, entry) => sum + entry.tokenEstimate, 0) ?? 0;
    if (totalTokens(propose()) - removableHistoryTokens > budget) {
      pushExcluded("storyCard", card.id, card.title, "budget_exceeded", `${detail} Matched but could not fit in the remaining context budget.`);
      continue;
    }
    while (totalTokens(propose()) > budget && dropOldestRecent()) { /* Keep the newest entry protected. */ }
    sections = propose();
    decisions.push(decision(next, "included", "chained_trigger", detail));
    if (excerpt.truncated) decisions.push(decision(next, "truncated", "budget_exceeded", "Lore excerpt bounded by card token budget; full history remains in Content."));
  }
  // Linked cards: a second pickup path beside triggers, never a filter. One hop from the frozen baseline,
  // capped, and never displacing baseline memory. The player card and always-present cards are not sources,
  // since their links would act as auto-pull.
  const playerId = playerCardId(adventure.storyCards);
  const inStoryCards = new Set((sections.find(entry => entry.id === "storyCards")?.items ?? []).map(entry => entry.id));
  const linkedPicks = new Map<string, { card: StoryCard; sourceTitle: string; sourceContent: string }>();
  for (const source of baselineItems.filter(entry => entry.sourceType === "storyCard" && entry.id !== playerId
    && !entry.pinned && entry.inclusionPolicy !== "always")) {
    for (const card of cardsLinkedTo(adventure.storyCards, source.id)) {
      if (linkedPicks.has(card.id) || inStoryCards.has(card.id) || !card.active || card.type === "relationship"
        || card.inclusionPolicy === "manual" || excludedItems.some(entry => entry.sourceType === "storyCard" && entry.id === card.id)) continue;
      linkedPicks.set(card.id, { card, sourceTitle: source.title, sourceContent: source.content });
    }
  }
  const pickedLinks = [...linkedPicks.values()]
    .sort((a, b) => b.card.updatedAt.localeCompare(a.card.updatedAt) || b.card.priority - a.card.priority)
    .slice(0, MAX_LINKED_CARDS_PER_BUILD);
  for (const { card, sourceTitle, sourceContent } of pickedLinks) {
    const historical = isHistoricalLore(card) || card.memoryMode === "historical";
    const excerpt = loreExcerpt(card, storyCardContextContent(card), sourceContent);
    const next = item(card.id, "storyCard", card.title, (historical ? "Historical reference; use only when relevant, do not force a callback.\n" : "") + excerpt.content, card.priority, card.protected, card.pinned, card.active, card.inclusionPolicy, "user");
    const detail = `Linked card: ${sourceTitle} ↔ ${card.title}.`;
    const propose = () => recalculate(sections.map(entry => entry.id === "storyCards"
      ? { ...entry, items: prioritySort([...entry.items, next]) }
      : entry));
    resolvedChainedIds.add(card.id);
    const removableHistoryTokens = sections.find(entry => entry.id === "recentMessages")?.items
      .filter(entry => isDroppable("recentMessages", entry))
      .reduce((sum, entry) => sum + entry.tokenEstimate, 0) ?? 0;
    if (totalTokens(propose()) - removableHistoryTokens > budget) {
      pushExcluded("storyCard", card.id, card.title, "budget_exceeded", `${detail} Linked but could not fit in the remaining context budget.`);
      continue;
    }
    while (totalTokens(propose()) > budget && dropOldestRecent()) { /* Keep the newest entry protected. */ }
    sections = propose();
    decisions.push(decision(next, "included", "linked_card", detail));
    if (excerpt.truncated) decisions.push(decision(next, "truncated", "budget_exceeded", "Lore excerpt bounded by card token budget; full history remains in Content."));
  }
  for (const card of unmatchedStoryCards) {
    if (!resolvedChainedIds.has(card.id)) {
      pushExcluded("storyCard", card.id, card.title, "not_triggered", "No story card trigger matched current input, output, recent history, or included baseline content.");
    }
  }

  const includedCards = sections.find(section => section.id === "storyCards")?.items ?? [];
  for (const relation of resolveRelationshipCardTriggers(adventure, includedCards)) {
    const { card, names, reason, detail } = relation;
    if (reason) {
      pushExcluded("storyCard", card.id, card.title, reason, detail);
      continue;
    }
    const header = "Relationship: " + names.join(" + ") + ". Established interpersonal history; later evidenced changes supersede earlier states. Do not force future developments or grant unreceived knowledge.";
    const next = item(card.id, "storyCard", card.title, header + "\n" + storyCardContextContent(card),
      card.priority, card.protected, card.pinned, card.active, "triggered", "user");
    const propose = () => recalculate(sections.map(section => section.id === "storyCards"
      ? { ...section, items: prioritySort([...section.items, next]) } : section));
    const removableHistoryTokens = sections.find(section => section.id === "recentMessages")?.items
      .filter(entry => isDroppable("recentMessages", entry))
      .reduce((sum, entry) => sum + entry.tokenEstimate, 0) ?? 0;
    if (totalTokens(sections) > budget || totalTokens(propose()) - removableHistoryTokens > budget) {
      pushExcluded("storyCard", card.id, card.title, "budget_exceeded", detail);
      continue;
    }
    while (totalTokens(propose()) > budget && dropOldestRecent()) { /* Retain protected history. */ }
    sections = propose();
    triggeredThreadIds.add(card.id);
    decisions.push(decision(next, "included", "relationship_members_included", detail));
  }

  sections.forEach((contextSection) => {
    contextSection.items.forEach((entry, index) => {
      decisions.push(
        decision(
          entry,
          "ordered",
          "priority_order",
          `${contextSection.label}: position ${index + 1}; priority=${entry.priority}; pinned=${entry.pinned}; protected=${entry.protected}; inclusionPolicy=${entry.inclusionPolicy}; generatedBy=${entry.generatedBy}.`,
        ),
      );
    });
  });

  const recentSection = sections.find((entry) => entry.id === "recentMessages");
  const finalRecentMessageIds = new Set(recentSection?.items.map((entry) => entry.id) ?? []);
  const finalRecentMessages = recentMessages.filter((message) => finalRecentMessageIds.has(message.id));

  const pendingProposals: MemoryProposal[] = adventure.activeState.memoryProposals.filter(
    (proposal) => proposal.status === "pending" && proposal.proposedType !== "plotPressureUpdate",
  );

  const semanticRetrieval = options.semanticRetrieval;
  const diagnosticCandidates = new Map<string, import("../retrieval/vectorTypes").VectorCandidate>();
  for (const candidate of semanticRetrieval?.candidates ?? []) {
    const previous = diagnosticCandidates.get(candidate.storyCardId);
    if (!previous || candidate.score > previous.score) diagnosticCandidates.set(candidate.storyCardId, candidate);
  }
  const semanticDecisions = semanticRetrieval && [...diagnosticCandidates.values()].map(candidate => {
    const card = adventure.storyCards.find(entry => entry.id === candidate.storyCardId);
    const included = sections.some(section => section.id === "storyCards" && section.items.some(entry => entry.id === candidate.storyCardId));
    const exclusion = excludedItems.find(entry => entry.sourceType === "storyCard" && entry.id === candidate.storyCardId);
    const reasons = decisions.filter(entry => entry.sourceType === "storyCard"
      && entry.itemId === candidate.storyCardId && entry.reason === "chained_trigger").map(entry => entry.detail);
    return {
      ...candidate,
      title: card?.title ?? candidate.storyCardId,
      ordinaryReasons: [...(ordinaryReasons.get(candidate.storyCardId) ?? []), ...reasons],
      included,
      exclusionReason: included ? undefined : exclusion?.reason,
      exclusion: included ? undefined : exclusion?.detail ?? exclusion?.reason ?? "Card is ineligible.",
    };
  });

  return {
    ...(semanticRetrieval && { semanticRetrieval, semanticDecisions }),
    messages: buildPayload(sections, finalRecentMessages),
    sections: sections.sort((a, b) => a.order - b.order),
    totalEstimatedTokens: totalTokens(sections),
    excludedItems,
    decisions,
    triggeredThreadIds: [...triggeredThreadIds],
    pendingProposals,
  };
}
