import { synonymsForToken } from "./concept-lexicon";
import { tokenizeForSearch } from "./tokenize";

/**
 * Expand query terms with offline synonym lexicon members.
 * Deterministic; never contacts a network.
 */
export function expandQueryTerms(terms: string[]): string[] {
  const seen = new Set<string>();
  const expanded: string[] = [];

  const add = (term: string) => {
    const normalized = term.toLowerCase().trim();
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    expanded.push(normalized);
  };

  for (const term of terms) {
    add(term);
    for (const synonym of synonymsForToken(term)) {
      add(synonym);
    }
  }

  return expanded;
}

/** Tokenize a query string then expand with synonyms. */
export function expandSearchQuery(query: string): string[] {
  return expandQueryTerms(tokenizeForSearch(query));
}
