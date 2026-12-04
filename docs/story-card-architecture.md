# Story Card architecture

[Relationship Story Cards](relationship-story-cards.md) link existing Character Cards by ID. Narration can include their shared history when all linked characters are in the final context and the full card fits.

## Structure and responsibilities

`StoryCardType` has six values: `character`, `location`, `object`, `lore`, `relationship`, `custom`.
Lore is the default for events, shared developments, agreements, research and discoveries, even when a participant has a Character card. Append to existing Lore about that topic or create focused Lore. Character updates are exceptional: a specific enduring identity, capability, role/status or correction must change the profile beyond the scene, with a reason and exact supporting source quotes. Scene participation, dialogue, offers and tests do not justify a biography append. Location, Object and Custom updates concern the enduring subject itself. Relationship updates record durable interpersonal facts for the exact linked set. All six types retain append/create support for eligible facts. Content is the single editable body. Type describes the subject, not its mutability. Plot Components and private Brain state remain separate.

Lore metadata (`StoryCard.lore`) holds `occurredAt`, `lastChangedAt`, `status`
(`completed`, `ongoing`, `unresolved`, `superseded`), Chronicle `sourceMessageIds`,
and optional `knownTo` names. StoryTime stores authored text and precision
(`unknown`, `relative`, `approximate`, `year`, `month`, `day`, `time`); an optional
Gregorian `date` is populated only from valid explicit evidence. Unknown is valid.
Source message IDs are stable references; Chronicle positions and runtime turn
numbers remain separate, not substitutes for dates.

`Adventure.storyClock` is independent of `createdAt`/`updatedAt` and computer time.
The Story Cards editor exposes it and Lore chronology. Explicit `Story date:` /
`Current story date:` headings and `It is <date>` narration can advance it.
Day/week skips advance an anchored Gregorian day; other skips remain relative.
Flashbacks can have their own dates without moving the present backward. Fantasy
calendars, uncertain dates and unknown times remain textual. A manual clock anchor
is retained so edited/undone date evidence can be replayed locally.
The narrator sees the current clock and dates of selected Lore, not all history.
No clock inference request, automatic backfill or wall-clock conversion is added.

## Writes and retrieval

All automatic card writes use the shared append/create proposal pipeline. Inactive cards, historical Lore and legacy autoUpdate=false cards can receive valid updates. Automatic Relationship updates require the single-pass loose grammar and exact-set resolution. Bounded relevance selection limits condition checks; context inclusion and per-card legacy update cooldowns do not authorize or forbid new memory. Global memory enablement/cadence and approval settings remain authoritative. Protected targets require review.

Generated updates contain only new facts. The reducer appends them, retains existing content byte-for-byte, preserves type and authored controls, merges source IDs and relevant triggers, and records revision snapshots. It never silently replaces a biography, changes the voice contract or archives facts for a context budget. Manual editing remains available. Later corrections are dated additions; historical text is not an instruction to replay an event.

Version 3 placement reviews bind the append/create operation, exact draft, source evidence and destination snapshot. Character appends also bind the explicit profile-change exception and exact quotes; missing or fabricated support fails closed. A reviewer can reroute a Character draft into Lore, which receives a separate review with the corrected type and destination. Edits invalidate automatic approval. Old pending reviews require revalidation when processed, never a provider call on load. A mixed or exaggerated draft can be corrected once and separately reviewed; final review freezes the corrected text instead of chasing stylistic rewrites. Exact evidence IDs and quotes remain mandatory, with one bounded model repair for invalid discovery evidence. The application never fabricates or silently fixes evidence.

Lore updates preserve earlier Content, earliest occurrence, source IDs and revision
snapshots. Known dates label appended developments. Recovering older evidence does
not move a known `lastChangedAt` backward. Existing ongoing status and knowledge
restrictions persist unless explicitly changed. Dates alone never mark a subject
resolved. Full Content stays in storage; long unprotected Lore uses a deterministic
relevant excerpt within its existing card token budget (default 200), with an
inspectable truncation decision. Explicitly protected cards retain full content.
Global section/context budgets and drop priorities still apply.

