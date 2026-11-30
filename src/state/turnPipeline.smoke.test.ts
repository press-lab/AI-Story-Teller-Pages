import { describe, expect, it, vi } from "vitest";
import { buildContext } from "../contextBuilder/contextBuilder";
import { runTurnPipeline as runProviderTurn } from "./turnPipeline";
import { adventureReducer } from "./adventureReducer";
import { createDefaultAdventure, makeBrain, makeComponent, makeStoryCard, makeTriggerRule } from "./defaults";
import type { Adventure, AdventureAction, ChatMessage, ContextBuildResult } from "../types/adventure";
import { makeMemoryProposal } from "../test/goldenAdventure";
import { runLegacyCandidateFixture as runTurnPipeline } from "../test/legacyMemory";

const timestamp = "2026-01-01T00:00:00.000Z";

it.each(["enabled", "shadow", "failure"] as const)("resolves %s retrieval after preparing the input and sends one final payload", async mode => {
  const adventure = createDefaultAdventure();
  adventure.storyCards = [makeStoryCard({ id: "vector-only", title: "Belltower", content: "An abandoned bell is buried in snow." })];
  const provider = vi.fn(async (_messages: ChatMessage[]) => ({ content: "Snow begins to fall." }));
  const baseline = await runProviderTurn({ adventure, text: "I search the hillside.", sendChatCompletion: provider });
  provider.mockClear();
  const resolveVectorCandidates = vi.fn(async (snapshot: Adventure, input?: string) => {
    expect(snapshot.messages.at(-1)?.content).toBe(input);
    if (mode === "failure") throw new Error("Mocked inference failure");
    return { mode, durationMs: 10, candidates: [{ storyCardId: "vector-only", score: 0.8 }] };
  });
  const result = await runProviderTurn({ adventure, text: "I search the hillside.", sendChatCompletion: provider, resolveVectorCandidates });
  expect(provider).toHaveBeenCalledOnce();
  expect(resolveVectorCandidates).toHaveBeenCalledOnce();
  expect(provider.mock.calls[0][0]).toEqual(result.preProviderContext.messages);
  if (mode === "enabled") expect(JSON.stringify(result.providerPayload)).toContain("An abandoned bell");
  else expect(result.providerPayload).toEqual(baseline.providerPayload);
});

function dispatch(adventure: Adventure, action: AdventureAction): Adventure {
  return adventureReducer(adventure, action);
}

function reduceAll(adventure: Adventure, actions: AdventureAction[]): Adventure {
  return actions.reduce((next, action) => adventureReducer(next, action), adventure);
}

function makeSmokeAdventure(): Adventure {
  let adventure = createDefaultAdventure("Smoke Adventure");
  adventure = dispatch(adventure, {
    type: "UPSERT_COMPONENT",
    component: makeComponent({
      id: "component-plot",
      title: "Current Premise",
      type: "plotEssentials",
      content: "The ward is fragile tonight, and Margo is trying to keep Seth alive.",
      priority: 250,
      active: true,
    }),
  });
  adventure = dispatch(adventure, {
    type: "UPSERT_STORY_CARD",
    storyCard: makeStoryCard({
      id: "card-ward-law",
      title: "Ward Law",
      keys: ["ward"],
      content: "The ward resists creatures that hunt by old promises.",
      active: true,
      priority: 80,
    }),
  });
  adventure = dispatch(adventure, {
    type: "UPSERT_BRAIN",
    brain: makeBrain({
      id: "brain-margo",
      characterName: "Margo",
      triggers: ["Margo"],
      thoughts: { turn1_protective: "1 → I keep watching the ward for cracks. If it fails, I'm the one between it and Seth." },
      active: true,
      priority: 70,
    }),
  });
  return adventure;
}

function sectionItemIds(result: ContextBuildResult, sectionId: string): string[] {
  return result.sections.find((section) => section.id === sectionId)?.items.map((item) => item.id) ?? [];
}

