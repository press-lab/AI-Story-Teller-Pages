import { describe, expect, it, vi } from "vitest";
import { buildContext, recentEntriesSummary } from "../contextBuilder/contextBuilder";
import { adventureReducer } from "../state/adventureReducer";
import { createDefaultAdventure, makeStoryCard } from "../state/defaults";
import { prepareNarrationContext, runTurnPipeline } from "../state/turnPipeline";
import type { Adventure, Message } from "../types/adventure";
import { looseMemoryFixture } from "../test/looseMemory";
import { normalizeAutonomousFrequency, planAutonomousTurn, rollNextDueTurn } from "./autonomousSchedule";

/** Synthetic hero scenario. The team is autonomous; its heroes are ordinary story cards. */
const TEAM_BODY = "The Hero Team guards the city from the old pier headquarters. Nova leads field operations and Dax handles tactics. "
  + "They rotate night patrols, keep a public hotline, and track the Gravel Syndicate. ".repeat(6) + "END-OF-TEAM-CARD";

function heroFixture(): Adventure {
  const { a } = looseMemoryFixture();
  a.storyCards.push(
    makeStoryCard({ id: "team", title: "Hero Team", type: "faction", keys: ["Hero Team"], content: TEAM_BODY, autonomousDevelopment: true }),
    makeStoryCard({ id: "nova", title: "Nova", type: "character", keys: ["Nova"], content: "Nova is a flight-capable hero. NOVA-FULL-CARD" }),
    makeStoryCard({ id: "dax", title: "Dax", type: "character", keys: ["Dax"], content: "Dax is the team's tactician. DAX-FULL-CARD" }),
  );
  return a;
}

const payloadText = (context: { messages: { content: string }[] }) => context.messages.map(message => message.content).join("\n\n");

describe("autonomous frequency", () => {
  it("normalizes missing and inverted ranges and rolls inside the range", () => {
    expect(normalizeAutonomousFrequency(undefined)).toEqual({ minTurns: 1, maxTurns: 1 });
    expect(normalizeAutonomousFrequency({ minTurns: 5, maxTurns: 2 })).toEqual({ minTurns: 5, maxTurns: 5 });
    const card = makeStoryCard({ title: "Team", content: "x", autonomousFrequency: { minTurns: 3, maxTurns: 6 } });
    expect(rollNextDueTurn(card, 10, () => 0)).toBe(13);
    expect(rollNextDueTurn(card, 10, () => 0.999)).toBe(16);
  });

  it("skips not-due subjects, counts in-scene subjects, and never treats a pinned subject as in the scene", () => {
    const a = heroFixture();
    expect(planAutonomousTurn(a, 1, new Set())).toEqual({ send: ["team"], countedOnScreen: [] });
    expect(planAutonomousTurn(a, 1, new Set(["team"]))).toEqual({ send: [], countedOnScreen: ["team"] });
    a.storyCards.find(card => card.id === "team")!.pinned = true;
    expect(planAutonomousTurn(a, 1, new Set(["team"]))).toEqual({ send: ["team"], countedOnScreen: [] });
    a.activeState.autonomousNextDueTurn = { team: 5 };
    expect(planAutonomousTurn(a, 4, new Set())).toEqual({ send: [], countedOnScreen: [] });
  });
});

