/**
 * @vitest-environment jsdom
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { defaultNarrationRulesContent } from "../src/state/defaults";
import { exportAdventureJson, importAdventureJson } from "../src/utils/json";
import { makeStoryCard } from "../src/state/defaults";

const html = readFileSync(resolve(__dirname, "../tools/adventure-builder/adventure-builder.html"), "utf8");

interface BuilderCard { id: string; original: unknown; type: string; title: string; keys: string; content: string; characterIds: string[] }
interface BuilderState {
  title: string;
  openingScene: string;
  components: { id: string; original: unknown; type: string; title: string; content: string }[];
  cards: BuilderCard[];
}
interface Builder {
  state: BuilderState;
  loadAdventure(json: string): void;
  validate(): string[];
  buildAdventure(): Record<string, unknown>;
}

function openBuilder(): Builder {
  const dom = new JSDOM(html, { runScripts: "dangerously" });
  return (dom.window as unknown as { adventureBuilder: Builder }).adventureBuilder;
}

function card(id: string, type: string, title: string, extra: Partial<BuilderCard> = {}): BuilderCard {
  return { id, original: null, type, title, keys: "", content: `${title} content`, characterIds: [], ...extra };
}

describe("desktop adventure builder", () => {
  it("starts with the app's default narration rules", () => {
    const builder = openBuilder();
    expect(builder.state.components).toHaveLength(1);
    expect(builder.state.components[0]).toMatchObject({ type: "narrationRules", title: "Global Generation Rules" });
    expect(builder.state.components[0].content).toBe(defaultNarrationRulesContent);
  });

  it("produces JSON the app imports with components and cards intact", () => {
    const builder = openBuilder();
    builder.state.title = "Builder Test";
    builder.state.openingScene = "Rain on the harbor.";
    builder.state.components.push(
      { id: "", original: null, type: "aiInstructions", title: "AI Instructions", content: "Write in past tense." },
      { id: "", original: null, type: "plotEssentials", title: "Plot Essentials", content: "A smuggler owes a debt." },
      { id: "", original: null, type: "custom", title: "Tone", content: "Grim but hopeful." },
    );
    builder.state.cards.push(
      card("story_a", "character", "Mara", { keys: "Mara, the smuggler, Mara" }),
      card("story_b", "character", "Tobin", { keys: "Tobin" }),
      card("story_c", "location", "Harbor", { keys: "harbor, docks" }),
      card("story_d", "relationship", "", { characterIds: ["story_b", "story_a"] }),
    );
    expect(builder.validate()).toEqual([]);

    const adventure = importAdventureJson(JSON.stringify(builder.buildAdventure()));
    expect(adventure.title).toBe("Builder Test");
    expect(adventure.openingScene).toBe("Rain on the harbor.");
    expect(adventure.components.map(c => [c.type, c.active, c.inclusionPolicy])).toEqual([
      ["narrationRules", true, "always"], ["aiInstructions", true, "always"], ["plotEssentials", true, "always"], ["custom", true, "always"],
    ]);
    const cards = Object.fromEntries(adventure.storyCards.map(c => [c.id, c]));
    expect(cards.story_a.keys).toEqual(["Mara", "the smuggler"]);
    expect(cards.story_c).toMatchObject({ type: "location", active: true, inclusionPolicy: "triggered" });
    expect(cards.story_d).toMatchObject({
      type: "relationship", title: "Mara + Tobin", keys: [], active: true, relationship: { characterIds: ["story_a", "story_b"] },
    });
  });

  it("refuses to save incomplete forms", () => {
    const builder = openBuilder();
    builder.state.components.push({ id: "", original: null, type: "narrationRules", title: "Again", content: "" });
    builder.state.cards.push(card("story_a", "character", "Mara"), card("story_r", "relationship", "", { characterIds: ["story_a"] }), card("story_x", "lore", " "));
    const errors = builder.validate();
    expect(errors.join("\n")).toMatch(/needs a title/);
    expect(errors.join("\n")).toMatch(/only one Narration Rules/);
    expect(errors.join("\n")).toMatch(/at least two Character cards/);
    expect(errors.join("\n")).toMatch(/Story Card 3 needs a title/);
  });

  it("keeps everything else when re-saving an app export", () => {
    const exported = importAdventureJson(JSON.stringify({
      id: "adv_existing", title: "Existing", activeState: { turn: 4, memoryProposals: [], storyUndoStack: [], storyRedoStack: [] },
      messages: [{ id: "m1", role: "assistant", content: "Once upon a time.", createdAt: "2026-01-01T00:00:00.000Z" }],
      storyCards: [makeStoryCard({ id: "story_old", title: "Old", content: "Old body", type: "lore", priority: 7 })],
    }));
    const builder = openBuilder();
    builder.loadAdventure(exportAdventureJson(exported));
    builder.state.cards[0].content = "New body";
    const resaved = importAdventureJson(JSON.stringify(builder.buildAdventure()));
    expect(resaved.id).toBe("adv_existing");
    expect(resaved.messages.map(m => m.content)).toEqual(["Once upon a time."]);
    expect(resaved.storyCards[0]).toMatchObject({ id: "story_old", content: "New body", priority: 7, lore: exported.storyCards[0].lore });
  });
});
