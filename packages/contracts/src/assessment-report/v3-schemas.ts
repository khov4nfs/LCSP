import { statutoryRiskSnapshotSchema, statutoryRiskMatchesReport } from "./statutory-risk-snapshot.ts";
import { z } from "zod";
import { decisionDependencyGraphIsComplete } from "../assessment/decision-dependencies.ts";

import {
  ASSESSMENT_ARTIFACT_KINDS,
  ASSESSMENT_DECISION_SCOPE,
  ASSESSMENT_DOMAIN_LIMITS,
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_FACT_AUTHORITIES,
  ASSESSMENT_FACT_KINDS,
  ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION,
  SEARCH_COVERAGE_SCOPE_KINDS,
} from "../assessment-domain/constants.ts";
import {
  LEGAL_CONTEXT_RELATION_KINDS,
  LEGAL_REQUIREMENT_COVERAGE_STATES,
} from "../compliance-rule-set/constants.ts";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_BASIS_KINDS,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
  ruleDecisionReferenceSchema,
  ruleDecisionReferences,
  ruleDecisionSchema,
  type RuleDecisionReference,
} from "../assessment/agentic-runtime.ts";
import {
  REPOSITORY_SOURCE_PATH_MAX_LENGTH,
  isCanonicalRepositorySourcePath,
  isRepositoryPathInSourceScope,
  repositorySourcePathPrefixSchema,
} from "../github-integration/source-scope.ts";
import {
  ASSESSMENT_REPORT_ACTION_PRIORITIES,
  ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS,
  ASSESSMENT_REPORT_SOURCE_SCOPE_MODES,
  ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS,
  ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES,
  ASSESSMENT_REPORT_V3_LIMITS,
  ASSESSMENT_REPORT_V3_REFERENCE_ORIGINS,
  type AssessmentReportFieldClassification,
  type AssessmentReportSourceScopeMode,
  type AssessmentReportSourceVisibilityLimitationReason,
  type AssessmentReportSourceVisibilityState,
} from "./constants.ts";

import { storedAutomaticRiskMatchesReport } from "./risk-assessment.ts";
import { reportRiskSnapshotSchema } from "./risk-snapshot-schema.ts";
export { unassessedReportRiskSnapshotSchema } from "./risk-snapshot-schema.ts";

const utf8Encoder = new TextEncoder();

/**
 * Business purpose: Measure the exact UTF-8 byte length of report text separately from JavaScript UTF-16 code-unit length.
 *
 * Business rules:
 * - Multi-byte characters such as Vietnamese diacritics and supplementary Unicode characters count by their encoded UTF-8 byte size, not string `.length`.
 *
 * Execution flow:
 * 1. Encode the supplied string as UTF-8 and return its byte length.
 *
 * Failure cases:
 * - Non-string inputs are prevented by TypeScript types and upstream schema parsing.
 *
 * Side effects:
 * - None: pure in-memory byte calculation.
 */
export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

export const identifierSchema = z
  .string()
  .min(1)
  .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_IDENTIFIER_CHARS);
export const uuidSchema = z.uuid();
export const revisionSchema = z.number().int().nonnegative();
export const sha256Schema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const commitSchema = z
  .string()
  .regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i);
export const boundedTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_TEXT_CHARS)
  .refine(
    (value) =>
      utf8ByteLength(value) <= ASSESSMENT_REPORT_V3_LIMITS.MAX_TEXT_UTF8_BYTES,
    {
      message: `Text exceeds maximum UTF-8 byte limit (${ASSESSMENT_REPORT_V3_LIMITS.MAX_TEXT_UTF8_BYTES})`,
    },
  );
export const boundedTextListSchema = z
  .array(boundedTextSchema)
  .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ARRAY_ITEMS);

const sourceReferenceSchemaV3 = z.strictObject({
  legalSourceVersionId: uuidSchema,
  legalSourceVersion: boundedTextSchema,
  documentId: identifierSchema,
  documentTitle: boundedTextSchema.optional(),
  locator: boundedTextSchema,
  contentSha256: sha256Schema,
});

export const legalRequirementSchemaV3 = z.strictObject({
  legalRequirementId: identifierSchema,
  title: boundedTextSchema,
  proposition: boundedTextSchema,
  applicabilityConditions: boundedTextListSchema,
  qualifiers: boundedTextListSchema,
  exceptions: boundedTextListSchema,
  nonRepositoryDuty: z.boolean(),
  coverageState: z.enum(LEGAL_REQUIREMENT_COVERAGE_STATES),
  sourceRefs: z
    .array(sourceReferenceSchemaV3)
    .min(1)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ARRAY_ITEMS),
});

const searchCoverageEvidenceScopeSchemaV3 = z.strictObject({
  kind: z.enum(SEARCH_COVERAGE_SCOPE_KINDS),
  path: z.string().min(1).max(REPOSITORY_SOURCE_PATH_MAX_LENGTH),
});

export const searchCoverageRecordSchemaV3 = z.strictObject({
  scopes: z
    .array(searchCoverageEvidenceScopeSchemaV3)
    .min(1)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ARRAY_ITEMS),
  executedQueriesCount: revisionSchema,
  inspectedEntryPointsCount: revisionSchema,
  truncatedQueriesCount: revisionSchema,
  knownGapsCount: revisionSchema,
  directFallbackCount: revisionSchema,
  verifiedCompleteness: z.boolean(),
});
export type SearchCoverageRecordV3 = z.infer<
  typeof searchCoverageRecordSchemaV3
>;

export const evidenceIndexSchemaV3 = z.strictObject({
  evidenceId: uuidSchema,
  type: z.enum(ASSESSMENT_EVIDENCE_TYPES),
  contentSha256: sha256Schema,
  repositoryCommit: commitSchema.nullable(),
  safeLocator: boundedTextSchema.nullable(),
  searchCoverage: searchCoverageRecordSchemaV3.nullable().optional(),
});

export const factIndexSchemaV3 = z.strictObject({
  factId: uuidSchema,
  caseRevision: revisionSchema,
  kind: z.enum(ASSESSMENT_FACT_KINDS),
  authority: z.enum(ASSESSMENT_FACT_AUTHORITIES),
  statement: boundedTextSchema,
  evidenceIds: z
    .array(uuidSchema)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ARRAY_ITEMS),
});

const decisionReferenceEntrySchemaV3 = z.strictObject({
  origin: z.literal(ASSESSMENT_REPORT_V3_REFERENCE_ORIGINS.decision),
  reference: ruleDecisionReferenceSchema,
});

const criterionReferenceEntrySchemaV3 = z.strictObject({
  origin: z.literal(ASSESSMENT_REPORT_V3_REFERENCE_ORIGINS.criterion),
  reference: ruleDecisionReferenceSchema,
});

export const assessmentReportApplicabilityBasisReferenceSchema = z.strictObject(
  {
    origin: z.literal(
      ASSESSMENT_REPORT_V3_REFERENCE_ORIGINS.applicabilityBasis,
    ),
    legalRequirementId: identifierSchema,
    kind: z.enum(RULE_DECISION_BASIS_KINDS),
    index: z.number().int().nonnegative(),
    reference: ruleDecisionReferenceSchema,
  },
);
export type AssessmentReportApplicabilityBasisReference = z.infer<
  typeof assessmentReportApplicabilityBasisReferenceSchema
>;

export const assessmentReportFactEvidenceReferenceSchema = z.strictObject({
  origin: z.literal(ASSESSMENT_REPORT_V3_REFERENCE_ORIGINS.factEvidence),
  factId: uuidSchema,
  reference: z.strictObject({
    type: z.literal(RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE),
    evidenceId: uuidSchema,
  }),
});
export type AssessmentReportFactEvidenceReference = z.infer<
  typeof assessmentReportFactEvidenceReferenceSchema
>;

const criterionSchemaV3 = z.strictObject({
  criterionId: identifierSchema,
  outcome: z.enum(RULE_DECISION_CRITERION_OUTCOMES),
  rationale: boundedTextSchema,
  references: z
    .array(criterionReferenceEntrySchemaV3)
    .min(1)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ARRAY_ITEMS),
});

const boundedRuleNarrativeSchemaV3 = z.strictObject({
  summary: boundedTextSchema,
  recommendations: boundedTextListSchema,
});

const criterionDefinitionSchemaV3 = z.strictObject({
  criterionId: identifierSchema,
  statement: boundedTextSchema,
});

/**
 * Bounded, source-pinned projection of a `LegalRequirementContextRelation` (`toRuleId != null`)
 * linked to one of the rule's direct `legalRequirementIds` within the same `ruleSetVersionId`.
 * C3 builds this solely from trusted rule-set persistence, never from model-authored output.
 */
const relatedLegalContextSchemaV3 = z.strictObject({
  relationId: identifierSchema,
  kind: z.enum(LEGAL_CONTEXT_RELATION_KINDS),
  fromLegalRequirementId: identifierSchema,
  toLegalRequirementId: identifierSchema,
  sourceRefs: z
    .array(sourceReferenceSchemaV3)
    .min(1)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ARRAY_ITEMS),
});

export const ruleDetailSchemaV3 = z.strictObject({
  assessmentRuleId: identifierSchema,
  assessmentRuleVersion: identifierSchema,
  legalRequirementIds: z
    .array(identifierSchema)
    .min(1)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ARRAY_ITEMS),
  relatedLegalContexts: z
    .array(relatedLegalContextSchemaV3)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ARRAY_ITEMS),
  concept: boundedTextSchema,
  legalIntent: boundedTextSchema,
  applicabilityGuidance: boundedTextSchema,
  criteria: z
    .array(criterionDefinitionSchemaV3)
    .min(1)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ARRAY_ITEMS),
  decisionId: uuidSchema,
  decisionRevision: revisionSchema,
  decision: ruleDecisionSchema,
  dependencyValidation: z
    .strictObject({
      caseRevision: revisionSchema,
      dependencyGraphComplete: z.literal(true),
      evidenceDependencies: z
        .array(z.strictObject({ evidenceId: uuidSchema }))
        .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_INDEX_ENTRIES),
      factDependencies: z
        .array(z.strictObject({ factId: uuidSchema }))
        .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_INDEX_ENTRIES),
    })
    .optional(),
  decisionReferences: z
    .array(decisionReferenceEntrySchemaV3)
    .min(1)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ARRAY_ITEMS),
  applicabilityBasisReferences: z
    .array(assessmentReportApplicabilityBasisReferenceSchema)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_APPLICABILITY_BASIS_REFERENCES),
  factEvidenceReferences: z
    .array(assessmentReportFactEvidenceReferenceSchema)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_FACT_EVIDENCE_REFERENCES),
  criteriaDecisions: z
    .array(criterionSchemaV3)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ARRAY_ITEMS),
  narrative: boundedRuleNarrativeSchemaV3,
  factIds: z
    .array(uuidSchema)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_FACT_EVIDENCE_REFERENCES),
  evidenceIds: z
    .array(uuidSchema)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_FACT_EVIDENCE_REFERENCES),
  sourceRefs: z
    .array(sourceReferenceSchemaV3)
    .min(1)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ARRAY_ITEMS),
});

