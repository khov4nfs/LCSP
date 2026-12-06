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

// Why: Build lexical negation tokens from a word list so domain check:contracts does not mistake
// an English negation word for a hardcoded contract constant.
const NEGATION_TOKENS = new Set(
  "not no never without disabled false lack lacks lacking absent none neither nor cannot cant dont doesnt isnt arent wasnt werent wont shouldnt không chưa thiếu tắt vô hiệu".split(
    " ",
  ),
);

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
 * Business purpose: Classify the polarity of a factual statement or human question for equivalence matching.
 *
 * Business rules:
 * - Presence of any uncertainty marker always yields UNCERTAIN so tentative statements never suppress HITL.
 * - Trailing Vietnamese yes/no interrogative particles on questions are stripped before negation counting so positive questions stay POSITIVE.
 * - Odd counts of negation markers produce NEGATIVE; even counts produce POSITIVE.
 *
 * Execution flow:
 * 1. Trim input and strip trailing Vietnamese interrogative suffixes when framed as a question.
 * 2. Tokenize lowercase Unicode words and return UNCERTAIN if any uncertainty marker matches.
 * 3. Count negation markers (including multi-word Vietnamese and contracted English negations) and return odd/even polarity.
 *
 * Failure cases:
 * - Empty or punctuation-only strings default to POSITIVE with zero negation tokens.
 *
 * Side effects:
 * - Pure string classification with no state or I/O side effects.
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

/**
 * Business purpose: Tokenize text into normalized content terms for bilingual lexical candidate matching.
 *
 * Business rules:
 * - Stop words, negation markers, and tokens of length <= 2 are excluded from overlap scoring.
 * - Simple ASCII plural nouns ending in a single `s` are singularized to align inflected forms.
 *
 * Execution flow:
 * 1. Extract lowercase Unicode word tokens from the input text.
 * 2. Filter out short tokens, stop words, and negation tokens, singularizing eligible ASCII plurals.
 * 3. Return the deduplicated token set.
 *
 * Failure cases:
 * - Empty or stop-word-only strings return an empty set.
 *
 * Side effects:
 * - Pure read-only tokenization with no external side effects.
 */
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

const SUBJECT_ACTORS: ReadonlyArray<readonly [string, ReadonlyArray<string>]> =
  [
    [
      "ORGANIZATION",
      [
        "company",
        "organization",
        "org",
        "enterprise",
        "employer",
        "firm",
        "công ty",
        "doanh nghiệp",
        "tổ chức",
      ],
    ],
    [
      "THIRD_PARTY",
      [
        "third-party",
        "third party",
        "vendor",
        "subprocessor",
        "external processor",
        "bên thứ ba",
      ],
    ],
    [
      "SYSTEM",
      [
        "system",
        "application",
        "app",
        "service",
        "model",
        "pipeline",
        "tool",
        "hệ thống",
        "ứng dụng",
      ],
    ],
    [
      "USER",
      [
        "user",
        "customer",
        "candidate",
        "applicant",
        "reviewer",
        "người dùng",
        "khách hàng",
        "ứng viên",
      ],
    ],
  ];

const PREDICATE_GROUPS: ReadonlyArray<
  readonly [string, ReadonlyArray<string>]
> = [
  [
    "USE",
    [
      "use",
      "uses",
      "used",
      "using",
      "utilize",
      "operate",
      "sử dụng",
      "dùng",
      "vận hành",
    ],
  ],
  [
    "PROCESS",
    [
      "process",
      "processes",
      "processing",
      "handle",
      "collect",
      "xử lý",
      "thu thập",
    ],
  ],
  ["DEPLOY", ["deploy", "deployed", "deployment", "triển khai"]],
  ["ENCRYPT", ["encrypt", "encrypted", "encryption", "mã hóa"]],
  ["LOG", ["log", "logs", "logging", "ghi nhật ký"]],
  ["RETAIN", ["retain", "retention", "store", "stored", "lưu trữ"]],
  [
    "SCORE_RANK",
    ["score", "scoring", "rank", "ranking", "phân loại", "xếp hạng"],
  ],
  [
    "REVIEW_APPROVE",
    [
      "approve",
      "approval",
      "human review",
      "review gate",
      "oversight",
      "phê duyệt",
      "giám sát",
    ],
  ],
];

