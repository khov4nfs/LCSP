import { sha256Hex } from "../../domain/domain-ids.js";
import {
  DISCOVERY_GAP_REASONS,
  DISCOVERY_REACHABILITY_STATES,
  DISCOVERY_RULE_CANDIDATE_STATES,
  computeRepositoryDiscoveryDigest,
  repositoryDiscoverySchema,
  type RepositoryDiscovery,
  type SubmitRepositoryDiscovery,
} from "@lcsp/contracts/assessment-domain";

const MAX_CANDIDATES = 10_000;
const MAX_STRING_LEAVES = 500;
const MAX_MATCHED_TERMS = 100;
// Apply the existing candidate range cap after ranking; the full set still informs coverage.
const MAX_SUPPORTING_RANGES = 1_000;
const MAX_RULE_RELEVANCE_PER_RANGE = 1_000;
// Each relevance entry carries its own explanation (about 2 KB). Unbounded across a large repository the
// artifact exceeds the longest string Node can serialize, and discovery completion fails.
const MAX_TOTAL_RANGE_RELEVANCE = 20_000;

/** Narrow, controlled engineering synonyms for candidate prioritization only.
 * These terms never establish applicability, evidence acceptance, or compliance.
 * Generic UI words such as "remove" must not become legal deletion claims.
 */
const MATCH_ENGINEERING_ALIASES: Readonly<Record<string, string>> = {
  deletion: "delete",
  deletions: "delete",
  deleting: "delete",
  deleted: "delete",
  erasure: "delete",
  erase: "delete",
  erased: "delete",
  purge: "delete",
  purged: "delete",
  purging: "delete",
  expiry: "expire",
  expiration: "expire",
  expired: "expire",
  expires: "expire",
  expiring: "expire",
  // Semantic engineering aliases for autonomous rule candidate prioritization (Task 06)
  oversight: "review",
  supervision: "review",
  approval: "review",
  logging: "log",
  logs: "log",
  telemetry: "log",
  audit: "log",
  anonymize: "privacy",
  anonymization: "privacy",
  redact: "privacy",
  redaction: "privacy",
  masking: "privacy",
  disclosure: "transparency",
  watermark: "transparency",
  labeling: "transparency",
};

const MATCH_STOP_WORDS = new Set([
  "about",
  "against",
  "application",
  "assessment",
  "based",
  "business",
  "candidate",
  "code",
  "compliance",
  "condition",
  "data",
  "evidence",
  "from",
  "have",
  "into",
  "legal",
  "model",
  "must",
  "need",
  "provide",
  "required",
  "requirement",
  "rule",
  "service",
  "should",
  "source",
  "supporting",
  "system",
  "that",
  "their",
  "this",
  "using",
  "with",
]);

export type DiscoveryRuleMatchRule = {
  assessmentRuleId: string;
  assessmentRuleVersion: string;
  concept: string;
  applicabilityGuidance: string;
  criteria: unknown;
  contract: unknown;
  ordinal: number;
};

export type DiscoveryRuleMatchFact = {
  factId: string;
  statement: string;
};

type JsonRecord = Record<string, unknown>;

/**
 * Business purpose: Safely expose named engineering fields from persisted rule JSON without trusting its runtime shape.
 *
 * Business rules:
 * - Only plain non-array objects may supply named rule fields.
 * - Malformed or scalar JSON contributes no match input and never broadens candidate scope.
 *
 * Execution flow:
 * 1. Check that the value is a non-null object.
 * 2. Exclude arrays from the record shape.
 * 3. Return the record or an empty object.
 *
 * Failure cases:
 * - Unexpected JSON shapes resolve to an empty record rather than throwing or inventing semantics.
 *
 * Side effects:
 * - Pure runtime narrowing with no persistence or assessment-state changes.
 */
function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : {};
}