function expectContextPreviewMatchesProviderPayload(result: ContextBuildResult) {
  const systemPayload = result.messages[0].content;
  for (const section of result.sections.filter((entry) => entry.id !== "recentMessages" && entry.content.length > 0)) {
    for (const entry of section.items) {
      if (entry.id === "one-pass-memory" || entry.id.startsWith("one-pass-memory:")) expect(result.messages.slice(1).some(message => message.content.includes(entry.content))).toBe(true);
      else expect(systemPayload).toContain(entry.content);
    }
  }

  const recentItemsOldestFirst = [
    ...(result.sections.find((section) => section.id === "recentMessages")?.items ?? []),
  ]
    .reverse()
    .map((item) => item.content);
  // Runtime instructions are part of the system section; recent messages still follow in order.
  // Inline memory rules sit before the newest message, and its reminder rides on the newest user message.
  const inline = result.sections.flatMap(section => section.items).filter(item => item.id === "one-pass-memory" || item.id.startsWith("one-pass-memory:"));
  const transcript = result.messages.slice(1).filter(message => !message.content.startsWith("[MEMORY NOTES]"))
    .map(message => inline.reduce((content, item) => content.replace("\n\n" + item.content, ""), message.content))
    .filter(content => !inline.some(item => item.content === content));
  expect(transcript.slice(0, recentItemsOldestFirst.length)).toEqual(recentItemsOldestFirst);
}

