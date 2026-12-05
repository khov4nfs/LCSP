import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
} from "../assessment/agentic-runtime.ts";
import { ASSESSMENT_EVIDENCE_TYPES } from "../assessment-domain/constants.ts";
import {
  ASSESSMENT_REPORT_SOURCE_SCOPE_MODES,
  ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES,
} from "./constants.ts";
import type { AssessmentFinalReportV3 } from "./v3-schemas.ts";
import type { AssessmentFinalReportV4 } from "./v4-schemas.ts";
import type { FindingRiskProposal } from "../assessment-domain/schemas.ts";

// Engineering severity is separate from statutory AI classification and remediation priority.
export const COMPLIANCE_RISK_LEVELS = {
  LOW: "LOW",
  MEDIUM: "MEDIUM",
  HIGH: "HIGH",
  CRITICAL: "CRITICAL",
} as const;
export type ComplianceRiskLevel =
  (typeof COMPLIANCE_RISK_LEVELS)[keyof typeof COMPLIANCE_RISK_LEVELS];

export const RISK_ASSESSMENT_STATUSES = {
  NOT_ASSESSED: "NOT_ASSESSED",
  UNKNOWN: "UNKNOWN",
  ASSESSED: "ASSESSED",
} as const;
// Historical report format: absence is not a low-risk conclusion.
export const UNASSESSED_REPORT_RISK_SNAPSHOT = {
  statutoryAiRisk: RISK_ASSESSMENT_STATUSES.NOT_ASSESSED,
  aggregateFindingRisk: {
    status: RISK_ASSESSMENT_STATUSES.NOT_ASSESSED,
    riskLevel: null,
  },
  rubricVersion: null,
} as const;

type RiskAssessmentStatus =
  (typeof RISK_ASSESSMENT_STATUSES)[keyof typeof RISK_ASSESSMENT_STATUSES];

export const RISK_DIMENSION_LEVELS = {
  LOW: "LOW",
  MEDIUM: "MEDIUM",
  HIGH: "HIGH",
} as const;
type RiskDimensionLevel =
  (typeof RISK_DIMENSION_LEVELS)[keyof typeof RISK_DIMENSION_LEVELS];

export const RISK_ASSESSMENT_LIMITATIONS = {
  NO_REVIEW: "NO_REVIEW",
  INVALID_REVIEW: "INVALID_REVIEW",
  MISSING_FINDING_REVIEW: "MISSING_FINDING_REVIEW",
  INVALID_FINDING_BASIS: "INVALID_FINDING_BASIS",
  LIMITED_SOURCE_SCOPE: "LIMITED_SOURCE_SCOPE",
  NO_CONFIRMED_FINDINGS: "NO_CONFIRMED_FINDINGS",
} as const;
type RiskLimitation =
  (typeof RISK_ASSESSMENT_LIMITATIONS)[keyof typeof RISK_ASSESSMENT_LIMITATIONS];

type Report = AssessmentFinalReportV3 | AssessmentFinalReportV4;
type Rule = AssessmentFinalReportV3["ruleDetails"][number];
type RuleEvidenceType = AssessmentFinalReportV3["evidenceIndex"][number]["type"];
type LegalBasis = Pick<
  Rule["sourceRefs"][number],
  "legalSourceVersionId" | "legalSourceVersion" | "documentId" | "locator" | "contentSha256"
>;

// Versioned engineering policy; never a statutory classification.
export type ComplianceRiskRubric = {
  version: string;
  matrix: Record<RiskDimensionLevel, Record<RiskDimensionLevel, ComplianceRiskLevel>>;
};

// LCSP-437: product owner explicitly authorized automatic acceptance of the
// engineering policy. This is not government classification or reviewer attestation.
export const LCSP_AUTOMATIC_RISK_RUBRIC = {
  version: "LCSP_COMPLIANCE_RISK_V1",
  matrix: {
    LOW: { LOW: "LOW", MEDIUM: "LOW", HIGH: "MEDIUM" },
    MEDIUM: { LOW: "LOW", MEDIUM: "MEDIUM", HIGH: "HIGH" },
    HIGH: { LOW: "MEDIUM", MEDIUM: "HIGH", HIGH: "CRITICAL" },
  },
} as const satisfies ComplianceRiskRubric;

