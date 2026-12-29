import {
  APPLICABILITY_CONDITION_LOGIC,
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_BASIS_FINDINGS,
  RULE_DECISION_BASIS_KINDS,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_GAP_KINDS,
  RULE_DECISION_GAP_SOURCES,
  RULE_DECISION_REFERENCE_TYPES,
  ruleDecisionReferences,
  type ApplicabilityConditionLogic,
  type RuleDecision,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_SCOPE,
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_FACT_AUTHORITIES,
  ASSESSMENT_RECORD_STATES,
  DECISION_VALIDATION_FAILURE_CODES,
  searchCoverageEvidenceRequestSchema,
  type DecisionValidationFailureCode,
} from "@lcsp/contracts/assessment-domain";

export interface DecisionValidationFailure {
  code: DecisionValidationFailureCode;
  ref: string;
}

export interface DecisionValidationContext {
  caseRevision: number;
  /** Permits an older immutable decision only after the caller has verified its exact normalized dependency graph. */
  allowHistoricalCaseRevision?: boolean;
  pins: {
    ruleSetVersionId: string;
    repositorySnapshotId: string;
    repositoryCommit: string;
    /** Proof of the complete pinned repository set; absent only for contexts built before the set existed. */
    repositorySetDigest?: string;
    /** Every pinned repository; evidence may belong to any of them. Defaults to the single scalar pin. */
    repositories?: ReadonlyArray<{
      repositoryKey: string;
      repositoryCommit: string;
    }>;
  };
  /** The pinned rule set's AssessmentRule, or null when the ID is not in it. */
  rule: {
    assessmentRuleId: string;
    assessmentRuleVersion: string;
    criterionIds: ReadonlySet<string>;
    /** Pinned hints are used for search provenance only, never to create a legal duty. */
    investigationFocus?: ReadonlyMap<string, string>;
    /** LegalRequirement IDs linked to the rule (and their directly related context rules). */
    legalContextIds: ReadonlySet<string>;
    /**
     * How many applicability elements each LINKED LegalRequirement declares, per kind. These lists
     * are authored from the legal source; the validator only counts and indexes them.
     */
    declaredElements: DeclaredElements;
  } | null;
  evidence: ReadonlyMap<
    string,
    {
      state: string;
      repositoryCommit: string;
      /** Null for evidence not bound to one repository (for example a human answer). */
      repositoryKey?: string | null;
      type: string;
      payload: unknown;
    }
  >;
  facts: ReadonlyMap<
    string,
    {
      state: string;
      caseRevision: number;
      authority: string;
      evidenceIds: readonly string[];
    }
  >;
}

/**
 * Business purpose: Decide whether a piece of evidence was gathered from one of the repositories this
 * assessment is pinned to, so conclusions never rest on code from an unpinned commit.
 * Business rules:
 * - Evidence belongs to the set when its commit equals the commit of a pinned repository.
 * - Evidence bound to a repository key must match that repository's own commit, so a commit pinned for one
 *   repository cannot vouch for another; evidence without a key (older rows, human answers) matches by commit.
 * - A context without a recorded set is treated as a set of one: its scalar pinned commit.
 * Execution flow:
 * 1. Resolve the pinned repositories, defaulting to the single scalar pin.
 * 2. Accept when any pinned repository matches the evidence commit and, when present, its key.
 * Failure cases:
 * - A commit or key outside the set returns false; the caller records EVIDENCE_PIN_MISMATCH.
 * Side effects:
 * - None; pure comparison.
 */
export function evidenceBelongsToPinnedSet(
  evidence: { repositoryCommit: string; repositoryKey?: string | null },
  pins: {
    repositoryCommit: string;
    repositories?: ReadonlyArray<{
      repositoryKey: string | null;
      repositoryCommit: string;
    }>;
  },
): boolean {
  const repositories = pins.repositories ?? [
    { repositoryKey: null, repositoryCommit: pins.repositoryCommit },
  ];
  return repositories.some(
    (repository) =>
      repository.repositoryCommit === evidence.repositoryCommit &&
      (evidence.repositoryKey == null ||
        repository.repositoryKey === evidence.repositoryKey),
  );
}