describe("full turn smoke path", () => {
  it("mirrors AID story controls: take turn, continue, retry, erase, undo, and redo", async () => {
    let adventure = makeSmokeAdventure();

    const provider = vi
      .fn()
      .mockResolvedValueOnce({ content: "The door opens to rain." })
      .mockResolvedValueOnce({ content: "The rain grows colder." })
      .mockResolvedValueOnce({ content: "A cleaner retry response." });

    const turnOne = await runTurnPipeline({
      adventure,
      text: "I open the door.",
      mode: "story",
      userMessageId: "aid-user-1",
      assistantMessageId: "aid-assistant-1",
      createdAt: timestamp,
      sendChatCompletion: provider,
    });
    adventure = turnOne.adventure;
    expect(adventure.activeState.turn).toBe(1);
    expect(adventure.messages.map((message) => message.id)).toEqual(["aid-user-1", "aid-assistant-1"]);
    expect(adventure.messages.at(-1)?.content).toBe("The door opens to rain.");

    const continued = await runTurnPipeline({
      adventure,
      text: "Continue.",
      mode: "story",
      userMessageId: "aid-user-continue",
      assistantMessageId: "aid-assistant-continue",
      createdAt: timestamp,
      sendChatCompletion: provider,
    });
    adventure = continued.adventure;
    expect(adventure.activeState.turn).toBe(2);
    expect(adventure.messages.map((message) => message.id)).toEqual([
      "aid-user-1",
      "aid-assistant-1",
      "aid-user-continue",
      "aid-assistant-continue",
    ]);
    expect(adventure.messages.at(-1)?.content).toBe("The rain grows colder.");

    // Retry mirrors the app flow: erase last generated section, rebuild from the last user input,
    // add replacement assistant output, and do not increment the turn counter again.
    adventure = dispatch(adventure, { type: "REMOVE_LAST_ASSISTANT_MESSAGE" });
    const retryContext = buildContext(adventure, {
      currentInput: "Continue.",
      latestModelOutput: adventure.messages.find((message) => message.id === "aid-assistant-1")?.content,
    });
    const retryResponse = await provider(retryContext.messages, adventure, retryContext);
    adventure = dispatch(adventure, {
      type: "ADD_MESSAGE",
      id: "aid-assistant-retry",
      role: "assistant",
      content: retryResponse.content,
      createdAt: timestamp,
    });
    expect(adventure.activeState.turn).toBe(2);
    expect(adventure.messages.map((message) => message.id)).toEqual([
      "aid-user-1",
      "aid-assistant-1",
      "aid-user-continue",
      "aid-assistant-retry",
    ]);
    expect(adventure.messages.at(-1)?.content).toBe("A cleaner retry response.");
    expect(adventure.messages.some((message) => message.id === "aid-assistant-continue")).toBe(false);

    adventure = dispatch(adventure, { type: "DELETE_LAST_MESSAGE" });
    expect(adventure.messages.map((message) => message.id)).toEqual(["aid-user-1", "aid-assistant-1", "aid-user-continue"]);
    adventure = dispatch(adventure, { type: "UNDO_STORY_EDIT" });
    expect(adventure.messages.map((message) => message.id)).toEqual([
      "aid-user-1",
      "aid-assistant-1",
      "aid-user-continue",
      "aid-assistant-retry",
    ]);
    adventure = dispatch(adventure, { type: "REDO_STORY_EDIT" });
    expect(adventure.messages.map((message) => message.id)).toEqual(["aid-user-1", "aid-assistant-1", "aid-user-continue"]);

    adventure = dispatch(adventure, { type: "DELETE_LAST_MESSAGE" });
    expect(adventure.messages.map((message) => message.id)).toEqual(["aid-user-1", "aid-assistant-1"]);
    adventure = dispatch(adventure, { type: "UNDO_STORY_EDIT" });
    expect(adventure.messages.map((message) => message.id)).toEqual(["aid-user-1", "aid-assistant-1", "aid-user-continue"]);

    adventure = dispatch(adventure, {
      type: "UPDATE_MESSAGE",
      messageId: "aid-user-continue",
      content: "Continue, but focus on the rain.",
    });
    expect(adventure.messages.at(-1)?.content).toBe("Continue, but focus on the rain.");
    adventure = dispatch(adventure, { type: "UNDO_STORY_EDIT" });
    expect(adventure.messages.at(-1)?.content).toBe("Continue.");
    adventure = dispatch(adventure, { type: "REDO_STORY_EDIT" });
    expect(adventure.messages.at(-1)?.content).toBe("Continue, but focus on the rain.");

    expect(provider).toHaveBeenCalledTimes(3);
  });

  it("creates memory through the turn pipeline, keeps preview and provider payload matched, and gates approved memory by trigger or pin", async () => {
    const adventure = makeSmokeAdventure();
    expect(adventure.components.some((component) => component.id === "component-plot")).toBe(true);
    expect(adventure.storyCards.some((card) => card.id === "card-ward-law")).toBe(true);
    expect(adventure.brains.some((brain) => brain.id === "brain-margo")).toBe(true);

    let capturedPayload: ChatMessage[] | undefined;
    const provider = vi.fn(async (messages: ChatMessage[]) => {
      capturedPayload = messages;
      return { content: 'Margo calls Seth "hedge prince" as a private joke.' };
    });

    const result = await runTurnPipeline({
      adventure,
      text: "I ask Margo what Seth should do about the ward.",
      mode: "story",
      userMessageId: "smoke-user-1",
      assistantMessageId: "smoke-assistant-1",
      createdAt: timestamp,
      sendChatCompletion: provider,
    });

    expect(provider).toHaveBeenCalledTimes(1);
    expect(capturedPayload).toBe(result.preProviderContext.messages);
    expect(result.providerPayload).toBe(result.preProviderContext.messages);
    expectContextPreviewMatchesProviderPayload(result.preProviderContext);
    expect(sectionItemIds(result.preProviderContext, "plotEssentials")).toContain("component-plot");
    expect(sectionItemIds(result.preProviderContext, "storyCards")).toContain("card-ward-law");
    expect(sectionItemIds(result.preProviderContext, "brains")).toContain("brain-margo");

    // No heuristic proposals from the turn pipeline — detection is off by default.
    expect(result.adventure.activeState.memoryProposals).toHaveLength(0);

    // Seed a proposal as detection or the user would have produced one.
    const seededProposal = makeMemoryProposal({
      id: "smoke-proposal-1",
      proposedType: "storyCard",
      title: "Margo",
      content: "",
      status: "pending",
      suggestedTriggers: ["hedge prince"],
    });
    const withProposal = dispatch(result.adventure, { type: "ADD_MEMORY_PROPOSAL", proposal: seededProposal });
    const proposal = withProposal.activeState.memoryProposals[0];
    expect(proposal).toMatchObject({ proposedType: "storyCard", status: "pending" });
    expect(result.adventure.storyCards.some((card) => card.title === "Hedge Prince Joke")).toBe(false);
    const postWithProposal = buildContext(withProposal, { latestModelOutput: result.responseContent });
    expect(postWithProposal.pendingProposals.map((entry) => entry.id)).toContain(proposal.id);
    expect(postWithProposal.sections.flatMap((section) => section.items).map((item) => item.id)).not.toContain(proposal.id);

    const approved = dispatch(withProposal, {
      type: "APPROVE_MEMORY_PROPOSAL",
      proposalId: proposal.id,
      editedProposal: {
        title: "Hedge Prince Joke",
        content: "Margo calls Seth hedge prince as a private joke.",
        suggestedTriggers: ["hedge prince"],
      },
    });
    const approvedCard = approved.storyCards.find((card) => card.title === "Hedge Prince Joke");
    expect(approvedCard).toBeDefined();
    expect(approvedCard?.active).toBe(true);
    expect(approvedCard?.pinned).toBe(false);

    const quietAdventure = dispatch(approved, { type: "RESET_RUNTIME_STATE" });
    const untriggered = buildContext(quietAdventure, { currentInput: "I study the ceiling." });
    expect(sectionItemIds(untriggered, "storyCards")).not.toContain(approvedCard?.id);
    expect(untriggered.excludedItems).toContainEqual(
      expect.objectContaining({ id: approvedCard?.id, reason: "not_triggered" }),
    );

    const triggered = buildContext(quietAdventure, { currentInput: "Margo whispers hedge prince before the door opens." });
    expect(sectionItemIds(triggered, "storyCards")).toContain(approvedCard?.id);
    expectContextPreviewMatchesProviderPayload(triggered);

    const pinned = dispatch(quietAdventure, { type: "PIN_STORY_CARD", storyCardId: approvedCard!.id });
    const pinnedContext = buildContext(pinned, { currentInput: "I study the ceiling." });
    expect(sectionItemIds(pinnedContext, "storyCards")).toContain(approvedCard?.id);
    expectContextPreviewMatchesProviderPayload(pinnedContext);
  });

  it("plays a longer deterministic memory and brain scenario without activating unapproved memory", async () => {
    let adventure = makeSmokeAdventure();

    const playTurn = async (text: string, output: string, turn: number) => {
      let capturedPayload: ChatMessage[] | undefined;
      const provider = vi.fn(async (messages: ChatMessage[]) => {
        capturedPayload = messages;
        return { content: output };
      });
      const result = await runTurnPipeline({
        adventure,
        text,
        userMessageId: `long-user-${turn}`,
        assistantMessageId: `long-assistant-${turn}`,
        createdAt: timestamp,
        sendChatCompletion: provider,
      });
      expect(provider).toHaveBeenCalledTimes(1);
      expect(capturedPayload).toBe(result.preProviderContext.messages);
      expectContextPreviewMatchesProviderPayload(result.preProviderContext);
      adventure = result.adventure;
      return result;
    };

    // Turn 1: play the turn, then seed a storyCard proposal (as AI detection would produce).
    await playTurn("I ask Margo if Seth has a nickname.", 'Margo calls Seth "hedge prince" as a private joke.', 1);
    adventure = dispatch(adventure, {
      type: "ADD_MEMORY_PROPOSAL",
      proposal: makeMemoryProposal({
        id: "long-proposal-joke",
        proposedType: "storyCard",
        title: "Margo",
        content: "",
        status: "pending",
        suggestedTriggers: ["hedge prince"],
      }),
    });
    const jokeProposal = adventure.activeState.memoryProposals[0];
    expect(jokeProposal).toMatchObject({ proposedType: "storyCard", status: "pending" });
    expect(adventure.storyCards.some((card) => card.title === "Hedge Prince Joke")).toBe(false);

    adventure = dispatch(adventure, {
      type: "APPROVE_MEMORY_PROPOSAL",
      proposalId: jokeProposal.id,
      editedProposal: {
        title: "Hedge Prince Joke",
        content: "Margo calls Seth hedge prince as a private joke.",
        suggestedTriggers: ["hedge prince", "Margo", "Seth"],
      },
    });
    const jokeCard = adventure.storyCards.find((card) => card.title === "Hedge Prince Joke");
    expect(jokeCard).toBeDefined();

    const turnTwo = await playTurn("Margo says hedge prince again before Seth answers.", "Margo smiles despite herself.", 2);
    expect(sectionItemIds(turnTwo.preProviderContext, "storyCards")).toContain(jokeCard?.id);

    // Turn 3: play, then seed a brainUpdate proposal for Margo.
    await playTurn("Seth steps too close to danger.", "Margo feels jealous but hides it because Seth smiled at the merchant.", 3);
    adventure = dispatch(adventure, {
      type: "ADD_MEMORY_PROPOSAL",
      proposal: makeMemoryProposal({
        id: "long-proposal-brain",
        proposedType: "brainUpdate",
        title: "Margo",
        content: "Margo feels jealous but hides it because Seth smiled at the merchant.",
        status: "pending",
        targetId: "brain-margo",
      }),
    });
    const brainProposal = adventure.activeState.memoryProposals.find(
      (proposal) => proposal.status === "pending" && proposal.proposedType === "brainUpdate",
    );
    expect(brainProposal).toBeDefined();
    adventure = dispatch(adventure, { type: "APPROVE_MEMORY_PROPOSAL", proposalId: brainProposal!.id });
    expect(adventure.brains.find((brain) => brain.id === "brain-margo")?.recentDevelopments).toContain(
      "Margo feels jealous but hides it",
    );
    const brainContext = buildContext(adventure, { currentInput: "Margo watches Seth carefully." });
    expect(sectionItemIds(brainContext, "brains")).toContain("brain-margo");
    expectContextPreviewMatchesProviderPayload(brainContext);

    // Turn 4: ephemeral room detail produces no proposal (detection is off).
    const proposalCountBeforeRoomDetail = adventure.activeState.memoryProposals.length;
    await playTurn("I scan the room.", "The couch is against the west wall.", 4);
    expect(adventure.activeState.memoryProposals).toHaveLength(proposalCountBeforeRoomDetail);
    expect(adventure.storyCards.some((card) => card.content.includes("west wall"))).toBe(false);
  });

  it("routes an one-pass memory update to a living-card UPDATE when its subject already has a card", async () => {
    let adventure = createDefaultAdventure("Tag Routing");
    adventure = dispatch(adventure, {
      type: "UPSERT_STORY_CARD",
      storyCard: makeStoryCard({ id: "card-couple", title: "Setu and Nyxa", content: "• Their bond is a court secret.", keys: ["Setu", "Nyxa"], memoryMode: "living", active: true }),
    });

    // Model emits a memory tag whose title matches the existing card → should become an update, not a sibling.
    const provider = vi.fn(async () => ({
      content: "They go public. The bond is now openly acknowledged at court.\n<memory_updates>{\"updates\":[{\"kind\":\"card\",\"target\":\"Setu and Nyxa\",\"content\":\"The bond is now openly acknowledged at court.\",\"evidence\":\"They go public. The bond is now openly acknowledged at court.\",\"reason\":\"Durable new knowledge\"}]}</memory_updates>",
    }));

    const result = await runTurnPipeline({
      adventure,
      text: "Setu announces it.",
      userMessageId: "tag-user",
      assistantMessageId: "tag-assistant",
      createdAt: timestamp,
      sendChatCompletion: provider,
    });

    const proposal = result.adventure.activeState.memoryProposals.find((p) => p.proposedType === "storyCard");
    expect(proposal).toBeDefined();
    expect(proposal?.targetId).toBe("card-couple");
    expect(proposal?.appendContent).toBe(true);
    expect(proposal?.title).toBe("Setu and Nyxa");
    expect(proposal?.memoryMode).toBe("living");
    // No sibling card was created, and the tag was stripped from the visible prose.
    expect(result.adventure.storyCards.filter((c) => c.title === "Setu and Nyxa")).toHaveLength(1);
    expect(result.responseContent).not.toContain("<memory");
  });

  it("keeps static lore cards static when one-pass memory updates target them", async () => {
    let adventure = createDefaultAdventure("Static Tag Routing");
    adventure = dispatch(adventure, {
      type: "UPSERT_STORY_CARD",
      storyCard: makeStoryCard({
        id: "card-red-ring",
        title: "Red Ring",
        content: "• Shroud's criminal organization and the main enemy faction.",
        keys: ["Red Ring", "Shroud"],
        type: "lore",
        memoryMode: "static",
        active: true,
      }),
    });

    const provider = vi.fn(async () => ({
      content: "A new signal pings. Red Ring controls the stolen dampener cores.\n<memory_updates>{\"updates\":[{\"kind\":\"card\",\"target\":\"Red Ring\",\"content\":\"Red Ring controls the stolen dampener cores.\",\"evidence\":\"A new signal pings. Red Ring controls the stolen dampener cores.\",\"reason\":\"Durable new knowledge\"}]}</memory_updates>",
    }));

    const result = await runTurnPipeline({
      adventure,
      text: "The Red Ring signal changes.",
      userMessageId: "static-tag-user",
      assistantMessageId: "static-tag-assistant",
      createdAt: timestamp,
      sendChatCompletion: provider,
    });

    const proposal = result.adventure.activeState.memoryProposals.find((p) => p.proposedType === "storyCard");
    expect(proposal).toMatchObject({
      title: "Red Ring",
      targetId: "card-red-ring",
      appendContent: true,
      memoryMode: "static",
    });
    expect(result.adventure.storyCards.find((card) => card.id === "card-red-ring")?.memoryMode).toBe("static");
    expect(result.responseContent).not.toContain("<memory");
  });

  it("appends one-pass brain thoughts without replacing the existing thought log", async () => {
    let adventure = createDefaultAdventure("Thought Capture");
    adventure.memoryAutoApprove.brainUpdate = true;
    adventure = dispatch(adventure, {
      type: "UPSERT_BRAIN",
      brain: makeBrain({
        id: "brain-margo",
        characterName: "Margo",
        triggers: ["Margo"],
        thoughts: { old_guard: "0 → I am already watching the ward." },
        active: true,
        inclusionPolicy: "always",
      }),
    });

    const provider = vi.fn(async () => ({
      content: "Margo sees the ward answer Seth first.\n<memory_updates>{\"updates\":[{\"kind\":\"thought\",\"target\":\"Margo\",\"content\":\"I saw the ward answer Seth before it answered me.\",\"evidence\":\"Margo sees the ward answer Seth first.\",\"reason\":\"Durable new knowledge\"}]}</memory_updates>",
    }));

    const result = await runTurnPipeline({
      adventure,
      text: "Margo watches Seth test the ward.",
      userMessageId: "thought-user",
      assistantMessageId: "thought-assistant",
      createdAt: timestamp,
      sendChatCompletion: provider,
    });

    const thoughts = result.adventure.brains.find((brain) => brain.id === "brain-margo")?.thoughts ?? {};
    expect(thoughts.old_guard).toBe("0 → I am already watching the ward.");
    expect(Object.values(thoughts).some((value) => value.includes("ward answer Seth"))).toBe(true);
    expect(result.responseContent).not.toContain("<thought");
  });

  it("ignores one-pass brain thoughts that repeat an existing thought", async () => {
    let adventure = createDefaultAdventure("Thought Capture");
    adventure.memoryAutoApprove.brainUpdate = true;
    adventure = dispatch(adventure, {
      type: "UPSERT_BRAIN",
      brain: makeBrain({
        id: "brain-margo",
        characterName: "Margo",
        triggers: ["Margo"],
        thoughts: { old_guard: "0 \u2192 I saw the ward answer Seth before it answered me." },
        archivedThoughts: { archived_guard: "0 \u2192 I already know the ward listens to Seth first." },
        active: true,
        inclusionPolicy: "always",
      }),
    });

    const provider = vi.fn(async () => ({
      content: "Margo sees the ward answer Seth first.\n<memory_updates>{\"updates\":[{\"kind\":\"thought\",\"target\":\"Margo\",\"content\":\"I saw the ward answer Seth before it answered me.\",\"evidence\":\"Margo sees the ward answer Seth first.\",\"reason\":\"Durable new knowledge\"}]}</memory_updates>",
    }));

    const result = await runTurnPipeline({
      adventure,
      text: "Margo watches Seth test the ward.",
      userMessageId: "thought-user",
      assistantMessageId: "thought-assistant",
      createdAt: timestamp,
      sendChatCompletion: provider,
    });

    const brain = result.adventure.brains.find((entry) => entry.id === "brain-margo");
    expect(brain?.thoughts).toEqual({
      old_guard: "0 \u2192 I saw the ward answer Seth before it answered me.",
    });
    expect(result.responseContent).toBe("Margo sees the ward answer Seth first.");
  });

  it("supports a silent continue cue while still processing one-pass memory updates", async () => {
    let adventure = createDefaultAdventure("Silent Continue");
    adventure = dispatch(adventure, {
      type: "UPSERT_STORY_CARD",
      storyCard: makeStoryCard({ id: "card-couple", title: "Setu and Nyxa", content: "• Their bond is a court secret.", keys: ["Setu", "Nyxa"], memoryMode: "living", active: true, pinned: true }),
    });

    let capturedPayload: ChatMessage[] | undefined;
    const provider = vi.fn(async (messages: ChatMessage[]) => {
      capturedPayload = messages;
      return {
        content: "They step into court. Their bond is now known by the council.\n<memory_updates>{\"updates\":[{\"kind\":\"card\",\"target\":\"Setu and Nyxa\",\"content\":\"Their bond is now known by the council.\",\"evidence\":\"They step into court. Their bond is now known by the council.\",\"reason\":\"Durable new knowledge\"}]}</memory_updates>",
      };
    });

    const result = await runTurnPipeline({
      adventure,
      text: "[continue]",
      recordUserInput: false,
      providerCue: "[continue]",
      sendChatCompletion: provider,
    });

    expect(capturedPayload?.at(-1)).toEqual({ role: "user", content: "[continue]" });
    expect(result.adventure.messages.map((message) => message.role)).toEqual(["assistant"]);
    expect(result.adventure.messages[0].content).not.toContain("<memory");
    const proposal = result.adventure.activeState.memoryProposals.find((p) => p.proposedType === "storyCard");
    expect(proposal).toMatchObject({ targetId: "card-couple", appendContent: true });
  });

  it("sends Next Output Bias in the provider payload and consumes it after one successful output", async () => {
    const adventure = dispatch(makeSmokeAdventure(), {
      type: "SET_NEXT_TURN_NOTE",
      note: {
        content: "Do not resolve the argument yet.",
        expiresAfterUse: true,
        pinned: true,
        protected: false,
      },
    });
    const provider = vi.fn(async () => ({ content: "The argument tightens without resolving." }));

    const result = await runTurnPipeline({
      adventure,
      text: "Margo waits for Seth to answer.",
      userMessageId: "note-user",
      assistantMessageId: "note-assistant",
      createdAt: timestamp,
      sendChatCompletion: provider,
    });

    expect(result.providerPayload[0].content).toContain("# J. Next Output Bias");
    expect(result.providerPayload[0].content).toContain("Do not resolve the argument yet.");
    expect(result.preProviderContext.sections.find((section) => section.id === "nextTurnNote")?.items).toHaveLength(1);
    expect(result.adventure.activeState.nextTurnNote.content).toBe("");
    expect(result.postTurnContext.messages[0].content).not.toContain("Do not resolve the argument yet.");
  });
});

