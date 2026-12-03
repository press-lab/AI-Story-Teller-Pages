import { privateThoughtQualityReason } from "./privateThoughtQuality";
import type { Adventure, AutonomousLoreProvenance, AutonomousThoughtDraft, MemoryProposal, StoryCard } from "../types/adventure";
import { snapshotFingerprint } from "../utils/snapshotFingerprint";

const nonempty = (value: unknown): value is string => typeof value === "string" && Boolean(value.trim());

export function isAutonomousLore(value: unknown): value is AutonomousLoreProvenance {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  return Object.keys(p).every(key => ["origin", "subjectCardIds", "generationSourceId", "generationSourceRevision", "generationBatchId"].includes(key))
    && p.origin === "autonomous" && Array.isArray(p.subjectCardIds) && p.subjectCardIds.length > 0
    && p.subjectCardIds.every(nonempty) && new Set(p.subjectCardIds).size === p.subjectCardIds.length
    && nonempty(p.generationSourceId) && nonempty(p.generationBatchId)
    && (p.generationSourceRevision === undefined || nonempty(p.generationSourceRevision));
}

export function autonomousProposalError(p: MemoryProposal): string | undefined {
  if (p.lore?.autonomous === undefined) return undefined;
  if (!isAutonomousLore(p.lore.autonomous) || p.proposedType !== "storyCard" || p.storyCardType !== "lore"
    || p.cardOperation !== "create" || p.targetId != null || p.appendContent || p.storyCardPatch || p.userInitiated || p.manualDraft || p.eventMemory
    || p.sourceTurnId !== p.lore.autonomous.generationSourceId || !Array.isArray(p.lore.sourceMessageIds) || p.lore.sourceMessageIds.length !== 0
    || !Array.isArray(p.lore.knownTo) || !p.lore.knownTo.every(nonempty))
    return "Invalid autonomous Lore creation or provenance.";
  return undefined;
}

export function isEligibleAutonomousSubject(card: StoryCard): boolean {
  return card.type !== "lore" && card.active && card.autonomousDevelopment === true;
}

export function eligibleAutonomousSubjects(adventure: Adventure): StoryCard[] {
  return adventure.storyCards.filter(isEligibleAutonomousSubject);
}

export function autonomousSubjectSnapshot(card: StoryCard): string {
  // A frequency edit changes the schedule, not the subject.
  const { memoryUpdateHistory: _history, autonomousFrequency: _frequency, ...subject } = card;
  return snapshotFingerprint(JSON.stringify(subject));
}

export function sameAutonomousSubjects(a: AutonomousLoreProvenance, b: AutonomousLoreProvenance): boolean {
  return a.subjectCardIds.length === b.subjectCardIds.length && a.subjectCardIds.every(id => b.subjectCardIds.includes(id));
}

export function autonomousReferences(adventure: Adventure, sourceId: string, onlyIds?: readonly string[]) {
  const positions = new Map(adventure.messages.map((message, index) => [message.id, index]));
  const sourcePosition = positions.get(sourceId) ?? -1;
  const position = (p: AutonomousLoreProvenance) => positions.get(p.generationSourceId) ?? -1;
  const recent = <T extends { createdAt: string; provenance: AutonomousLoreProvenance }>(entries: T[]) =>
    entries.filter(entry => position(entry.provenance) <= sourcePosition)
      .sort((a, b) => position(b.provenance) - position(a.provenance) || b.createdAt.localeCompare(a.createdAt))
      .slice(0, 5);
  return eligibleAutonomousSubjects(adventure).filter(card => !onlyIds || onlyIds.includes(card.id)).map((card, index) => {
    const authorization = { alias: "A" + (index + 1), cardId: card.id, snapshot: autonomousSubjectSnapshot(card) };
    const belongs = (value: unknown): value is AutonomousLoreProvenance =>
      isAutonomousLore(value) && value.subjectCardIds.includes(card.id);
    const approved = recent(adventure.storyCards.flatMap(event => event.type === "lore" && belongs(event.lore?.autonomous)
      ? [{ id: event.id, title: event.title, content: event.content, occurredAt: event.lore?.occurredAt, knownTo: event.lore?.knownTo,
        provenance: event.lore!.autonomous!, createdAt: event.createdAt }] : []));
    const considered = recent(adventure.activeState.memoryProposals.flatMap(proposal =>
      ["pending", "rejected", "ignored"].includes(proposal.status) && belongs(proposal.lore?.autonomous) && !autonomousProposalError(proposal)
        ? [{ title: proposal.title, content: proposal.content, status: proposal.status,
          provenance: proposal.lore!.autonomous!, createdAt: proposal.createdAt }] : []));
    return { authorization, reference: {
      id: card.id, title: card.title, type: card.type, content: card.content, lore: card.lore, relationship: card.relationship,
      approvedDevelopments: approved.map(({ createdAt: _createdAt, ...event }) => event),
      consideredDevelopmentsNotCanon: considered.map(({ createdAt: _createdAt, provenance, ...event }) =>
        ({ ...event, generationSource: provenance.generationSourceId })),
      consideredDevelopmentsGuidance: "Considered autonomous developments. These are not established world events. Do not continue them as if they occurred. Avoid proposing the same rejected or pending event again.",
    } };
  });
}

