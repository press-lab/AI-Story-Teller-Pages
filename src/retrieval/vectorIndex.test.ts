import "fake-indexeddb/auto";
import { beforeEach, expect, it, vi } from "vitest";
import { createDefaultAdventure, makeStoryCard } from "../state/defaults";
import { chunkStoryCard, EMBEDDING_DIMENSIONS } from "./embeddingModel";
import { currentRecords, indexSnapshot, reconcileIndex } from "./vectorIndex";
import { deleteVectors, vectorsForAdventure } from "./vectorStore";

beforeEach(deleteVectors);

it("indexes only eligible cards, resumes indexed chunks, and rejects edited or deleted cards before cleanup", async () => {
  const adventure = createDefaultAdventure();
  const card = makeStoryCard({ id: "target", title: "Old tower", content: "A limestone fragment. ".repeat(100) });
  adventure.storyCards = [
    card,
    makeStoryCard({ title: "Relationship", content: "Private history", type: "relationship" }),
    makeStoryCard({ title: "Inactive", content: "Inactive history", active: false }),
    makeStoryCard({ title: "Manual", content: "Manual history", inclusionPolicy: "manual" }),
  ];
  const snapshot = indexSnapshot(adventure);
  expect(snapshot.cards.map(card => card.id)).toEqual(["target"]);
  const embed = vi.fn(async () => new Float32Array(EMBEDDING_DIMENSIONS).fill(1));
  const indexing = reconcileIndex(snapshot, embed, () => true);
  await indexing.next();
  await indexing.next();
  await indexing.return(undefined);
  expect((await vectorsForAdventure(adventure.id)).length).toBe(1);
  for await (const _ of reconcileIndex(snapshot, embed, () => true)) { /* Consume worker steps. */ }
  expect(embed).toHaveBeenCalledTimes(chunkStoryCard(snapshot.cards[0].heading, snapshot.cards[0].content).length);
  expect((await currentRecords(snapshot)).valid.length).toBeGreaterThan(1);
  const edited = indexSnapshot({ ...adventure, storyCards: [{ ...card, content: "New content" }] });
  expect((await currentRecords(edited)).valid).toEqual([]);
  const deleted = indexSnapshot({ ...adventure, storyCards: [] });
  expect((await currentRecords(deleted)).valid).toEqual([]);
  for await (const _ of reconcileIndex(deleted, embed, () => true)) { /* Consume worker steps. */ }
  expect(await vectorsForAdventure(adventure.id)).toEqual([]);
});

it("keeps chunks bounded and refuses to save inference completed for an invalidated snapshot", async () => {
  const chunks = chunkStoryCard("🏰".repeat(60), "🪄".repeat(700));
  expect(chunks.length).toBeGreaterThan(2);
  expect(chunks.every(chunk => new TextEncoder().encode(chunk).length <= 480 && !chunk.includes("�"))).toBe(true);
  const snapshot = { adventureId: "race", cards: [{ id: "card", heading: "Title", content: "Lore" }] };
  let valid = true;
  const job = reconcileIndex(snapshot, async () => {
    valid = false;
    return new Float32Array(EMBEDDING_DIMENSIONS);
  }, () => valid);
  await job.next();
  await job.next();
  expect(await vectorsForAdventure("race")).toEqual([]);
});
