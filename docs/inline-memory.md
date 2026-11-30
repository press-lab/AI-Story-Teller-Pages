# Inline One Pass memory

**Architecture constraint for future AI agents.** The owner approved one normal Play request for narration and automatic memory. Preserve it. An architecture change requires the owner's explicit request and a separate confirmation of the exact change and its call-count impact, unless the owner explicitly waives confirmation. Ask when intent is unclear. Routine implementation requests do not authorize a split.

## Play contract

- Send and Continue build one prompt to write scene N and evaluate saved scene N−1. Only in-story narrator responses count. The first scene has no memory source.
- The context builder budgets shared story text, Story Cards, and memory instructions together. Put changing memory instructions after the cacheable prompt prefix. Reserve room in the completion for story and memory.
- Reuse the active memory policy, references, destination routing, evidence checks, and reducer. The source ID and the evidence belong to the previous scene. Treat the new scene as narration only.
- Preserve Character, Location, Object, Lore, Relationship and Custom Card placement, Character Brains, eligible Components, Current Arc, and authorized autonomous Lore. Keep approval and evidence checks in the app.
- A valid `NONE` completes memory evaluation locally. An individual invalid operation is rejected locally. Keep valid siblings. A missing or unreadable inline block can start one bounded recovery request after the new scene is saved. A failed recovery requires explicit Retry.
- If protected context and the memory instructions cannot fit the input budget, narration proceeds and the old source remains available for explicit evaluation.
- Idle time and reload do not send extraction requests. Explicit memory actions remain available. Separate narration safeguards and custom semantic rules are outside this memory contract.

## Verification

Use the HTTP accounting tests. Check the outgoing source, shared context, saved prose, provenance, destination handling, and actual attempt count. Compare provider-reported input, cached input, output, and recovery on equivalent turns before claiming cost savings. Mocked tests establish app behavior. Live omission rates and savings require provider measurements.

The September inline design is in `01780e7`. `139f733` restored the independent evaluator, and `5b3c34a` reduced that evaluator to one extraction request per batch. Those historical workflows explain prior saves and decisions.