export function autonomousSubjectNames(adventure: Adventure, provenance: AutonomousLoreProvenance): string[] {
  return provenance.subjectCardIds.map(id => adventure.storyCards.find(card => card.id === id)?.title ?? id + " (subject card missing)");
}
const awarenessBases = ["participated", "witnessed", "was_told", "experienced_consequence"];
const identity = (name: string) => name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const characterNames = (card: StoryCard) => [card.title, ...card.keys].map(identity).filter(Boolean);

export function autonomousCharacterReferences(adventure: Adventure) {
  const cards = adventure.storyCards.filter(card => card.type === "character" && card.active)
    .sort((a, b) => Number(isEligibleAutonomousSubject(b)) - Number(isEligibleAutonomousSubject(a)));
  return {
    characters: cards.slice(0, 32).map((card, index) => {
      const linked = adventure.brains.find(brain => brain.linkedStoryCardId === card.id && brain.active);
      return { id: card.id, alias: "C" + (index + 1), title: card.title,
        keys: card.keys.slice(0, 4).map(key => key.slice(0, 80)), profile: card.content.slice(0, 320),
        ...(linked ? { perspective: linked.currentState.slice(0, 160),
          recentThoughts: Object.values(linked.thoughts).slice(-2).map(thought => thought.slice(0, 160)) } : {}) };
    }),
    omitted: Math.max(0, cards.length - 32),
  };
}

export function autonomousEventFingerprint(content: string, knownTo?: string[]): string {
  return snapshotFingerprint(JSON.stringify([content.trim(), knownTo ?? []]));
}

export function validAutonomousThoughtDraft(adventure: Adventure, draft: AutonomousThoughtDraft, event: string, knownTo: string[]): boolean {
  if (!draft || !awarenessBases.includes(draft.basis) || !nonempty(draft.thought) || draft.thought.length > 400
    || !nonempty(draft.eventEvidence) || draft.eventEvidence.length > 500 || !event.includes(draft.eventEvidence)) return false;
  const card = adventure.storyCards.find(card => card.id === draft.characterCardId && card.type === "character" && card.active);
  if (!card) return false;
  const names = characterNames(card);
  const excerpt = " " + identity(draft.eventEvidence) + " ";
  const uniqueNames = names.filter(name => !adventure.storyCards.some(other =>
    other.id !== card.id && other.type === "character" && characterNames(other).includes(name)));
  if (!knownTo.some(name => uniqueNames.includes(identity(name))) || !uniqueNames.some(name => excerpt.includes(" " + name + " "))) return false;
  return !privateThoughtQualityReason({ thoughts: { reaction: draft.thought } }, [event], resolveAutonomousThoughtBrain(adventure, card.id).brain);
}

