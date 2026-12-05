const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "do",
  "does",
  "for",
  "from",
  "has",
  "have",
  "if",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "use",
  "used",
  "using",
  "whether",
  "with",
  "system",
]);

function normalizedTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const matches = text.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
  for (const raw of matches) {
    if (raw.length <= 2 || STOP_WORDS.has(raw)) continue;
    const tok =
      raw.length > 4 && raw.endsWith("s") && !raw.endsWith("ss")
        ? raw.slice(0, -1)
        : raw;
    tokens.add(tok);
  }
  return tokens;
}

/**
 * Business purpose: Detect when a proposed human-request fact is already answered by an ACCEPTED
 * case fact on the same assessment snapshot (Task 10).
 *
 * Business rules:
 * - Compares normalized content tokens using overlap coefficient against accepted facts.
 * - Requires a high overlap threshold (>= 0.75) and at least 3 shared tokens to avoid false positives.
 *
 * Execution flow:
 * 1. Tokenize the proposed unresolvedFact/question text.
 * 2. Score overlap against each ACCEPTED fact statement.
 * 3. Return the best matching factId and statement, or null.
 *
 * Failure cases:
 * - Short or non-overlapping queries return null without blocking valid requests.
 *
 * Side effects:
 * - Pure read-only comparison.
 */
export function findSemanticDuplicateAcceptedFact(
  queryText: string,
  acceptedFacts: ReadonlyArray<{ factId: string; statement: string }>,
  minOverlap = 0.75,
): { factId: string; statement: string; score: number } | null {
  const queryTokens = normalizedTokens(queryText);
  if (queryTokens.size < 3) return null;

  let best: { factId: string; statement: string; score: number } | null = null;
  for (const fact of acceptedFacts) {
    const factTokens = normalizedTokens(fact.statement);
    if (factTokens.size < 3) continue;
    let shared = 0;
    for (const tok of queryTokens) {
      if (factTokens.has(tok)) shared += 1;
    }
    if (shared < 3) continue;
    const denom = Math.min(queryTokens.size, factTokens.size);
    const score = shared / denom;
    if (score >= minOverlap && (!best || score > best.score)) {
      best = { factId: fact.factId, statement: fact.statement, score };
    }
  }
  return best;
}