type ReviewedDimension = {
  level: RiskDimensionLevel;
  rationale: string;
  factIds: readonly string[];
  evidenceIds: readonly string[];
};

type ReviewedFindingRisk = {
  assessmentRuleId: string;
  decisionId: string;
  decisionRevision: number;
  impact: ReviewedDimension;
  exposure: ReviewedDimension;
  legalBasis: readonly LegalBasis[];
};

// This is an internal calculation input, not an authorization or request-body contract.
export type ComplianceRiskReview = {
  artifactId: string;
  assessmentId: string;
  caseRevision: number;
  decisionFingerprint: string;
  legalSourceVersionId: string;
  ruleSetDigest: string;
  rubricVersion: string;
  findings: readonly ReviewedFindingRisk[];
};

type FindingRisk = {
  assessmentRuleId: string;
  status: RiskAssessmentStatus;
  riskLevel: ComplianceRiskLevel | null;
  limitation: RiskLimitation | null;
  reviewedBasis: ReviewedFindingRisk | null;
};

export type ReportRiskAssessment = {
  rubricVersion: string | null;
  statutoryAiRisk: typeof RISK_ASSESSMENT_STATUSES.NOT_ASSESSED | NonNullable<AssessmentFinalReportV4["statutoryRiskClassification"]>["status"];
  aggregateFindingRisk: {
    status: RiskAssessmentStatus;
    riskLevel: ComplianceRiskLevel | null;
    highestKnownRiskLevel: ComplianceRiskLevel | null;
    limitations: RiskLimitation[];
  };
  findings: FindingRisk[];
};

const severityOrder: readonly ComplianceRiskLevel[] = [
  COMPLIANCE_RISK_LEVELS.LOW,
  COMPLIANCE_RISK_LEVELS.MEDIUM,
  COMPLIANCE_RISK_LEVELS.HIGH,
  COMPLIANCE_RISK_LEVELS.CRITICAL,
];

/**
 * Business purpose: Bind an independently reviewed risk calculation to the exact immutable report.
 * Business rules: The policy version and all report pins must match; a stale review is not authority.
 * Execution flow: 1. Compare report identities and pins. 2. Check every policy matrix cell.
 * Failure cases: Return false for mismatched bindings or unsupported severity values.
 * Side effects: None; authorization remains the server caller's responsibility.
 */
function reviewMatchesReport(
  report: Report,
  review: ComplianceRiskReview,
  rubric: ComplianceRiskRubric,
): boolean {
  const dimensions = Object.values(RISK_DIMENSION_LEVELS);
  return (
    review.artifactId === report.artifactId &&
    review.assessmentId === report.assessmentId &&
    review.caseRevision === report.caseRevision &&
    review.decisionFingerprint === report.decisionFingerprint &&
    review.legalSourceVersionId === report.pins.legalSourceVersionId &&
    review.ruleSetDigest === report.pins.ruleSetDigest &&
    rubric.version.trim().length > 0 &&
    review.rubricVersion === rubric.version &&
    dimensions.every((impact) =>
      dimensions.every((exposure) =>
        severityOrder.includes(rubric.matrix[impact]?.[exposure]),
      ),
    )
  );
}

/**
 * Business purpose: Verify membership of evidence for each reviewed risk dimension.
 * Business rules: References must belong to the exact rule and accepted report; search coverage alone is insufficient.
 * Execution flow: 1. Check rating and rationale. 2. Check unique fact/evidence IDs and membership.
 * Failure cases: Missing, unrelated, duplicate, or search-only evidence returns false.
 * Side effects: None; independent review must establish semantic support, not merely membership.
 */