describe("saved narrator context selection diagnostics", () => {
  const id = "lore_hu_played_20010901_weasley_products";
  it.each(["included", "dropped", "truncated", "unrelated", "pinned"])("records actual final context: %s", async state => {
    const { runTurnPipeline: run } = await import("./turnPipeline");
    const { normalizeAdventure } = await import("./defaults");
    const a = createDefaultAdventure();
    a.storyCards = [makeStoryCard({ id, title: "Products", type: "lore", memoryMode: "static",
      content: state === "truncated" ? "Production plans and tattoo pricing. ".repeat(300) : "The twins agreed on production.",
      keys: ["Fred and George"], active: true, pinned: state === "pinned", tokenBudget: state === "truncated" ? 40 : 1000 })];
    a.tokenBudgetSettings.maxContextTokens = state === "dropped" ? 10 : 32000;
    a.tokenBudgetSettings.allowSystemToDropUnpinnedTriggeredCards = true;
    const result = await run({ adventure: a, text: ["unrelated", "pinned"].includes(state) ? "I visit the lake." : "Fred and George discuss production.",
      assistantMessageId: "saved-narrator", sendChatCompletion: vi.fn().mockResolvedValue({ content: "The discussion continues." }) });
    const entries = result.adventure.activeState.memoryDiagnostics!.filter(d => d.stage === "context");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ sourceId: "saved-narrator", outcome: "context_selection" });
    const summary = JSON.parse(entries[0].reason!);
    expect(summary.matchedStoryCardIds).toEqual(["unrelated", "pinned"].includes(state) ? [] : [id]);
    expect(summary.includedStoryCardIds).toEqual(["dropped", "unrelated"].includes(state) ? [] : [id]);
    expect(summary.budgetDroppedStoryCardIds).toEqual(state === "dropped" ? [id] : []);
    expect(summary.truncatedStoryCardIds).toEqual(state === "truncated" ? [id] : []);
    expect(summary.contextEstimatedTokens).toBe(result.preProviderContext.totalEstimatedTokens);
    expect(summary.contextBudgetTokens).toBe(a.tokenBudgetSettings.maxContextTokens);
    expect(summary.allowSystemToDropUnpinnedTriggeredCards).toBe(true);
    expect(normalizeAdventure(JSON.parse(JSON.stringify(result.adventure))).activeState.memoryDiagnostics).toContainEqual(entries[0]);
    expect(entries[0].reason).not.toContain("The twins agreed");
  });
  it("does not record context for comms or failed requests", async () => {
    const { runTurnPipeline: run } = await import("./turnPipeline");
    const a = createDefaultAdventure();
    const result = await run({ adventure: a, text: "Hello", mode: "comms", sendChatCompletion: async () => ({ content: "Hello." }) });
    expect(result.adventure.activeState.memoryDiagnostics?.filter(d => d.stage === "context")).toEqual([]);
    await expect(run({ adventure: a, text: "Hello", sendChatCompletion: async () => { throw new Error("offline"); } })).rejects.toThrow("offline");
    expect(a.activeState.memoryDiagnostics?.filter(d => d.stage === "context") ?? []).toEqual([]);
  });
});

