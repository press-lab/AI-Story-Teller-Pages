import type { StoryCardVector, VectorCandidate } from "./vectorTypes";

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return -1;
  let dot = 0;
  let magnitudeA = 0;
  let magnitudeB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magnitudeA += a[i] ** 2;
    magnitudeB += b[i] ** 2;
  }
  const denominator = Math.sqrt(magnitudeA * magnitudeB);
  return denominator > 0 ? Math.min(1, Math.max(-1, dot / denominator)) : -1;
}

export function searchVectors(
  query: Float32Array,
  records: readonly StoryCardVector[],
  threshold: number,
  limit: number,
): VectorCandidate[] {
  const scores = new Map<string, number>();
  for (const record of records) {
    const score = cosineSimilarity(query, record.embedding);
    if (score >= threshold && score > (scores.get(record.storyCardId) ?? -Infinity)) {
      scores.set(record.storyCardId, score);
    }
  }
  return [...scores].map(([storyCardId, score]) => ({ storyCardId, score }))
    .sort((a, b) => b.score - a.score || (a.storyCardId < b.storyCardId ? -1 : a.storyCardId > b.storyCardId ? 1 : 0))
    .slice(0, limit);
}