// Apply the same rule/criterion boundary as Assessment Root on direct writes
// and reuse. Version-specific legal IDs change when the library is repinned.
const operationalCriteria: Readonly<Record<string, ReadonlySet<string>>> = {
  "check-system-log-retention": new Set(["system-log-effective-retention"]),
  "check-ip-identification": new Set(["ip-attributable", "ip-captured"]),
  "check-user-record-retention": new Set([
    "records-captured",
    "records-kept-after-termination",
  ]),
  "check-backup": new Set(["backup-defined", "backup-protected-restorable"]),
  "check-data-localization": new Set(["storage-in-vietnam"]),
  "check-security-monitoring": new Set(["monitoring-alerting"]),
  "check-block-remove-capability": new Set([
    "block-share-and-delete",
    "remove-service-or-app",
  ]),
  "check-delete-on-purpose-completed": new Set(["delete-on-purpose-completed"]),
  "check-notify-cannot-delete": new Set(["notify-cannot-delete"]),
  "check-collect-with-consent": new Set(["collect-with-consent"]),
  "check-retention": new Set(["retention-defined", "retention-enforced"]),
  "check-handle-withdraw-restrict": new Set([
    "withdraw-applied",
    "withdraw-propagated",
  ]),
};

// Legacy proposals can omit businessFact. These cues identify unresolved operational
// claims, never a verdict. Legal interpretation and code-only controls stay with Root.
const assumption = /^(?:assumption|giả định|giả sử|presumption)\s*:/iu;
// Scope assumptions also occur after a supported statement about the software.
// A language or a web interface cannot establish the operator's actual market.
const assumedTerritory =
  /(?:assumption|assumed?|presumption|giả định|giả sử).{0,140}(?:vietnam|việt nam|territor|geograph|markets?\b|lãnh thổ|thị trường)|(?:territor|geograph|markets?\b|lãnh thổ|thị trường|việt nam|vietnam).{0,80}(?:assumption|assumed|giả định|giả sử)/isu;
const businessUse =
  /business (?:use|decision|workflow)|who (?:uses|receives|reviews)|intended (?:use|audience)|actual (?:use|workflow)|public (?:administration|services?)|healthcare|education|high[- ]risk|lĩnh vực|y tế|giáo dục|quản lý nhà nước|dịch vụ công|rủi ro cao|mục đích sử dụng|đối tượng sử dụng|ai (?:sử dụng|nhận kết quả)|quy trình thực tế/iu;
// Guard against misclassifying a concrete operator question as a failed source lookup.
// Keep statutory thresholds and repository-only searches with Root.
const deploymentGap =
  /(?:actual|effective|production|deployed|configured|external) (?:\w+ ){0,4}(?:retention|backup|storage region|cloud provider|log rotation)|how long .{0,90}(?:retained|kept)|(?:retention|retained|kept).{0,70}(?:in production|after (?:account|termination))|(?:thời (?:hạn|gian) lưu|lưu (?:giữ|trữ)).{0,120}(?:thực tế|đang áp dụng|sau khi|trên máy chủ|môi trường triển khai)|(?:chính sách|quy trình) (?:sao lưu|xoay vòng|xóa) thực tế/iu;
// Container packaging and a missing SDK are only leads. Recheck these claims on reuse too.
const cloudInference = /cloud|đám mây/iu;
const infrastructureClue =
  /container|docker|postgres|object stor|lưu trữ đối tượng|không (?:thấy|có|tìm thấy) cấu hình|no cloud config|no .{0,40}(?:sdk|manifest)|hợp đồng.{0,60}(?:cloud|đám mây)|cloud (?:contract|agreement)/iu;
const notice =
  /disclos|disclaimer|user notice|inform(?:ed)? users|thông báo|nhận biết|nhãn ai/iu;
const optionalChannel =
  /optional|configurable|depends on|opening_statement|no (?:fixed|mandatory)|tùy chọn|tuỳ chọn|phụ thuộc|không có.{0,60}cố định/iu;

/**
 * Business purpose: Keep a business dependency attached to its exact finding.
 * Business rules:
 * - Only a current human fact cited here can settle an external dependency. Source-derived
 *   facts and citations on sibling criteria have no authority over an operator's choices.
 * Execution flow:
 * 1. Resolve this finding's fact references against server-owned authority and revision.
 * 2. Leave evidence provenance and pin validation to the normal reference pass.
 * Failure cases:
 * - Missing, invalidated or future answers leave the dependency unresolved.
 * Side effects:
 * - Pure read of the transaction snapshot.
 */
function hasCustomerFact(
  references: RuleDecision["references"],
  context: DecisionValidationContext,
): boolean {
  return references.some((reference) => {
    if (reference.type !== RULE_DECISION_REFERENCE_TYPES.CONFIRMED_FACT)
      return false;
    const fact = context.facts.get(reference.factId);
    return (
      fact?.state === ASSESSMENT_RECORD_STATES.ACCEPTED &&
      fact.authority === ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED &&
      fact.caseRevision <= context.caseRevision
    );
  });
}