function dimensionHasBasis(
  report: Report,
  rule: Rule,
  dimension: ReviewedDimension,
): boolean {
  // Use the shared evidence fields explicitly: V4 adds repository identity to V3 evidence.
  const evidence = new Map<string, RuleEvidenceType>();
  for (const item of report.evidenceIndex) evidence.set(item.evidenceId, item.type);
  const facts = new Set(report.factIndex.map((item) => item.factId));
  return (
    Object.values(RISK_DIMENSION_LEVELS).includes(dimension.level) &&
    dimension.rationale.trim().length > 0 &&
    dimension.evidenceIds.length > 0 &&
    new Set(dimension.evidenceIds).size === dimension.evidenceIds.length &&
    new Set(dimension.factIds).size === dimension.factIds.length &&
    dimension.factIds.every((id) => rule.factIds.includes(id) && facts.has(id)) &&
    dimension.evidenceIds.every((id) => rule.evidenceIds.includes(id) && evidence.has(id)) &&
    dimension.evidenceIds.some(
      (id) => evidence.get(id) !== ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
    )
  );
}

/**
 * Business purpose: Tie a risk rating to the exact decision and legal basis.
 * Business rules: Legal references must match canonical source version, document, locator and content hash.
 * Execution flow: 1. Compare decision identity. 2. Verify source references. 3. Verify both dimensions.
 * Failure cases: Return false if any binding or reviewed basis is unsupported.
 * Side effects: None; compliance verdicts are not changed.
 */
function findingHasBasis(report: Report, rule: Rule, finding: ReviewedFindingRisk): boolean {
  return (
    finding.decisionId === rule.decisionId &&
    finding.decisionRevision === rule.decisionRevision &&
    finding.legalBasis.length > 0 &&
    finding.legalBasis.every((basis) =>
      rule.sourceRefs.some(
        (source) =>
          source.legalSourceVersionId === basis.legalSourceVersionId &&
          source.legalSourceVersion === basis.legalSourceVersion &&
          source.documentId === basis.documentId &&
          source.locator === basis.locator &&
          source.contentSha256 === basis.contentSha256,
      ),
    ) &&
    dimensionHasBasis(report, rule, finding.impact) &&
    dimensionHasBasis(report, rule, finding.exposure)
  );
}

/**
 * Business purpose: Derive engineering severity for confirmed findings without inventing a risk result.
 * Business rules: Only applicable non-compliant decisions qualify. An authorized server must reload the reviewed ratings and approved rubric. No default policy, legal classification, or whole-system assurance is implied.
 * Execution flow: 1. Filter confirmed findings and inspect every repository scope. 2. Validate review bindings. 3. Resolve supported ratings through the policy matrix. 4. Withhold aggregate when review or scope is incomplete.
 * Failure cases: Missing review produces NOT_ASSESSED; invalid or incomplete review produces UNKNOWN. Zero findings never proves absence of risk.
 * Side effects: None; this pure calculation does not publish, persist, or authorize reviews.
 */