describe("autonomous subjects in the Play request", () => {
  it("sends the full subject card and its one-layer story cards as background", async () => {
    const { context, batch } = await prepareNarrationContext(heroFixture(), "story", { currentInput: "I read by the fireplace." }, () => 0);
    const text = payloadText(context);
    expect(text).toContain("END-OF-TEAM-CARD");
    expect(text).toContain("Background for A1 (context only, not a subject): Nova");
    expect(text).toContain("NOVA-FULL-CARD");
    expect(text).toContain("DAX-FULL-CARD");
    expect(text).toContain("AUTONOMOUS WORLD DEVELOPMENT");
    expect(batch?.autonomousSchedule).toEqual([{ storyCardId: "team", nextDueTurn: 2 }]);
  });

  it("leaves an in-scene one-layer story card out and names it unavailable", async () => {
    const { context } = await prepareNarrationContext(heroFixture(), "story", { currentInput: "Nova sits beside me watching the news." }, () => 0);
    const text = payloadText(context);
    expect(text).not.toContain("Background for A1 (context only, not a subject): Nova");
    expect(text).toContain("A1: Hero Team (unavailable, in the current scene with the player: Nova)");
    expect(text).toContain("Background for A1 (context only, not a subject): Dax");
  });

  it("skips an in-scene subject but counts its turn", async () => {
    const a = heroFixture();
    a.storyCards.find(card => card.id === "team")!.autonomousFrequency = { minTurns: 3, maxTurns: 6 };
    const { context, batch } = await prepareNarrationContext(a, "story", { currentInput: "The Hero Team bursts in." }, () => 0);
    expect(payloadText(context)).not.toContain("AUTONOMOUS WORLD DEVELOPMENT");
    expect(batch?.autonomousSchedule).toEqual([{ storyCardId: "team", nextDueTurn: 4 }]);
  });

  it("sends one due subject per request by default, longest waiting first, and leaves the rest due", async () => {
    const a = heroFixture();
    a.storyCards.push(makeStoryCard({ id: "syndicate", title: "Gravel Syndicate", type: "faction", keys: ["Gravel Syndicate"],
      content: "A smuggling ring. SYNDICATE-CARD", autonomousDevelopment: true }));
    a.activeState.autonomousNextDueTurn = { team: 1, syndicate: 0 };
    const { context, batch } = await prepareNarrationContext(a, "story", { currentInput: "I read by the fireplace." }, () => 0);
    expect(payloadText(context)).toContain("SYNDICATE-CARD");
    expect(payloadText(context)).not.toContain("END-OF-TEAM-CARD");
    expect(batch?.autonomousSchedule).toEqual([{ storyCardId: "syndicate", nextDueTurn: 2 }]);

    a.tokenBudgetSettings = { ...a.tokenBudgetSettings, autonomousSubjectsPerRequest: 2 };
    const both = await prepareNarrationContext(a, "story", { currentInput: "I read by the fireplace." }, () => 0);
    expect(payloadText(both.context)).toContain("SYNDICATE-CARD");
    expect(payloadText(both.context)).toContain("END-OF-TEAM-CARD");
  });

  it("breaks waiting-time ties by higher card priority", () => {
    const a = heroFixture();
    a.storyCards.push(makeStoryCard({ id: "syndicate", title: "Gravel Syndicate", type: "faction", content: "x",
      autonomousDevelopment: true, priority: 99 }));
    expect(planAutonomousTurn(a, 1, new Set()).send).toEqual(["syndicate"]);
  });

  it("sends nothing autonomous before the subject is due", async () => {
    const a = heroFixture();
    a.activeState.autonomousNextDueTurn = { team: 9 };
    const { context, batch } = await prepareNarrationContext(a, "story", { currentInput: "I read by the fireplace." });
    expect(payloadText(context)).not.toContain("AUTONOMOUS WORLD DEVELOPMENT");
    expect(payloadText(context)).not.toContain("END-OF-TEAM-CARD");
    expect(batch?.autonomousSchedule ?? []).toEqual([]);
  });

  it("cuts one-layer story cards before the subject, and a cut subject leaves the rules and stays due", async () => {
    const a = heroFixture();
    // Protect all history so the autonomous cut order is what is measured (older history is cut first).
    a.tokenBudgetSettings = { ...a.tokenBudgetSettings, protectedRecentMessages: 50 };
    const full = (await prepareNarrationContext(a, "story", { currentInput: "I read by the fireplace." })).context;
    const subjectTokens = full.sections.find(section => section.id === "system")!.items
      .filter(item => item.id.includes("autonomous-")).reduce((sum, item) => sum + item.tokenEstimate, 0);
    a.tokenBudgetSettings = { ...a.tokenBudgetSettings, maxContextTokens: full.totalEstimatedTokens - 20 };
    const tight = await prepareNarrationContext(a, "story", { currentInput: "I read by the fireplace." });
    const ids = tight.context.sections.find(section => section.id === "system")!.items.map(item => item.id);
    expect(ids.some(id => id.includes("autonomous-subject:team"))).toBe(true);
    expect(ids.filter(id => id.includes("autonomous-one-layer:")).length).toBeLessThan(2);

    a.tokenBudgetSettings = { ...a.tokenBudgetSettings, maxContextTokens: full.totalEstimatedTokens - subjectTokens - 10 };
    const none = await prepareNarrationContext(a, "story", { currentInput: "I read by the fireplace." });
    expect(payloadText(none.context)).not.toContain("AUTONOMOUS WORLD DEVELOPMENT");
    expect(payloadText(none.context)).not.toContain("Authorized autonomous subjects");
    expect(none.batch?.autonomousSchedule ?? []).toEqual([]);
  });

  it("makes exactly one provider request and rolls the schedule only after the turn succeeds", async () => {
    const a = heroFixture();
    const send = vi.fn(async () => ({ content: "The rain keeps falling over the city." }));
    const result = await runTurnPipeline({ adventure: a, text: "I read by the fireplace.", sendChatCompletion: send });
    expect(send).toHaveBeenCalledTimes(1);
    expect(result.adventure.activeState.autonomousNextDueTurn).toEqual({ team: 2 });

    const failing = vi.fn(async () => { throw new Error("offline"); });
    await expect(runTurnPipeline({ adventure: a, text: "I read.", sendChatCompletion: failing })).rejects.toThrow("offline");
    expect(failing).toHaveBeenCalledTimes(1);
    expect(a.activeState.autonomousNextDueTurn).toBeUndefined();
  });
});