/**
 * Business purpose: Prevent a complete search of one feature from closing unrelated gaps.
 * Business rules:
 * - An investigation attempt must identify a real query from this criterion's own receipt.
 * - For descriptive criteria the same query must also touch the pinned topic or locate
 *   a separately cited source range. Shared and multilingual searches remain reusable.
 * Execution flow:
 * 1. Normalize the pinned topic and the stated attempts.
 * 2. Match an executed query to both the attempt and the topic or source.
 * Failure cases:
 * - Empty searches, generic directory listings and unrelated receipts do not cover a gap.
 * Side effects:
 * - Pure read of the supplied evidence. No extra model or database calls.
 */
function coversGap(
  criterion: RuleDecision["criteria"][number],
  context: DecisionValidationContext,
): boolean {
  const attempts = criterion.gap!.attempts.map((a) =>
    a.normalize().toLowerCase(),
  );
  const topic = [
    criterion.criterionId,
    context.rule?.investigationFocus?.get(criterion.criterionId),
  ]
    .join(" ")
    .normalize()
    .toLowerCase();
  const words = new Set(topic.match(/[\p{L}]{3,}/gu) ?? []);
  const records = criterion.references.flatMap((ref) =>
    ref.type === RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE
      ? (context.evidence.get(ref.evidenceId) ?? [])
      : [],
  );
  // Equal filenames across pinned repositories or unrelated lines in one file
  // cannot connect an otherwise unrelated query to this criterion.
  const spans = records.flatMap((record) => {
    if (record.type !== ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE) return [];
    const span = record.payload as {
      path?: string;
      startLine?: number;
      endLine?: number;
    } | null;
    if (!span?.path || !span.startLine || !span.endLine) return [];
    return [
      {
        key: record.repositoryKey ?? null,
        path: span.path,
        start: span.startLine,
        end: span.endLine,
      },
    ];
  });
  for (const record of records) {
    if (record.type !== ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE) continue;
    const parsed = coveragePayloadSchema.safeParse(record.payload);
    if (!parsed.success) continue;
    for (const row of parsed.data.queries) {
      const query = row.query.normalize().trim().toLowerCase();
      if (!/\p{L}{2}/u.test(query) || !attempts.some((a) => a.includes(query)))
        continue;
      if (
        !words.size ||
        query.match(/\p{L}{3,}/gu)?.some((word) => words.has(word)) ||
        row.matches?.some((hit) =>
          spans.some(
            (span) =>
              hit.startLine !== undefined &&
              span.key === (record.repositoryKey ?? null) &&
              hit.path === span.path &&
              hit.startLine <= span.end &&
              (hit.endLine ?? hit.startLine) >= span.start,
          ),
        )
      )
        return true;
    }
  }
  return false;
}

// Both relevance and completeness read the same immutable receipt shape.
const coveragePayloadSchema = searchCoverageEvidenceRequestSchema.omit({
  type: true,
  repositoryCommit: true,
});

/**
 * Business purpose: Gate Root-authored decisions against the authoritative Customer case.
 * Business rules:
 * - Rule identity/version, repository/source pins, criteria and accepted evidence/fact references must match the persisted authority.
 * - A decision revision normally matches the current case; an older revision is accepted only when the caller has independently verified its complete normalized dependency graph.
 * - A missing operator answer stays open even when another fact or a complete search was cited.
 * - A NOT_DETERMINED criterion is the auditor's conclusion that bounded investigation could not settle it; it must cite recorded search coverage, so an abstention always carries proof that the search happened.
 * Execution flow:
 * 1. Check exact identities, applicability-basis structure, the search coverage behind every undetermined
 *   criterion and all referenced evidence and facts, collecting individual validation failures.
 * Failure cases:
 * - Missing, stale, rejected or incomplete references produce typed failures; an undetermined criterion without
 *   a search-coverage reference produces ABSTENTION_COVERAGE_REQUIRED against the criterion ID.
 * Side effects:
 * - None; the stored case and model-authored conclusions remain unchanged.
 *   DETERMINISTIC_GUARD: Applicability, compliance, rationale and factual sufficiency remain
 *   decisions of the Root rather than this structural validator.
 */
