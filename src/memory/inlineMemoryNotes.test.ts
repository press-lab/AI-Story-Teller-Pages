import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hasVisibleStory, splitLeadingMemoryNotes } from "./onePassMemory";
import { parseLooseMemoryOperations } from "./looseMemoryParser";
import { findSupportingSentence } from "./supportingSentence";
import { applyOperationLimit, buildSinglePassMemoryMessages, FALLBACK_LIMIT_REASON } from "./singlePassMemory";
import { adventureReducer } from "../state/adventureReducer";
import { createDefaultAdventure } from "../state/defaults";
import { quietStreakSources } from "../state/turnPipeline";
import type { Adventure, SinglePassMemoryBatchResult } from "../types/adventure";

const dara = "(brain.thoughts: Dara = He's good at showing up with the right thing. I'll ask about the crowd shot kindly, after the food.)";

describe("splitLeadingMemoryNotes", () => {
  it("separates notes from the story", () => {
    const split = splitLeadingMemoryNotes(dara + "\n(lore: Sake with dinner = Seth brought sake.)\nDara takes the bottle and turns it in the light.");
    expect(split.story).toBe("Dara takes the bottle and turns it in the light.");
    expect(split.notesText.split("\n")).toHaveLength(2);
    expect(split.noteCount).toBe(2);
  });
  it("keeps a story-only reply", () => {
    expect(splitLeadingMemoryNotes("Dara laughs at the joke.")).toMatchObject({ story: "Dara laughs at the joke.", notesText: "", noteCount: 0 });
  });
  it("repairs a missing ) and a note split over two lines", () => {
    expect(splitLeadingMemoryNotes("(lore: Sake = Seth brought sake\nDara smiles at him warmly.").story).toBe("Dara smiles at him warmly.");
    const wrapped = splitLeadingMemoryNotes("(lore: Sake = Seth brought sake\nto dinner.)\nDara smiles at him warmly.");
    expect(wrapped.story).toBe("Dara smiles at him warmly.");
    expect(wrapped.notesText).toContain("to dinner.");
  });
  it("gives an empty story for a notes-only reply (21:20 shape)", () => {
    const split = splitLeadingMemoryNotes("S1\n" + dara + "\n</memory_updates>");
    expect(split.story).toBe("");
    expect(hasVisibleStory(split.story)).toBe(false);
    expect(split.noteCount).toBe(1);
  });
  it("strips a leading S1 line (18:20 shape) and old trailing envelopes", () => {
    expect(splitLeadingMemoryNotes("S1\nDara pours the tea slowly.").story).toBe("Dara pours the tea slowly.");
    expect(splitLeadingMemoryNotes("Dara pours the tea slowly.\n<memory_updates>\nS1\nNONE\n</memory_updates>").story).toBe("Dara pours the tea slowly.");
  });
  it("keeps real parenthetical prose and strips unreadable note-like lines", () => {
    expect(splitLeadingMemoryNotes("(She hesitates.) Dara opens the door.").story).toBe("(She hesitates.) Dara opens the door.");
    const bad = splitLeadingMemoryNotes("(brain: Dara: nothing usable)\nDara opens the door.");
    expect(bad.story).toBe("Dara opens the door.");
    expect(bad.noteCount).toBe(1);
  });
});

describe("tolerant loose parsing", () => {
  it("keeps a good note beside a bad one and needs no S1 header", () => {
    const parsed = parseLooseMemoryOperations("(lore: Sake = Seth brought sake.)\n(brain Dara nothing)", ["S1"], { tolerant: true });
    expect(parsed.operations).toHaveLength(1);
    expect(parsed.evaluatedSources).toEqual(["S1"]);
    expect(parsed.incompleteSources).toEqual([]);
  });
  it("is unchanged without tolerant", () => {
    expect(parseLooseMemoryOperations("(lore: Sake = Seth brought sake.)\nstray text", ["S1"]).incompleteSources).toEqual([]);
    expect(parseLooseMemoryOperations("stray text", ["S1"]).incompleteSources).toEqual(["S1"]);
  });
});

