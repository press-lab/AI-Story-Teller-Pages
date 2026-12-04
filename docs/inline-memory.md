# Inline One Pass memory

**Architecture constraint for future AI agents.** The owner approved one normal Play request for narration and automatic memory. Preserve it. An architecture change requires the owner's explicit request and a separate confirmation of the exact change and its call-count impact, unless the owner explicitly waives confirmation. Ask when intent is unclear. Routine implementation requests do not authorize a split.

## Play contract

- Send and Continue build one prompt to write scene N and evaluate saved scene N−1. Only in-story narrator responses count. The first scene has no memory source.
- The context builder budgets shared story text, Story Cards, and memory instructions together. Put changing memory instructions after the cacheable prompt prefix. Reserve room in the completion for story and memory.
- Reuse the active memory policy, references, destination routing, evidence checks, and reducer. The source ID and the evidence belong to the previous scene. Treat the new scene as narration only.
- Preserve Character, Location, Object, Lore, Relationship and Custom Card placement, Character Brains, eligible Components, Current Arc, and authorized autonomous Lore. Keep approval and evidence checks in the app.
- Notes first: the reply starts with zero or more `(label: Subject = New information)` lines, then the story. No tags, `S1`, `NONE` or Evidence lines are required. At most 4 notes per turn; extras are recorded as rejected. A non-relationship Story Card note may end with an optional `[keys: phrase; phrase]` tag (at most 5). The app strips it from the fact and filters it like any trigger; these model keys are always added to the card. When the tag is missing or unusable, local phrase generation runs, and on an append it only fills the card's spare keyword allowance (1.5 per statement, minimum 3). It adds no request.
- Placement: the memory rules are one user message just before the newest transcript message. A reminder under 60 words is appended to the player's action in the request only (Continue: to the cue, otherwise a final user message).
- Forgiving reader (`splitLeadingMemoryNotes`): repairs small slips, keeps good notes beside bad ones, strips old envelopes and stray tags, and never shows a note as story. The app looks for a supporting sentence; with none, the whole scene is the evidence. Missing support and Lore continuation guesses never force review; the normal approval switches decide.
- A reply with no readable notes marks the source *quiet* — no extra request. When a later turn returns notes, older isolated quiet sources close as nothing to save. After 3 quiet scenes in a row, one catch-up request (stage `fallback`, purpose `memoryRecovery`) covers those 3 scenes with at most 9 changes; extra operations are recorded as rejected. A failed catch-up requires explicit Retry.
- A reply with notes but no story keeps its notes and re-asks the scene once without memory instructions.
- The owner approved this call-count change (no per-turn recovery; quiet-streak catch-up) on 2026-11-30.
- If protected context and the memory instructions cannot fit the input budget, narration proceeds and the old source remains available for explicit evaluation.
- Idle time and reload do not send extraction requests. Explicit memory actions remain available. Separate narration safeguards and custom semantic rules are outside this memory contract.

## Verification

Use the HTTP accounting tests. Check the outgoing source, shared context, saved prose, provenance, destination handling, and actual attempt count. Compare provider-reported input, cached input, output, and recovery on equivalent turns before claiming cost savings. Mocked tests establish app behavior. Live omission rates and savings require provider measurements.

The September inline design is in `01780e7`. `139f733` restored the independent evaluator, and `5b3c34a` reduced that evaluator to one extraction request per batch. Those historical workflows explain prior saves and decisions.