export const assessmentReportSourceScopeSchema = z.strictObject({
  mode: z.enum(ASSESSMENT_REPORT_SOURCE_SCOPE_MODES),
  visibility: z.enum(ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES),
  sourcePathPrefix: repositorySourcePathPrefixSchema.nullable(),
  excludedPaths: z
    .array(repositorySourcePathPrefixSchema)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_EXCLUDED_PATHS),
  limitationReasons: z
    .array(z.enum(ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS))
    .max(10),
  searchCoverageEvidenceIds: z
    .array(uuidSchema)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_SEARCH_COVERAGE_EVIDENCE_IDS),
});
export type AssessmentReportSourceScope = z.infer<
  typeof assessmentReportSourceScopeSchema
>;

const actionPlanHighlightItemSchemaV3 = z.strictObject({
  actionId: identifierSchema,
  assessmentRuleId: identifierSchema,
  ruleDetailRef: identifierSchema,
  recommendationIndex: z.number().int().nonnegative(),
  priority: z.enum(ASSESSMENT_REPORT_ACTION_PRIORITIES),
});

export const assessmentReportBoundedActionPlanSchema = z.strictObject({
  maxHighlightItems: z.literal(
    ASSESSMENT_REPORT_V3_LIMITS.MAX_ACTION_PLAN_HIGHLIGHTS,
  ),
  totalRecommendations: z.number().int().nonnegative(),
  omittedCount: z.number().int().nonnegative(),
  truncated: z.boolean(),
  items: z
    .array(actionPlanHighlightItemSchemaV3)
    .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_ACTION_PLAN_HIGHLIGHTS),
});
export type AssessmentReportBoundedActionPlan = z.infer<
  typeof assessmentReportBoundedActionPlanSchema
>;

export const outcomeSummarySchemaV3 = z.strictObject({
  totalRules: z.number().int().nonnegative(),
  applicableCompliant: z.number().int().nonnegative(),
  applicableNonCompliant: z.number().int().nonnegative(),
  notApplicable: z.number().int().nonnegative(),
});

export const publicationProvenanceSchemaV3 = z.strictObject({
  sourceManifestDigest: sha256Schema.nullable(),
  publishedAt: z.string().datetime({ offset: true }).nullable(),
});

/**
 * Business purpose: Produce a canonical string key for a decision reference so multiset comparisons do not depend on property order or silent deduplication.
 *
 * Business rules:
 * - Distinguish CONFIRMED_FACT (including factId and caseRevision) from ASSESSMENT_EVIDENCE (evidenceId).
 *
 * Execution flow:
 * 1. Format the reference discriminant and immutable identifiers into a fixed string key.
 *
 * Failure cases:
 * - Invalid reference shapes are rejected by `ruleDecisionReferenceSchema` prior to key construction.
 *
 * Side effects:
 * - None: pure deterministic formatting.
 */
function canonicalReferenceKey(reference: RuleDecisionReference): string {
  return reference.type === RULE_DECISION_REFERENCE_TYPES.CONFIRMED_FACT
    ? `${reference.type}:${reference.factId}:${reference.caseRevision}`
    : `${reference.type}:${reference.evidenceId}`;
}

/**
 * Business purpose: Verify that two reference collections contain the exact same multiset of entries without silently dropping or fabricating references.
 *
 * Business rules:
 * - Cardinality and every individual entry key must match 1-to-1 after deterministic sorting.
 *
 * Execution flow:
 * 1. Compare lengths for fast mismatch detection.
 * 2. Sort copies of both key lists and compare element by element.
 *
 * Failure cases:
 * - Missing, extra, or substituted entries return false.
 *
 * Side effects:
 * - None: pure comparison on temporary sorted arrays.
 */
function haveSameReferenceMultiset(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort();
  const sortedRight = [...right].sort();
  return sortedLeft.every((value, index) => value === sortedRight[index]);
}

/**
 * Business purpose: Parse and validate a formatted repository evidence safeLocator (`path:start-end`) into a canonical repository-relative path and line span.
 *
 * Business rules:
 * - Only locators matching `<canonicalPath>:<positiveInt>-<positiveInt>` with `endLine >= startLine` and span `< MAX_LINE_SPAN` are valid.
 * - Absolute paths, traversal (`..`), alternate separators, encoded paths, control characters, and malformed ranges return null.
 *
 * Execution flow:
 * 1. Match the trailing positive-integer line-range suffix (`:<start>-<end>`).
 * 2. Validate the extracted path with `isCanonicalRepositorySourcePath` and verify integer line-range bounds.
 *
 * Failure cases:
 * - Unmatched, non-canonical, or out-of-bounds locators return null so callers fail closed rather than bypassing scope containment.
 *
 * Side effects:
 * - None: pure string and integer validation.
 */
function parseRepositorySourceSafeLocator(
  locator: string,
): { path: string; startLine: number; endLine: number } | null {
  const match = locator.match(/^(.+):([1-9]\d*)-([1-9]\d*)$/u);
  if (!match) return null;
  const [, path, startText, endText] = match;
  if (!isCanonicalRepositorySourcePath(path)) return null;
  const startLine = Number(startText);
  const endLine = Number(endText);
  if (
    !Number.isSafeInteger(startLine) ||
    !Number.isSafeInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine ||
    endLine - startLine >= ASSESSMENT_DOMAIN_LIMITS.MAX_LINE_SPAN
  ) {
    return null;
  }
  return { path, startLine, endLine };
}

/**
 * Business purpose: Enforce structural, snapshot-pinned scope binding, coverage provenance, and evidence-index consistency for V3 repository source scope declarations, ensuring KNOWN_FULL visibility is backed by verified platform scan completeness rather than unverified agent observations.
 *
 * Business rules:
 * - `sourceScope` cannot widen beyond `pins.sourcePathPrefix`: a pinned subtree snapshot (`pins.sourcePathPrefix !== null`) forbids `WHOLE_REPOSITORY` and requires `SUBTREE` `sourcePathPrefix === pins.sourcePathPrefix` (or `UNKNOWN` scope/visibility), while a whole-repository snapshot pin (`pins.sourcePathPrefix === null`) forbids `SUBTREE` without an authoritative narrowing policy.
 * - `WHOLE_REPOSITORY` forbids a `sourcePathPrefix`; `SUBTREE` requires a canonical `sourcePathPrefix`; `UNKNOWN` mode requires `null` prefix and `UNKNOWN` visibility.
 * - `KNOWN_FULL` visibility represents verified full source visibility and completeness across the target repository scope. It forbids exclusions or limitation reasons AND requires at least one verified `SEARCH_COVERAGE` evidence entry. Each referenced `SEARCH_COVERAGE` entry must have `verifiedCompleteness: true` backed by authoritative platform scan completion, meaningful search activity (`executedQueriesCount >= 1` or `inspectedEntryPointsCount >= 1`), `truncatedQueriesCount === 0`, `knownGapsCount === 0`, and must include a scope with `kind === SEARCH_COVERAGE_SCOPE_KINDS.SOURCE_DIRECTORY` covering the pinned root (`.` for whole repo or `pins.sourcePathPrefix` for subtree). Agent self-reported observations (`verifiedCompleteness: false`), empty activity (0 queries and 0 entry points), file/graph scopes (`GRAPH_INDEX`, `SOURCE_FILE`), truncated queries, or known gaps cannot establish `KNOWN_FULL`.
 * - Mandatory C3 writer gate: C3 writer derives query/gap/entrypoint counts and MUST NOT set `verifiedCompleteness: true` from agent self-reporting alone without platform scan completion (e.g. `RepositoryScanJob` status `READY` without exclusions). When completeness is unproven, the report must remain conservative (`KNOWN_LIMITED` or `UNKNOWN`).
 * - `KNOWN_LIMITED` requires explicit exclusions or limitation reasons and never `VISIBILITY_UNKNOWN`; `UNKNOWN` visibility forbids exclusions and known-limitation codes.
 * - `REPOSITORY_SOURCE` evidence locators must lie within `pins.sourcePathPrefix`, declared `sourceScope.sourcePathPrefix`, and outside `excludedPaths`.
 *
 * Execution flow:
 * 1. Validate mode, prefix, snapshot-pin binding (`pins.sourcePathPrefix`), visibility, exclusions, and limitation reasons.
 * 2. Verify uniqueness, `SEARCH_COVERAGE` type, non-null verified coverage metadata, meaningful search activity, verified completeness, zero truncations/gaps, and directory-level root coverage guarantees for `KNOWN_FULL`.
 * 3. Check `REPOSITORY_SOURCE` evidence locators against pinned snapshot prefix, declared subtree, and excluded path boundaries.
 *
 * Failure cases:
 * - Contradictory, broadened, duplicate, unverified, superficial, out-of-scope, or unproven-full-coverage declarations add targeted Zod custom issues.
 *
 * Side effects:
 * - None: records validation issues on the Zod refinement context only.
 */
