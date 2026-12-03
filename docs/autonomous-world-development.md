# Autonomous World Development

Open a Character, Location, Object, Relationship, or Custom Story Card. **Autonomous World Development** is at the top of its editor. Enable it to let the memory model propose off-screen events involving that card. Active enabled subjects are considered even when their triggers do not match the scene. Lore stores the resulting events.

The existing single-pass memory request handles both ordinary extraction and autonomous generation. Only the newest selected narrator entry can authorize autonomous generation, and only when it is the latest finalized in-story narrator entry in the Chronicle. The normal idle flush follows the same rule. A historical catch-up batch or explicit retry extracts ordinary memory only. Loading or importing an adventure does not initiate generation. Communications and the manual Memory Suggestion Builder do not authorize it.

The memory evaluator gets complete authored subject content, up to five approved developments per subject, and up to five pending, rejected, or ignored developments as noncanonical references. It can return no event. A subject can appear in at most one autonomous operation in an evaluation. Play's inline request sends the full subject card plus its two most recent approved developments and two considered suggestions, 240 characters each.

## Frequency

Each enabled card has **Consider every X to Y story turns**. The default is 1 to 1, every story turn. After a subject is considered, the app rolls its next due story turn at random in that range. Communications and regenerations do not advance story turns. The schedule lives in `activeState.autonomousNextDueTurn`, not on the card, so a frequency edit never makes an in-flight result stale.

On a turn that carries memory notes:

- A subject that is not due sends nothing. When no subject is due, the autonomous rules are left out too.
- A due subject already in the narration context is skipped but counted: nothing is sent, and its next due turn is rolled. A pinned subject never counts as in the scene.
- **Autonomous Subjects Per Request** (Settings → Context Budget, default 1) caps how many due subjects one request carries. The longest-waiting subject goes first, then higher card priority, then card order. The rest stay due for the next turn. Because the app rejects a second event for the same subject, one subject per request also means at most one autonomous event per request.
- A due subject cut for budget leaves the subject list in the same prompt and stays due.
- Schedule rolls apply only after the turn succeeds. A failed request leaves subjects due.

The quiet-streak catch-up follows the same schedule and in-scene rules for its newest scene.

## One-layer story cards

Story cards whose triggers match the subject card are sent with it, in full, as background only. The app uses the same one-hop rule as narration, including its limit of six cards. Events still belong to the subject. A one-layer story card already in the narration context is left out, unless pinned, and named unavailable: it is in the scene with the player and cannot take part in an off-screen event.

## Budget and call count

Autonomous material yields right after older unprotected history: one-layer story cards first, then subjects. This feature adds no provider request. Play remains one request; the catch-up after three quiet scenes is unchanged.

## Operation grammar

```text
S3
(storyCard.lore.autonomous: Annex shutter repairs = Wardens repaired the eastern shutters. || A1 + A2 || Annex wardens; Gate guards)
```

`A1` and `A2` refer to the authorized source manifest. The last field is a semicolon-separated list of knowledge holders. Use `NONE` when no knowledge holder has been established. Record reports, beliefs, and suspicions as such. The application saves the list in Lore's existing Known to field.

Autonomous operations create standalone Lore cards. They cannot append to or replace existing cards, and automatic Lore routing cannot append to an autonomous event. The author can edit the event body, approve it, reject it, or ignore it.

## Approval and provenance

**Story Cards — Autonomous Lore** in Memory Suggestions controls automatic approval independently of **Story Cards — Lore**. Both settings default off in new adventures. Missing autonomous settings in older adventures default off. Pending, rejected, and ignored suggestions do not establish world events. Once approved, a development is saved as Lore and can inform later autonomous generation.

The application saves the originating card IDs, narrator source ID and revision, and memory batch ID. The narrator entry supplies generation context and, when known, the story time. It supplies no direct evidence of the generated event. The Story Card and Memory Suggestions display the origin, including saved IDs for deleted subjects.

The subject switch affects memory generation only. Narration uses the existing Story Card selection, triggers, and recall rules for approved Lore.
