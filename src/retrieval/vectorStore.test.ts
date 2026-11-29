import "fake-indexeddb/auto";
import { beforeEach, expect, it } from "vitest";
import { writeAdventure, readAdventure } from "../db/adventureDbCore";
import { createDefaultAdventure } from "../state/defaults";
import { EMBEDDING_DIMENSIONS, MODEL_ID, MODEL_REVISION } from "./embeddingModel";
import { clearVectors, currentVector, deleteVectors, saveVector, vectorsForAdventure, vectorStorage } from "./vectorStore";

const row = {
  adventureId: "a", storyCardId: "same", chunkIndex: 0, contentHash: "a",
  modelId: MODEL_ID, modelRevision: MODEL_REVISION, embedding: new Float32Array(EMBEDDING_DIMENSIONS),
};

beforeEach(deleteVectors);

it("preserves typed vectors and isolates adventure IDs and content revisions", async () => {
  const adventure = await writeAdventure(createDefaultAdventure("Authoritative save"));
  const persisted = await readAdventure(adventure.id);
  expect(persisted?.id).toBe(adventure.id);
  await saveVector(row);
  await saveVector({ ...row, adventureId: "b", contentHash: "b" });
  const [a] = await vectorsForAdventure("a");
  expect(a.embedding).toBeInstanceOf(Float32Array);
  expect(currentVector(a, new Map([["same", "a"]]))).toBe(true);
  expect(currentVector(a, new Map([["same", "b"]]))).toBe(false);
  expect(currentVector(a, new Map())).toBe(false);
  expect(currentVector({ ...a, modelRevision: "old" }, new Map([["same", "a"]]))).toBe(false);
  expect((await vectorsForAdventure("b")).map(record => record.contentHash)).toEqual(["b"]);
  expect(await vectorStorage()).toBeGreaterThan(2 * row.embedding.byteLength);
  await clearVectors();
  expect(await vectorStorage()).toBe(0);
  await deleteVectors();
  expect(await vectorStorage()).toBe(0);
  expect(await readAdventure(adventure.id)).toEqual(persisted);
  expect((await indexedDB.databases()).map(db => db.name)).not.toContain("aist-semantic-vectors");
});