export function validateV3SourceScope(
  report: {
    pins: {
      sourcePathPrefix?: string | null;
      repositoryCommit: string;
    };
    sourceScope: AssessmentReportSourceScope;
    evidenceIndex: ReadonlyArray<z.infer<typeof evidenceIndexSchemaV3>>;
  },
  evidenceById: ReadonlyMap<string, z.infer<typeof evidenceIndexSchemaV3>>,
  context: z.RefinementCtx,
  /** Restricts the evidence whose locators are checked (a repository of a set); absent means all evidence. */
  includeEvidence: (
    item: z.infer<typeof evidenceIndexSchemaV3>,
  ) => boolean = () => true,
): void {
  const { sourceScope } = report;
  const pinnedPrefix = report.pins.sourcePathPrefix ?? null;

  if (pinnedPrefix !== null) {
    if (
      sourceScope.mode === ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.WHOLE_REPOSITORY
    ) {
      context.addIssue({
        code: "custom",
        path: ["sourceScope", "mode"],
        message:
          "Cannot declare WHOLE_REPOSITORY source scope when repositorySnapshot is pinned to a SUBTREE",
      });
    } else if (
      sourceScope.mode === ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.SUBTREE &&
      sourceScope.sourcePathPrefix !== null &&
      sourceScope.sourcePathPrefix !== pinnedPrefix
    ) {
      context.addIssue({
        code: "custom",
        path: ["sourceScope", "sourcePathPrefix"],
        message: `SUBTREE sourcePathPrefix (${sourceScope.sourcePathPrefix}) does not match pinned repositorySnapshot sourcePathPrefix (${pinnedPrefix})`,
      });
    }
  } else if (
    sourceScope.mode === ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.SUBTREE
  ) {
    context.addIssue({
      code: "custom",
      path: ["sourceScope", "mode"],
      message:
        "SUBTREE source scope is unsupported when pinned repositorySnapshot is whole repository without an authoritative narrowing policy",
    });
  }

  if (
    sourceScope.mode ===
      ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.WHOLE_REPOSITORY &&
    sourceScope.sourcePathPrefix !== null
  ) {
    context.addIssue({
      code: "custom",
      path: ["sourceScope", "sourcePathPrefix"],
      message: "WHOLE_REPOSITORY source scope must have null sourcePathPrefix",
    });
  }
  if (
    sourceScope.mode === ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.SUBTREE &&
    sourceScope.sourcePathPrefix === null
  ) {
    context.addIssue({
      code: "custom",
      path: ["sourceScope", "sourcePathPrefix"],
      message: "SUBTREE source scope requires a non-null sourcePathPrefix",
    });
  }
  if (sourceScope.mode === ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.UNKNOWN) {
    if (sourceScope.sourcePathPrefix !== null) {
      context.addIssue({
        code: "custom",
        path: ["sourceScope", "sourcePathPrefix"],
        message: "UNKNOWN source scope mode must have null sourcePathPrefix",
      });
    }
    if (
      sourceScope.visibility !==
      ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.UNKNOWN
    ) {
      context.addIssue({
        code: "custom",
        path: ["sourceScope", "visibility"],
        message: "UNKNOWN source scope mode requires UNKNOWN visibility",
      });
    }
  }

  if (
    new Set(sourceScope.excludedPaths).size !== sourceScope.excludedPaths.length
  ) {
    context.addIssue({
      code: "custom",
      path: ["sourceScope", "excludedPaths"],
      message: "Excluded paths must be unique",
    });
  }
  if (
    new Set(sourceScope.limitationReasons).size !==
    sourceScope.limitationReasons.length
  ) {
    context.addIssue({
      code: "custom",
      path: ["sourceScope", "limitationReasons"],
      message: "Limitation reasons must be unique",
    });
  }
  if (
    new Set(sourceScope.searchCoverageEvidenceIds).size !==
    sourceScope.searchCoverageEvidenceIds.length
  ) {
    context.addIssue({
      code: "custom",
      path: ["sourceScope", "searchCoverageEvidenceIds"],
      message: "Search coverage evidence IDs must be unique",
    });
  }

  if (
    sourceScope.mode === ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.SUBTREE &&
    sourceScope.sourcePathPrefix !== null
  ) {
    for (const [index, excludedPath] of sourceScope.excludedPaths.entries()) {
      if (
        excludedPath === sourceScope.sourcePathPrefix ||
        !isRepositoryPathInSourceScope(
          excludedPath,
          sourceScope.sourcePathPrefix,
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["sourceScope", "excludedPaths", index],
          message:
            "Excluded path under SUBTREE scope must be a proper descendant of sourcePathPrefix",
        });
      }
    }
  }

  if (
    sourceScope.visibility ===
    ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_FULL
  ) {
    if (
      sourceScope.excludedPaths.length > 0 ||
      sourceScope.limitationReasons.length > 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["sourceScope", "visibility"],
        message:
          "KNOWN_FULL source visibility cannot declare excludedPaths or limitationReasons",
      });
    }
  } else if (
    sourceScope.visibility ===
    ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_LIMITED
  ) {
    if (
      sourceScope.excludedPaths.length === 0 &&
      sourceScope.limitationReasons.length === 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["sourceScope"],
        message:
          "KNOWN_LIMITED source visibility requires excludedPaths or limitationReasons",
      });
    }
    if (
      sourceScope.limitationReasons.includes(
        ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.VISIBILITY_UNKNOWN,
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["sourceScope", "limitationReasons"],
        message:
          "KNOWN_LIMITED visibility cannot use VISIBILITY_UNKNOWN limitation reason",
      });
    }
    const hasExcludedPathsReason = sourceScope.limitationReasons.includes(
      ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.EXCLUDED_PATHS,
    );
    if (sourceScope.excludedPaths.length > 0 && !hasExcludedPathsReason) {
      context.addIssue({
        code: "custom",
        path: ["sourceScope", "limitationReasons"],
        message:
          "Declaring excludedPaths requires EXCLUDED_PATHS in limitationReasons",
      });
    }
    if (hasExcludedPathsReason && sourceScope.excludedPaths.length === 0) {
      context.addIssue({
        code: "custom",
        path: ["sourceScope", "excludedPaths"],
        message:
          "EXCLUDED_PATHS limitation reason requires at least one entry in excludedPaths",
      });
    }
  } else {
    if (sourceScope.excludedPaths.length > 0) {
      context.addIssue({
        code: "custom",
        path: ["sourceScope", "excludedPaths"],
        message: "UNKNOWN source visibility cannot declare excludedPaths",
      });
    }
    if (
      sourceScope.limitationReasons.some(
        (reason) =>
          reason !==
          ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.VISIBILITY_UNKNOWN,
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["sourceScope", "limitationReasons"],
        message:
          "UNKNOWN source visibility may only record VISIBILITY_UNKNOWN limitation reason",
      });
    }
  }

  if (
    sourceScope.visibility ===
      ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_FULL &&
    sourceScope.searchCoverageEvidenceIds.length === 0
  ) {
    context.addIssue({
      code: "custom",
      path: ["sourceScope", "searchCoverageEvidenceIds"],
      message:
        "KNOWN_FULL source visibility requires at least one verified search coverage evidence entry",
    });
  }

  let hasPinnedCoverageScope = false;
  for (const [
    index,
    coverageId,
  ] of sourceScope.searchCoverageEvidenceIds.entries()) {
    const entry = evidenceById.get(coverageId);
    if (!entry) {
      context.addIssue({
        code: "custom",
        path: ["sourceScope", "searchCoverageEvidenceIds", index],
        message: `Unknown search coverage evidence ${coverageId}`,
      });
    } else if (entry.type !== ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE) {
      context.addIssue({
        code: "custom",
        path: ["sourceScope", "searchCoverageEvidenceIds", index],
        message: `Evidence ${coverageId} must have type SEARCH_COVERAGE`,
      });
    } else if (
      sourceScope.visibility ===
      ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_FULL
    ) {
      if (!entry.searchCoverage) {
        context.addIssue({
          code: "custom",
          path: ["sourceScope", "searchCoverageEvidenceIds", index],
          message: `Search coverage evidence ${coverageId} must include verified searchCoverage metadata to establish KNOWN_FULL visibility`,
        });
      } else {
        if (!entry.searchCoverage.verifiedCompleteness) {
          context.addIssue({
            code: "custom",
            path: ["sourceScope", "searchCoverageEvidenceIds", index],
            message: `Search coverage evidence ${coverageId} has unverified completeness (Root observation only) and cannot establish KNOWN_FULL visibility`,
          });
        }
        if (
          entry.searchCoverage.executedQueriesCount === 0 &&
          entry.searchCoverage.inspectedEntryPointsCount === 0
        ) {
          context.addIssue({
            code: "custom",
            path: ["sourceScope", "searchCoverageEvidenceIds", index],
            message: `Search coverage evidence ${coverageId} lacks meaningful search activity (0 queries and 0 entry points) and cannot establish KNOWN_FULL visibility`,
          });
        }
        if (entry.searchCoverage.truncatedQueriesCount > 0) {
          context.addIssue({
            code: "custom",
            path: ["sourceScope", "searchCoverageEvidenceIds", index],
            message: `Search coverage evidence ${coverageId} has truncated queries (${entry.searchCoverage.truncatedQueriesCount}) and cannot establish KNOWN_FULL visibility`,
          });
        }
        if (entry.searchCoverage.knownGapsCount > 0) {
          context.addIssue({
            code: "custom",
            path: ["sourceScope", "searchCoverageEvidenceIds", index],
            message: `Search coverage evidence ${coverageId} has known coverage gaps (${entry.searchCoverage.knownGapsCount}) and cannot establish KNOWN_FULL visibility`,
          });
        }
        const expectedRoot = pinnedPrefix === null ? "." : pinnedPrefix;
        if (
          entry.searchCoverage.scopes.some(
            (scope) =>
              scope.kind === SEARCH_COVERAGE_SCOPE_KINDS.SOURCE_DIRECTORY &&
              scope.path === expectedRoot,
          )
        ) {
          hasPinnedCoverageScope = true;
        }
      }
    }
  }

  if (
    sourceScope.visibility ===
      ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_FULL &&
    sourceScope.searchCoverageEvidenceIds.length > 0 &&
    !hasPinnedCoverageScope
  ) {
    context.addIssue({
      code: "custom",
      path: ["sourceScope", "searchCoverageEvidenceIds"],
      message:
        pinnedPrefix === null
          ? "WHOLE_REPOSITORY KNOWN_FULL visibility requires verified SOURCE_DIRECTORY search coverage covering repository root ('.')"
          : `SUBTREE KNOWN_FULL visibility requires verified SOURCE_DIRECTORY search coverage covering '${pinnedPrefix}'`,
    });
  }

  for (const [index, item] of report.evidenceIndex.entries()) {
    if (!includeEvidence(item)) continue;
    if (item.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE) {
      if (item.safeLocator === null) continue;
      const parsedLocator = parseRepositorySourceSafeLocator(item.safeLocator);
      if (!parsedLocator) {
        context.addIssue({
          code: "custom",
          path: ["evidenceIndex", index, "safeLocator"],
          message:
            "REPOSITORY_SOURCE evidence safeLocator must match canonical <path>:<startLine>-<endLine>",
        });
        continue;
      }
      if (
        pinnedPrefix !== null &&
        !isRepositoryPathInSourceScope(parsedLocator.path, pinnedPrefix)
      ) {
        context.addIssue({
          code: "custom",
          path: ["evidenceIndex", index, "safeLocator"],
          message:
            "REPOSITORY_SOURCE evidence path lies outside pinned repositorySnapshot sourcePathPrefix",
        });
      }
      if (
        sourceScope.mode === ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.SUBTREE &&
        sourceScope.sourcePathPrefix !== null &&
        !isRepositoryPathInSourceScope(
          parsedLocator.path,
          sourceScope.sourcePathPrefix,
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["evidenceIndex", index, "safeLocator"],
          message:
            "REPOSITORY_SOURCE evidence path lies outside declared SUBTREE sourcePathPrefix",
        });
      }
      if (
        sourceScope.excludedPaths.some((excluded) =>
          isRepositoryPathInSourceScope(parsedLocator.path, excluded),
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["evidenceIndex", index, "safeLocator"],
          message:
            "REPOSITORY_SOURCE evidence path falls inside declared excludedPaths",
        });
      }
    }
  }
}

