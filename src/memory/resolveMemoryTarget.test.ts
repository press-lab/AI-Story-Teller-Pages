import { describe, expect, it } from "vitest";
import { createDefaultAdventure, makeStoryCard } from "../state/defaults";
import { appendKeys, generatedStoryCardTriggers, resolveMemoryTarget, sanitizeStoryCardTriggers } from "./resolveMemoryTarget";

describe("resolveMemoryTarget", () => {
  it("appends current state to a legacy static profile", () => {
    const adventure = {
      ...createDefaultAdventure("Routing"),
      storyCards: [
        makeStoryCard({
          id: "card-seth",
          title: "Seth Valis",
          type: "character",
          memoryMode: "static",
          content: "- Player character and Council mage.",
          keys: ["Seth"],
        }),
      ],
    };

    const routed = resolveMemoryTarget(adventure, {
      proposedType: "storyCard",
      targetId: "card-seth",
      title: "Seth Valis",
      content: "• Seth is currently responsible for managing Viktor's notification protocol.",
      suggestedTriggers: ["Seth", "The", "Viktor protocol", "current status"],
      appendContent: true,
      memoryMode: "living",
      rationale: "Current arrangement update.",
    });

    expect(routed).toMatchObject({
      title: "Seth Valis",
      targetId: "card-seth",
      appendContent: true,
      memoryMode: "static",
    });
    expect(routed.suggestedTriggers).toEqual(["Seth", "Viktor protocol"]);
    expect(routed.title).toBe("Seth Valis");
  });

  it("appends completed events to a legacy static profile", () => {
    const adventure = {
      ...createDefaultAdventure("Routing"),
      storyCards: [
        makeStoryCard({
          id: "card-viktor",
          title: "Viktor",
          type: "character",
          memoryMode: "static",
          content: "- Brilliant Hextech scientist.",
          keys: ["Viktor"],
        }),
      ],
    };

    const routed = resolveMemoryTarget(adventure, {
      proposedType: "storyCard",
      targetId: "card-viktor",
      title: "Viktor",
      content: "• Viktor agreed to notify Seth before engaging points of magical distress in Zaun.",
      suggestedTriggers: ["Viktor", "notification protocol"],
      appendContent: true,
      memoryMode: "historical",
    });

    expect(routed).toMatchObject({
      title: "Viktor",
      targetId: "card-viktor",
      appendContent: true,
      memoryMode: "static",
    });
    expect(routed.suggestedTriggers).toEqual(["Viktor", "notification protocol"]);
  });

  it("keeps historical updates on matching historical cards", () => {
    const adventure = {
      ...createDefaultAdventure("Routing"),
      storyCards: [
        makeStoryCard({
          id: "card-protocol",
          title: "Viktor Protocol",
          type: "plot",
          memoryMode: "historical",
          content: "• Seth established a notification channel with Viktor.",
          keys: ["Viktor protocol"],
        }),
      ],
    };

    const routed = resolveMemoryTarget(adventure, {
      proposedType: "storyCard",
      title: "Viktor Protocol",
      content: "• Viktor later honored the protocol by signaling before acting.",
      suggestedTriggers: ["Viktor protocol", "Viktor"],
      memoryMode: "historical",
    });

    expect(routed.targetId).toBe("card-protocol");
    expect(routed.appendContent).toBe(true);
    expect(routed.memoryMode).toBe("historical");
  });

  it("routes guarded exact-title updates to the existing compact card despite memory-mode drift", () => {
    const adventure = {
      ...createDefaultAdventure("Routing"),
      storyCards: [
        makeStoryCard({
          id: "card-jinx-pact",
          title: "Seth's Pact with Jinx",
          type: "plot",
          memoryMode: "living",
          content: "- Seth and Jinx have a secret pact.",
          keys: ["Jinx pact"],
        }),
      ],
    };

    const routed = resolveMemoryTarget(adventure, {
      proposedType: "storyCard",
      title: "Seth's Pact with Jinx",
      content: "- Mel's official cover story keeps Seth on the Council as a political shield.",
      suggestedTriggers: ["official cover", "Council shield"],
      memoryMode: "historical",
    });

    expect(routed).toMatchObject({
      title: "Seth's Pact with Jinx",
      targetId: "card-jinx-pact",
      appendContent: true,
      memoryMode: "living",
    });
  });
});

