import { expect, it } from "vitest";
import { cosineSimilarity, searchVectors } from "./vectorSearch";
import type { StoryCardVector } from "./vectorTypes";

const vector = (storyCardId: string, chunkIndex: number, values: number[]): StoryCardVector => ({
  adventureId: "a", storyCardId, chunkIndex, embedding: new Float32Array(values), contentHash: "hash", modelId: "model", modelRevision: "rev",
});

it("uses cosine, keeps the best chunk, and applies the limit after stable ID tie-breaking", () => {
  const query = new Float32Array([2, 0]);
  expect(cosineSimilarity(query, new Float32Array([5, 0]))).toBe(1);
  expect(cosineSimilarity(query, new Float32Array([0, 0]))).toBe(-1);
  expect(searchVectors(query, [
    vector("b", 0, [3, 4]), vector("a", 0, [3, 0]), vector("b", 1, [2, 0]),
    vector("below", 0, [0, 1]), vector("later", 0, [3, 4]),
  ], 0.50, 2)).toEqual([{ storyCardId: "a", score: 1 }, { storyCardId: "b", score: 1 }]);
});
