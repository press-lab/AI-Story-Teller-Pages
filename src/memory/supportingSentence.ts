const STOP_WORDS = new Set(["that", "with", "this", "from", "have", "were", "they", "their", "about", "into", "then", "there"]);

function wordsOf(text: string): string[] {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").split(" ")
    .filter(word => word.length >= 4 && !STOP_WORDS.has(word));
}

/** Exact substrings of source split on sentence ends (keeping closing quotes) and blank lines. */
function sentences(source: string): string[] {
  const found: string[] = [];
  const pattern = /[^.!?…\n]+(?:[.!?…]+["'”’)\]]*|(?=\n)|$)/g;
  for (const match of source.matchAll(pattern)) {
    const sentence = match[0].trim();
    if (sentence) found.push(sentence);
  }
  return found;
}

/** Returns an exact sentence from source that supports content, or undefined. */
export function findSupportingSentence(source: string, content: string): string | undefined {
  const contentWords = [...new Set(wordsOf(content))];
  if (!contentWords.length) return undefined;
  const names = new Set(content.normalize("NFKC").match(/\b\p{Lu}[\p{L}\p{N}'’-]*/gu)?.map(name => wordsOf(name)[0]).filter(Boolean) ?? []);
  let best: { sentence: string; score: number } | undefined;
  for (const sentence of sentences(source)) {
    const sentenceWords = new Set(wordsOf(sentence));
    const shared = contentWords.filter(word => sentenceWords.has(word));
    const score = shared.reduce((sum, word) => sum + (names.has(word) ? 2 : 1), 0);
    // A shared name alone is not support: require two shared words when the note has two.
    if (score >= 2 && shared.length >= Math.min(2, contentWords.length) && shared.length >= contentWords.length * 0.3 && (!best || score > best.score)) best = { sentence, score };
  }
  return best?.sentence;
}