export function parseAutonomousThoughtDrafts(adventure: Adventure, rows: unknown[], aliases: Record<string, string> | undefined,
  event: string, knownTo: string[]): AutonomousThoughtDraft[] {
  const drafts = new Map<string, AutonomousThoughtDraft>();
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const fields = row as Record<string, unknown>;
    if (typeof fields.character !== "string" || !/^C[1-9]\d*$/.test(fields.character)) continue;
    const characterCardId = aliases?.[fields.character];
    if (!characterCardId || drafts.has(characterCardId) || !nonempty(fields.evidence) || !nonempty(fields.thought)) continue;
    const draft = { characterCardId, basis: fields.basis as AutonomousThoughtDraft["basis"],
      eventEvidence: fields.evidence.trim(), thought: fields.thought.trim() };
    if (validAutonomousThoughtDraft(adventure, draft, event, knownTo)) drafts.set(characterCardId, draft);
  }
  return [...drafts.values()];
}

export function resolveAutonomousThoughtBrain(adventure: Adventure, cardId: string) {
  const card = adventure.storyCards.find(card => card.id === cardId && card.type === "character" && card.active);
  if (!card) return { error: "The recipient Character Card is missing or inactive." };
  const linked = adventure.brains.filter(brain => brain.linkedStoryCardId === card.id);
  const names = characterNames(card);
  const legacy = adventure.brains.filter(brain => !brain.linkedStoryCardId && names.includes(identity(brain.characterName)));
  if (linked.length > 1 || (!linked.length && legacy.length > 1)) return { error: "Multiple Brains match this character." };
  const brain = linked.at(0) ?? legacy.at(0);
  if (!linked.length && brain && adventure.storyCards.some(other => other.id !== card.id && other.type === "character"
    && characterNames(other).includes(identity(brain.characterName)))) return { error: "The legacy Brain name matches multiple Character Cards." };
  if (brain && !brain.active) return { error: "The recipient Brain is inactive." };
  return { card, brain, automatic: Boolean(linked.length && brain && !brain.protected) };
}

export function autonomousThoughtKey(loreCardId: string, characterCardId: string): string {
  return "autonomous_" + snapshotFingerprint(JSON.stringify([loreCardId, characterCardId])).split(":")[1];
}

export function autonomousThoughtPatch(proposal: MemoryProposal) {
  const origin = proposal.autonomousThoughtOrigin;
  if (!origin || proposal.proposedType !== "brainUpdate" || proposal.brainUpdateMode !== "append") return undefined;
  const key = autonomousThoughtKey(origin.loreCardId, origin.characterCardId);
  try {
    const patch = JSON.parse(proposal.content);
    const value = patch?.thoughts?.[key];
    if (Object.keys(patch).length === 1 && Object.keys(patch.thoughts).length === 1 && typeof value === "string")
      return { thoughts: { [key]: value } };
  } catch {
    // The editor can temporarily contain invalid JSON.
  }
  return undefined;
}

export function autonomousThoughtApprovalError(adventure: Adventure, proposal: MemoryProposal): string | undefined {
  const origin = proposal.autonomousThoughtOrigin!;
  const event = adventure.storyCards.find(card => card.id === origin.loreCardId && card.type === "lore" && card.lore?.autonomous);
  if (!event || autonomousEventFingerprint(event.content, event.lore?.knownTo) !== origin.eventFingerprint)
    return "The autonomous Lore event is missing or changed.";
  const patch = autonomousThoughtPatch(proposal);
  if (!patch) return "Use a single private thought for the original recipient.";
  const destination = resolveAutonomousThoughtBrain(adventure, origin.characterCardId);
  if (destination.error) return destination.error;
  const key = autonomousThoughtKey(origin.loreCardId, origin.characterCardId);
  if (destination.brain && (key in destination.brain.thoughts || key in destination.brain.archivedThoughts))
    return "This event already has a thought in the recipient Brain.";
  if (!validAutonomousThoughtDraft(adventure, { ...origin, thought: patch.thoughts[key] }, event.content, event.lore?.knownTo ?? []))
    return "The thought duplicates private memory or lacks supported awareness of the event.";
  return undefined;
}