describe("sanitizeStoryCardTriggers", () => {
  it("keeps useful title phrases while dropping stopwords, pronouns and unrelated character-name cues", () => {
    const adventure = {
      ...createDefaultAdventure("Triggers"),
      storyCards: [
        makeStoryCard({
          id: "card-jinx",
          title: "Jinx",
          type: "character",
          content: "- Volatile inventor.",
          keys: ["Jinx", "Powder"],
        }),
      ],
    };

    expect(
      sanitizeStoryCardTriggers(
        adventure,
        "The Council Bombing",
        ["The", "This", "She", "Any", "The Council Bombing", "Jinx", "Council bombing", "closed session"],
        undefined,
        "living",
      ),
    ).toEqual(["Council Bombing", "closed session"]);
  });
});

describe("generated Story Card topic triggers", () => {
  const adventure = { ...createDefaultAdventure(), storyCards: [makeStoryCard({ id: "draconia", title: "Draconia", type: "character", keys: ["Draconia"], content: "A researcher." })] };
  const content = "Draconia developed aperture gating and ward design for passive runic arrays.";
  it.each([undefined, [], ["Draconia", "the", "current status"]])("derives reusable subject phrases when supplied keys are unusable: %s", triggers => {
    const keys = generatedStoryCardTriggers(adventure, "Aperture research", content, triggers, undefined, "historical", "lore").map(key => key.toLowerCase());
    expect(keys).toEqual(expect.arrayContaining(["aperture research", "aperture gating", "ward design", "runic arrays"]));
    expect(keys).not.toContain("draconia");
    expect(keys.every(key => key.split(/\s+/).length <= 6)).toBe(true);
  });
  it("allows related cards to share a relevant topic and keeps a title that is itself a usable cue", () => {
    const state = { ...adventure, storyCards: [...adventure.storyCards, makeStoryCard({ title: "Runic arrays", content: "A general reference.", type: "lore", keys: ["ward design"] })] };
    expect(generatedStoryCardTriggers(state, "Runic arrays", content, ["Runic arrays", "ward design"], undefined, "historical", "lore")).toEqual(["Runic arrays", "ward design"]);
  });
  it("keeps named event phrases from new Lore alongside the existing topic phrases", () => {
    const title = "Founder's Circle dinner";
    const body = "Seth had his first date with Draconia. It was his first dinner at Founder's Circle.";
    const keys = generatedStoryCardTriggers(adventure, title, body, undefined, undefined, "historical", "lore");

    expect(keys.slice(0, 2)).toEqual(["first date with Draconia", "first dinner at Founder's Circle"]);
    expect(keys).toContain("Circle dinner");
    expect(keys).not.toContain("Draconia");
    expect(keys.length).toBeLessThanOrEqual(8);
  });

  it("preserves eight valid supplied keys and drops the ninth", () => {
    const supplied = ["our first date", "Founders Circle dinner", "Thanksgiving bonfire",
      "acceptable-plus verdict", "first date with Draconia", "obsidian exercise",
      "ward design", "runic arrays", "aperture gating"];
    expect(generatedStoryCardTriggers(adventure, "Dinner", content, supplied, undefined, "historical", "lore"))
      .toEqual(supplied.slice(0, 8));
  });

  it("preserves a named possessive only when the event phrase is present", () => {
    const keys = generatedStoryCardTriggers(adventure, "Ward design",
      "Draconia's first class covered passive runic arrays.", undefined, undefined, "historical", "lore");
    expect(keys).toContain("Draconia's first class");
    expect(keys).not.toContain("our first class");
  });

  it("retains character identity aliases and supplies the name when generation omitted keys", () => {
    expect(generatedStoryCardTriggers(adventure, "Mira Vale", "A scout.", [], undefined, "static", "character")).toEqual(["Mira Vale"]);
    expect(generatedStoryCardTriggers(adventure, "Mira Vale", "A scout.", ["Mira", "Mira"], undefined, "static", "character")).toEqual(["Mira Vale", "Mira"]);
    expect(generatedStoryCardTriggers(adventure, "Vi", "A Zaunite fighter.", [], undefined, "static", "character")).toEqual(["Vi"]);
  });
});

