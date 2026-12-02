import { NPC_CHARACTER_AMBITION_RULE, PLOT_ESSENTIALS_FOUNDATIONS_RULE, AUTHORING_SECTIONS, AUTHORING_WORKFLOW_SECTIONS, AUTHORING_STANDARDS, CHATGPT_AUTHORING_INSTRUCTIONS } from "./authoringPolicy";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sendOpenAICompatibleChatCompletion } from "../providers/openAICompatible";
import { matchPatterns } from "../triggers/matching";
import type { ProviderConfig } from "../types/adventure";
import { runAdventureGen } from "./adventureGen";

vi.mock("../providers/openAICompatible", () => ({
  isNativeDeepSeekProvider: vi.fn((config: ProviderConfig) => config.baseUrl.includes("deepseek.com")),
  sendOpenAICompatibleChatCompletion: vi.fn(),
}));

const config: ProviderConfig = {
  name: "test",
  baseUrl: "https://example.test",
  model: "test-model",
  temperature: 1,
  maxOutputTokens: 1000,
};

describe("runAdventureGen", () => {
  beforeEach(() => {
    vi.mocked(sendOpenAICompatibleChatCompletion).mockReset();
  });
  it("fills missing and blank generated card keys with reusable content phrases", async () => {
    vi.mocked(sendOpenAICompatibleChatCompletion).mockResolvedValue({ raw: {}, content: JSON.stringify({ storyCards: [
      { title: "Mira Vale", type: "character", content: "A scout." },
      { title: "Ward research", type: "lore", keys: [], content: "Aperture gating supports ward design and runic arrays." },
    ] }) });
    const result = await runAdventureGen("Research", config);
    expect(result.storyCards[0].keys).toContain("Mira Vale");
    expect(result.storyCards[1].keys.map(key => key.toLowerCase())).toEqual(expect.arrayContaining(["ward research", "aperture gating", "ward design", "runic arrays"]));
  });

  it("preserves natural occasion and event recall in one generated keys array", async () => {
    const card = {
      title: "Thanksgiving 2018",
      type: "lore",
      memoryMode: "historical",
      keys: ["Thanksgiving 2018", "our first date", "first date with Kori", "Founder's Circle date"],
      content: "During the 2018 Thanksgiving gathering, Seth and Kori had their first date at Founder's Circle.",
      pinned: false,
      priority: 0,
    };
    vi.mocked(sendOpenAICompatibleChatCompletion).mockResolvedValue({
      raw: {},
      content: JSON.stringify({ storyCards: [card] }),
    });

    const result = await runAdventureGen(card.content, config);

    expect(result.storyCards).toEqual([card]);
    const { keys } = result.storyCards[0];
    expect(matchPatterns("Remember Thanksgiving 2018?", keys, "phrase").pattern).toBe("Thanksgiving 2018");
    expect(matchPatterns("Remember our first date?", keys, "phrase").pattern).toBe("our first date");
    expect(matchPatterns("When did Kori and I first go out?", keys, "phrase").matched).toBe(false);
    const prompt = vi.mocked(sendOpenAICompatibleChatCompletion).mock.calls[0][0].messages[0].content;
    expect(prompt).toContain("Write triggers as natural ways someone might remember what happened.");
    expect(prompt).toContain('Put natural occasion and specific event phrases together in "keys"');
    expect(prompt).toContain("Create occasion Lore only when the premise establishes or authorizes relevant history");
    expect(prompt).toContain("Avoid artificial keyword permutations.");
  });

  it("drops generated records with unsupported types or malformed fields", async () => {
    vi.mocked(sendOpenAICompatibleChatCompletion).mockResolvedValue({
      content: JSON.stringify({
        title: "Validated",
        openingScene: "Begin.",
        components: [
          { title: "Premise", type: "plotEssentials", content: "A valid premise." },
          { title: "Pressure", type: "activePressure", content: "The ward is collapsing." },
          { title: "Momentum", type: "immediateMomentum", content: "The old next beat should be ignored." },
          { title: "Rules", type: "narrationRules", content: "Not allowed from generation." },
          { title: "Bad priority", type: "custom", content: "No.", priority: "high" },
        ],
        storyCards: [
          { title: "Margo", type: "character", memoryMode: "living", content: "Valid.", keys: ["Margo"] },
          { title: "Treaty", type: "lore", memoryMode: "historical", content: "The treaty was signed.", keys: ["treaty"] },
          { title: "Unknown", type: "spaceship", content: "Invalid type." },
          { title: "Bad keys", type: "lore", content: "Invalid keys.", keys: "ward" },
        ],
      }),
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      raw: {},
    });

    const result = await runAdventureGen("A premise", config);

    expect(result.components.map((component) => component.title)).toEqual(["Premise", "AI Instructions"]);
    expect(result.components[1].content).toContain("CHARACTER KNOWLEDGE AND INFORMATION BOUNDARIES");
    expect(result.components[1].content).toContain("NPC AUTONOMY AND CHARACTER FIDELITY");
    expect(result.storyCards.map((card) => card.title)).toEqual(["Margo", "Treaty"]);
    expect(result.storyCards.map(card => card.memoryMode)).toEqual(["living", "historical"]);
  });

  it("includes both standard NPC sections alongside generated AI Instructions", async () => {
    vi.mocked(sendOpenAICompatibleChatCompletion).mockResolvedValue({
      raw: {},
      content: JSON.stringify({
        components: [{ title: "AI Instructions", type: "aiInstructions", content: "Write in present tense." }],
      }),
    });

    const result = await runAdventureGen("A coastal mystery", config);

    expect(result.components).toHaveLength(1);
    expect(result.components[0].content).toContain("Write in present tense.");
    const prompt = vi.mocked(sendOpenAICompatibleChatCompletion).mock.calls[0][0].messages[0].content;
    expect(prompt).toContain(NPC_CHARACTER_AMBITION_RULE);
    for (const section of AUTHORING_SECTIONS.filter(({ id }) => id === "character-knowledge" || id === "npc-autonomy")) {
      expect(result.components[0].content).toContain(section.text);
      expect(prompt).toContain(section.text);
    }
  });

  it("parses generated setup JSON wrapped in a markdown code fence", async () => {
    vi.mocked(sendOpenAICompatibleChatCompletion).mockResolvedValue({
      content: [
        "```json {",
        '  "title": "The Unfettered Isle",',
        '  "openingScene": "The white sand is still warm.",',
        '  "components": [],',
        '  "storyCards": []',
        "}",
        "",
        "Trailing note: this setup includes {one private cove}.",
      ].join("\n"),
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      raw: {},
    });

    const result = await runAdventureGen("private island premise", config);

    expect(result.title).toBe("The Unfettered Isle");
    expect(result.openingScene).toBe("The white sand is still warm.");
  });

  it("repairs unescaped quotes inside generated prose", async () => {
    vi.mocked(sendOpenAICompatibleChatCompletion).mockResolvedValue({
      content: [
        "```json",
        "{",
        '  "title": "The Enchanted Getaway",',
        '  "openingScene": "Riley calls the view "exquisite" and leans against the balcony.",',
        '  "components": [],',
        '  "storyCards": []',
        "}",
        "```",
      ].join("\n"),
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      raw: {},
    });

    const result = await runAdventureGen("private island premise", config);

    expect(result.title).toBe("The Enchanted Getaway");
    expect(result.openingScene).toBe('Riley calls the view "exquisite" and leans against the balcony.');
  });

  it("uses native DeepSeek structured output controls and memory-specific component guidance", async () => {
    vi.mocked(sendOpenAICompatibleChatCompletion).mockResolvedValue({
      content: JSON.stringify({ title: "Structured", openingScene: "", components: [], storyCards: [] }),
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      raw: {},
    });

    await runAdventureGen("A premise", {
      ...config,
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-v4-flash",
    });

    const request = vi.mocked(sendOpenAICompatibleChatCompletion).mock.calls[0][0];
    expect(request.responseFormat).toBe("json_object");
    expect(request.thinking).toBe("disabled");
    const prompt = request.messages[0].content;
    expect(prompt).toContain(AUTHORING_STANDARDS);
    expect(prompt).not.toMatch(/HOW THEY ENGAGE THE PLAYER|Current Arc|Active Pressure|living.*evolving/);
    expect(prompt).toContain('Use "historical" for historical Lore');
    expect(CHATGPT_AUTHORING_INSTRUCTIONS).toContain("exactly two operations: CREATE and EDIT");
    expect(CHATGPT_AUTHORING_INSTRUCTIONS).toContain("Auditing is part of EDIT");
    expect(CHATGPT_AUTHORING_INSTRUCTIONS).toContain("supporting evidence");
    for (const section of AUTHORING_WORKFLOW_SECTIONS) expect(CHATGPT_AUTHORING_INSTRUCTIONS).toContain(section.title);
    for (const section of AUTHORING_WORKFLOW_SECTIONS) expect(prompt).not.toContain(section.text);
    expect(CHATGPT_AUTHORING_INSTRUCTIONS).toContain("is an EDIT of the source followed by a CREATE");
    expect(prompt).toContain("Every newly generated Character card must include a useful, recognizable physical description");
    for (const field of ["Rhythm:", "Default move:", "Emotional defense:", "Never sounds like:", "Example lines:"]) expect(prompt).toContain(field);
    expect(prompt).toContain("Three representative lines");
    expect(prompt).toContain("Only the user may authorize a non-durable continuity anchor");
    expect(prompt).toContain("The AI must not create exceptions itself");
    expect(prompt).toContain("Not every character needs family details");
    expect(prompt).toContain("only when the user explicitly supplies or requests it");
    expect(prompt).toContain("Lore cards preserve events");
    expect(request.messages[0].content).not.toContain('"activePressure"');
    expect(request.messages[0].content).not.toContain('"immediateMomentum"');
    expect(request.messages[0].content).not.toContain("authorNote");
    expect(request.messages[0].content).toContain("Do not create cards for current scene position");
  });

  it.each(["strict", "minorActions", "cinematicFlow"] as const)("aligns authoring standards without overriding %s control", async (playerControl) => {
    vi.mocked(sendOpenAICompatibleChatCompletion).mockResolvedValue({
      raw: {}, content: JSON.stringify({ components: [], storyCards: [] }),
    });
    await runAdventureGen("A relaxed magical university sandbox", config, { playerControl, storyShape: "sandbox" });
    const request = vi.mocked(sendOpenAICompatibleChatCompletion).mock.calls[0][0];
    const prompt = request.messages[0].content;
    for (const text of [prompt, CHATGPT_AUTHORING_INSTRUCTIONS]) {
      expect(text).toContain(PLOT_ESSENTIALS_FOUNDATIONS_RULE);
      expect(text).toContain("Historical dates are valid");
      expect(text).toContain("Every newly generated adventure must establish a coherent, recognizable narrative tone");
      expect(text).toContain("HIDDEN RULE — NARRATOR ONLY");
      expect(text).toContain("Narrator knowledge does not become player-character or NPC knowledge");
      expect(text).toContain("not arbitrary turn counts");
      expect(text).toContain("not a universal prohibition against conflict");
      expect(text).toContain("Do not impose Strict on every adventure");
      expect(text).toContain("A restrictive system may instead make failure, resources, and uncertainty central");
    }
    expect(prompt).toContain("(1) explicit user direction; (2) identifiable source material");
    expect(prompt).toContain("(3) the premise's subject");
    expect(prompt).toContain("(4) a reasonable creative default");
    expect(prompt).toContain("Use this optional technique only when the premise supports");
    expect(CHATGPT_AUTHORING_INSTRUCTIONS).toContain("1. Explicit user direction.");
    expect(CHATGPT_AUTHORING_INSTRUCTIONS).toContain("Use this optional technique only when the creator chooses it");
    expect(prompt).toContain('Always include "aiInstructions" to establish the inferred narrative tone');
    expect(prompt).toContain("Always include a PROSE section");
    expect(prompt).toContain("Do NOT include narrationRules");
    expect(request.messages[1].content).toContain({
      strict: "never write the player character's dialogue",
      minorActions: "bridge tiny implied motions",
      cinematicFlow: "minor player-character beats",
    }[playerControl]);
  });

  it("passes setup preferences into the generation prompt", async () => {
    vi.mocked(sendOpenAICompatibleChatCompletion).mockResolvedValue({
      content: JSON.stringify({ title: "Preferences", openingScene: "", components: [], storyCards: [] }),
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      raw: {},
    });

    await runAdventureGen("A messy crew romance premise", config, {
      storyShape: "romanceDrama",
      proseMode: "cinematic",
      playerControl: "minorActions",
      adultContent: "explicitAdult",
      boundaries: "No fade to black.",
    });

    const request = vi.mocked(sendOpenAICompatibleChatCompletion).mock.calls[0][0];
    const userPrompt = request.messages[1].content;
    expect(userPrompt).toContain("Story shape: Romance drama");
    expect(userPrompt).toContain("Prose mode: Cinematic prose");
    expect(userPrompt).toContain("bridge tiny implied motions");
    expect(userPrompt).toContain("explicit opt-in adult layer");
    expect(userPrompt).toContain("Boundaries and limits to respect: No fade to black.");
  });
});