/**
 * Business purpose: Bound extraction of human-authored strings from nested rule metadata before lexical prioritization.
 *
 * Business rules:
 * - Traversal is capped so malformed or unusually large rule JSON cannot create unbounded work.
 * - Empty strings are discarded and each retained value is capped to the contract-safe length.
 * - Object keys are not treated as evidence because only authored values describe rule intent.
 *
 * Execution flow:
 * 1. Traverse arrays and object values using an explicit stack.
 * 2. Normalize and retain non-empty string leaves.
 * 3. Stop at the configured leaf cap and preserve deterministic traversal order.
 *
 * Failure cases:
 * - Unsupported scalar values are ignored; oversized inputs are conservatively truncated.
 *
 * Side effects:
 * - Pure bounded extraction without database access or legal conclusions.
 */
function collectStringLeaves(value: unknown): string[] {
  const leaves: string[] = [];
  const stack: unknown[] = [value];
  while (stack.length > 0 && leaves.length < MAX_STRING_LEAVES) {
    const current = stack.pop();
    if (typeof current === "string") {
      const trimmed = current.trim();
      if (trimmed) leaves.push(trimmed.slice(0, 1_000));
      continue;
    }
    if (Array.isArray(current)) {
      for (let index = current.length - 1; index >= 0; index -= 1) {
        stack.push(current[index]);
      }
      continue;
    }
    if (current && typeof current === "object") {
      const values = Object.values(current as JsonRecord);
      for (let index = values.length - 1; index >= 0; index -= 1) {
        stack.push(values[index]);
      }
    }
  }
  return leaves;
}

/**
 * Business purpose: Normalize authored technical language into stable terms for deterministic discovery-to-rule comparison.
 *
 * Business rules:
 * - Unicode letters/numbers, camelCase and PascalCase identifiers are tokenized before case folding.
 * - Only narrow engineering aliases are canonicalized; generic assessment words and short tokens are excluded.
 * - Terms are unique and sorted so identical inputs always produce identical candidate artifacts.
 *
 * Execution flow:
 * 1. Split case boundaries in symbols and normalize Unicode accents/casing.
 * 2. Tokenize, canonicalize narrow engineering aliases, and remove generic stop words.
 * 3. Return a sorted unique list.
 *
 * Failure cases:
 * - Empty or punctuation-only text produces no terms and therefore cannot create a candidate.
 *
 * Side effects:
 * - Pure lexical normalization without model calls, persistence, or applicability decisions.
 */
function normalizedTerms(values: readonly string[]): string[] {
  const terms = new Set<string>();
  for (const value of values) {
    for (const token of value
      .replace(/([A-Z])([A-Z][a-z])/gu, "$1 $2")
      .replace(/([a-z0-9])([A-Z][a-z])/gu, "$1 $2")
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/gu)) {
      const canonical = MATCH_ENGINEERING_ALIASES[token] ?? token;
      if (
        canonical.length >= 3 &&
        canonical.length <= 200 &&
        !MATCH_STOP_WORDS.has(canonical)
      ) {
        terms.add(canonical);
      }
    }
  }
  return [...terms].sort((left, right) => left.localeCompare(right));
}

/**
 * Business purpose: Prepare the permitted source-range metadata for comparison with all pinned rules.
 *
 * Business rules:
 * - Only existing scanner metadata contributes match terms.
 * - Use the same tokenization and aliases as rule hints and never inspect raw source.
 *
 * Execution flow:
 * 1. Collect path, symbol, signal type, explanation and technology relevance.
 * 2. Normalize that metadata once into a membership set.
 *
 * Failure cases:
 * - Metadata without usable tokens produces an empty set.
 *
 * Side effects:
 * - Pure normalization without persistence or assessment authorization.
 */
function observedTermsOf(
  range: RepositoryDiscovery["sourceRanges"][number],
): ReadonlySet<string> {
  return new Set(
    normalizedTerms([
      range.path,
      range.symbol ?? "",
      range.signalType,
      range.explanation,
      ...range.technologyRelevance,
    ]),
  );
}

