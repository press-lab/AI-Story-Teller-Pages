import type { Adventure } from "../types/adventure";
import { storyCardContextContent } from "../memory/storyCardPolicy";
import { chunkStoryCard, MODEL_ID, MODEL_REVISION } from "./embeddingModel";
import { currentVector, removeVectors, saveVector, vectorsForAdventure } from "./vectorStore";
import type { IndexCard, IndexProgress, IndexSnapshot } from "./vectorTypes";

export function indexSnapshot(adventure: Pick<Adventure, "id" | "storyCards">): IndexSnapshot {
  return {
    adventureId: adventure.id,
    cards: adventure.storyCards
      .filter(card => card.active && card.inclusionPolicy !== "manual" && card.type !== "relationship")
      .map(card => ({ id: card.id, heading: [card.title, card.type, ...card.keys].join("\n") + "\n", content: storyCardContextContent(card) })),
  };
}

export async function contentHash({ heading, content }: IndexCard): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([1, heading, content]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

const snapshotHashes = new WeakMap<IndexSnapshot, Promise<Map<string, string>>>();

function hashesFor(snapshot: IndexSnapshot) {
  let hashes = snapshotHashes.get(snapshot);
  if (!hashes) {
    hashes = Promise.all(snapshot.cards.map(async card => [card.id, await contentHash(card)] as const))
      .then(pairs => new Map(pairs));
    snapshotHashes.set(snapshot, hashes);
  }
  return hashes;
}

export async function currentRecords(snapshot: IndexSnapshot) {
  const [hashes, records] = await Promise.all([hashesFor(snapshot), vectorsForAdventure(snapshot.adventureId)]);
  return { hashes, records, valid: records.filter(record => currentVector(record, hashes)) };
}

export async function* reconcileIndex(
  snapshot: IndexSnapshot,
  embed: (text: string) => Promise<Float32Array>,
  isCurrent: () => boolean,
): AsyncGenerator<IndexProgress> {
  const { hashes, records, valid } = await currentRecords(snapshot);
  if (!isCurrent()) return;
  const current = new Set(valid.map(record => record.storyCardId + ":" + record.chunkIndex));
  const validSet = new Set(valid);
  await removeVectors(records.filter(record => !validSet.has(record)));
  const work = snapshot.cards.map(card => ({
    card,
    missing: chunkStoryCard(card.heading, card.content).flatMap((text, chunkIndex) =>
      current.has(card.id + ":" + chunkIndex) ? [] : [{ text, chunkIndex }]),
  })).filter(entry => entry.missing.length);
  let pending = work.length;
  yield { indexed: snapshot.cards.length - pending, pending };
  for (const { card, missing } of work) {
    for (const { text, chunkIndex } of missing) {
      if (!isCurrent()) return;
      const embedding = await embed(text);
      if (!isCurrent()) return;
      await saveVector({
        adventureId: snapshot.adventureId, storyCardId: card.id, chunkIndex,
        contentHash: hashes.get(card.id)!, modelId: MODEL_ID, modelRevision: MODEL_REVISION, embedding,
      });
      if (chunkIndex !== missing.at(-1)?.chunkIndex) yield { indexed: snapshot.cards.length - pending, pending };
    }
    pending--;
    yield { indexed: snapshot.cards.length - pending, pending };
  }
}
