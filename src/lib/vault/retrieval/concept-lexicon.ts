/**
 * Curated synonym / concept groups for offline local-dense semantic retrieval.
 * Tokens in the same group share a concept id so paraphrases align without
 * exact lexical overlap. Deterministic; no network.
 */

export interface ConceptLexicon {
  /** token → concept id */
  tokenToConcept: Map<string, number>;
  /** concept id → canonical label */
  conceptLabels: string[];
  conceptCount: number;
}

const CONCEPT_GROUPS: string[][] = [
  // transport / vehicles
  ["car", "cars", "automobile", "automobiles", "vehicle", "vehicles", "auto", "autos", "automotive"],
  // commerce / acquisition
  [
    "buy",
    "buying",
    "purchase",
    "purchasing",
    "acquire",
    "acquisition",
    "procure",
    "procurement",
    "shop",
    "shopping",
  ],
  // medicine
  ["doctor", "doctors", "physician", "physicians", "medic", "md", "clinician"],
  // learning / ML
  [
    "ml",
    "ai",
    "machine",
    "learning",
    "neural",
    "network",
    "networks",
    "deep",
    "transformer",
    "transformers",
    "embedding",
    "embeddings",
  ],
  // databases / graphs
  ["graph", "graphs", "traversal", "node", "nodes", "edge", "edges", "database", "databases"],
  // food / baking (kept distinct from transport)
  ["bread", "baking", "bake", "flour", "loaf", "sourdough", "recipe", "recipes", "banana"],
  // people / identity
  ["person", "people", "human", "individual", "someone"],
  // projects / work
  ["project", "projects", "task", "tasks", "roadmap", "milestone", "milestones"],
  // decisions
  ["decision", "decisions", "choose", "choice", "decide", "tradeoff", "tradeoffs"],
  // memory / notes
  ["note", "notes", "memory", "memories", "journal", "diary", "vault"],
  // encryption / privacy
  ["encrypt", "encryption", "encrypted", "privacy", "private", "secure", "security", "ciphertext"],
  // sync / relays
  ["sync", "synchronize", "relay", "relays", "replicate", "replication", "nostr"],
];

let cached: ConceptLexicon | null = null;

/** Build (or return cached) token→concept mapping. */
export function getConceptLexicon(): ConceptLexicon {
  if (cached) return cached;

  const tokenToConcept = new Map<string, number>();
  const conceptLabels: string[] = [];

  for (const group of CONCEPT_GROUPS) {
    const conceptId = conceptLabels.length;
    const label = group[0] ?? `concept-${conceptId}`;
    conceptLabels.push(label);
    for (const raw of group) {
      const token = raw.toLowerCase().trim();
      if (!token) continue;
      // First group wins if a token appears twice (should not happen).
      if (!tokenToConcept.has(token)) {
        tokenToConcept.set(token, conceptId);
      }
    }
  }

  cached = {
    tokenToConcept,
    conceptLabels,
    conceptCount: conceptLabels.length,
  };
  return cached;
}

/** Synonym expansions for a token (includes the token itself when known). */
export function synonymsForToken(token: string): string[] {
  const lexicon = getConceptLexicon();
  const normalized = token.toLowerCase().trim();
  const conceptId = lexicon.tokenToConcept.get(normalized);
  if (conceptId === undefined) return [normalized];

  const out: string[] = [];
  for (const [candidate, id] of lexicon.tokenToConcept) {
    if (id === conceptId) out.push(candidate);
  }
  return out;
}