it.each(["character", "location"] as const)("routes same-subject facts to a %s destination while preserving its type", type => {
  const adventure = createDefaultAdventure();
  adventure.storyCards = [makeStoryCard({ id: "identity", title: "Same subject", content: "Authored identity.", type, memoryMode: "static", keys: ["subject alias"] })];
  for (const targetId of [undefined, "identity"]) {
    const routed = resolveMemoryTarget(adventure, { proposedType: "storyCard", storyCardType: "lore", title: "Same subject",
      targetId, memoryMode: "static", content: "An established magical rule concerning this subject." });
    expect(routed.targetId).toBe("identity"); expect(routed.storyCardType).toBe(type);
  }
});

describe("appendKeys", () => {
  it("adds new keys after the existing ones with no cap", () => {
    const incoming = Array.from({ length: 9 }, (_, index) => "new phrase " + String.fromCharCode(97 + index));
    const keys = appendKeys(["one", "two", "three"], incoming);
    expect(keys).toHaveLength(12);
    expect(keys.slice(0, 3)).toEqual(["one", "two", "three"]);
  });
  it("never trims a card that already has many keys", () => {
    const full = Array.from({ length: 12 }, (_, index) => "key " + String.fromCharCode(97 + index));
    expect(appendKeys(full, [])).toEqual(full);
    expect(appendKeys(full, ["fresh phrase"])).toEqual([...full, "fresh phrase"]);
  });
  it("does not add case or punctuation duplicates", () => {
    expect(appendKeys(["Night at Voltage"], ["night at voltage!", "Louie"])).toEqual(["Night at Voltage", "Louie"]);
  });
});

describe("explicit key lists for an existing card are final", () => {
  const existing = makeStoryCard({ id: "existing-id", title: "Studio night", type: "lore", content: "A night at the studio.", keys: ["studio night"] });
  const state = { ...createDefaultAdventure(), storyCards: [existing] };
  const body = "Dara shoved the door off the hinges and set up the camera.";
  it("returns no generated phrases when an empty list is supplied for an existing card", () => {
    expect(generatedStoryCardTriggers(state, "Studio night", body, [], "existing-id", "static", "lore")).toEqual([]);
  });
  it("still generates phrases for an existing card that has no keys yet", () => {
    const keyless = { ...state, storyCards: [{ ...existing, keys: [] }] };
    expect(generatedStoryCardTriggers(keyless, "Studio night", body, [], "existing-id", "static", "lore").length).toBeGreaterThan(0);
  });
  it("still generates phrases when no list is supplied", () => {
    expect(generatedStoryCardTriggers(state, "Studio night", body, undefined, "existing-id", "static", "lore").length).toBeGreaterThan(0);
  });
});

describe("fallback phrase cutter drops mechanical word pairs", () => {
  it("does not emit filler pairs and stays within six keys", () => {
    const adventure = createDefaultAdventure();
    const keys = generatedStoryCardTriggers(adventure, "Studio night", "Dara shoved the door off the hinges and set up the camera, then pulled him back.",
      undefined, undefined, "static", "lore").map(key => key.toLowerCase());
    for (const junk of ["off the", "set up", "him back", "the door", "the camera"]) expect(keys).not.toContain(junk);
    expect(keys.length).toBeLessThanOrEqual(6);
  });
});