describe("findSupportingSentence", () => {
  const source = "Seth knocks twice. Seth brought sake to Dara's apartment for dinner! The rain keeps falling.";
  it("returns an exact supporting sentence", () => {
    const quote = findSupportingSentence(source, "Seth brought sake to go with the dinner.");
    expect(quote).toBe("Seth brought sake to Dara's apartment for dinner!");
    expect(source.includes(quote!)).toBe(true);
  });
  it("rejects unrelated content and a lone shared name", () => {
    expect(findSupportingSentence(source, "A dragon attacked the harbor.")).toBeUndefined();
    expect(findSupportingSentence(source, "Dara acquires a horse.")).toBeUndefined();
  });
  it("prefers the earliest sentence on ties", () => {
    expect(findSupportingSentence("Mira lit the lantern. Mira lit the lantern again.", "Mira lit the lantern")).toBe("Mira lit the lantern.");
  });
});

describe("batch prompt and fallback limit", () => {
  it("keeps the batch policy byte-identical", () => {
    const [system] = buildSinglePassMemoryMessages({ outputAliases: {}, payload: { references: [], sources: [] } } as never);
    expect(createHash("sha256").update(system.content).digest("hex")).toBe("08910324394fa3facadc8a64654d53364ffa33806e7262a17b96ab479c859760");
  });
  it("rejects operations past the limit in reply order", () => {
    const finding = { kind: "storyCard" } as never;
    const result: SinglePassMemoryBatchResult = { sources: [0, 1, 2].map(s => ({ sourceId: "s" + s, rejected: [],
      findings: Array(4).fill(finding), findingIndexes: [0, 1, 2, 3].map(i => s * 4 + i) })) };
    const limited = applyOperationLimit(result, 9);
    expect(limited.sources.flatMap(s => s.findings)).toHaveLength(9);
    expect(limited.sources.flatMap(s => s.rejected).map(r => [r.index, r.reason])).toEqual([9, 10, 11].map(i => [i, FALLBACK_LIMIT_REASON]));
  });
});

function quietAdventure(flags: Array<"quiet" | "pending" | "complete">): Adventure {
  const a = createDefaultAdventure();
  a.messages = flags.map((flag, i) => ({ id: "m" + i, role: "assistant" as const, content: "Scene " + i + " happens here.", createdAt: "",
    memoryEvaluation: { pipeline: "singlePass" as const, turn: i, attempts: 0, completedGroups: [],
      status: flag === "complete" ? "complete" as const : "pending" as const, ...(flag === "quiet" ? { inlineQuiet: true } : {}) } }));
  return a;
}

describe("quiet streak", () => {
  it("needs three quiet scenes before the newest", () => {
    expect(quietStreakSources(quietAdventure(["quiet", "quiet", "pending"]))).toEqual([]);
    expect(quietStreakSources(quietAdventure(["quiet", "quiet", "quiet", "pending"]))).toEqual(["m0", "m1", "m2"]);
    expect(quietStreakSources(quietAdventure(["quiet", "complete", "quiet", "quiet", "pending"]))).toEqual([]);
  });
  it("marks, resolves and counts through the reducer", () => {
    let a = quietAdventure(["pending", "pending", "complete", "pending"]);
    a = adventureReducer(a, { type: "MARK_MEMORY_SOURCE_QUIET", sourceId: "m0", reason: "no_notes" });
    a = adventureReducer(a, { type: "MARK_MEMORY_SOURCE_QUIET", sourceId: "m2", reason: "no_notes" });
    expect(a.messages.map(m => Boolean(m.memoryEvaluation?.inlineQuiet))).toEqual([true, false, false, false]);
    a = adventureReducer(a, { type: "MARK_MEMORY_SOURCE_QUIET", sourceId: "m3", reason: "unreadable_notes" });
    a = adventureReducer(a, { type: "RESOLVE_QUIET_MEMORY_SOURCES", beforeSourceId: "m1" });
    expect(a.messages.map(m => m.memoryEvaluation?.status)).toEqual(["complete", "pending", "complete", "pending"]);
    expect(a.messages[3].memoryEvaluation?.inlineQuiet).toBe(true);
    a = adventureReducer(a, { type: "COUNT_INLINE_MEMORY_OUTCOME", outcome: "quiet" });
    a = adventureReducer(a, { type: "COUNT_INLINE_MEMORY_OUTCOME", outcome: "quiet" });
    expect(a.activeState.inlineMemoryStats).toEqual({ notes: 0, quiet: 2, unreadable: 0, fallbacks: 0, noStoryReasks: 0 });
  });
});