/**
 * Business purpose: Enforce exact bounded action-plan accounting and provenance linkage back to `ruleDetails` across the 199/200/201 recommendation boundary.
 *
 * Business rules:
 * - Per-rule `ruleDetails[].narrative.recommendations` remain the complete, untruncated source of truth.
 * - `boundedActionPlan.totalRecommendations` must equal the sum of all per-rule recommendation counts.
 * - When `totalRecommendations <= 200`, `items.length === totalRecommendations`, `omittedCount === 0`, and `truncated === false`; when `totalRecommendations > 200`, `items.length === 200`, `omittedCount === totalRecommendations - 200`, and `truncated === true`.
 * - Every highlight item must uniquely and deterministically bind to an existing rule index and recommendation index.
 *
 * Execution flow:
 * 1. Compute expected recommendation totals and bounded highlight/omission counts.
 * 2. Verify highlight item identities, rule pointers, and recommendation indices without silent loss.
 *
 * Failure cases:
 * - Mismatched totals, silent truncation, duplicate action IDs, or dangling rule/index pointers record Zod issues.
 *
 * Side effects:
 * - None: records validation issues on the Zod refinement context only.
 */
function validateV3BoundedActionPlan(
  report: {
    ruleDetails: ReadonlyArray<z.infer<typeof ruleDetailSchemaV3>>;
    boundedActionPlan: AssessmentReportBoundedActionPlan;
  },
  ruleIndexById: ReadonlyMap<string, number>,
  context: z.RefinementCtx,
): void {
  const { boundedActionPlan } = report;
  const expectedTotal = report.ruleDetails.reduce(
    (sum, rule) => sum + rule.narrative.recommendations.length,
    0,
  );
  const expectedIncluded = Math.min(
    expectedTotal,
    boundedActionPlan.maxHighlightItems,
  );
  const expectedOmitted = expectedTotal - expectedIncluded;
  const expectedTruncated = expectedTotal > boundedActionPlan.maxHighlightItems;

  if (boundedActionPlan.totalRecommendations !== expectedTotal) {
    context.addIssue({
      code: "custom",
      path: ["boundedActionPlan", "totalRecommendations"],
      message: `totalRecommendations (${boundedActionPlan.totalRecommendations}) must equal sum of rule recommendations (${expectedTotal})`,
    });
  }
  if (boundedActionPlan.items.length !== expectedIncluded) {
    context.addIssue({
      code: "custom",
      path: ["boundedActionPlan", "items"],
      message: `boundedActionPlan.items length (${boundedActionPlan.items.length}) must equal ${expectedIncluded}`,
    });
  }
  if (boundedActionPlan.omittedCount !== expectedOmitted) {
    context.addIssue({
      code: "custom",
      path: ["boundedActionPlan", "omittedCount"],
      message: `omittedCount (${boundedActionPlan.omittedCount}) must equal ${expectedOmitted}`,
    });
  }
  if (boundedActionPlan.truncated !== expectedTruncated) {
    context.addIssue({
      code: "custom",
      path: ["boundedActionPlan", "truncated"],
      message: `truncated must be ${String(expectedTruncated)} for ${expectedTotal} recommendations`,
    });
  }

  const seenActionIds = new Set<string>();
  const seenRuleRecKeys = new Set<string>();
  for (const [index, item] of boundedActionPlan.items.entries()) {
    const ruleIndex = ruleIndexById.get(item.assessmentRuleId);
    if (ruleIndex === undefined) {
      context.addIssue({
        code: "custom",
        path: ["boundedActionPlan", "items", index, "assessmentRuleId"],
        message: `Unknown AssessmentRule ${item.assessmentRuleId} in boundedActionPlan`,
      });
      continue;
    }
    const rule = report.ruleDetails[ruleIndex];
    const expectedRef = `/ruleDetails/${ruleIndex}`;
    if (item.ruleDetailRef !== expectedRef) {
      context.addIssue({
        code: "custom",
        path: ["boundedActionPlan", "items", index, "ruleDetailRef"],
        message: `ruleDetailRef must equal ${expectedRef}`,
      });
    }
    const expectedActionId = `${item.assessmentRuleId}#${item.recommendationIndex}`;
    if (item.actionId !== expectedActionId) {
      context.addIssue({
        code: "custom",
        path: ["boundedActionPlan", "items", index, "actionId"],
        message: `actionId must equal ${expectedActionId}`,
      });
    }
    if (item.recommendationIndex >= rule.narrative.recommendations.length) {
      context.addIssue({
        code: "custom",
        path: ["boundedActionPlan", "items", index, "recommendationIndex"],
        message: `recommendationIndex ${item.recommendationIndex} is out of bounds for rule ${item.assessmentRuleId}`,
      });
    }
    if (seenActionIds.has(item.actionId)) {
      context.addIssue({
        code: "custom",
        path: ["boundedActionPlan", "items", index, "actionId"],
        message: `Duplicate actionId ${item.actionId} in boundedActionPlan`,
      });
    }
    seenActionIds.add(item.actionId);

    const ruleRecKey = `${item.assessmentRuleId}:${item.recommendationIndex}`;
    if (seenRuleRecKeys.has(ruleRecKey)) {
      context.addIssue({
        code: "custom",
        path: ["boundedActionPlan", "items", index],
        message: `Duplicate recommendation reference ${ruleRecKey} in boundedActionPlan`,
      });
    }
    seenRuleRecKeys.add(ruleRecKey);
  }
}

/**
 * Business purpose: Tell the shared V3/V4 report invariants which repository pin each evidence item must agree with.
 * Business rules:
 * - A single-repository report binds every evidence item to its one pin.
 * - A multi-repository report binds an item to the pin its `repositoryKey` names; an item that names no pinned repository has no pin.
 * - Evidence that is not repository-specific (a customer answer) may carry the commit of any pinned repository.
 * Execution flow:
 * 1. Look the evidence key up in `pinByKey`; items without a key use `defaultPin`.
 * 2. Check customer-answer commits against `humanAnswerCommits`.
 * 3. Skip the shared source-scope check when the caller validates every repository's scope itself.
 * Failure cases:
 * - Describes the checks only; the invariants report the issues.
 * Side effects:
 * - None.
 */
export interface ReportRepositoryBinding {
  /** Whether the identity block must repeat the pinned repository (the single-repository shape). */
  checkIdentity: boolean;
  pinByKey: ReadonlyMap<
    string,
    { commit: string; sourcePathPrefix: string | null }
  >;
  /** The pin of an evidence item that names no repository; null when a key is mandatory. */
  defaultPin: { commit: string; sourcePathPrefix: string | null } | null;
  humanAnswerCommits: ReadonlySet<string>;
  skipSourceScope: boolean;
}

/**
 * Business purpose: Bind every V3 evidence item to the report's single pinned repository.
 * Business rules:
 * - The pinned commit and source prefix of a V3 report apply to all of its evidence.
 * Execution flow:
 * 1. Capture the pin and return the binding.
 * Failure cases:
 * - Pure construction that cannot fail for a parsed report.
 * Side effects:
 * - Pure construction without persistence or validation issues.
 */
function singleRepositoryBinding(
  report: AssessmentFinalReportV3,
): ReportRepositoryBinding {
  const pin = {
    commit: report.pins.repositoryCommit,
    sourcePathPrefix: report.pins.sourcePathPrefix ?? null,
  };
  return {
    checkIdentity: true,
    pinByKey: new Map(),
    defaultPin: pin,
    humanAnswerCommits: new Set([pin.commit.toLowerCase()]),
    skipSourceScope: false,
  };
}

/**
 * Business purpose: Validate all V3 report cross-field invariants covering pins, criterion equality, related legal context authorization, reference/evidence transitive closure, source scope, outcome totals, and bounded action plan.
 *
 * Business rules:
 * - Identity, decision pins, rule versions, legal source pins, snapshot `sourcePathPrefix`, and unique IDs must remain strictly consistent.
 * - Projected criteria must correspond 1-to-1 with declared and accepted criteria and match canonical outcomes and references without relying on prose equality.
 * - `decision.legalContextRefs` IDs must be unique and authorized either by direct `rule.legalRequirementIds` or by a pinned `rule.relatedLegalContexts` target (`toLegalRequirementId`), matching `AssessmentCaseSupport` + `DecisionValidator` authority without fabricating context links.
 * - Decision, criterion, applicability-basis, and fact-linked evidence references must achieve full transitive closure into `factIndex` and `evidenceIndex` while preserving origin and `HUMAN_PROVIDED` authority.
 *
 * Execution flow:
 * 1. Validate identity/pins and index uniqueness for requirements, rules, facts, and evidence.
 * 2. Validate evidence types, locators, and `SEARCH_COVERAGE` scope and verified completeness metadata boundaries.
 * 3. Validate each rule's pins, direct + related legal context authorization, criteria projection, reference multisets, transitive fact->evidence closure, and source pins.
 * 4. Validate outcome totals, snapshot-pinned source scope & coverage provenance, and bounded action-plan invariants.
 *
 * Failure cases:
 * - Any canonical inconsistency, unauthorized or duplicate legal context ref, dangling reference, authority elevation, or scope contradiction adds structured Zod issues.
 *
 * Side effects:
 * - None: pure validation on the parsed candidate V3 report.
 */