/**
 * Business purpose: Find stable shared technical terms between a rule and one discovery or accepted-fact text surface.
 *
 * Business rules:
 * - Only terms already normalized from the pinned rule may match.
 * - Return every shared term in rule-term order so the rarity score can account for every match.
 *
 * Execution flow:
 * 1. Compare rule terms to the normalized observation set.
 * 2. Return the intersection for scoring and apply output limits only in the relevant projection.
 *
 * Failure cases:
 * - Text with no shared technical terms returns an empty match.
 *
 * Side effects:
 * - Pure comparison without persistence or assessment authorization.
 */
function intersectTerms(
  ruleTerms: readonly string[],
  observed: ReadonlySet<string>,
): string[] {
  return ruleTerms.filter((term) => observed.has(term));
}

/**
 * Business purpose: Prioritize ranges with engineering terms that distinguish their pinned rule.
 *
 * Business rules:
 * - Count each normalized term once per rule, including rules with no repository match.
 * - Rules with no hints do not participate. Rarity influences ordering only.
 *
 * Execution flow:
 * 1. Count eligible rules and each term's document frequency within that rule set.
 * 2. Compute the smoothed inverse-document-frequency weight for every observed rule term.
 *
 * Failure cases:
 * - A rule set without hints returns an empty weight map.
 *
 * Side effects:
 * - Pure calculation without persistence, rule selection, or assessment authorization.
 */
function termWeightsOf(
  ruleTermLists: readonly (readonly string[])[],
): ReadonlyMap<string, number> {
  const frequencies = new Map<string, number>();
  let ruleCount = 0;
  for (const terms of ruleTermLists) {
    // Normalization has already deduplicated each list, so repeated hints cannot inflate frequency.
    if (terms.length === 0) continue;
    ruleCount += 1;
    for (const term of terms) {
      frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    }
  }
  return new Map(
    [...frequencies].map(([term, frequency]) => [
      term,
      Math.log((ruleCount + 1) / (frequency + 1)) + 1,
    ]),
  );
}

/**
 * Business purpose: Resolve equal-ranking text keys consistently across worker locale settings.
 *
 * Business rules:
 * - Compare canonical path strings, identifiers, and terms in exact string order.
 *
 * Execution flow:
 * 1. Return the relative comparison result, preserving equality for identical strings.
 *
 * Failure cases:
 * - Equal keys defer to the caller's next tie-breaker.
 *
 * Side effects:
 * - Pure ordering without mutating artifacts.
 */
function compareRankingText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Business purpose: Enrich a verified repository discovery artifact with explainable, non-authoritative rule investigation candidates.
 *
 * Business rules:
 * - Candidate matching uses only the pinned rules supplied by the API, verified discovery metadata, and ACCEPTED case facts supplied by the caller.
 * - A rule requires a technical source/use-case match; accepted facts may support but never create a candidate alone.
 * - Missing matches never produce NOT_SELECTED, and this matcher never emits SELECTED, RECOMMENDED, applicability, or compliance outcomes.
 * - Coverage gaps, unresolved reachability, and rule conditions force NEEDS_CONTEXT; only accepted, scoped FactNeeds may satisfy a scanner question.
 * - Every candidate retains authorizesAssessment=false regardless of question resolution.
 * - Rule relevance is an investigation priority only and is bounded per source range and across the artifact,
 *   shared evenly between ranges.
 * - Supporting ranges rank by total shared-term rarity, then path, line and ID. Use-case-only ranges have zero score.
 * - Keep the full matched range and use-case sets for state and relevance before capping the candidate's references.
 *
 * Execution flow:
 * 1. Extract explicit engineering fields from each pinned rule and normalize their technical terms.
 * 2. Normalize each source range once and reuse its terms as rules match ranges, use cases and accepted facts.
 * 3. Rank candidate references before capping them and attach the existing rule relevance to all supporting ranges.
 * 4. Record truncation as an explicit coverage gap, then normalize the artifact through the stored discovery contract.
 * 5. Recompute the immutable content digest and discovery identity from that normalized artifact, so the digest covers exactly the persisted content that every later read re-verifies (the contract trims strings, e.g. a 1,000-character rule text cut at a space).
 *
 * Failure cases:
 * - Rules without a technical source/use-case match are omitted without a negative legal inference.
 * - Oversized candidate sets are truncated with an INCOMPLETE_COVERAGE gap instead of silently excluding rules.
 * - A schema-invalid enriched artifact throws and is not persisted.
 *
 * Side effects:
 * - Pure in-memory enrichment; it does not authorize audit scope, accept facts/evidence, mutate rules, or write persistence.
 */
