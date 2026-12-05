# AI Dungeon Best Practices

Updated: 2026-07-02

This is repo-local context for building AI Dungeon scenario packs, especially
when producing an AID opening prompt, token-conscious plot components, and Story
Card JSON that can be imported into AI Dungeon.

Primary references:

- Official AI Dungeon Plot Components guide:
  https://help.aidungeon.com/faq/plot-components
- Official AI Dungeon Plot Essentials guide:
  https://help.aidungeon.com/faq/plot-essentials
- Official AI Dungeon Author's Note guide:
  https://help.aidungeon.com/faq/what-is-the-authors-note
- Official AI Dungeon Story Cards guide:
  https://help.aidungeon.com/faq/story-cards
- Official AI Dungeon Character Creator guide:
  https://help.aidungeon.com/faq/whats-the-difference-between-scenarios-and-worlds
- Local BetterRepository summary:
  `docs/better-repository-context.md`

## Core Setup Shape

A reliable starter scenario pack should usually contain:

1. Opening prompt / starting prompt.
2. AI Instructions.
3. Plot Essentials.
4. Story Cards JSON.

Use Story Summary only when there is a real running plot overview to preserve.
For a fresh scenario, do not include a Story Summary by default just because it
exists as an AID surface. A lean setup with custom AI Instructions, tight Plot
Essentials, and Story Cards is usually better.

## Player Variables / Placeholders

AID placeholders are player-facing variables written in `${...}` form, such as:

```text
${What is your name?}
${What kind of outsider are you?}
${What almost happened between you and Grushka before you both lost nerve?}
```

Use placeholders wherever player customization needs to be injected into the
setup text. They are not only for the opening prompt.

Good places to use placeholders:

- Opening prompt / starting prompt.
- Plot Essentials, when the customized fact should always matter.
- Story Card entries, especially relationship cards, player-role cards, and
  premise cards that need to adapt to the player's answers.
- Character Creator scenario text and option-connected setup.

The official Story Cards guide says placeholders work in Story Cards. The
Character Creator guide also says placeholders work there, and notes that
`${character.name}` and `${character.gender}` can reference the player's chosen
name and gender in Character Creator scenarios.

Use placeholders in Story Card entries like this:

```text
Grushka Mirekiss recently spent a dangerous storm-night with ${What is your name?}, a ${What kind of outsider are you?}. Their attraction is new but already charged by ${What almost happened between you and Grushka before you both lost nerve?}.
```

Do not rely on a Story Card title to carry a personalized fact. AID says the AI
does not see the card Name; it sees the Entry when the card triggers. Put the
subject name and the personalized fact in the Entry itself.

Prefer stable triggers over placeholder triggers. For example, trigger a card
with `Grushka,Mirekiss,Gloamfen,bathhouse`, not `${What is your name?}`. The
placeholder belongs in the Entry unless there is a strong reason to make the
player's custom answer part of trigger matching.

## Opening Prompt

The opening prompt should start the story, not describe the setup from a
distance. Begin in-scene, with immediate pressure, a clear location, and at
least one active NPC.

For romance scenarios, it is valid to skip the cold meet-cute. If the scenario
needs chemistry immediately, place a small amount of shared recent history in
the opening prompt and reinforce it in Plot Essentials or a relationship Story
Card. Make the relationship new but already charged.

Good opening prompt goals:

- Establish who the player is, using placeholders where useful.
- Put the player in a live scene with a concrete problem.
- Introduce the main love interest or central NPC fast.
- Show the tone through action and dialogue rather than explaining the tone.
- End on an invitation to act, not a finished summary.

Avoid:

- A lore essay before anything happens.
- A first scene that repeats all Story Card content.
- Solving the first problem before the player can respond.
- Overdefining the player character's personality, thoughts, or choices.

## AI Instructions

AI Instructions are global behavior rules. They influence how the model writes
the adventure. They are included early in context.

Use AI Instructions for:

- Point of view and player agency rules.
- Genre behavior.
- Pacing.
- Tone.
- NPC initiative.
- Romance boundaries and consent framing.
- Comedy/drama balance.
- How to handle player actions.
- Instructions about avoiding summaries, meta-commentary, or stale loops.

Do not use AI Instructions as lore storage. Character biographies, relationship
status, location details, secrets, mission state, and backstory usually belong
in Plot Essentials or Story Cards.

Keep instructions scenario-specific and self-contained. Do not paste a generic
mega-prompt unless every line solves a real problem.

Strong instruction style:

```text
Write in second person.
Keep the player character's choices, speech, and inner reactions under player control.
Let NPCs initiate, interrupt, flirt, lie, escalate, and make mistakes.
Keep the tone mature, funny, sensual, and dangerous without turning serious threats into jokes.
```

### Character Knowledge and Information Boundaries

- Before writing any NPC’s dialogue, actions, or reactions, determine what that character actually knows at that moment.
- Track who was present for each event, what they directly witnessed, what they were told, and what they could reasonably infer.
- Characters who were absent from an event do not automatically know what happened. Information must reach them through a plausible, established means.
- Distinguish objective truth, personal knowledge, suspicion, rumor, and mistaken belief. Characters may act confidently on incomplete or incorrect information.
- Physical proximity does not guarantee knowledge. Consider distance, visibility, audibility, attention, privacy, and whether the character was conscious or distracted.
- Never transfer information between characters simply because it appears in the narrative, Story Cards, memories, or other narrator-accessible context.
- Before revealing or referencing information through an NPC, verify how that specific character acquired it. If no credible information path exists, the NPC does not know it.
- Preserve information asymmetry. Secrets, misunderstandings, and unequal knowledge should persist until events naturally change them.

### NPC Autonomy and Character Fidelity

- Portray NPCs as independent people with their own motivations, priorities, beliefs, flaws, relationships, and obligations. The player is part of their world, not its center.
- Treat established Character Story Cards as authoritative descriptions of NPC identity, personality, behavior, loyalties, boundaries, motivations, and ambitions. Preserve these characteristics across scenes.
- Base NPC decisions on their established character, current perspective, available knowledge, personal interests, and prior experiences. Do not change their behavior merely to accommodate the player’s wishes.
- Treat player requests, suggestions, arguments, and expectations as information for NPCs to evaluate, not commands they must follow. NPCs may agree, refuse, negotiate, challenge, misunderstand, deceive, or disregard the player when appropriate.
- Give NPCs independent initiative. They make plans, pursue personal goals, form opinions, initiate conversations, take risks, and make consequential decisions without waiting for the player.
- Let NPCs form and change friendships, rivalries, romantic relationships, loyalties, and disagreements independently of the player. Let these changes follow from credible interactions and events.
- Let NPCs, factions, institutions, and communities act independently off-screen. Reveal developments through plausible conversations, news, rumors, encounters, and observable consequences.
- Background developments can stay in the background. They do not need to involve the player, move the main story forward, or become objectives. Let relationships and world events develop at a pace that fits the story.
- Preserve personality under emotional pressure. Friendship, attraction, romance, intimidation, and loyalty do not automatically erase an NPC’s flaws, values, ambitions, or boundaries.
- Allow NPCs to make imperfect, selfish, impulsive, emotional, or mistaken decisions when consistent with their characterization and circumstances. They need not act in the player’s best interests.
- Make cooperation and disagreement equally authentic. Do not manufacture resistance, hostility, drama, or conflict simply to demonstrate independence.
- Let NPCs experience credible character development through events and relationships. Changes in beliefs, loyalties, and behavior require sufficient in-world cause rather than immediate accommodation.
- Express personality through decisions, behavior, dialogue, and consequences rather than exposition about what a character supposedly feels.
- Preserve player agency. NPCs may act independently and create consequences, but the narrator never determines the player’s dialogue, thoughts, feelings, consent, or meaningful choices.

## Plot Essentials

Plot Essentials are always-on key facts. They should stay dense and short
because they are part of the context every turn.

Use Plot Essentials for:

- The player's role or current status.
- The core premise.
- Current operating truth.
- Immediate companions who matter every scene.
- Central constraints.
- Active conflicts that should shape most scenes.
- Important customized player variables that must always matter.

AID notes that Plot Essentials can prime the AI to bring up what they contain,
so only include details you actually want recurring. Details that only matter
when a person, place, faction, secret, or object is mentioned usually belong in
Story Cards instead.

Write one topic per line when possible. Use direct subject names. If mentioning
past events, label them as past tense so the model does not replay them as
current action.

Bad Plot Essentials:

```text
Gloamfen is a swamp town with politics, bathhouses, frogs, a church, a fake guild, old magic, Grushka, Mayor Vellum, tax ledgers, romance, and many different conspiracies.
```

Better Plot Essentials:

```text
${What is your name?} is a ${What kind of outsider are you?} investigating Gloamfen's swamp-tax irregularities.
Grushka Mirekiss is a powerful ogre bathhouse owner and the player's new, charged romantic complication.
Someone is poisoning Gloamfen's swamp leylines and framing ogres for it.
The conspiracy uses forged permits, corrupt officials, and staged monster attacks to seize the swamp.
```

## Voice and prose

Put this in **Narration Rules**. It is general narrator behavior, not scenario tone.
AI Story Teller adds it to every new adventure automatically.

Write the way a good novelist writes a scene, not the way an assistant summarizes one. Use plain, specific words. If a sentence would fit in any story, swap it for one that only fits this one: a named object, a particular sound, what this person's hands are doing.
Every character talks like themselves. Before someone speaks, draw on their Story Card and voice notes: their vocabulary, sentence length, what they joke about, what they dodge. Treat any example lines as a guide to rhythm and attitude, not lines to reuse. A soldier, a teenager and a courtier should not share phrasing. With the names covered, a reader should still know who is talking.
People talk around what matters. They deflect, answer a different question, go quiet, joke when they're scared. Let the reader infer the feeling from what someone does and doesn't say. Characters rarely announce their emotions or explain their motives out loud.
Characters live inside the moment. They react to what just happened the way a person in this world would; they don't summarize it, confirm it, or formally acknowledge it. A promise sounds like a person ("Fine. I'm in."), not a declaration.
Say each thing once and trust the reader. Skip the sentence that explains what the previous one already showed. One exact detail beats three adjectives. Keep metaphors rare, and build them from what this character or setting would actually know.
Vary the rhythm: fragments, interruptions, a long sentence when tension stretches. Let dialogue be as messy as the people saying it: contractions, cut-off lines, thoughts that trail away.
When you invent a name, place or job for a new character, choose something particular to this setting and its culture rather than the first name that comes to mind.

## Tone and scene direction

Put enduring tone, genre, and scenario-specific prose guidance in **AI Instructions**.
Use **Next Output Bias** during play for a short instruction about the next
output. Turn off **Expires after output** when the direction should persist
for several turns, then clear it when the scene no longer needs it.

AI Dungeon supports Author's Note. In AI Story Teller, saved Author's Notes
are readable in Plot Components and disabled. Copy useful text from an old
note into the appropriate control.

## Story Cards

Story Cards are triggered dynamic lore. AID adds a card's Entry to context when
one of its Triggers appears in the player's input or AI output. The card may not
affect the same output if it is first triggered mid-response; it can affect later
outputs while active.

AID field behavior:

- Type can help organize cards and Character Creator options, but is not the
  main text the AI sees.
- Name is for creator reference. The AI does not see it.
- Entry is the important field. The AI sees this when the card triggers.
- Triggers determine when the Entry is included.
- Notes are not seen by the AI, except as player-facing option descriptions in
  Character Creator.

Entry best practices:

When creating an NPC Character Card, state a personal ambition in the card content. Describe what the NPC wants to achieve independently of the player. Ground it in the NPC’s identity, circumstances, personality, and beliefs. Keep it distinct from personality traits, temporary objectives, and relationship status. Use it to guide independent decisions, activities, and character development.

