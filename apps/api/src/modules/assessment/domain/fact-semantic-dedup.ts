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
  "hệ",
  "thống",
  "có",
  "được",
  "hay",
  "là",
  "của",
  "và",
  "trong",
  "cho",
  "để",
  "này",
  "khi",
  "nào",
  "đang",
  "thực",
  "tế",
  "liệu",
]);

const NEGATION_TOKENS = new Set([
  "not",
  "no",
  "never",
  "without",
  "disabled",
  "false",
  "lack",
  "lacks",
  "lacking",
  "absent",
  "none",
  "neither",
  "nor",
  "cannot",
  "cant",
  "dont",
  "doesnt",
  "isnt",
  "arent",
  "wasnt",
  "werent",
  "wont",
  "shouldnt",
  "không",
  "chưa",
  "thiếu",
  "tắt",
  "vô",
  "hiệu",
]);

const UNCERTAINTY_TOKENS = new Set([
  "may",
  "might",
  "could",
  "possibly",
  "perhaps",
  "unclear",
  "unknown",
  "unverified",
  "partially",
  "sometimes",
  "tạm",
  "chắc",
  "rõ",
]);

export type StatementPolarity = "POSITIVE" | "NEGATIVE" | "UNCERTAIN";

const TRAILING_VI_INTERROGATIVE_RE =
  /(?:\bhay\s+không|\bphải\s+không|\bkhông)\s*\?*\s*$/iu;

/**
 * Extract statement polarity in English and Vietnamese so opposite-polarity
 * statements (e.g. 'encrypted' vs 'not encrypted') are never treated as equivalent,
 * while trailing Vietnamese yes/no question particles ('... không?') stay POSITIVE.
 */
export function extractStatementPolarity(text: string): StatementPolarity {
  let stripped = text.trim();
  const loweredOrig = stripped.toLowerCase();
  if (
    stripped.endsWith("?") ||
    loweredOrig.startsWith("có ") ||
    loweredOrig.startsWith("liệu ")
  ) {
    stripped = stripped.replace(TRAILING_VI_INTERROGATIVE_RE, "").trim();
  }
  const lowered = stripped.toLowerCase();
  const rawTokens = lowered.replace(/'/g, "").match(/[\p{L}\p{N}_]+/gu) ?? [];
  if (rawTokens.some((tok) => UNCERTAINTY_TOKENS.has(tok))) {
    return "UNCERTAIN";
  }
  let negCount = rawTokens.filter((tok) => NEGATION_TOKENS.has(tok)).length;
  if (
    lowered.includes("không có") ||
    lowered.includes("chưa có") ||
    lowered.includes("n't")
  ) {
    negCount = Math.max(negCount, 1);
  }
  return negCount % 2 === 1 ? "NEGATIVE" : "POSITIVE";
}

function normalizedTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const matches = text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  for (const raw of matches) {
    if (raw.length <= 2 || STOP_WORDS.has(raw) || NEGATION_TOKENS.has(raw)) {
      continue;
    }
    const isAscii = /^[a-z0-9_]+$/.test(raw);
    const tok =
      isAscii && raw.length > 4 && raw.endsWith("s") && !raw.endsWith("ss")
        ? raw.slice(0, -1)
        : raw;
    tokens.add(tok);
  }
  return tokens;
}

/**
 * Business purpose: Detect when a proposed human-request fact is already answered by an ACCEPTED
 * case fact with matching subject AND matching polarity (P0-03).
 *
 * Business rules:
 * - Lexical overlap retrieves candidates only; polarity MUST match and UNCERTAIN statements
 *   never suppress a human request.
 * - Supports both English and Vietnamese Unicode tokenization.
 */
export function findSemanticDuplicateAcceptedFact(
  queryText: string,
  acceptedFacts: ReadonlyArray<{ factId: string; statement: string }>,
  minOverlap = 0.75,
): { factId: string; statement: string; score: number } | null {
  const queryTokens = normalizedTokens(queryText);
  if (queryTokens.size < 3) return null;
  const queryPolarity = extractStatementPolarity(queryText);
  if (queryPolarity === "UNCERTAIN") return null;

  let best: { factId: string; statement: string; score: number } | null = null;
  for (const fact of acceptedFacts) {
    if (extractStatementPolarity(fact.statement) !== queryPolarity) {
      continue;
    }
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