export function buildRepositoryDiscoveryRuleCandidates(input: {
  discovery: SubmitRepositoryDiscovery;
  rules: readonly DiscoveryRuleMatchRule[];
  acceptedFacts: readonly DiscoveryRuleMatchFact[];
  resolvedQuestions?: readonly { useCaseId: string; questionDigest: string }[];
}): RepositoryDiscovery {
  const rangeById = new Map(
    input.discovery.sourceRanges.map((range) => [range.rangeId, range]),
  );
  // Pair metadata with its terms once so every rule sees the original observation without repeating tokenization.
  const observedRanges = input.discovery.sourceRanges.map((range) => ({
    range,
    terms: observedTermsOf(range),
  }));
  const rangeRelevance = new Map<
    string,
    RepositoryDiscovery["sourceRanges"][number]["ruleRelevance"]
  >();
  const resolvedQuestionKeys = new Set(
    (input.resolvedQuestions ?? []).map(
      (question) => `${question.useCaseId}:${question.questionDigest}`,
    ),
  );
  const candidates: RepositoryDiscovery["ruleCandidates"] = [];
  const relevancePerRange = Math.max(
    1,
    Math.min(
      MAX_RULE_RELEVANCE_PER_RANGE,
      Math.floor(
        MAX_TOTAL_RANGE_RELEVANCE /
          Math.max(1, input.discovery.sourceRanges.length),
      ),
    ),
  );
  let candidateTruncated = false;
  let rangeRelevanceTruncated = false;

  const orderedRules = [...input.rules].sort(
    (left, right) =>
      left.ordinal - right.ordinal ||
      left.assessmentRuleId.localeCompare(right.assessmentRuleId),
  );

  // Prepare the whole pinned rule set first because non-matching rules still affect term rarity.
  const preparedRules = orderedRules.map((rule) => {
    const contract = asRecord(rule.contract);
    const engineeringValues = collectStringLeaves([
      contract.keywords,
      contract.commonApis,
      contract.commonLibraries,
      contract.patterns,
      contract.graphQueries,
      contract.investigationGoals,
      contract.requiredEvidence,
      contract.supportingEvidence,
      contract.negativeEvidence,
      contract.criteria,
      rule.criteria,
      rule.concept,
    ]);
    return { rule, contract, ruleTerms: normalizedTerms(engineeringValues) };
  });
  const termWeights = termWeightsOf(
    preparedRules.map(({ ruleTerms }) => ruleTerms),
  );

  for (const { rule, contract, ruleTerms } of preparedRules) {
    if (candidates.length >= MAX_CANDIDATES) {
      candidateTruncated = true;
      break;
    }
    if (ruleTerms.length === 0) continue;

    const matchedTermSet = new Set<string>();
    const relevanceTermSet = new Set<string>();
    const directRangeScores = new Map<string, number>();
    const supportingUseCaseIds = new Set<string>();

    for (const { range, terms: observed } of observedRanges) {
      const terms = intersectTerms(ruleTerms, observed);
      if (terms.length === 0) continue;
      let score = 0;
      for (const [index, term] of terms.entries()) {
        matchedTermSet.add(term);
        score += termWeights.get(term) ?? 0;
        // Preserve the previous per-observation term cap in source-range relevance explanations.
        if (index < MAX_MATCHED_TERMS) relevanceTermSet.add(term);
      }
      directRangeScores.set(range.rangeId, score);
      for (const useCaseId of range.useCaseIds) {
        supportingUseCaseIds.add(useCaseId);
      }
    }

    for (const useCase of input.discovery.aiUseCases) {
      const terms = intersectTerms(
        ruleTerms,
        new Set(
          normalizedTerms([useCase.name, useCase.providerOrFramework ?? ""]),
        ),
      );
      if (terms.length === 0) continue;
      supportingUseCaseIds.add(useCase.useCaseId);
      for (const [index, term] of terms.entries()) {
        matchedTermSet.add(term);
        if (index < MAX_MATCHED_TERMS) relevanceTermSet.add(term);
      }
    }

    if (matchedTermSet.size === 0) continue;

    const supportingRangeIds = new Set(directRangeScores.keys());
    for (const useCase of input.discovery.aiUseCases) {
      if (!supportingUseCaseIds.has(useCase.useCaseId)) continue;
      for (const rangeId of [
        ...useCase.invocationRangeIds,
        ...useCase.inputRangeIds,
        ...useCase.outputRangeIds,
        ...useCase.controlRangeIds,
      ]) {
        if (rangeById.has(rangeId)) supportingRangeIds.add(rangeId);
      }
    }

    const supportingFacts = input.acceptedFacts.filter(
      (fact) =>
        intersectTerms(ruleTerms, new Set(normalizedTerms([fact.statement])))
          .length > 0,
    );
    const unresolvedConditions = collectStringLeaves(
      contract.unresolvedConditions,
    ).slice(0, 100);
    const applicabilityElements = collectStringLeaves([
      rule.applicabilityGuidance,
      contract.applicabilityGuidance,
    ]).slice(0, 100);
    const relevantRanges = [...supportingRangeIds]
      .map((rangeId) => rangeById.get(rangeId))
      .filter((range) => range !== undefined);
    const unresolvedUseCase = input.discovery.aiUseCases.some(
      (useCase) =>
        supportingUseCaseIds.has(useCase.useCaseId) &&
        useCase.unresolvedQuestions.some(
          (question) =>
            !resolvedQuestionKeys.has(
              `${useCase.useCaseId}:${sha256Hex(question)}`,
            ),
        ),
    );
    const incompleteCoverage =
      input.discovery.knownGaps.length > 0 ||
      input.discovery.unresolvedCalls.length > 0 ||
      input.discovery.unsupportedLanguages.length > 0 ||
      input.discovery.resourceLedger.coverageImpact.truncated ||
      relevantRanges.some(
        (range) =>
          range.reachability !== DISCOVERY_REACHABILITY_STATES.confirmed ||
          range.unresolvedEdges.length > 0 ||
          range.coverageGaps.length > 0,
      );
    const state =
      unresolvedConditions.length > 0 || unresolvedUseCase || incompleteCoverage
        ? DISCOVERY_RULE_CANDIDATE_STATES.needsContext
        : DISCOVERY_RULE_CANDIDATE_STATES.candidate;
    const matchedTerms = [...matchedTermSet]
      .sort(
        (left, right) =>
          (termWeights.get(right) ?? 0) - (termWeights.get(left) ?? 0) ||
          compareRankingText(left, right),
      )
      .slice(0, MAX_MATCHED_TERMS);
    // Rank the projection after coverage checks so lower-ranked observations still inform state.
    const rankedRangeIds = relevantRanges
      .sort(
        (left, right) =>
          (directRangeScores.get(right.rangeId) ?? 0) -
            (directRangeScores.get(left.rangeId) ?? 0) ||
          compareRankingText(left.path, right.path) ||
          left.startLine - right.startLine ||
          compareRankingText(left.rangeId, right.rangeId),
      )
      .slice(0, MAX_SUPPORTING_RANGES)
      .map((range) => range.rangeId);
    const evidenceNeed = collectStringLeaves(contract.requiredEvidence)[0];
    const limitations = [
      "Deterministic engineering relevance prioritizes investigation; it is not a legal applicability or compliance conclusion.",
      "Legal actor, operational scope, conditions, and exceptions still require governed assessment evidence.",
      ...(incompleteCoverage
        ? [
            "Repository coverage, reachability, or call resolution is incomplete; missing source matches cannot establish absence.",
          ]
        : []),
    ];
    const rationale =
      `Pinned rule engineering terms (${matchedTerms.join(", ")}) matched ${supportingRangeIds.size} discovery range(s), ${supportingUseCaseIds.size} AI use case(s), and ${supportingFacts.length} accepted fact(s). This candidate only prioritizes governed investigation.`.slice(
        0,
        4_000,
      );

    candidates.push({
      assessmentRuleId: rule.assessmentRuleId,
      assessmentRuleVersion: rule.assessmentRuleVersion,
      state,
      // Range iteration may discover the same linked use cases in a different order.
      supportingUseCaseIds: [...supportingUseCaseIds].sort().slice(0, 500),
      supportingRangeIds: rankedRangeIds,
      supportingFactIds: supportingFacts
        .map((fact) => fact.factId)
        .slice(0, 500),
      matchedTerms,
      applicabilityElements,
      unresolvedConditions,
      rationale,
      limitations,
      authorizesAssessment: false,
    });

    const relevanceTerms = [...relevanceTermSet]
      .sort((left, right) => left.localeCompare(right))
      .slice(0, MAX_MATCHED_TERMS);
    // Reuse the existing unranked explanation throughout the full supporting set.
    const relevanceRationale =
      `Matched rule engineering terms: ${relevanceTerms.join(", ")}. This is an investigation priority, not a legal conclusion.`.slice(
        0,
        2_000,
      );
    for (const rangeId of supportingRangeIds) {
      const current = rangeRelevance.get(rangeId) ?? [];
      if (current.length >= relevancePerRange) {
        rangeRelevanceTruncated = true;
        continue;
      }
      current.push({
        assessmentRuleId: rule.assessmentRuleId,
        evidenceNeed: evidenceNeed ?? null,
        rationale: relevanceRationale,
      });
      rangeRelevance.set(rangeId, current);
    }
  }

  const matchingTruncated = candidateTruncated || rangeRelevanceTruncated;
  const truncationGap = matchingTruncated
    ? [
        {
          path: "",
          reason: DISCOVERY_GAP_REASONS.incompleteCoverage,
          detail:
            "Rule-candidate or per-range relevance matching reached a contract limit; remaining pinned rules require explicit investigation.",
        },
      ]
    : [];
  const knownGaps = matchingTruncated
    ? [...input.discovery.knownGaps.slice(0, 1_999), ...truncationGap]
    : input.discovery.knownGaps;
  const enrichedWithoutIdentity = {
    ...input.discovery,
    sourceRanges: input.discovery.sourceRanges.map((range) => ({
      ...range,
      ruleRelevance: rangeRelevance.get(range.rangeId) ?? [],
    })),
    ruleCandidates: candidates,
    knownGaps,
    resourceLedger: {
      ...input.discovery.resourceLedger,
      coverageImpact: {
        ...input.discovery.resourceLedger.coverageImpact,
        knownGapCount: Math.min(2_000, knownGaps.length),
        truncated:
          input.discovery.resourceLedger.coverageImpact.truncated ||
          matchingTruncated,
      },
    },
  } satisfies Omit<RepositoryDiscovery, "contentDigest" | "discoveryId">;
  // Why: the contract transforms values (it trims strings), so a digest of the pre-parse object can differ
  // from the stored artifact and every later read would reject it as tampered.
  // How: normalize first (the submitted identity only satisfies the schema; the digest ignores it), then hash.
  const normalized = repositoryDiscoverySchema.parse({
    ...enrichedWithoutIdentity,
    contentDigest: input.discovery.contentDigest,
    discoveryId: input.discovery.discoveryId,
  });
  const contentDigest = computeRepositoryDiscoveryDigest(normalized);
  // The generated SHA-256 fits both validated identity fields. Reuse the parsed payload to avoid validating every enriched range twice.
  return {
    ...normalized,
    contentDigest,
    discoveryId: contentDigest,
  };
}