export function deriveReportRiskAssessment(
  report: Report,
  review?: ComplianceRiskReview,
  rubric?: ComplianceRiskRubric,
): ReportRiskAssessment {
  const rules = report.ruleDetails.filter(
    (rule) =>
      rule.decision.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE &&
      rule.decision.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT,
  );
  const scopes = "sourceScopes" in report ? report.sourceScopes : [report.sourceScope];
  const limited = scopes.length === 0 || scopes.some(
    (scope) =>
      scope.mode !== ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.WHOLE_REPOSITORY ||
      scope.visibility !== ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_FULL ||
      scope.limitationReasons.length > 0 ||
      scope.excludedPaths.length > 0,
  );
  const validReview =
    review && rubric && reviewMatchesReport(report, review, rubric) &&
    new Set(review.findings.map((finding) => finding.assessmentRuleId)).size === review.findings.length &&
    review.findings.every((finding) =>
      rules.some((rule) => rule.assessmentRuleId === finding.assessmentRuleId),
    )
      ? { review, rubric }
      : null;
  const absentReview = !review && !rubric;
  const reviewed = new Map(validReview?.review.findings.map(
    (finding) => [finding.assessmentRuleId, finding] as const,
  ));

  const findings: FindingRisk[] = rules.map((rule) => {
    const base = { assessmentRuleId: rule.assessmentRuleId, riskLevel: null, reviewedBasis: null };
    if (!validReview) {
      return {
        ...base,
        status: absentReview ? RISK_ASSESSMENT_STATUSES.NOT_ASSESSED : RISK_ASSESSMENT_STATUSES.UNKNOWN,
        limitation: absentReview ? RISK_ASSESSMENT_LIMITATIONS.NO_REVIEW : RISK_ASSESSMENT_LIMITATIONS.INVALID_REVIEW,
      };
    }
    const finding = reviewed.get(rule.assessmentRuleId);
    if (!finding || !findingHasBasis(report, rule, finding)) {
      return {
        ...base,
        status: RISK_ASSESSMENT_STATUSES.UNKNOWN,
        limitation: finding ? RISK_ASSESSMENT_LIMITATIONS.INVALID_FINDING_BASIS : RISK_ASSESSMENT_LIMITATIONS.MISSING_FINDING_REVIEW,
      };
    }
    return {
      ...base,
      status: RISK_ASSESSMENT_STATUSES.ASSESSED,
      riskLevel: validReview.rubric.matrix[finding.impact.level][finding.exposure.level],
      limitation: null,
      reviewedBasis: finding,
    };
  });

  let highestKnownRiskLevel: ComplianceRiskLevel | null = null;
  for (const finding of findings) {
    if (finding.riskLevel !== null &&
      (highestKnownRiskLevel === null ||
        severityOrder.indexOf(finding.riskLevel) > severityOrder.indexOf(highestKnownRiskLevel))) {
      highestKnownRiskLevel = finding.riskLevel;
    }
  }
  const limitations = new Set<RiskLimitation>();
  if (limited) limitations.add(RISK_ASSESSMENT_LIMITATIONS.LIMITED_SOURCE_SCOPE);
  if (!rules.length) limitations.add(RISK_ASSESSMENT_LIMITATIONS.NO_CONFIRMED_FINDINGS);
  if (!validReview) limitations.add(absentReview ? RISK_ASSESSMENT_LIMITATIONS.NO_REVIEW : RISK_ASSESSMENT_LIMITATIONS.INVALID_REVIEW);
  for (const finding of findings) {
    if (finding.limitation) limitations.add(finding.limitation);
  }
  const complete = limitations.size === 0 && highestKnownRiskLevel !== null;
  const statutoryClassification =
    "statutoryRiskClassification" in report ? report.statutoryRiskClassification : undefined;
  return {
    rubricVersion: validReview?.rubric.version ?? null,
    statutoryAiRisk: statutoryClassification?.status ?? RISK_ASSESSMENT_STATUSES.NOT_ASSESSED,
    aggregateFindingRisk: {
      status: complete ? RISK_ASSESSMENT_STATUSES.ASSESSED :
        absentReview ? RISK_ASSESSMENT_STATUSES.NOT_ASSESSED : RISK_ASSESSMENT_STATUSES.UNKNOWN,
      riskLevel: complete ? highestKnownRiskLevel : null,
      highestKnownRiskLevel,
      limitations: [...limitations],
    },
    findings,
  };
}

/**
 * Business purpose: Automatically bind Root's risk reasoning to the frozen report.
 * Business rules: Only a confirmed non-compliant rule can acquire a rating. The
 * agent supplies two separately reasoned dimensions, never final severity, pins,
 * legal references, or a review approval. Unsupported references are discarded;
 * semantic assessment remains agent reasoning, not a claim of independent review.
 * Execution flow: Bind each proposal to the server-owned decision and its direct
 * legal references, validate evidence membership, then apply the fixed matrix.
 * Failure cases: Missing, unrelated, stale or search-only support yields UNKNOWN.
 * Side effects: None; the finalization transaction persists the computed result.
 */