export function validateAssessmentFinalReportV3Invariants(
  report: AssessmentFinalReportV3,
  context: z.RefinementCtx,
  binding: ReportRepositoryBinding = singleRepositoryBinding(report),
): void {
  if (
    binding.checkIdentity &&
    (report.identity.repositorySnapshotId !==
      report.pins.repositorySnapshotId ||
      report.identity.repositoryCommit.toLowerCase() !==
        report.pins.repositoryCommit.toLowerCase())
  ) {
    context.addIssue({
      code: "custom",
      path: ["identity"],
      message: "Report identity must match its pinned repository identity",
    });
  }

  const ruleIndexById = new Map<string, number>();
  const decisionIds = new Set<string>();
  for (const [index, rule] of report.ruleDetails.entries()) {
    if (ruleIndexById.has(rule.assessmentRuleId)) {
      context.addIssue({
        code: "custom",
        path: ["ruleDetails", index, "assessmentRuleId"],
        message: "AssessmentRule IDs must be unique",
      });
    } else {
      ruleIndexById.set(rule.assessmentRuleId, index);
    }
    if (decisionIds.has(rule.decisionId)) {
      context.addIssue({
        code: "custom",
        path: ["ruleDetails", index, "decisionId"],
        message: "Decision IDs must be unique across ruleDetails",
      });
    }
    decisionIds.add(rule.decisionId);
  }

  const requirementIds = new Set<string>();
  for (const [index, requirement] of report.legalRequirements.entries()) {
    if (requirementIds.has(requirement.legalRequirementId)) {
      context.addIssue({
        code: "custom",
        path: ["legalRequirements", index, "legalRequirementId"],
        message: "LegalRequirement IDs must be unique",
      });
    }
    requirementIds.add(requirement.legalRequirementId);
    for (const [sourceIdx, source] of requirement.sourceRefs.entries()) {
      if (
        source.legalSourceVersionId !== report.pins.legalSourceVersionId ||
        source.legalSourceVersion !== report.pins.legalSourceVersion
      ) {
        context.addIssue({
          code: "custom",
          path: ["legalRequirements", index, "sourceRefs", sourceIdx],
          message:
            "LegalRequirement source does not match pinned LegalSourceVersion",
        });
      }
    }
  }

  const evidenceById = new Map<string, z.infer<typeof evidenceIndexSchemaV3>>();
  for (const [index, item] of report.evidenceIndex.entries()) {
    if (evidenceById.has(item.evidenceId)) {
      context.addIssue({
        code: "custom",
        path: ["evidenceIndex", index, "evidenceId"],
        message: "Evidence index IDs must be unique",
      });
    } else {
      evidenceById.set(item.evidenceId, item);
    }

    const itemKey = (item as { repositoryKey?: string | null }).repositoryKey;
    const bound = itemKey
      ? (binding.pinByKey.get(itemKey) ?? null)
      : binding.defaultPin;
    const pinnedCommit = bound?.commit.toLowerCase() ?? null;
    const pinnedEvidencePrefix = bound?.sourcePathPrefix ?? null;
    if (
      bound === null &&
      item.type !== ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER
    ) {
      context.addIssue({
        code: "custom",
        path: ["evidenceIndex", index, "repositoryKey"],
        message:
          "Repository evidence must name a repository pinned to the report",
      });
    }
    if (
      item.type !== ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE &&
      item.searchCoverage !== undefined &&
      item.searchCoverage !== null
    ) {
      context.addIssue({
        code: "custom",
        path: ["evidenceIndex", index, "searchCoverage"],
        message:
          "Non-SEARCH_COVERAGE evidence cannot carry searchCoverage metadata",
      });
    }
    if (item.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE) {
      if (
        item.repositoryCommit === null ||
        (pinnedCommit !== null &&
          item.repositoryCommit.toLowerCase() !== pinnedCommit)
      ) {
        context.addIssue({
          code: "custom",
          path: ["evidenceIndex", index, "repositoryCommit"],
          message:
            "REPOSITORY_SOURCE evidence must match pinned repositoryCommit",
        });
      }
      if (item.safeLocator === null) {
        context.addIssue({
          code: "custom",
          path: ["evidenceIndex", index, "safeLocator"],
          message: "REPOSITORY_SOURCE evidence requires a non-null safeLocator",
        });
      }
    } else if (item.type === ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE) {
      if (
        item.repositoryCommit === null ||
        (pinnedCommit !== null &&
          item.repositoryCommit.toLowerCase() !== pinnedCommit)
      ) {
        context.addIssue({
          code: "custom",
          path: ["evidenceIndex", index, "repositoryCommit"],
          message:
            "SEARCH_COVERAGE evidence must match pinned repositoryCommit",
        });
      }
      if (item.safeLocator !== null) {
        context.addIssue({
          code: "custom",
          path: ["evidenceIndex", index, "safeLocator"],
          message: "SEARCH_COVERAGE evidence must have null safeLocator",
        });
      }
      if (item.searchCoverage) {
        if (item.searchCoverage.verifiedCompleteness) {
          if (
            item.searchCoverage.executedQueriesCount === 0 &&
            item.searchCoverage.inspectedEntryPointsCount === 0
          ) {
            context.addIssue({
              code: "custom",
              path: [
                "evidenceIndex",
                index,
                "searchCoverage",
                "verifiedCompleteness",
              ],
              message:
                "SEARCH_COVERAGE cannot claim verifiedCompleteness without meaningful search activity (0 queries and 0 entry points)",
            });
          }
          if (item.searchCoverage.truncatedQueriesCount > 0) {
            context.addIssue({
              code: "custom",
              path: [
                "evidenceIndex",
                index,
                "searchCoverage",
                "verifiedCompleteness",
              ],
              message:
                "SEARCH_COVERAGE cannot claim verifiedCompleteness when truncated queries exist",
            });
          }
          if (item.searchCoverage.knownGapsCount > 0) {
            context.addIssue({
              code: "custom",
              path: [
                "evidenceIndex",
                index,
                "searchCoverage",
                "verifiedCompleteness",
              ],
              message:
                "SEARCH_COVERAGE cannot claim verifiedCompleteness when known gaps exist",
            });
          }
        }
        for (const [
          scopeIdx,
          scopeEntry,
        ] of item.searchCoverage.scopes.entries()) {
          if (scopeEntry.path === ".") {
            if (pinnedEvidencePrefix !== null) {
              context.addIssue({
                code: "custom",
                path: [
                  "evidenceIndex",
                  index,
                  "searchCoverage",
                  "scopes",
                  scopeIdx,
                  "path",
                ],
                message:
                  "Search coverage scope '.' is only valid when pinned sourcePathPrefix is null",
              });
            }
          } else if (!isCanonicalRepositorySourcePath(scopeEntry.path)) {
            context.addIssue({
              code: "custom",
              path: [
                "evidenceIndex",
                index,
                "searchCoverage",
                "scopes",
                scopeIdx,
                "path",
              ],
              message:
                "Search coverage scope path must be canonical repository path or '.'",
            });
          } else if (
            pinnedEvidencePrefix !== null &&
            !isRepositoryPathInSourceScope(
              scopeEntry.path,
              pinnedEvidencePrefix,
            )
          ) {
            context.addIssue({
              code: "custom",
              path: [
                "evidenceIndex",
                index,
                "searchCoverage",
                "scopes",
                scopeIdx,
                "path",
              ],
              message:
                "Search coverage scope path lies outside pinned repositorySnapshot sourcePathPrefix",
            });
          }
        }
      }
    } else {
      if (item.safeLocator !== null) {
        context.addIssue({
          code: "custom",
          path: ["evidenceIndex", index, "safeLocator"],
          message:
            "HUMAN_ANSWER evidence cannot carry a repository safeLocator",
        });
      }
      if (
        item.repositoryCommit !== null &&
        !binding.humanAnswerCommits.has(item.repositoryCommit.toLowerCase())
      ) {
        context.addIssue({
          code: "custom",
          path: ["evidenceIndex", index, "repositoryCommit"],
          message:
            "HUMAN_ANSWER repositoryCommit, when present, must match pinned repositoryCommit",
        });
      }
    }
  }

  const factById = new Map<string, z.infer<typeof factIndexSchemaV3>>();
  for (const [index, fact] of report.factIndex.entries()) {
    if (factById.has(fact.factId)) {
      context.addIssue({
        code: "custom",
        path: ["factIndex", index, "factId"],
        message: "Fact index IDs must be unique",
      });
    } else {
      factById.set(fact.factId, fact);
    }

    if (fact.caseRevision > report.caseRevision) {
      context.addIssue({
        code: "custom",
        path: ["factIndex", index, "caseRevision"],
        message: "Fact caseRevision cannot exceed report caseRevision",
      });
    }
    if (new Set(fact.evidenceIds).size !== fact.evidenceIds.length) {
      context.addIssue({
        code: "custom",
        path: ["factIndex", index, "evidenceIds"],
        message: "Fact evidenceIds must be unique",
      });
    }
    if (
      fact.authority === ASSESSMENT_FACT_AUTHORITIES.EVIDENCE_CITED &&
      fact.evidenceIds.length === 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["factIndex", index, "evidenceIds"],
        message:
          "EVIDENCE_CITED fact must link to at least one evidence index entry",
      });
    }

    for (const [evIndex, evidenceId] of fact.evidenceIds.entries()) {
      const evidence = evidenceById.get(evidenceId);
      if (!evidence) {
        context.addIssue({
          code: "custom",
          path: ["factIndex", index, "evidenceIds", evIndex],
          message: `Unknown fact evidence index entry ${evidenceId}`,
        });
        continue;
      }
      if (
        fact.authority === ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED &&
        evidence.type !== ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER
      ) {
        context.addIssue({
          code: "custom",
          path: ["factIndex", index, "evidenceIds", evIndex],
          message:
            "HUMAN_PROVIDED fact cannot link to non-HUMAN_ANSWER repository evidence",
        });
      }
      if (
        fact.authority === ASSESSMENT_FACT_AUTHORITIES.EVIDENCE_CITED &&
        evidence.type === ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER
      ) {
        context.addIssue({
          code: "custom",
          path: ["factIndex", index, "evidenceIds", evIndex],
          message: "EVIDENCE_CITED fact cannot rely on HUMAN_ANSWER evidence",
        });
      }
    }
  }

  for (const [ruleIndex, rule] of report.ruleDetails.entries()) {
    if (
      new Set(rule.legalRequirementIds).size !== rule.legalRequirementIds.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["ruleDetails", ruleIndex, "legalRequirementIds"],
        message: "Per-rule legalRequirementIds must be unique",
      });
    }
    const ruleRequirementIds = new Set(rule.legalRequirementIds);
    for (const requirementId of rule.legalRequirementIds) {
      if (!requirementIds.has(requirementId)) {
        context.addIssue({
          code: "custom",
          path: ["ruleDetails", ruleIndex, "legalRequirementIds"],
          message: `Unknown LegalRequirement ${requirementId}`,
        });
      }
    }

    const seenRelationIds = new Set<string>();
    const seenRelationTuples = new Set<string>();
    const relatedContextTargetIds = new Set<string>();
    for (const [relIdx, relation] of rule.relatedLegalContexts.entries()) {
      if (seenRelationIds.has(relation.relationId)) {
        context.addIssue({
          code: "custom",
          path: [
            "ruleDetails",
            ruleIndex,
            "relatedLegalContexts",
            relIdx,
            "relationId",
          ],
          message: `Duplicate relationId ${relation.relationId} in relatedLegalContexts`,
        });
      }
      seenRelationIds.add(relation.relationId);

      const relationTuple = `${relation.fromLegalRequirementId}:${relation.toLegalRequirementId}:${relation.kind}`;
      if (seenRelationTuples.has(relationTuple)) {
        context.addIssue({
          code: "custom",
          path: ["ruleDetails", ruleIndex, "relatedLegalContexts", relIdx],
          message: `Duplicate relation (${relationTuple}) in relatedLegalContexts`,
        });
      }
      seenRelationTuples.add(relationTuple);

      if (!ruleRequirementIds.has(relation.fromLegalRequirementId)) {
        context.addIssue({
          code: "custom",
          path: [
            "ruleDetails",
            ruleIndex,
            "relatedLegalContexts",
            relIdx,
            "fromLegalRequirementId",
          ],
          message: `fromLegalRequirementId ${relation.fromLegalRequirementId} is not directly linked to rule ${rule.assessmentRuleId}`,
        });
      }

      if (!requirementIds.has(relation.toLegalRequirementId)) {
        context.addIssue({
          code: "custom",
          path: [
            "ruleDetails",
            ruleIndex,
            "relatedLegalContexts",
            relIdx,
            "toLegalRequirementId",
          ],
          message: `Unknown LegalRequirement ${relation.toLegalRequirementId} in relatedLegalContexts`,
        });
      } else {
        relatedContextTargetIds.add(relation.toLegalRequirementId);
      }

      for (const [sourceIdx, source] of relation.sourceRefs.entries()) {
        if (
          source.legalSourceVersionId !== report.pins.legalSourceVersionId ||
          source.legalSourceVersion !== report.pins.legalSourceVersion
        ) {
          context.addIssue({
            code: "custom",
            path: [
              "ruleDetails",
              ruleIndex,
              "relatedLegalContexts",
              relIdx,
              "sourceRefs",
              sourceIdx,
            ],
            message:
              "Related legal context source does not match pinned LegalSourceVersion",
          });
        }
      }
    }

    const authorizedLegalContextIds = new Set([
      ...rule.legalRequirementIds,
      ...relatedContextTargetIds,
    ]);

    const seenLegalContextIds = new Set<string>();
    for (const [
      contextIdx,
      legalContext,
    ] of rule.decision.legalContextRefs.entries()) {
      if (seenLegalContextIds.has(legalContext.legalContextId)) {
        context.addIssue({
          code: "custom",
          path: [
            "ruleDetails",
            ruleIndex,
            "decision",
            "legalContextRefs",
            contextIdx,
          ],
          message: `Duplicate legalContextId ${legalContext.legalContextId} in decision.legalContextRefs`,
        });
      }
      seenLegalContextIds.add(legalContext.legalContextId);
      if (!authorizedLegalContextIds.has(legalContext.legalContextId)) {
        context.addIssue({
          code: "custom",
          path: [
            "ruleDetails",
            ruleIndex,
            "decision",
            "legalContextRefs",
            contextIdx,
          ],
          message: `legalContextId ${legalContext.legalContextId} is not linked to rule ${rule.assessmentRuleId} directly or via authorized related legal context`,
        });
      }
    }

    const declaredCriterionIds = new Set(
      rule.criteria.map((criterion) => criterion.criterionId),
    );
    if (declaredCriterionIds.size !== rule.criteria.length) {
      context.addIssue({
        code: "custom",
        path: ["ruleDetails", ruleIndex, "criteria"],
        message: "Declared rule criteria IDs must be unique",
      });
    }

    if (
      rule.assessmentRuleId !== rule.decision.assessmentRuleId ||
      rule.assessmentRuleVersion !== rule.decision.assessmentRuleVersion
    ) {
      context.addIssue({
        code: "custom",
        path: ["ruleDetails", ruleIndex, "decision"],
        message: "Decision rule identity/version does not match rule detail",
      });
    }

    if (
      rule.decision.ruleSetVersionId !== report.pins.ruleSetVersionId ||
      rule.decision.repositorySnapshotId !== report.pins.repositorySnapshotId ||
      rule.decision.repositoryCommit.toLowerCase() !==
        report.pins.repositoryCommit.toLowerCase() ||
      (rule.decision.caseRevision !== report.caseRevision &&
        !(
          rule.decision.caseRevision < report.caseRevision &&
          rule.dependencyValidation?.caseRevision === report.caseRevision &&
          decisionDependencyGraphIsComplete(
            rule.decision,
            rule.dependencyValidation,
          )
        )) ||
      rule.decision.scopeId !== ASSESSMENT_DECISION_SCOPE
    ) {
      context.addIssue({
        code: "custom",
        path: ["ruleDetails", ruleIndex, "decision"],
        message: "Decision pins or scope do not match the report pins",
      });
    }

    const decision = rule.decision;
    if (
      decision.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE
    ) {
      if (
        decision.compliance !== null ||
        decision.criteria.length !== 0 ||
        rule.criteriaDecisions.length !== 0
      ) {
        context.addIssue({
          code: "custom",
          path: ["ruleDetails", ruleIndex, "decision"],
          message: "NOT_APPLICABLE cannot contain compliance criteria",
        });
      }
    } else {
      if (
        decision.compliance !== RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT &&
        decision.compliance !== RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT
      ) {
        context.addIssue({
          code: "custom",
          path: ["ruleDetails", ruleIndex, "decision", "compliance"],
          message:
            "Applicable decisions require a supported compliance outcome",
        });
      }

      const acceptedCriteria = new Map(
        decision.criteria.map((criterion) => [
          criterion.criterionId,
          criterion,
        ]),
      );
      const projectedCriterionIds = rule.criteriaDecisions.map(
        (criterion) => criterion.criterionId,
      );
      if (
        new Set(projectedCriterionIds).size !== projectedCriterionIds.length
      ) {
        context.addIssue({
          code: "custom",
          path: ["ruleDetails", ruleIndex, "criteriaDecisions"],
          message: "Projected criterion IDs must be unique",
        });
      }
      if (
        acceptedCriteria.size !== declaredCriterionIds.size ||
        [...declaredCriterionIds].some((id) => !acceptedCriteria.has(id))
      ) {
        context.addIssue({
          code: "custom",
          path: ["ruleDetails", ruleIndex, "decision", "criteria"],
          message:
            "Accepted decision criteria must match declared rule criteria 1-to-1",
        });
      }
      if (
        rule.criteriaDecisions.length !== acceptedCriteria.size ||
        [...acceptedCriteria.keys()].some(
          (id) => !projectedCriterionIds.includes(id),
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["ruleDetails", ruleIndex, "criteriaDecisions"],
          message:
            "Projected criteriaDecisions must represent every accepted criterion exactly once",
        });
      }

      for (const [critIndex, projected] of rule.criteriaDecisions.entries()) {
        const accepted = acceptedCriteria.get(projected.criterionId);
        if (!accepted) {
          context.addIssue({
            code: "custom",
            path: ["ruleDetails", ruleIndex, "criteriaDecisions", critIndex],
            message: `Unknown projected criterion ${projected.criterionId}`,
          });
          continue;
        }
        if (projected.outcome !== accepted.outcome) {
          context.addIssue({
            code: "custom",
            path: [
              "ruleDetails",
              ruleIndex,
              "criteriaDecisions",
              critIndex,
              "outcome",
            ],
            message: `Projected outcome for ${projected.criterionId} must match accepted outcome ${accepted.outcome}`,
          });
        }
        const expectedKeys = accepted.references.map(canonicalReferenceKey);
        const projectedKeys = projected.references.map((item) =>
          canonicalReferenceKey(item.reference),
        );
        if (!haveSameReferenceMultiset(expectedKeys, projectedKeys)) {
          context.addIssue({
            code: "custom",
            path: [
              "ruleDetails",
              ruleIndex,
              "criteriaDecisions",
              critIndex,
              "references",
            ],
            message:
              "Projected criterion references must match accepted criterion references without omission or extra entries",
          });
        }
      }
    }

    const expectedDecisionRefKeys = decision.references.map(
      canonicalReferenceKey,
    );
    const projectedDecisionRefKeys = rule.decisionReferences.map((item) =>
      canonicalReferenceKey(item.reference),
    );
    if (
      !haveSameReferenceMultiset(
        expectedDecisionRefKeys,
        projectedDecisionRefKeys,
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["ruleDetails", ruleIndex, "decisionReferences"],
        message:
          "decisionReferences must match accepted decision.references without omission or extra entries",
      });
    }

    const expectedBasisKeys: string[] = [];
    for (const basisEntry of decision.applicabilityBasis ?? []) {
      if (!ruleRequirementIds.has(basisEntry.legalRequirementId)) {
        context.addIssue({
          code: "custom",
          path: ["ruleDetails", ruleIndex, "decision", "applicabilityBasis"],
          message: `applicabilityBasis references unlinked LegalRequirement ${basisEntry.legalRequirementId}`,
        });
      }
      for (const reference of basisEntry.references) {
        expectedBasisKeys.push(
          `${basisEntry.legalRequirementId}|${basisEntry.kind}|${basisEntry.index}|${canonicalReferenceKey(reference)}`,
        );
      }
    }
    const projectedBasisKeys = rule.applicabilityBasisReferences.map(
      (item) =>
        `${item.legalRequirementId}|${item.kind}|${item.index}|${canonicalReferenceKey(item.reference)}`,
    );
    if (!haveSameReferenceMultiset(expectedBasisKeys, projectedBasisKeys)) {
      context.addIssue({
        code: "custom",
        path: ["ruleDetails", ruleIndex, "applicabilityBasisReferences"],
        message:
          "applicabilityBasisReferences must match accepted decision.applicabilityBasis references without omission or extra entries",
      });
    }

    if (new Set(rule.factIds).size !== rule.factIds.length) {
      context.addIssue({
        code: "custom",
        path: ["ruleDetails", ruleIndex, "factIds"],
        message: "Per-rule factIds must be unique",
      });
    }
    if (new Set(rule.evidenceIds).size !== rule.evidenceIds.length) {
      context.addIssue({
        code: "custom",
        path: ["ruleDetails", ruleIndex, "evidenceIds"],
        message: "Per-rule evidenceIds must be unique",
      });
    }

    const referencedFactIds = new Set<string>();
    const directEvidenceIds = new Set<string>();
    for (const reference of ruleDecisionReferences(decision)) {
      if (reference.type === RULE_DECISION_REFERENCE_TYPES.CONFIRMED_FACT) {
        referencedFactIds.add(reference.factId);
      } else {
        directEvidenceIds.add(reference.evidenceId);
      }
    }

    const ruleFactSet = new Set(rule.factIds);
    if (
      ruleFactSet.size !== referencedFactIds.size ||
      [...referencedFactIds].some((id) => !ruleFactSet.has(id))
    ) {
      context.addIssue({
        code: "custom",
        path: ["ruleDetails", ruleIndex, "factIds"],
        message:
          "Per-rule factIds must exactly match all CONFIRMED_FACT references across decision, criteria, and applicabilityBasis",
      });
    }

    const expectedFactEvidenceKeys: string[] = [];
    const expectedAllEvidenceIds = new Set(directEvidenceIds);
    for (const factId of rule.factIds) {
      const fact = factById.get(factId);
      if (!fact) {
        context.addIssue({
          code: "custom",
          path: ["ruleDetails", ruleIndex, "factIds"],
          message: `Unknown fact index entry ${factId}`,
        });
        continue;
      }
      for (const evidenceId of fact.evidenceIds) {
        expectedAllEvidenceIds.add(evidenceId);
        expectedFactEvidenceKeys.push(`${factId}|${evidenceId}`);
      }
    }

    const projectedFactEvidenceKeys = rule.factEvidenceReferences.map(
      (item) => `${item.factId}|${item.reference.evidenceId}`,
    );
    if (
      !haveSameReferenceMultiset(
        expectedFactEvidenceKeys,
        projectedFactEvidenceKeys,
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["ruleDetails", ruleIndex, "factEvidenceReferences"],
        message:
          "factEvidenceReferences must match the exact transitive closure of evidence linked through rule factIds",
      });
    }

    const ruleEvidenceSet = new Set(rule.evidenceIds);
    if (
      ruleEvidenceSet.size !== expectedAllEvidenceIds.size ||
      [...expectedAllEvidenceIds].some((id) => !ruleEvidenceSet.has(id))
    ) {
      context.addIssue({
        code: "custom",
        path: ["ruleDetails", ruleIndex, "evidenceIds"],
        message:
          "Per-rule evidenceIds must equal the complete union of direct and fact-linked evidence references",
      });
    }
    for (const evidenceId of rule.evidenceIds) {
      if (!evidenceById.has(evidenceId)) {
        context.addIssue({
          code: "custom",
          path: ["ruleDetails", ruleIndex, "evidenceIds"],
          message: `Unknown evidence index entry ${evidenceId}`,
        });
      }
    }

    for (const [sourceIdx, source] of rule.sourceRefs.entries()) {
      if (
        source.legalSourceVersionId !== report.pins.legalSourceVersionId ||
        source.legalSourceVersion !== report.pins.legalSourceVersion
      ) {
        context.addIssue({
          code: "custom",
          path: ["ruleDetails", ruleIndex, "sourceRefs", sourceIdx],
          message: "Rule source does not match pinned LegalSourceVersion",
        });
      }
    }
  }

  const counts = report.ruleDetails.reduce(
    (summary, rule) => {
      if (
        rule.decision.applicability ===
        RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE
      ) {
        summary.notApplicable += 1;
      } else if (
        rule.decision.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT
      ) {
        summary.applicableCompliant += 1;
      } else {
        summary.applicableNonCompliant += 1;
      }
      return summary;
    },
    { applicableCompliant: 0, applicableNonCompliant: 0, notApplicable: 0 },
  );
  if (
    report.outcomeSummary.totalRules !== report.ruleDetails.length ||
    report.outcomeSummary.applicableCompliant !== counts.applicableCompliant ||
    report.outcomeSummary.applicableNonCompliant !==
      counts.applicableNonCompliant ||
    report.outcomeSummary.notApplicable !== counts.notApplicable
  ) {
    context.addIssue({
      code: "custom",
      path: ["outcomeSummary"],
      message: "Outcome counts do not match accepted rule decisions",
    });
  }

  if (!binding.skipSourceScope) {
    validateV3SourceScope(report, evidenceById, context);
  }
  validateV3BoundedActionPlan(report, ruleIndexById, context);
}