it("uses final Story Card sections for inclusion and sorts unique diagnostic IDs", async () => {
  const { applyProviderResponse } = await import("./turnPipeline");
  const a = createDefaultAdventure();
  a.storyCards = ["z-card", "a-card"].map(id => makeStoryCard({ id, title: id, content: "Saved facts.", active: true, pinned: true }));
  const context = buildContext(a);
  context.triggeredThreadIds = ["z-card", "a-card", "z-card", "not-a-card"];
  context.excludedItems.push({ id: "a-card", sourceType: "storyCard", title: "Earlier decision", reason: "not_triggered" });
  const result = await applyProviderResponse({ adventure: a, mode: "story", preProviderContext: context, response: { content: "The conversation continues." } });
  const entries = result.adventure.activeState.memoryDiagnostics!.filter(d => d.stage === "context");
  expect(entries).toHaveLength(1);
  expect(JSON.parse(entries[0].reason!)).toMatchObject({ matchedStoryCardIds: ["a-card", "z-card"], includedStoryCardIds: ["a-card", "z-card"], budgetDroppedStoryCardIds: [] });
});

// These legacy assertions inspect detailed logging. OFF contracts are tested separately.
const debugLogging = vi.hoisted(() => ({ MEMORY_DEBUG_LOGGING: true }));
vi.mock("../config/debugLogging", () => debugLogging);