export function deriveAutomaticReportRiskAssessment(
  report: Report,
  proposals: readonly { assessmentRuleId: string; riskBasis?: FindingRiskProposal | null }[],
): ReportRiskAssessment {
  const byRule = new Map(proposals.map((item) => [item.assessmentRuleId, item.riskBasis]));
  const findings: ReviewedFindingRisk[] = [];
  for (const rule of report.ruleDetails) {
    if (
      rule.decision.applicability !== RULE_DECISION_APPLICABILITIES.APPLICABLE ||
      rule.decision.compliance !== RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT
    ) continue;
    const basis = byRule.get(rule.assessmentRuleId);
    if (!basis) continue;
    const candidate: ReviewedFindingRisk = {
      assessmentRuleId: rule.assessmentRuleId,
      decisionId: rule.decisionId,
      decisionRevision: rule.decisionRevision,
      impact: basis.impact,
      exposure: basis.exposure,
      legalBasis: rule.sourceRefs.map((source) => ({
        legalSourceVersionId: source.legalSourceVersionId,
        legalSourceVersion: source.legalSourceVersion,
        documentId: source.documentId,
        locator: source.locator,
        contentSha256: source.contentSha256,
      })),
    };
    if (findingHasBasis(report, rule, candidate)) findings.push(candidate);
  }
  return deriveReportRiskAssessment(report, {
    artifactId: report.artifactId,
    assessmentId: report.assessmentId,
    caseRevision: report.caseRevision,
    decisionFingerprint: report.decisionFingerprint,
    legalSourceVersionId: report.pins.legalSourceVersionId,
    ruleSetDigest: report.pins.ruleSetDigest,
    rubricVersion: LCSP_AUTOMATIC_RISK_RUBRIC.version,
    findings,
  }, LCSP_AUTOMATIC_RISK_RUBRIC);
}

/**
 * Reproduce the automatic result from the persisted accepted evidence basis.
 * Legacy artifacts remain unassessed; optional schema inference never becomes
 * authority to fabricate a level or omit a required null.
 */
export function reportRiskPresentation(report: Report): ReportRiskAssessment {
  const stored = report.riskAssessment;
  if (!stored || !("findings" in stored)) return deriveReportRiskAssessment(report);
  return deriveAutomaticReportRiskAssessment(report,
    stored.findings.map((item) => ({
      assessmentRuleId: item.assessmentRuleId,
      riskBasis: item.reviewedBasis ? {
        impact: { ...item.reviewedBasis.impact, factIds: [...item.reviewedBasis.impact.factIds], evidenceIds: [...item.reviewedBasis.impact.evidenceIds] },
        exposure: { ...item.reviewedBasis.exposure, factIds: [...item.reviewedBasis.exposure.factIds], evidenceIds: [...item.reviewedBasis.exposure.evidenceIds] },
      } : null,
    })),
  );
}

/**
 * Business purpose: Reject a persisted rating whose basis or aggregate does not
 * reproduce under the exact versioned server policy.
 * Business rules: A legacy snapshot is valid without a rating. The automatic
 * result must contain exactly the calculated findings, status, limitations and
 * levels. All legal/evidence references are checked again against the report.
 * Execution flow: Reconstruct proposals from accepted bases, recompute, compare
 * canonical object contents (object key order is immaterial).
 * Failure cases: Any changed level, source, decision, unsupported basis or
 * aggregate fails validation. No semantic independence is implied.
 * Side effects: None.
 */
export function storedAutomaticRiskMatchesReport(report: Report): boolean {
  const stored = report.riskAssessment;
  if (!stored || !("findings" in stored)) return true;
  const expected = reportRiskPresentation(report);
  const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    if (value !== null && typeof value === "object") {
      return "{" + Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => JSON.stringify(key) + ":" + canonical(item)).join(",") + "}";
    }
    return JSON.stringify(value) ?? "null";
  };
  return canonical(stored) === canonical(expected);
}