Historical Lore reuses Event Memory's participant/alias references, recall cues,
three-result recall limit, trigger policies and source evidence. A bare participant
name is not a historical recall cue. Broad occasion recall (such as
`Thanksgiving 2018`) and specific event recall (such as `Thanksgiving bonfire`)
are authoring strategies. Both use the same existing `keys` array. Each card is
independently retrievable. These strategies introduce no new trigger types,
schema, or retrieval mechanism. Manual/always/pinned inclusion remains under
user control. Private knowledge labels explicitly prevent automatic sharing with
other characters; the existing narration instruction also prohibits granting
absent characters unreceived knowledge. These are model-facing constraints, not a
claim that code can guarantee model compliance.

## Compatibility and Brain import

Factories, normalization, direct card import/upsert and JSON restore map legacy
`plot`/`event` to Lore and `faction` to Custom. Legacy type strings remain accepted
at input/history boundaries, not in creation choices. An Event card gains completed
historical Lore metadata unless it already has authored metadata. Content, IDs,
triggers, eventMemory participant/cue/kind/source data, revision snapshots, control
settings, aliases and timestamps remain. Source history types are not rewritten.
Normalization is idempotent and repeated import/upsert preserves card IDs.
Existing Character/Location biographies are not rewritten by this migration.

`normalizeAdventure` now preserves Brain `updateCondition` and `updatePrompt`
exactly, including empty/missing fields and the formerly recognized generic
condition. AID Brain import respects supplied instructions and otherwise leaves
them empty. New Brains keep their factory defaults. The existing runtime's fallback
condition remains nonpersistent. Brain targeting, capture, first-person checks,
append/replace, archival, deduplication, cooldowns, review and context are unchanged.
Other Brain migrations are intentionally retained.

## Compatibility and verification

The Memory Mode selector, ongoing filter and per-card auto-update opt-in have been removed. Legacy memoryMode, autoUpdate, archivedFacts and eventMemory fields remain readable and round-trip without bulk rewriting saves. Dates and completed/ongoing/unresolved status describe facts independently of update eligibility. Existing source-completion and bounded retry/quarantine rules remain; loading an adventure does not replay history or send memory requests.

`storyCardPlacement.test.ts` covers every card type across all three legacy modes, disabled opt-in, inactive/protected targets, preserved bodies and controls, stale evidence, bounded repair and import/export. `hogwartsTattooAppend.test.ts` uses original source excerpts to verify partnership creation, a described paper-transfer technique, Ron's successful test, branding and future production agreements. Provider responses are explicitly mocked; these tests establish pipeline correctness, not live-model semantic accuracy.

## Shared assessment, coverage and retry work

Automatic memory uses one source-bound assessment for Plot, existing Story Cards,
Brains and whether additional discovery is needed, preserving four independent
transaction commits. See [memory-request-orchestration.md](memory-request-orchestration.md).
Relevant Inbox coverage includes proposed factual deltas, validated newFact,
status, target, participants and source IDs, selected newest first after relevance.
It is explicitly noncanonical duplicate coverage. Existing-card results become
coverage for discovery in the same source; they never exclude an entire topic.

Shared pure fact coverage uses narrow paraphrase normalization, retaining actor,
negation and outcome. It runs before repair/review, at Inbox insertion and at
approval against the current destination. It does not use a similarity threshold.
A fully covered approval retains the approved review decision and records an
inspectable no-op without adding another card revision. Partial overlap preserves
the reviewed draft pending edit/revalidation instead of silently changing claims.
Second placement review remains mandatory for corrected content or destinations;
completed reviews are reusable only with matching evidence, content and controls.

## Story Card automatic approval