export function validateRuleDecision(
  decision: RuleDecision,
  context: DecisionValidationContext,
): DecisionValidationFailure[] {
  const failures: DecisionValidationFailure[] = [];
  const fail = (code: DecisionValidationFailureCode, ref: string) =>
    failures.push({ code, ref });

  if (!context.rule) {
    fail(
      DECISION_VALIDATION_FAILURE_CODES.UNKNOWN_ASSESSMENT_RULE,
      decision.assessmentRuleId,
    );
  } else {
    if (context.rule.assessmentRuleVersion !== decision.assessmentRuleVersion) {
      fail(
        DECISION_VALIDATION_FAILURE_CODES.ASSESSMENT_RULE_VERSION_MISMATCH,
        decision.assessmentRuleId,
      );
    }
    for (const legal of decision.legalContextRefs) {
      if (!context.rule.legalContextIds.has(legal.legalContextId)) {
        fail(
          DECISION_VALIDATION_FAILURE_CODES.UNKNOWN_LEGAL_CONTEXT,
          legal.legalContextId,
        );
      }
    }
    if (decision.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE) {
      const submitted = new Set(decision.criteria.map((c) => c.criterionId));
      for (const required of context.rule.criterionIds) {
        if (!submitted.has(required)) {
          fail(DECISION_VALIDATION_FAILURE_CODES.CRITERIA_INCOMPLETE, required);
        }
      }
      for (const criterionId of submitted) {
        if (!context.rule.criterionIds.has(criterionId)) {
          fail(
            DECISION_VALIDATION_FAILURE_CODES.UNKNOWN_CRITERION,
            criterionId,
          );
        }
      }
    }
  }

  if (decision.ruleSetVersionId !== context.pins.ruleSetVersionId) {
    fail(
      DECISION_VALIDATION_FAILURE_CODES.RULE_SET_PIN_MISMATCH,
      decision.ruleSetVersionId,
    );
  }
  if (
    decision.repositorySnapshotId !== context.pins.repositorySnapshotId ||
    decision.repositoryCommit !== context.pins.repositoryCommit
  ) {
    fail(
      DECISION_VALIDATION_FAILURE_CODES.REPOSITORY_PIN_MISMATCH,
      decision.repositorySnapshotId,
    );
  }
  if (
    decision.caseRevision !== context.caseRevision &&
    !(
      context.allowHistoricalCaseRevision === true &&
      decision.caseRevision < context.caseRevision
    )
  ) {
    fail(
      DECISION_VALIDATION_FAILURE_CODES.CASE_REVISION_STALE,
      String(decision.caseRevision),
    );
  }
  if (decision.scopeId !== ASSESSMENT_DECISION_SCOPE) {
    fail(DECISION_VALIDATION_FAILURE_CODES.UNKNOWN_SCOPE, decision.scopeId);
  }

  if (context.rule) {
    validateApplicabilityBasis(decision, context.rule.declaredElements, fail);
  }

  // Never ask about an unused alternative. An independent refutation or a separately
  // established ANY branch can settle applicability without that customer's input.
  for (const row of decision.applicabilityBasis ?? []) {
    const declared = context.rule?.declaredElements.get(row.legalRequirementId);
    const assumed =
      assumedTerritory.test(row.rationale) ||
      (assumption.test(row.rationale.trim()) &&
        businessUse.test(row.rationale));
    // A supported alternative can still settle ANY. Enforce the same authority on that branch.
    const cloudClaim =
      cloudInference.test(row.rationale) &&
      infrastructureClue.test(row.rationale);
    if (
      !(row.businessFact || assumed || cloudClaim) ||
      hasCustomerFact(row.references, context)
    )
      continue;
    if (
      row.kind === RULE_DECISION_BASIS_KINDS.APPLICABILITY_CONDITION &&
      declared?.conditionLogic === APPLICABILITY_CONDITION_LOGIC.ANY &&
      // A pinned mandatory condition remains necessary even under ANY.
      !declared.materialConditionIndices?.includes(row.index) &&
      decision.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE &&
      decision.applicabilityBasis?.some(
        (other) =>
          other.legalRequirementId === row.legalRequirementId &&
          other.kind === row.kind &&
          other.index !== row.index &&
          other.finding === RULE_DECISION_BASIS_FINDINGS.ESTABLISHED &&
          !other.businessFact &&
          !(
            cloudInference.test(other.rationale) &&
            infrastructureClue.test(other.rationale)
          ) &&
          !assumption.test(other.rationale.trim()) &&
          !assumedTerritory.test(other.rationale) &&
          other.references.length > 0,
      )
    )
      continue;
    if (
      decision.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE &&
      row.finding === RULE_DECISION_BASIS_FINDINGS.ESTABLISHED &&
      row.kind !== RULE_DECISION_BASIS_KINDS.EXCEPTION
    )
      continue;
    fail(
      DECISION_VALIDATION_FAILURE_CODES.BUSINESS_FACT_REQUIRED,
      `${row.legalRequirementId}:${row.kind}:${row.index}`,
    );
  }

  // An undetermined criterion is a conclusion that bounded investigation could not settle it, so it must cite the
  // recorded search coverage that proves the search happened (completeness of that coverage is checked below).
  for (const criterion of decision.criteria) {
    // An operator-controlled notice is a workflow question when the only
    // finding is optional configuration. Direct contrary behavior still stands.
    const channelText = [
      criterion.rationale,
      criterion.gap?.missingInformation,
    ].join(" ");
    const channel =
      notice.test(criterion.criterionId + " " + channelText) &&
      optionalChannel.test(channelText);
    // A fact about location cannot settle an outstanding duration. Apply this even beside NOT_MET.
    const gap = criterion.gap;
    // A complete source search cannot rule out a deployment-level control.
    // A missing legal threshold remains a separate pinned-source investigation.
    const ruleKey = decision.assessmentRuleId.split(":").at(-1) ?? "";
    const operational =
      Object.hasOwn(operationalCriteria, ruleKey) &&
      operationalCriteria[ruleKey].has(criterion.criterionId);
    const ipFailure =
      operational &&
      ruleKey === "check-ip-identification" &&
      criterion.outcome === RULE_DECISION_CRITERION_OUTCOMES.NOT_MET;
    const needsOperator =
      gap &&
      (!gap.source ||
        (operational && gap.source === RULE_DECISION_GAP_SOURCES.REPOSITORY) ||
        gap.source === RULE_DECISION_GAP_SOURCES.OPERATOR ||
        (gap.kind === RULE_DECISION_GAP_KINDS.NOT_OBSERVABLE) !==
          (gap.source === RULE_DECISION_GAP_SOURCES.INDEPENDENT_THIRD_PARTY) ||
        deploymentGap.test(gap.missingInformation) ||
        businessUse.test(gap.missingInformation));
    if (
      needsOperator ||
      (ipFailure && !criterion.businessFact) ||
      ((criterion.businessFact || channel) &&
        !hasCustomerFact(criterion.references, context))
    ) {
      fail(
        DECISION_VALIDATION_FAILURE_CODES.BUSINESS_FACT_REQUIRED,
        criterion.criterionId,
      );
    }
    if (
      criterion.outcome === RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED &&
      !criterion.references.some(
        (reference) =>
          reference.type ===
            RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE &&
          context.evidence.get(reference.evidenceId)?.type ===
            ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
      )
    ) {
      fail(
        DECISION_VALIDATION_FAILURE_CODES.ABSTENTION_COVERAGE_REQUIRED,
        criterion.criterionId,
      );
    } else if (criterion.gap && !coversGap(criterion, context)) {
      fail(
        DECISION_VALIDATION_FAILURE_CODES.ABSTENTION_COVERAGE_UNRELATED,
        criterion.criterionId,
      );
    }
  }

  const references = ruleDecisionReferences(decision);
  const seen = new Set<string>();
  /**
   * Business purpose: Accept an evidence reference only when it is a current, in-scope, complete piece of
   * evidence from one of the repositories the assessment is pinned to.
   * Business rules:
   * - Evidence must exist, be ACCEPTED and belong to the pinned repository set (commit, and key when bound).
   * - Search-coverage evidence cannot support a decision when it has known gaps or truncated queries.
   * - Each evidence ID is checked once per decision.
   * Execution flow:
   * 1. Skip IDs already checked, then resolve the evidence row.
   * 2. Reject missing, non-accepted or out-of-set evidence, then incomplete search coverage.
   * Failure cases:
   * - Records UNKNOWN_EVIDENCE_REFERENCE, EVIDENCE_NOT_ACCEPTED, EVIDENCE_PIN_MISMATCH or
   *   SEARCH_COVERAGE_INCOMPLETE against the evidence ID.
   * Side effects:
   * - Appends failures to the enclosing validation result; no persistence.
   */
  const validateEvidence = (evidenceId: string) => {
    const key = `E:${evidenceId}`;
    if (seen.has(key)) return;
    seen.add(key);
    const evidence = context.evidence.get(evidenceId);
    if (!evidence) {
      fail(
        DECISION_VALIDATION_FAILURE_CODES.UNKNOWN_EVIDENCE_REFERENCE,
        evidenceId,
      );
    } else if (evidence.state !== ASSESSMENT_RECORD_STATES.ACCEPTED) {
      fail(DECISION_VALIDATION_FAILURE_CODES.EVIDENCE_NOT_ACCEPTED, evidenceId);
    } else if (!evidenceBelongsToPinnedSet(evidence, context.pins)) {
      fail(DECISION_VALIDATION_FAILURE_CODES.EVIDENCE_PIN_MISMATCH, evidenceId);
    } else if (evidence.type === ASSESSMENT_EVIDENCE_TYPES.OCI_ARTIFACT) {
      // A previous snapshot at the same commit is insufficient to rebind an image receipt.
      const artifact = evidence.payload as {
        snapshotId?: unknown;
        imageDigest?: unknown;
      } | null;
      if (
        artifact?.snapshotId !== context.pins.repositorySnapshotId ||
        typeof artifact.imageDigest !== "string" ||
        !/^sha256:[0-9a-f]{64}$/.test(artifact.imageDigest)
      ) {
        fail(
          DECISION_VALIDATION_FAILURE_CODES.EVIDENCE_PIN_MISMATCH,
          evidenceId,
        );
      }
    } else if (evidence.type === ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE) {
      const coverage = coveragePayloadSchema.safeParse(evidence.payload);
      if (
        !coverage.success ||
        coverage.data.knownGaps.length > 0 ||
        coverage.data.queries.some((query) => query.truncated)
      ) {
        fail(
          DECISION_VALIDATION_FAILURE_CODES.SEARCH_COVERAGE_INCOMPLETE,
          evidenceId,
        );
      }
    }
  };
  for (const reference of references) {
    if (reference.type === RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE) {
      validateEvidence(reference.evidenceId);
    } else {
      const key = `F:${reference.factId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const fact = context.facts.get(reference.factId);
      if (!fact) {
        fail(
          DECISION_VALIDATION_FAILURE_CODES.UNKNOWN_FACT_REFERENCE,
          reference.factId,
        );
      } else if (fact.state !== ASSESSMENT_RECORD_STATES.ACCEPTED) {
        fail(
          DECISION_VALIDATION_FAILURE_CODES.FACT_NOT_ACCEPTED,
          reference.factId,
        );
      } else if (fact.caseRevision > decision.caseRevision) {
        fail(
          DECISION_VALIDATION_FAILURE_CODES.FACT_REVISION_MISMATCH,
          reference.factId,
        );
      } else {
        if (
          fact.authority === ASSESSMENT_FACT_AUTHORITIES.EVIDENCE_CITED &&
          fact.evidenceIds.length === 0
        ) {
          fail(
            DECISION_VALIDATION_FAILURE_CODES.FACT_EVIDENCE_MISSING,
            reference.factId,
          );
        }
        for (const evidenceId of fact.evidenceIds) validateEvidence(evidenceId);
      }
    }
  }
  return failures;
}

export interface DeclaredLegalElementCounts {
  applicabilityConditions: number;
  qualifiers: number;
  exceptions: number;
  /** One actor/activity/scope assessment per source-authored operative proposition. */
  operativeScopes?: number;
  /**
   * Logical connector for applicability conditions:
   * - "ALL" (conjunction / AND): all applicability conditions must be ESTABLISHED for APPLICABLE.
   *   Any REFUTED condition refutes the requirement and contradicts APPLICABLE.
   * - "ANY" (disjunction / OR): at least one applicability condition must be ESTABLISHED for APPLICABLE.
   *   Refuting one branch does not contradict APPLICABLE if an alternative branch is ESTABLISHED.
   *   NOT_APPLICABLE requires all branches to be REFUTED (or exception established / operative scope refuted).
   */
  conditionLogic?: ApplicabilityConditionLogic;
  /**
   * Indices of conditions that are material and must not be left NOT_ESTABLISHED or omitted when asserting APPLICABLE.
   */
  materialConditionIndices?: readonly number[];
}

export type DeclaredElements = ReadonlyMap<string, DeclaredLegalElementCounts>;

const ELEMENT_COUNT_KEY = {
  [RULE_DECISION_BASIS_KINDS.OPERATIVE_SCOPE]: "operativeScopes",
  [RULE_DECISION_BASIS_KINDS.APPLICABILITY_CONDITION]:
    "applicabilityConditions",
  [RULE_DECISION_BASIS_KINDS.QUALIFIER]: "qualifiers",
  [RULE_DECISION_BASIS_KINDS.EXCEPTION]: "exceptions",
} as const;

/**
 * Business purpose: Validate the legal-element basis behind submitted applicability findings.
 * Business rules:
 * - Findings name real source-declared operative scopes, conditions, qualifiers or exceptions; referenced
 *   established/refuted findings must support the overall applicability outcome.
 * - Every operative scope needs an explicit ESTABLISHED finding for APPLICABLE; an unknown actor,
 *   activity or inherited scope cannot be omitted because the duty has no separate condition list.
 * - Under disjunctive ("ANY") condition logic, establishing one condition branch supports APPLICABLE even
 *   if another condition branch is REFUTED, and NOT_APPLICABLE requires all alternative branches to be REFUTED.
 * - Under conjunctive ("ALL") condition logic, every required/material condition must be ESTABLISHED, and any
 *   REFUTED condition contradicts APPLICABLE while establishing NOT_APPLICABLE.
 * - NOT_ESTABLISHED alone never establishes NOT_APPLICABLE or COMPLIANT.
 * - With no source-authored connector, unresolved conditions block a verdict; complete establishment/refutation is sufficient without inferring AND/OR.
 * Execution flow:
 * 1. Validate source addresses, bounds, and referenced findings for each applicability basis entry.
 * 2. Validate operative scopes: require all declared operative scopes to be ESTABLISHED for APPLICABLE, and refute applicability if any scope is REFUTED.
 * 3. Validate exceptions: refute applicability and contradict APPLICABLE if any declared exception is ESTABLISHED.
 * 4. Validate conditions according to the requirement's condition logic ("ALL" vs "ANY") and material indices:
 *    verify required findings match the submitted APPLICABLE or NOT_APPLICABLE conclusion.
 * Failure cases:
 * - Unknown elements emit UNKNOWN_APPLICABILITY_ELEMENT.
 * - Missing references on ESTABLISHED/REFUTED findings emit APPLICABILITY_BASIS_UNREFERENCED.
 * - Contradictory findings or verdicts emit APPLICABILITY_BASIS_CONTRADICTION.
 * - Missing required scope, unresolved material conditions, or missing refuting basis emit APPLICABILITY_BASIS_REQUIRED.
 * Side effects:
 * - Pure diagnostic function; only the provided failure collector receives entries.
 */
function validateApplicabilityBasis(
  decision: RuleDecision,
  declared: DeclaredElements,
  fail: (code: DecisionValidationFailureCode, ref: string) => void,
): void {
  const basis = decision.applicabilityBasis ?? [];
  let refutingScope = false;
  let establishedException = false;

  for (const entry of basis) {
    const ref = `${entry.legalRequirementId}:${entry.kind}:${entry.index}`;
    const counts = declared.get(entry.legalRequirementId);
    if (
      !counts ||
      entry.index >= (counts[ELEMENT_COUNT_KEY[entry.kind]] ?? 0)
    ) {
      fail(
        DECISION_VALIDATION_FAILURE_CODES.UNKNOWN_APPLICABILITY_ELEMENT,
        ref,
      );
      continue;
    }
    if (
      entry.finding !== RULE_DECISION_BASIS_FINDINGS.NOT_ESTABLISHED &&
      entry.references.length === 0
    ) {
      fail(
        DECISION_VALIDATION_FAILURE_CODES.APPLICABILITY_BASIS_UNREFERENCED,
        ref,
      );
    }
  }

  let totalConditionCount = 0;
  let totalElementCount = 0;
  let missingScope = false;
  let hasValidConditionRefutation = false;
  let hasValidConditionEstablishment = false;
  let hasConditionContradiction = false;
  let hasUnresolvedRequiredCondition = false;

  for (const [requirementId, counts] of declared) {
    const conditionCount = counts.applicabilityConditions;
    const operativeScopeCount = counts.operativeScopes ?? 0;
    const exceptionCount = counts.exceptions;
    if (
      counts.materialConditionIndices?.some(
        (index) =>
          !basis.some(
            (entry) =>
              entry.legalRequirementId === requirementId &&
              entry.kind ===
                RULE_DECISION_BASIS_KINDS.APPLICABILITY_CONDITION &&
              entry.index === index &&
              entry.finding === RULE_DECISION_BASIS_FINDINGS.ESTABLISHED,
          ),
      )
    ) {
      hasUnresolvedRequiredCondition = true;
    }
    totalConditionCount += conditionCount;
    totalElementCount += conditionCount + exceptionCount + operativeScopeCount;

    // Check operative scopes
    for (let index = 0; index < operativeScopeCount; index++) {
      const scope = basis.find(
        (entry) =>
          entry.legalRequirementId === requirementId &&
          entry.kind === RULE_DECISION_BASIS_KINDS.OPERATIVE_SCOPE &&
          entry.index === index,
      );
      if (scope?.finding === RULE_DECISION_BASIS_FINDINGS.REFUTED) {
        refutingScope = true;
      }
      if (scope?.finding !== RULE_DECISION_BASIS_FINDINGS.ESTABLISHED) {
        missingScope = true;
      }
    }

    // Check exceptions
    for (let index = 0; index < exceptionCount; index++) {
      const ex = basis.find(
        (entry) =>
          entry.legalRequirementId === requirementId &&
          entry.kind === RULE_DECISION_BASIS_KINDS.EXCEPTION &&
          entry.index === index,
      );
      if (ex?.finding === RULE_DECISION_BASIS_FINDINGS.ESTABLISHED) {
        establishedException = true;
      }
    }

    // Check conditions for this requirement
    if (conditionCount > 0) {
      const conditionEntries = basis.filter(
        (entry) =>
          entry.legalRequirementId === requirementId &&
          entry.kind === RULE_DECISION_BASIS_KINDS.APPLICABILITY_CONDITION,
      );
      const establishedIndices = new Set(
        conditionEntries
          .filter(
            (entry) =>
              entry.finding === RULE_DECISION_BASIS_FINDINGS.ESTABLISHED,
          )
          .map((entry) => entry.index),
      );
      const refutedIndices = new Set(
        conditionEntries
          .filter(
            (entry) => entry.finding === RULE_DECISION_BASIS_FINDINGS.REFUTED,
          )
          .map((entry) => entry.index),
      );

      const isDisjunctive =
        counts.conditionLogic === APPLICABILITY_CONDITION_LOGIC.ANY;
      const isConjunctive =
        counts.conditionLogic === APPLICABILITY_CONDITION_LOGIC.ALL;

      if (isDisjunctive) {
        // ANY (disjunctive / OR) logic:
        // - At least one condition established suffices for APPLICABLE
        // - Refuting an alternative branch does not contradict APPLICABLE if another is ESTABLISHED
        // - APPLICABLE contradicts only if ALL conditions are REFUTED
        // - NOT_APPLICABLE requires ALL conditions to be REFUTED
        if (establishedIndices.size > 0) {
          hasValidConditionEstablishment = true;
        }
        if (refutedIndices.size === conditionCount) {
          hasValidConditionRefutation = true;
          if (
            decision.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE
          ) {
            hasConditionContradiction = true;
          }
        }
        if (establishedIndices.size === 0) {
          hasUnresolvedRequiredCondition = true;
        }
      } else if (isConjunctive) {
        // Explicit ALL (conjunctive / AND) logic:
        // - All conditions must be ESTABLISHED for APPLICABLE
        // - Any REFUTED condition refutes the requirement and contradicts APPLICABLE
        if (refutedIndices.size > 0) {
          hasValidConditionRefutation = true;
          if (
            decision.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE
          ) {
            hasConditionContradiction = true;
          }
        }
        if (establishedIndices.size === conditionCount) {
          hasValidConditionEstablishment = true;
        } else {
          hasUnresolvedRequiredCondition = true;
        }
      } else {
        // Without a reviewed connector, only complete positive/negative findings
        // establish a verdict across both conjunction and disjunction.
        if (refutedIndices.size === conditionCount) {
          hasValidConditionRefutation = true;
          if (
            decision.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE
          ) {
            hasConditionContradiction = true;
          }
        }
        if (
          counts.materialConditionIndices &&
          counts.materialConditionIndices.length > 0
        ) {
          const allMaterialEstablished = counts.materialConditionIndices.every(
            (idx) => establishedIndices.has(idx),
          );
          if (allMaterialEstablished) {
            hasValidConditionEstablishment = true;
          } else {
            hasUnresolvedRequiredCondition = true;
          }
        } else {
          if (establishedIndices.size === conditionCount) {
            hasValidConditionEstablishment = true;
          }
          if (establishedIndices.size !== conditionCount) {
            hasUnresolvedRequiredCondition = true;
          }
        }
      }
    }
  }

  // Final evaluation for NOT_APPLICABLE
  if (decision.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE) {
    const hasRefutingBasis =
      refutingScope || establishedException || hasValidConditionRefutation;
    if (totalElementCount > 0 && !hasRefutingBasis) {
      fail(
        DECISION_VALIDATION_FAILURE_CODES.APPLICABILITY_BASIS_REQUIRED,
        decision.assessmentRuleId,
      );
    }
    return;
  }

  // Final evaluation for APPLICABLE
  if (refutingScope || establishedException || hasConditionContradiction) {
    fail(
      DECISION_VALIDATION_FAILURE_CODES.APPLICABILITY_BASIS_CONTRADICTION,
      decision.assessmentRuleId,
    );
    return;
  }

  if (
    missingScope ||
    (totalConditionCount > 0 &&
      (!hasValidConditionEstablishment || hasUnresolvedRequiredCondition))
  ) {
    fail(
      DECISION_VALIDATION_FAILURE_CODES.APPLICABILITY_BASIS_REQUIRED,
      decision.assessmentRuleId,
    );
  }
}
