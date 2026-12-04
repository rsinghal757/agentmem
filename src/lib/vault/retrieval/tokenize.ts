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

const LANG_PLUS_PLUS = /[\p{L}]\+\+/gu;
const LANG_HASH = /[\p{L}]#/gu;

/** Tokenize text for local full-text and embedding pipelines. */
export function tokenizeForSearch(text: string): string[] {
  const lower = text.toLowerCase().trim();
  if (!lower) return [];

  const seen = new Set<string>();
  const tokens: string[] = [];

  const add = (token: string) => {
    const normalized = token.trim();
    if (!normalized) return;
    if (normalized.length >= 2 && STOP_WORDS.has(normalized)) return;
    if (seen.has(normalized)) return;
    seen.add(normalized);
    tokens.push(normalized);
  };

  for (const match of lower.matchAll(LANG_PLUS_PLUS)) {
    add(match[0]);
  }
  for (const match of lower.matchAll(LANG_HASH)) {
    add(match[0]);
  }

  let remainder = lower;
  for (const match of lower.matchAll(LANG_PLUS_PLUS)) {
    remainder = remainder.replaceAll(match[0], " ");
  }
  for (const match of lower.matchAll(LANG_HASH)) {
    remainder = remainder.replaceAll(match[0], " ");
  }

  for (const match of remainder.matchAll(/[\p{L}\p{N}]+/gu)) {
    add(match[0]);
  }

  for (const match of remainder.matchAll(/(?:^|[^+\p{L}\p{N}#])([\p{L}])(?:$|[^+\p{L}\p{N}#])/gu)) {
    add(match[1]);
  }

  if (tokens.length === 0 && /^[\p{L}]$/u.test(lower)) {
    add(lower);
  }

  return tokens;
}

/** Query terms with literal fallback when tokenization would drop the whole query. */
export function queryTermsFromSearchQuery(query: string): string[] {
  const tokens = tokenizeForSearch(query);
  if (tokens.length > 0) {
    return tokens;
  }
  const literal = query.trim().toLowerCase();
  return literal ? [literal] : [];
}