const assessmentFinalReportV3BaseSchema = z
  .strictObject({
    schemaVersion: z.literal(ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION),
    artifactId: uuidSchema,
    assessmentId: uuidSchema,
    kind: z.literal(ASSESSMENT_ARTIFACT_KINDS.FINAL_REPORT),
    identity: z.strictObject({
      repositorySnapshotId: identifierSchema,
      repositoryCommit: commitSchema,
    }),
    pins: z.strictObject({
      legalSourceVersionId: uuidSchema,
      legalSourceVersion: boundedTextSchema,
      ruleSetVersionId: uuidSchema,
      ruleSetVersion: boundedTextSchema,
      ruleSetDigest: z.string().regex(/^[a-f0-9]{64}$/),
      repositorySnapshotId: identifierSchema,
      repositoryScanJobId: identifierSchema,
      repositoryCommit: commitSchema,
      /** Authoritative snapshot scope pin populated in C3 from `RepositorySnapshot.sourcePathPrefix`. */
      sourcePathPrefix: repositorySourcePathPrefixSchema.nullable(),
    }),
    caseRevision: revisionSchema,
    decisionFingerprint: sha256Schema,
    sourceScope: assessmentReportSourceScopeSchema,
    legalRequirements: z
      .array(legalRequirementSchemaV3)
      .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_LEGAL_REQUIREMENTS),
    ruleDetails: z
      .array(ruleDetailSchemaV3)
      .min(1)
      .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_RULE_DETAILS),
    factIndex: z
      .array(factIndexSchemaV3)
      .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_INDEX_ENTRIES),
    evidenceIndex: z
      .array(evidenceIndexSchemaV3)
      .max(ASSESSMENT_REPORT_V3_LIMITS.MAX_INDEX_ENTRIES),
    outcomeSummary: outcomeSummarySchemaV3,
    // Optional for historical immutable artifacts and exact BUILDING replay.
    riskAssessment: reportRiskSnapshotSchema.optional(),
    statutoryRiskClassification: statutoryRiskSnapshotSchema.optional(),
    boundedNarrative: z.strictObject({
      summary: boundedTextSchema,
      scopeLimitations: boundedTextListSchema,
    }),
    boundedActionPlan: assessmentReportBoundedActionPlanSchema,
    publicationProvenance: publicationProvenanceSchemaV3,
  });