describe("protected recent entries", () => {
  function storyAdventure(count: number) {
    const a = createDefaultAdventure("Protected entries");
    a.messages = Array.from({ length: count }, (_, index): Message => ({ id: "m" + index, role: index % 2 ? "assistant" : "user",
      content: "Entry " + index + " " + "word ".repeat(80), createdAt: "2000-01-01", inputMode: "story" }));
    return a;
  }
  const sent = (a: Adventure) => buildContext(a).messages.slice(1).map(message => message.content.split(" ").slice(0, 2).join(" "));

  it("still sends the newest action when Max Recent Messages is 0", () => {
    const a = storyAdventure(4);
    a.tokenBudgetSettings = { ...a.tokenBudgetSettings, maxRecentMessages: 0 };
    expect(sent(a)).toEqual(["Entry 3"]);
  });

  it("never cuts the protected newest entries and never sends an entry twice", () => {
    const a = storyAdventure(30);
    a.tokenBudgetSettings = { ...a.tokenBudgetSettings, maxRecentMessages: 20, protectedRecentMessages: 12, maxContextTokens: 1200 };
    const entries = sent(a);
    expect(entries.slice(-12)).toEqual(Array.from({ length: 12 }, (_, index) => "Entry " + (18 + index)));
    expect(new Set(entries).size).toBe(entries.length);
    expect(entries.length).toBeLessThanOrEqual(20);
  });

  it("explains the shared list in plain words", () => {
    expect(recentEntriesSummary({ maxRecentMessages: 50, protectedRecentMessages: 12 }))
      .toBe("Sends the newest 12 entries, never cut for budget, plus up to 38 older entries that fill leftover Max Context Tokens space (50 total). No entry is sent twice.");
  });
});

describe("autonomous schedule reducer actions", () => {
  it("stores due turns and normalizes frequency edits", () => {
    let a = heroFixture();
    a = adventureReducer(a, { type: "SCHEDULE_AUTONOMOUS_SUBJECTS", entries: [{ storyCardId: "team", nextDueTurn: 7.6 }] });
    expect(a.activeState.autonomousNextDueTurn).toEqual({ team: 7 });
    a = adventureReducer(a, { type: "UPDATE_STORY_CARD", storyCardId: "team", patch: { autonomousFrequency: { minTurns: 0, maxTurns: -2 } } });
    expect(a.storyCards.find(card => card.id === "team")?.autonomousFrequency).toEqual({ minTurns: 1, maxTurns: 1 });
  });
});
