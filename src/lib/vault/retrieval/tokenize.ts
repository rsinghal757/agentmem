const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "but",
  "by",
  "for",
  "from",
  "has",
  "he",
  "in",
  "is",
  "it",
  "its",
  "of",
  "on",
  "or",
  "that",
  "the",
  "to",
  "was",
  "were",
  "will",
  "with",
]);

/** Tokenize text for local full-text and embedding pipelines. */
export function tokenizeForSearch(text: string): string[] {
  const lower = text.toLowerCase();
  const raw = lower.match(/[\p{L}\p{N}]+/gu);
  if (!raw) return [];
  const tokens: string[] = [];
  for (const token of raw) {
    if (token.length < 2) continue;
    if (STOP_WORDS.has(token)) continue;
    tokens.push(token);
  }
  return tokens;
}