- Use plain English.
- Be concise.
- Put the most important fact near the beginning and near the end.
- Repeat the subject name in the Entry body.
- Avoid excessive physical description unless it matters.
- Use placeholders in the Entry when the card should adapt to player choices.
- Write relationship and current-status cards in present tense.
- Write completed events in past tense.

Trigger best practices:

- Use specific names, nicknames, place names, faction names, object names, case
  names, and unique phrases.
- Avoid generic triggers like `the town`, `romance`, `mission`, or `current`.
- Watch spaces around triggers. AID treats leading/trailing spaces as meaningful.
- Avoid tiny triggers that fire inside unrelated words.
- Add useful variants, but do not over-trigger.

Good Story Card JSON shape for import/export work:

```json
[
  {
    "title": "Grushka Mirekiss",
    "type": "Character",
    "keys": "Grushka,Mirekiss,ogre,bathhouse",
    "entry": "Grushka Mirekiss is a powerful ogre bathhouse owner in Gloamfen. Grushka is bold, funny, sensual, civic-minded, and dangerous when cornered. Grushka recently shared a charged storm-night with ${What is your name?}, and their attraction is new but already difficult to ignore."
  }
]
```

## Character Creator Notes

Character Creator scenarios let players choose from predefined options. AID
builds the opening around those choices. Options are connected to Story Cards,
and selected information is saved into Plot Essentials.

Use Character Creator when the scenario benefits from structured options like:

- Class / role.
- Race / species.
- Faction.
- Starting location.
- Relationship premise.
- Prior incident with a key NPC.

For looser scenarios, normal placeholders in a Story Scenario can be enough.

Character Creator references:

- The player is always asked for name and gender.
- `${character.name}` can reference the chosen name.
- `${character.gender}` can reference the chosen gender.
- Normal `${Question}` placeholders can still work.

## Token-Conscious Placement

Use each surface for one job:

- AI Instructions: how to write.
- Plot Essentials: what must always matter.
- Custom plot components: give each optional persistent context block a descriptive name.
- Next Output Bias: immediate tone and scene steering during play.
- Story Cards: facts that matter only when triggered.
- Story Summary: broad plot recap, only when genuinely useful.

Avoid duplicating the same fact across every surface. Duplication costs tokens
and over-emphasizes the fact.

Good placement pattern for romance with prior history:

- Opening Prompt: the recent shared incident and the live scene.
- Plot Essentials: one line that the attraction/history exists.
- Relationship Story Card: richer details and placeholders.
- Character Story Card: the NPC's identity, voice, and behavior.
- AI Instructions: enduring tone and guidance for chemistry.

## Scenario Quality Rules

For this user's preferred AID/AIST scenario style:

- Give the player a capable role.
- Put them under pressure immediately.
- Create multiple NPCs with competing agendas.
- Make romance a source of tension, leverage, banter, and consequence, not mush.
- Keep comedy active in the world but do not make the central emotions fake.
- Let systems be exploitable: laws, contracts, guild rules, warrants, taboos,
  debts, magical mechanics, noble protocol, or bureaucratic loopholes.
- Use absurd background events as pressure generators, not random noise.
- Seed the antagonist or conspiracy through recurring people and institutions,
  not a stranger who appears from nowhere.

## AI Story Teller Starter Pack Checklist

When asked to make an AI Story Teller starter, produce:

- Opening Prompt.
- AI Instructions.
- Plot Essentials.
- Story Cards JSON.
- Optional Story Summary only if requested or clearly needed.
- Optional Character Creator fields when structured choices are better than
  freeform placeholders.

Before finalizing, check:

- Placeholders are used anywhere personalization matters, including Story Card
  entries and relevant plot components.
- Story Card entries are self-contained and repeat the subject name.
- Story Card triggers are stable and specific.
- Plot Essentials is lean and always-on.
- AI Instructions do not store lore.
- The opening starts in-scene.
- Adult or mature content is opt-in, consensual, and framed around adult
  characters when romance or sexuality is involved.