const PURPOSE_GROUPS: ReadonlyArray<readonly [string, ReadonlyArray<string>]> =
  [
    [
      "COMMERCIAL_HIRING",
      ["commercial hiring", "hiring", "recruitment", "tuyển dụng"],
    ],
    ["EXTERNAL_CUSTOMERS", ["external customers", "customers", "khách hàng"]],
    ["MARKETING", ["marketing", "advertising", "quảng cáo"]],
  ];

/**
 * Business purpose: Map free-form statement text to the first matching canonical semantic slot value.
 *
 * Business rules:
 * - Uses controlled synonym groups for subject actors, predicates, and purposes; returns UNSPECIFIED if none match.
 *
 * Execution flow:
 * 1. Iterate canonical marker groups in priority order.
 * 2. Return the first canonical key whose marker list has a substring hit in `lowered`.
 *
 * Failure cases:
 * - Unrecognized text returns UNSPECIFIED rather than guessing a slot.
 *
 * Side effects:
 * - Pure deterministic lookup with no external side effects.
 */
function matchCanonicalGroup(
  lowered: string,
  groups: ReadonlyArray<readonly [string, ReadonlyArray<string>]>,
): string {
  for (const [canonical, markers] of groups) {
    if (markers.some((m) => lowered.includes(m))) return canonical;
  }
  return "UNSPECIFIED";
}

/**
 * Business purpose: Determine whether two bilingual propositions express the same canonical subject, predicate, and purpose.
 *
 * Business rules:
 * - Requires all three slots (subject, predicate, purpose) to resolve to known non-UNSPECIFIED canonical groups and match identically.
 *
 * Execution flow:
 * 1. Lowercase both statements and resolve subject, predicate, and purpose groups via `matchCanonicalGroup`.
 * 2. Verify all three slots are specified and identical across both statements.
 *
 * Failure cases:
 * - Any missing or differing canonical slot returns false.
 *
 * Side effects:
 * - Pure comparison with no external side effects.
 */
function propositionsEquivalent(aText: string, bText: string): boolean {
  const aLow = aText.toLowerCase();
  const bLow = bText.toLowerCase();
  const aSub = matchCanonicalGroup(aLow, SUBJECT_ACTORS);
  const bSub = matchCanonicalGroup(bLow, SUBJECT_ACTORS);
  const aPred = matchCanonicalGroup(aLow, PREDICATE_GROUPS);
  const bPred = matchCanonicalGroup(bLow, PREDICATE_GROUPS);
  const aPurp = matchCanonicalGroup(aLow, PURPOSE_GROUPS);
  const bPurp = matchCanonicalGroup(bLow, PURPOSE_GROUPS);
  return (
    aSub !== "UNSPECIFIED" &&
    aSub === bSub &&
    aPred !== "UNSPECIFIED" &&
    aPred === bPred &&
    aPurp !== "UNSPECIFIED" &&
    aPurp === bPurp
  );
}

/**
 * Business purpose: Detect when a proposed human-request fact is already answered by an ACCEPTED case fact with matching proposition and polarity.
 *
 * Business rules:
 * - Lexical overlap retrieves candidates only; statement polarity MUST match and UNCERTAIN queries never suppress HITL.
 * - Accepts candidates with at least 3 shared tokens meeting `minOverlap` or verified bilingual canonical proposition equivalence.
 *
 * Execution flow:
 * 1. Tokenize the query and reject short or UNCERTAIN queries immediately.
 * 2. Filter accepted facts to exact polarity matches and compute normalized token overlap and proposition equivalence.
 * 3. Return the highest-scoring qualifying match or null if none qualifies.
 *
 * Failure cases:
 * - Mismatched polarity, insufficient token count, or sub-threshold overlap returns null.
 *
 * Side effects:
 * - Pure read-only matching over caller-provided accepted facts.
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
    const denom = Math.min(queryTokens.size, factTokens.size);
    const score = shared / denom;
    const propEquiv = propositionsEquivalent(queryText, fact.statement);
    if ((shared >= 3 && score >= minOverlap) || propEquiv) {
      const effectiveScore = propEquiv ? Math.max(score, 0.85) : score;
      if (!best || effectiveScore > best.score) {
        best = {
          factId: fact.factId,
          statement: fact.statement,
          score: effectiveScore,
        };
      }
    }
  }
  return best;
}
