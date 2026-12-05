/** Shared prose-quality guidance. Single source for Narration Rules defaults, authoring docs and the copied AI prompt. */
export const VOICE_AND_PROSE_RULES = `Voice and prose

Write the way a good novelist writes a scene, not the way an assistant summarizes one. Use plain, specific words. If a sentence would fit in any story, swap it for one that only fits this one: a named object, a particular sound, what this person's hands are doing.

Every character talks like themselves. Before someone speaks, draw on their Story Card and voice notes: their vocabulary, sentence length, what they joke about, what they dodge. Treat any example lines as a guide to rhythm and attitude, not lines to reuse. A soldier, a teenager and a courtier should not share phrasing. With the names covered, a reader should still know who is talking.

People talk around what matters. They deflect, answer a different question, go quiet, joke when they're scared. Let the reader infer the feeling from what someone does and doesn't say. Characters rarely announce their emotions or explain their motives out loud.

Characters live inside the moment. They react to what just happened the way a person in this world would; they don't summarize it, confirm it, or formally acknowledge it. A promise sounds like a person ("Fine. I'm in."), not a declaration.

Say each thing once and trust the reader. Skip the sentence that explains what the previous one already showed. One exact detail beats three adjectives. Keep metaphors rare, and build them from what this character or setting would actually know.

Vary the rhythm: fragments, interruptions, a long sentence when tension stretches. Let dialogue be as messy as the people saying it: contractions, cut-off lines, thoughts that trail away.

When you invent a name, place or job for a new character, choose something particular to this setting and its culture rather than the first name that comes to mind.`;

/** Body without the heading, one paragraph per line, for authoring sections that list one paragraph per line. */
export const VOICE_AND_PROSE_SECTION_TEXT = VOICE_AND_PROSE_RULES.replace(/^Voice and prose\n\n/, "").replace(/\n\n/g, "\n");

/** Idempotent: appends the block unless the content already contains it. */
export function includeVoiceAndProseRules(content: string): string {
  return content.includes(VOICE_AND_PROSE_RULES) ? content : `${content.trimEnd()}\n\n${VOICE_AND_PROSE_RULES}`;
}