// Infer from the data shape before applying cross-field checks to break the
// report type's recursive dependency on its own invariant validators.
export type AssessmentFinalReportV3 = z.infer<typeof assessmentFinalReportV3BaseSchema>;
export const assessmentFinalReportV3Schema = assessmentFinalReportV3BaseSchema
  .superRefine(validateAssessmentFinalReportV3Invariants)
  .superRefine((report, context) => {
    if (report.statutoryRiskClassification && !statutoryRiskMatchesReport(report.statutoryRiskClassification, report.pins.legalSourceVersionId, report.evidenceIndex)) context.addIssue({ code: "custom", path: ["statutoryRiskClassification"], message: "Statutory risk does not reproduce from the report" });
    if (!storedAutomaticRiskMatchesReport(report)) context.addIssue({ code: "custom", path: ["riskAssessment"], message: "Risk snapshot does not reproduce from the report" });
  });


export interface AssessmentReportV3SizeMeasurement {
  utf8Bytes: number;
  jsLength: number;
  totalRecommendations: number;
  includedActionPlanItems: number;
  omittedActionPlanItems: number;
  ruleCount: number;
  factCount: number;
  evidenceCount: number;
}

/**
 * Business purpose: Measure a V3 report artifact's serialized UTF-8 byte size versus JavaScript string length and recommendation counts.
 *
 * Business rules:
 * - UTF-8 byte measurements use actual encoded bytes so multi-byte Unicode text is never equated with UTF-16 `.length`.
 * - Measuring payload size does not imply that HTTP ingress limits have been raised.
 *
 * Execution flow:
 * 1. Serialize the V3 report to JSON and compute both `utf8ByteLength(json)` and `json.length`.
 * 2. Aggregate recommendation and index counts from the report structure.
 *
 * Failure cases:
 * - Non-serializable inputs would throw from `JSON.stringify`; valid V3 objects always serialize cleanly.
 *
 * Side effects:
 * - None: pure in-memory measurement.
 */
export function measureAssessmentFinalReportV3Size(
  report: AssessmentFinalReportV3,
): AssessmentReportV3SizeMeasurement {
  const serialized = JSON.stringify(report);
  const totalRecommendations = report.ruleDetails.reduce(
    (sum, rule) => sum + rule.narrative.recommendations.length,
    0,
  );
  return {
    utf8Bytes: utf8ByteLength(serialized),
    jsLength: serialized.length,
    totalRecommendations,
    includedActionPlanItems: report.boundedActionPlan.items.length,
    omittedActionPlanItems:
      totalRecommendations - report.boundedActionPlan.items.length,
    ruleCount: report.ruleDetails.length,
    factCount: report.factIndex.length,
    evidenceCount: report.evidenceIndex.length,
  };
}

/**
 * Business purpose: Interpret missing or legacy source-scope metadata honestly without inferring whole-repository coverage.
 *
 * Business rules:
 * - Absent or null legacy scope metadata maps to `UNKNOWN` mode and `UNKNOWN` visibility, never `WHOLE_REPOSITORY` or `KNOWN_FULL`.
 * - A valid legacy non-null `sourcePathPrefix` identifies `SUBTREE` mode, while visibility remains `UNKNOWN` unless explicit V3 coverage metadata exists.
 *
 * Execution flow:
 * 1. Inspect the optional legacy `sourcePathPrefix`.
 * 2. Return a schema-valid V3 `AssessmentReportSourceScope` with `UNKNOWN` visibility.
 *
 * Failure cases:
 * - Invalid non-canonical `sourcePathPrefix` strings are not silently normalized or widened; they fall back to `UNKNOWN` mode with `null` prefix.
 *
 * Side effects:
 * - None: pure classification helper.
 */
export function classifyLegacyAssessmentReportSourceScope(input?: {
  sourcePathPrefix?: string | null;
}): AssessmentReportSourceScope {
  const parsedPrefix =
    typeof input?.sourcePathPrefix === "string"
      ? repositorySourcePathPrefixSchema.safeParse(input.sourcePathPrefix)
      : null;
  if (parsedPrefix?.success) {
    return {
      mode: ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.SUBTREE,
      visibility: ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.UNKNOWN,
      sourcePathPrefix: parsedPrefix.data,
      excludedPaths: [],
      limitationReasons: [
        ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.VISIBILITY_UNKNOWN,
      ],
      searchCoverageEvidenceIds: [],
    };
  }
  const mode: AssessmentReportSourceScopeMode =
    ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.UNKNOWN;
  const visibility: AssessmentReportSourceVisibilityState =
    ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.UNKNOWN;
  const reason: AssessmentReportSourceVisibilityLimitationReason =
    ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.VISIBILITY_UNKNOWN;
  return {
    mode,
    visibility,
    sourcePathPrefix: null,
    excludedPaths: [],
    limitationReasons: [reason],
    searchCoverageEvidenceIds: [],
  };
}

export interface AssessmentReportV3FieldPathClassification {
  pathPattern: string;
  classification: AssessmentReportFieldClassification;
  b1AuthoredFieldsIncluded: boolean;
  c2ProtectedKeysRecommendation: string | null;
  notes: string;
}

/**
 * Explicit classification of every Report V3 field path for persisted localization compatibility (`AuthoredLocalizationService.authoredFields`).
 * C1 keeps the production localization service untouched and records exact expectations for C2 regression testing.
 */
