import { autonomousEventFingerprint, autonomousSubjectSnapshot, isEligibleAutonomousSubject, validAutonomousThoughtDraft } from "./autonomousLore";
import { arcReferenceState, eligibleArc } from "./currentArc";
import { relationshipMatches, relationshipProposalError, validateRelationshipIds } from "./relationshipCards";
import { originalLoreEvidence, routeDatedLoreProposal } from "./datedLoreRouting";
import { storyCardMeaningReviewReason } from "./storyCardMeaningReview";
import type { Adventure, MemoryProposal, SinglePassMemoryCheckpoint, SinglePassMemoryFinding, SinglePassMemorySourceResult } from "../types/adventure";
import { bindPlacement, characterProfileChangeError, placementValidationError } from "./storyCardPlacement";
import { makeStoryCardSuggestion, storyCardTargets } from "./storyCardSuggestions";
import { proposalCoverage, loreNovelty, factsCovered, factKey, facts, loreTitleKey } from "./factCoverage";
import { memoryEvidenceWindow } from "./memoryEvidenceWindow";
import { memoryTargetSnapshot } from "./memoryCycleState";
import { singlePassFindingSchemaError } from "./singlePassMemory";
import { memoryUpdateShapeError } from "./validateMemoryUpdate";
import { buildMemoryAssessmentConditions } from "../triggers/semanticEngine";
import { privateThoughtQualityReason } from "./privateThoughtQuality";
import { createId, nowIso } from "../utils/id";

export function singlePassSourceError(a: Adventure, sourceId: string, checkpoint: SinglePassMemoryCheckpoint): string | undefined {
  const source = a.messages.find(m => m.id === sourceId);
  if (!source || source.role !== "assistant" || source.inputMode === "comms" || source.content !== checkpoint.sourceContent || source.memoryEvaluation?.revision !== checkpoint.sourceRevision) return "Source content or revision changed.";
  const evidence = memoryEvidenceWindow(a, sourceId);
  if (JSON.stringify(evidence.map(({ id, content }) => ({ id, content }))) !== JSON.stringify(checkpoint.evidence)) return "Historical evidence changed.";
  return undefined;
}
export function validateSinglePassFinding(a: Adventure, sourceId: string, checkpoint: SinglePassMemoryCheckpoint, f: SinglePassMemoryFinding): string | undefined {
  const sourceError = singlePassSourceError(a, sourceId, checkpoint);
  if (sourceError) return sourceError;
  if (f.kind === "activePressure") return "Active Pressure is retired.";
  const schemaError = singlePassFindingSchemaError(f);
  if (schemaError) return schemaError;
  if (f.autonomous) {
    if (!checkpoint.evidence.some(source => source.id === sourceId)) return "Missing saved in-story narrator source.";
    const { provenance } = f.autonomous;
    if (provenance.generationSourceId !== sourceId || provenance.generationSourceRevision !== checkpoint.sourceRevision
      || provenance.generationBatchId !== checkpoint.batchId) return "Autonomous generation source, revision or batch mismatch.";
    if (!checkpoint.autonomousSubjects?.length) return "Missing autonomous subject manifest.";
    for (const id of provenance.subjectCardIds) {
      const authorization = checkpoint.autonomousSubjects.find(subject => subject.cardId === id);
      const card = a.storyCards.find(subject => subject.id === id);
      if (!authorization || !card || !isEligibleAutonomousSubject(card)) return "Unauthorized autonomous subject.";
      if (autonomousSubjectSnapshot(card) !== authorization.snapshot) return "Stale autonomous subject reference.";
    }
    return memoryUpdateShapeError("storyCard", f.content ?? "");
  }
  const evidence = memoryEvidenceWindow(a, sourceId);
  if (f.evidenceQuotes.some(q => !evidence.some(m => m.id === q.messageId && m.content.includes(q.quote)))) return "Quote is not verbatim in the permitted historical evidence.";
  if (!f.evidenceQuotes.some(q => q.messageId === sourceId)) return "Missing establishing narrator evidence.";
  const shapeError = memoryUpdateShapeError(f.kind === "immediateMomentum" ? "plotEssentials" : f.kind, f.content ?? "");
  if (shapeError) return shapeError;
  if (f.kind === "currentArcState") {
    const arc = eligibleArc(a);
    if (!arc || f.targetId !== arc.state.id || f.operation !== "replace"
      || !checkpoint.arcReference || checkpoint.arcReference !== arcReferenceState(a)) return "Arc destination or reference changed.";
    return undefined;
  }
  if (f.kind === "storyCard") {
    if (f.identityChange && f.storyCardType !== "character") return "Character profile corrections require Character placement and author review.";
    const target = a.storyCards.find(c => c.id === f.targetId);
    if (target?.lore?.autonomous) return "Automatic Lore cannot append to an autonomous event.";
    if (f.targetId && (!target || target.type !== f.storyCardType || f.operation !== "append")) return "Invalid destination type or append operation.";
    if (!f.targetId && f.operation !== "create") return "New Story Cards require create.";
    if (f.storyCardType === "relationship") {
      const ids = f.relationship?.characterIds;
      const error = validateRelationshipIds(a.storyCards, ids);
      if (error || !ids) return error;
      const matches = relationshipMatches(a.storyCards, ids);
      if (matches.length > 1) return "Multiple Relationship Cards link this exact participant set.";
      if (f.targetId && matches[0]?.id !== f.targetId) return "The relationship destination no longer matches the participant set.";
      if (!f.targetId && matches.length) return "The participant set already has a Relationship Card. Use append.";
    }
    if (target?.type === "character") return characterProfileChangeError(a, target.id, f.identityChange, evidence.map(m => m.id));
  } else {
    const conditions = buildMemoryAssessmentConditions({ ...a, messages: a.messages.slice(0, a.messages.findIndex(m => m.id === sourceId) + 1), activeState: { ...a.activeState, turn: a.messages.find(m => m.id === sourceId)!.memoryEvaluation!.turn } });
    if (f.kind === "brain") {
      const target = a.brains.find(b => b.id === f.targetId && b.active);
      if (!target || !conditions.brains.some(c => c.id === `brain:${target.id}`)) return "No eligible existing private Brain perspective.";
      for (const [key, value] of Object.entries(f.brainPatch?.thoughts ?? {})) {
        if (!/^[a-z][a-z0-9_]*$/.test(key)) return "Thought keys must use snake_case.";
        if (value !== null && key in target.thoughts && value !== target.thoughts[key]) return "Existing thoughts must not be overwritten.";
        if (value === null && (!(key in target.thoughts) || Object.values({ ...target.thoughts, ...Object.fromEntries(Object.entries(f.brainPatch?.thoughts ?? {}).filter(([, v]) => v !== null)) }).join("\n").length <= (target.condenseThreshold ?? 1600))) return "Only stale existing thoughts above the configured threshold may be archived.";
      }
    } else {
      const target = a.components.find(c => c.id === f.targetId && c.type === f.kind && c.active);
      if (!target || (f.kind !== "immediateMomentum" && !conditions.plot.some(c => c.id.endsWith(`:${target.id}`)))) return "No eligible active Plot destination.";
      if (target.type === "plotEssentials" ? target.autoUpdate !== true : target.autoUpdate === false) return "Plot destination opted out.";
    }
  }
  return undefined;
}
/** Convert only locally validated deltas, through the existing proposal schema. */
/** Inline card notes with no supporting sentence in the scene wait for review. */
export const UNSUPPORTED_NOTE_REASON = "No supporting sentence found in the scene; review before saving.";