Adventure category switches govern automatic approval. Word count, protected-card status,
supported Character profile changes, tentative wording, and advisory destination candidates
do not independently require manual approval. Ambiguous topic matches create focused Lore
rather than guessing an existing destination. Dated Lore matches an existing card by normalized
identical title and original event date. The date comes from saved source chronology or the
established clock, never generated metadata or wall time. A matching occurrence receives an
APPEND; otherwise CREATE preserves the subject and uses the correct date. New Lore suggestions store the literal title as `[event date] Subject`, using the authored fantasy date text when present. Existing destination titles are preserved on APPEND; matching strips a prefix only when it agrees with the item's saved date metadata. Unknown-date
cards do not stand in for a dated occurrence. Numbered title suffixes remain only for other
creation paths. Existing cards and their authored dates remain unchanged.

Uncertain-event/private-knowledge interpretation alone no longer blocks Story Cards.
Unsupported certainty/completion, Character information in the
wrong card type, source/placement validity and factual overlap checks remain. Date conflicts are informational and do not force manual approval; date metadata is preserved.
Previously saved explicit review flags remain in force. Brain and component approval rules
are unchanged. Protected Story Cards still retain their context protection.

## AI trigger-phrase cleanup

Story Cards includes **Clean up trigger phrases with AI** near the bottom, above Story Card JSON. Choose all cards or Character, Location, Lore, or Custom (including factions). This scope includes inactive cards. The title already participates in retrieval; cleanup does not need to repeat it in keys.

Preview sends selected cards' IDs, titles, complete context content and existing keys to the configured background provider (or active provider). Requests run sequentially, with up to eight cards per batch, an estimated 12,000-input-token ceiling, and context/output limits from provider settings. Oversized cards and regex matchers are flagged for manual review; their text is not silently truncated. The displayed token estimate is approximate, not a price quote.

The model proposes natural alternate names, event references and distinctive content-grounded recall phrases. It may flag a substantially separate event for review, but cannot split, rename, delete or rewrite cards. No automatic repair or retry requests are added. Missing, malformed and duplicate results fail per card; valid siblings remain reviewable. A request failure stops subsequent batches. Stop finishes the current request and prevents the next one.

Review each card's existing/proposed keys, explanation and optional split note. Apply or reject individually. Apply changes only keys through the reducer, and refuses results if the card's title, category, matching mode, context content or existing keys have changed. Results are a temporary preview: leaving the page discards unapplied proposals and stops further batches. Existing title matching, context budgets, inclusion controls, card facts and provenance remain unchanged.

Trigger cleanup approvals support **Replace**, **Append**, or **Reject** per card, plus **Append All Pending Triggers** and **Replace All Pending Triggers**. Append preserves every existing phrase and adds proposed phrases without case-insensitive duplicates; it does not truncate existing keys to the generation limit. Bulk approvals process only pending changed results, skip failed/rejected/already approved results, and validate each destination snapshot independently. Neither action makes additional AI requests.

## Linked cards

Any Story Card can be linked to any number of other cards (`linkedCardIds`, stored on one card, read in both directions). Links are edited in **Linked cards** on each card. A Character card can be marked **This is the player** (`isPlayer`, at most one per adventure); that card is never linked automatically.

- **Autonomous lore** is linked to its subject cards when committed.
- **Other new lore** is linked to Character cards (never the player) named in both the memory note and the scene it came from, plus Location cards named in both. The check is local (`sceneLinksForLore`). Automatic links only point at non-lore cards; the user may link lore to lore by hand. Automatic memory only adds links, never removes them.
- **Recall:** links are another way a card is picked up, never a filter. Cards already included by triggers, pins or semantic retrieval are sources. Active, non-manual cards linked to a source are added after chained triggers, one hop only, newest first, at most `MAX_LINKED_CARDS_PER_BUILD` (4), and only if they fit without displacing baseline memory. The player card and pinned or always-included cards are not sources. Decisions are logged as `linked_card`; unfit cards are logged `budget_exceeded`. Cards with no links behave as before.
- **Inline One Pass is unchanged.** Links add no model field, prompt text, or provider request. They are computed locally when memory is committed and read locally during context assembly.