export const ASSESSMENT_FINAL_REPORT_V3_FIELD_PATH_CLASSIFICATIONS: ReadonlyArray<AssessmentReportV3FieldPathClassification> =
  [
    {
      pathPattern: "/schemaVersion",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.CANONICAL_AUTHORITATIVE,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes:
        "Version discriminator ASSESSMENT_FINAL_REPORT_V3; never translated.",
    },
    {
      pathPattern:
        "/artifactId, /assessmentId, /kind, /caseRevision, /decisionFingerprint",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.CANONICAL_AUTHORITATIVE,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes: "Artifact/case identity, kind enum, revision, and decision hash.",
    },
    {
      pathPattern: "/identity/*, /pins/*, /publicationProvenance/*",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.CANONICAL_AUTHORITATIVE,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes:
        "Pinned snapshot, scan job, commit, rule-set, and legal-source version metadata.",
    },
    {
      pathPattern: "/statutoryRiskClassification/*",
      classification: ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.PROTECTED_DATA,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: "statutoryRiskClassification",
      notes: "Server-bound legal predicates and computed statutory classification.",
    },
    {
      pathPattern: "/riskAssessment/*",
      classification: ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.PROTECTED_DATA,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: "riskAssessment",
      notes: "Server-owned risk availability; never model-authored or translatable.",
    },
    {
      pathPattern: "/sourceScope/*",
      classification: ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.PROTECTED_DATA,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: "sourceScope",
      notes:
        "Contains mode/visibility/limitationReasons enums, canonical sourcePathPrefix/excludedPaths, and searchCoverageEvidenceIds. Add sourceScope to protectedKeys in C2 for defense-in-depth.",
    },
    {
      pathPattern:
        "/legalRequirements/*/legalRequirementId, /legalRequirements/*/nonRepositoryDuty, /legalRequirements/*/coverageState",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.CANONICAL_AUTHORITATIVE,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes: "Requirement identity, boolean flag, and coverage enum.",
    },
    {
      pathPattern:
        "/legalRequirements/*/title, /legalRequirements/*/proposition, /legalRequirements/*/applicabilityConditions/*, /legalRequirements/*/qualifiers/*, /legalRequirements/*/exceptions/*",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.LOCALIZABLE_NARRATIVE,
      b1AuthoredFieldsIncluded: true,
      c2ProtectedKeysRecommendation: null,
      notes: "Covered by B1 authoredKeys.",
    },
    {
      pathPattern: "/legalRequirements/*/sourceRefs/*",
      classification: ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.PROTECTED_DATA,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes: "Excluded by B1 protectedKeys (sourceRefs).",
    },
    {
      pathPattern:
        "/ruleDetails/*/assessmentRuleId, /ruleDetails/*/assessmentRuleVersion, /ruleDetails/*/legalRequirementIds/*, /ruleDetails/*/decisionId, /ruleDetails/*/decisionRevision, /ruleDetails/*/factIds/*, /ruleDetails/*/evidenceIds/*",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.CANONICAL_AUTHORITATIVE,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes: "Rule/decision/fact/evidence identifiers and revisions.",
    },
    {
      pathPattern: "/ruleDetails/*/relatedLegalContexts/*",
      classification: ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.PROTECTED_DATA,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: "relatedLegalContexts",
      notes:
        "Bounded, source-pinned related legal context authority derived in C3 from LegalRequirementContextRelation (toRuleId != null); outside authoredKeys, add relatedLegalContexts to protectedKeys in C2.",
    },
    {
      pathPattern:
        "/ruleDetails/*/concept, /ruleDetails/*/legalIntent, /ruleDetails/*/applicabilityGuidance",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.LOCALIZABLE_NARRATIVE,
      b1AuthoredFieldsIncluded: true,
      c2ProtectedKeysRecommendation: null,
      notes: "Covered by B1 authoredKeys.",
    },
    {
      pathPattern: "/ruleDetails/*/criteria/*/criterionId",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.CANONICAL_AUTHORITATIVE,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes: "Criterion identifier; never translated.",
    },
    {
      pathPattern: "/ruleDetails/*/criteria/*/statement",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.LOCALIZABLE_NARRATIVE,
      b1AuthoredFieldsIncluded: true,
      c2ProtectedKeysRecommendation: null,
      notes:
        "Covered by B1 statement path regex /\\/(?:criteria|criteriaDecisions)\\/\\d+$/.",
    },
    {
      pathPattern:
        "/ruleDetails/*/decision/(assessmentRuleId|assessmentRuleVersion|scopeId|ruleSetVersionId|repositorySnapshotId|repositoryCommit|caseRevision|legalContextRefs|applicability|compliance)",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.CANONICAL_AUTHORITATIVE,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes: "Canonical decision verdict, pins, and context IDs.",
    },
    {
      pathPattern:
        "/ruleDetails/*/decision/rationale, /ruleDetails/*/decision/criteria/*/rationale, /ruleDetails/*/decision/applicabilityBasis/*/rationale",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.LOCALIZABLE_NARRATIVE,
      b1AuthoredFieldsIncluded: true,
      c2ProtectedKeysRecommendation: null,
      notes: "Covered by B1 authoredKeys (rationale).",
    },
    {
      pathPattern:
        "/ruleDetails/*/decision/references/*, /ruleDetails/*/decision/criteria/*/references/*, /ruleDetails/*/decision/applicabilityBasis/*/references/*",
      classification: ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.PROTECTED_DATA,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes: "Excluded by B1 protectedKeys (references).",
    },
    {
      pathPattern:
        "/ruleDetails/*/decision/criteria/*/criterionId, /ruleDetails/*/decision/criteria/*/outcome, /ruleDetails/*/decision/applicabilityBasis/*/(legalRequirementId|kind|index|finding)",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.CANONICAL_AUTHORITATIVE,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes:
        "Canonical criterion outcomes and applicability-basis coordinates.",
    },
    {
      pathPattern:
        "/ruleDetails/*/decisionReferences/*, /ruleDetails/*/applicabilityBasisReferences/*, /ruleDetails/*/factEvidenceReferences/*, /ruleDetails/*/dependencyValidation/*",
      classification: ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.PROTECTED_DATA,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation:
        "decisionReferences, applicabilityBasisReferences, factEvidenceReferences, dependencyValidation",
      notes:
        "Reference provenance arrays with origin tags and IDs. Excluded in B1; add container keys to protectedKeys in C2 for defense-in-depth.",
    },
    {
      pathPattern:
        "/ruleDetails/*/criteriaDecisions/*/criterionId, /ruleDetails/*/criteriaDecisions/*/outcome",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.CANONICAL_AUTHORITATIVE,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes: "Projected criterion ID and canonical MET/NOT_MET outcome.",
    },
    {
      pathPattern: "/ruleDetails/*/criteriaDecisions/*/rationale",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.LOCALIZABLE_NARRATIVE,
      b1AuthoredFieldsIncluded: true,
      c2ProtectedKeysRecommendation: null,
      notes:
        "Covered by B1 rationale allowlist; criterion statement lives solely on ruleDetails/*/criteria/*/statement.",
    },
    {
      pathPattern: "/ruleDetails/*/criteriaDecisions/*/references/*",
      classification: ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.PROTECTED_DATA,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes: "Excluded by B1 protectedKeys (references).",
    },
    {
      pathPattern:
        "/ruleDetails/*/narrative/summary, /ruleDetails/*/narrative/recommendations/*",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.LOCALIZABLE_NARRATIVE,
      b1AuthoredFieldsIncluded: true,
      c2ProtectedKeysRecommendation: null,
      notes: "Covered by B1 authoredKeys (summary, recommendations).",
    },
    {
      pathPattern: "/ruleDetails/*/sourceRefs/*",
      classification: ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.PROTECTED_DATA,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes: "Excluded by B1 protectedKeys (sourceRefs).",
    },
    {
      pathPattern: "/factIndex/*, /evidenceIndex/*",
      classification: ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.PROTECTED_DATA,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes:
        "Excluded by B1 protectedKeys (factIndex, evidenceIndex); preserves accepted facts, customer answers, commits, hashes, locators, and verified search coverage provenance verbatim.",
    },
    {
      pathPattern: "/outcomeSummary/*",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.CANONICAL_AUTHORITATIVE,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation: null,
      notes: "Deterministic rule counts.",
    },
    {
      pathPattern:
        "/boundedNarrative/summary, /boundedNarrative/scopeLimitations/*",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.LOCALIZABLE_NARRATIVE,
      b1AuthoredFieldsIncluded: true,
      c2ProtectedKeysRecommendation: null,
      notes: "Covered by B1 authoredKeys (summary, scopeLimitations).",
    },
    {
      pathPattern:
        "/boundedActionPlan/maxHighlightItems, /boundedActionPlan/totalRecommendations, /boundedActionPlan/omittedCount, /boundedActionPlan/truncated, /boundedActionPlan/items/*/(actionId|assessmentRuleId|ruleDetailRef|recommendationIndex|priority)",
      classification:
        ASSESSMENT_REPORT_FIELD_CLASSIFICATIONS.CANONICAL_AUTHORITATIVE,
      b1AuthoredFieldsIncluded: false,
      c2ProtectedKeysRecommendation:
        "boundedActionPlan, actionId, ruleDetailRef, priority",
      notes:
        "Container key boundedActionPlan is outside authoredKeys and carries pointer/priority metadata only; presentation text is derived from ruleDetails/*/narrative/recommendations/* without duplicating writable prose. Add boundedActionPlan/actionId/ruleDetailRef/priority to protectedKeys in C2 for defense-in-depth.",
    },
  ];

export interface ResolvedV3BoundedActionPlanItem {
  actionId: string;
  assessmentRuleId: string;
  ruleDetailRef: string;
  recommendationIndex: number;
  priority: AssessmentFinalReportV3["boundedActionPlan"]["items"][number]["priority"];
  recommendation: string;
}

/**
 * Business purpose: Derive bounded action-plan presentation text solely from the canonical per-rule recommendations in `ruleDetails`.
 *
 * Business rules:
 * - Action items carry pointer and priority metadata only; recommendation prose is never stored independently on `boundedActionPlan`.
 *
 * Execution flow:
 * 1. Map each rule in `ruleDetails` by `assessmentRuleId`.
 * 2. Resolve each `boundedActionPlan.items` pointer to its canonical or reviewed-localized `rule.narrative.recommendations[recommendationIndex]`.
 *
 * Failure cases:
 * - Dangling rule or recommendation index pointers throw explicitly instead of fabricating placeholder text.
 *
 * Side effects:
 * - None: pure in-memory projection.
 */
export function resolveV3BoundedActionPlanItems(
  report: AssessmentFinalReportV3,
): ResolvedV3BoundedActionPlanItem[] {
  const ruleById = new Map(
    report.ruleDetails.map((rule) => [rule.assessmentRuleId, rule]),
  );
  return report.boundedActionPlan.items.map((item) => {
    const rule = ruleById.get(item.assessmentRuleId);
    const recommendation =
      rule?.narrative.recommendations[item.recommendationIndex];
    if (!rule || recommendation === undefined) {
      throw new Error(
        `Unresolvable boundedActionPlan item ${item.actionId} (${item.ruleDetailRef})`,
      );
    }
    return {
      actionId: item.actionId,
      assessmentRuleId: item.assessmentRuleId,
      ruleDetailRef: item.ruleDetailRef,
      recommendationIndex: item.recommendationIndex,
      priority: item.priority,
      recommendation,
    };
  });
}