export function toSinglePassProposal(a: Adventure, sourceId: string, checkpoint: SinglePassMemoryCheckpoint, f: SinglePassMemoryFinding): MemoryProposal {
  const ids = f.evidenceQuotes.map(q => q.messageId);
  const targetKind = f.kind === "brain" ? "brain" : f.kind === "storyCard" ? "storyCard" : "component";
  const target = f.targetId ? memoryTargetSnapshot(a, targetKind, f.targetId) : undefined;
  const protectedTarget = f.kind === "storyCard" ? a.storyCards.find(c => c.id === f.targetId)?.protected
    : f.kind === "brain" ? a.brains.find(b => b.id === f.targetId)?.protected : a.components.find(c => c.id === f.targetId)?.protected;
  const meaningReason = f.kind === "storyCard" && !f.autonomous ? storyCardMeaningReviewReason(f, checkpoint.evidence
    .filter(e => ids.includes(e.id) && a.messages.some(m => m.id === e.id && m.role === "assistant"))) : undefined;
  const reviewReasons = [
    f.kind !== "storyCard" && f.candidateOnly ? "Uncertain finding or recovered metadata: " + f.reason : undefined,
    f.kind === "storyCard" && f.candidateOnly && f.reason === UNSUPPORTED_NOTE_REASON ? UNSUPPORTED_NOTE_REASON : undefined,
    protectedTarget && f.kind !== "storyCard" ? "Protected memory destination." : undefined,
    meaningReason,
  ].filter((reason): reason is string => Boolean(reason));
  // Preserve the existing conservative component policy; Brain approval is independent.
  const componentInterpretive = !["brain", "storyCard", "currentArcState"].includes(f.kind) && /\b(attempt(?:s|ed|ing)?|kiss(?:es|ed|ing)?|romantic|romance|date|yesterday|last week|previously|completed event|invitation|invited|withdrawn|withdrew|unconfirmed|relationship|privately|secretly|felt|feels?|thought|knew|learned|realized|understood|interprets?|believes?|assumes?|might|perhaps|uncertain|unconfirmed)\b/i.test(`${f.content ?? ""} ${f.reason} ${f.evidenceQuotes.map(q => q.quote).join(" ")}`);
  const review = reviewReasons.length > 0 || f.kind === "immediateMomentum" || componentInterpretive;
  let p: MemoryProposal;
  if (f.kind === "storyCard") {
    p = makeStoryCardSuggestion(a, sourceId, checkpoint.sourceContent, { title: f.title, content: f.content!, evidence: f.evidenceQuotes.map(q => q.quote).join("\n"),
      reason: f.reason, type: f.storyCardType, relationship: f.relationship, targetId: f.targetId ?? undefined, triggers: f.suggestedTriggers, participants: f.participants,
      candidateOnly: f.candidateOnly, evidenceReviewed: true, origin: "model" });
    // Routing chooses placement. The helper supplies chronology and established trigger generation.
    const choices = f.autonomous ? [] : f.destinationCandidates ?? storyCardTargets(a, { title: f.title, content: f.content!, participants: f.participants, relationship: f.relationship, targetId: f.targetId ?? undefined, type: f.storyCardType }).filter(id => a.storyCards.some(c => c.id === id && c.type === f.storyCardType));
    p = { ...p, content: f.content!, title: f.title, relationship: f.relationship, targetId: f.targetId ?? undefined, storyCardType: f.storyCardType, memoryMode: f.memoryMode,
      cardOperation: f.operation === "append" ? "append" : "create", appendContent: f.operation === "append" ? true : undefined, requiresReview: review || reviewReasons.length > 0,
      lore: f.autonomous ? { status: f.eventStatus ?? "unresolved", sourceMessageIds: [],
        knownTo: f.autonomous.knownTo, autonomous: f.autonomous.provenance }
        : f.storyCardType === "lore" ? { ...p.lore, status: f.eventStatus!, sourceMessageIds: ids } : undefined };
    if (f.autonomous) {
      const recipients = new Set(Object.values(checkpoint.autonomousCharacters ?? {}));
      const seen = new Set<string>();
      const drafts = (f.autonomous.thoughtDrafts ?? []).filter(draft => {
        if (!validAutonomousThoughtDraft(a, draft, p.content, f.autonomous!.knownTo)
          || !recipients.has(draft.characterCardId) || seen.has(draft.characterCardId)) return false;
        seen.add(draft.characterCardId);
        return true;
      });
      p = { ...p, sourceText: checkpoint.sourceContent, userInitiated: false, status: "pending",
        ...(drafts.length ? { autonomousThoughtDrafts: drafts,
          autonomousThoughtEventFingerprint: autonomousEventFingerprint(p.content, p.lore?.knownTo) } : {}) };
    }
    if (p.storyCardReview) p.storyCardReview = { ...p.storyCardReview, candidateOnly: f.candidateOnly, operation: f.operation === "append" ? "update" : "create",
      targetCandidates: choices,
      additionalSources: checkpoint.evidence.filter(m => ids.includes(m.id) && m.id !== sourceId) };
    if (f.storyCardType === "object" && f.candidateOnly) p.requiresReview = true;
    p = routeDatedLoreProposal(a, p);
    if (f.storyCardType === "lore" && f.loreContinuation === "review") p.requiresReview = true;
    const loreTarget = f.loreContinuation === "identified" && p.targetId && a.storyCards.find(card => card.id === p.targetId && card.type === "lore");
    const original = loreTarget ? originalLoreEvidence(a, loreTarget)[0] : undefined;
    p = bindPlacement(a, p, { kind: p.targetId ? "append" : "create", reason: f.reason, newFact: f.content!, identityChange: f.identityChange,
      ...(original ? { loreOriginalSourceId: original.id } : {}) }, f.autonomous ? [sourceId] : original ? [...ids, original.id] : ids);
  } else {
    const types = { currentArcState: "currentArcStateUpdate", brain: "brainUpdate", plotEssentials: "plotEssentialsUpdate", activePressure: "plotPressureUpdate", immediateMomentum: "plotMomentumUpdate" } as const;
    p = { id: createId("proposal"), sourceTurnId: sourceId, sourceText: f.evidenceQuotes.map(q => q.quote).join("\n"), proposedType: types[f.kind],
      title: f.title, content: f.kind === "brain" ? JSON.stringify(f.brainPatch) : f.content!, targetId: f.targetId!,
      suggestedTriggers: [], confidence: review ? 0.45 : 0.8, rationale: f.reason, status: "pending", requiresReview: review, createdAt: nowIso(), updatedAt: nowIso() };
  }
  if (f.kind === "currentArcState") p.arcReference = checkpoint.arcReference;
  p.evaluationSource = { messages: checkpoint.evidence, target: p.proposedType === "storyCard"
    ? p.targetId ? memoryTargetSnapshot(a, "storyCard", p.targetId) : undefined : target };
  if (f.kind === "storyCard" && reviewReasons.length) p.rationale += " Review required: " + reviewReasons.join(" ");
  return p;
}
export function validateSinglePassSource(a: Adventure, result: SinglePassMemorySourceResult, checkpoint: SinglePassMemoryCheckpoint) {
  const sourceError = singlePassSourceError(a, result.sourceId, checkpoint);
  const rejected = [...result.rejected];
  const proposals: Array<{ index: number; findingIndex: number; proposal: MemoryProposal }> = [];
  const suppressed: number[] = [...(result.suppressedIndexes ?? [])];
  const suppressionReasons: Record<number, string> = {};
  result.findings.forEach((finding, findingIndex) => {
    const index = result.findingIndexes?.[findingIndex] ?? findingIndex;
    if (!sourceError && finding.kind === "activePressure") {
      suppressed.push(index); suppressionReasons[index] = "Active Pressure is retired."; return;
    }
    if (!sourceError && finding.kind === "currentArcState" && checkpoint.arcReference
      && checkpoint.arcReference !== arcReferenceState(a)) {
      suppressed.push(index); suppressionReasons[index] = "Arc eligibility or reference changed."; return;
    }
    const error = sourceError ?? validateSinglePassFinding(a, result.sourceId, checkpoint, finding);
    if (error) { rejected.push({ index, reason: error }); return; }
    const brainTarget = finding.kind === "brain" ? a.brains.find(b => b.id === finding.targetId) : undefined;
    const qualityReason = brainTarget && privateThoughtQualityReason(finding.brainPatch!, checkpoint.evidence
      .filter(e => a.messages.some(m => m.id === e.id && m.role === "assistant")).map(e => e.content), brainTarget);
    if (qualityReason) { suppressed.push(index); suppressionReasons[index] = qualityReason; return; }
    const proposal = toSinglePassProposal(a, result.sourceId, checkpoint, finding);
    const novelty = finding.kind === "storyCard" && finding.storyCardType === "lore"
      ? loreNovelty({ ...a, activeState: { ...a.activeState, memoryProposals: [...a.activeState.memoryProposals, ...proposals.map(p => p.proposal)] } }, proposal) : undefined;
    if (novelty?.status === "covered") { suppressed.push(index); suppressionReasons[index] = novelty.reason; return; }
    if (novelty && novelty.status !== "new") { proposal.requiresReview = true; proposal.rationale += " " + novelty.reason; }
    const placementError = relationshipProposalError(a, proposal) ?? placementValidationError(a, proposal);
    if (placementError) { rejected.push({ index, reason: placementError }); return; }
    const brain = finding.kind === "brain" ? a.brains.find(b => b.id === finding.targetId) : undefined;
    const component = a.components.find(c => c.id === finding.targetId);
    const brainValues = finding.kind === "brain" ? Object.values(finding.brainPatch ?? {}).flatMap(v => typeof v === "string" ? [v] : Object.values(v).filter((t): t is string => typeof t === "string")) : [];
    const priorBrain = brain ? [brain.currentState, brain.relationshipPressure, brain.emotionalInterpretation, brain.recentDevelopments, brain.notes, ...Object.values(brain.thoughts), ...Object.values(brain.archivedThoughts)] : [];
    const thoughtText = (value: string = "") => value.replace(/^\s*\d+\s*(?:\u2192|:)\s*/, "");
    const card = finding.kind === "storyCard" ? a.storyCards.find(c => c.id === finding.targetId) : undefined;
    const covered = proposalCoverage(finding.storyCardType === "relationship" ? { ...a, activeState: { ...a.activeState, memoryProposals: [...a.activeState.memoryProposals, ...proposals.map(entry => entry.proposal)] } } : a, proposal) || (finding.storyCardType !== "lore" && Boolean(card) && facts(finding.content!).every(fact => (" " + factKey(card!.content) + " ").includes(" " + fact + " "))) || (finding.kind === "brain" && brainValues.length > 0
      && brainValues.every(value => factsCovered(thoughtText(value), priorBrain.map(thoughtText))))
      || (finding.kind === "currentArcState" && component?.content.trim() === finding.content?.trim())
      || (!["brain", "storyCard", "currentArcState"].includes(finding.kind) && Boolean(component) && factsCovered(finding.content!, [component!.content]));
    if (covered) { suppressed.push(index); suppressionReasons[index] = "Factual delta already recorded or considered."; }
    else proposals.push({ index, findingIndex, proposal });
  });
  return { proposals, rejected, suppressed, suppressionReasons, failureReason: sourceError ?? result.failureReason ?? (rejected.length && !proposals.length && !suppressed.length ? "All recognized operations rejected: " + rejected.map(r => `${r.index}: ${r.reason}`).join("; ") : undefined) };
}
