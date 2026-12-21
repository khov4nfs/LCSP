import { z } from "zod";
import { billableInvocationAdmissionResponseSchema } from "../billing/admission.ts";
import { isCanonicalRepositorySourcePath, repositorySourcePathPrefixSchema } from "../github-integration/source-scope.ts";
import {
  LEGAL_SOURCE_CHUNK_STATUSES,
  legalSourceChunkPageSchema,
  type LegalSourceChunkStatus,
} from "../legal-source/management.ts";
import {
  ASSESSMENT_AUDIT_MODES,
  RULE_AUDIT_SCOPE_MODES,
  RULE_AUDIT_STATUSES,
  humanRequestLegalCitationParentSchema,
} from "./rule-audits.ts";

import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_ACTIVITY_KINDS,
  ASSESSMENT_EVENT_ACTOR_TYPES,
  ASSESSMENT_LIFECYCLE_STATES,
  agentExecutionStateSchema,
  answerHumanResolutionRequestSchema,
  artifactLifecycleStateSchema,
  assessmentEventSchema,
  assessmentLifecycleSchema,
  assessmentLifecycleStateSchema,
  decisionResolutionStateSchema,
  humanResolutionRequestStatusSchema,
  isRuntimeFailureReason,
  openHumanResolutionRequestSchema,
  ruleDecisionSchema,
  findingRiskDimensionProposalSchema,
  findingRiskProposalSchema,
  type FindingRiskProposal,
} from "../assessment/agentic-runtime.ts";
import {
  ASSESSMENT_DESCRIPTION_MAX_LENGTH,
  ASSESSMENT_NAME_MAX_LENGTH,
} from "../assessment/constants.ts";
import { assessmentRuntimeSchema } from "../evidence/assessment-runtime.ts";
import {
  CREDENTIAL_PROVIDERS,
  REPOSITORY_CONNECTION_STATUSES,
  REPOSITORY_SCAN_JOB_STATUSES,
} from "../github-integration/statuses.ts";
import { DEFAULT_RESPONSE_LANGUAGE, LOCALES } from "../shared/locale.ts";
import { assessmentBudgetStateSchema } from "./budget.ts";
import {
  ASSESSMENT_ARTIFACT_KINDS,
  ASSESSMENT_COMPLETION_BLOCKER_CODES,
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_DOMAIN_LIMITS,
  ASSESSMENT_EVENTS_PAGE_LIMIT,
  ASSESSMENT_EVIDENCE_TYPES,
  SOURCE_EXCERPT_LIMITS,
  ASSESSMENT_FACT_AUTHORITIES,
  ASSESSMENT_FACT_KINDS,
  ASSESSMENT_FINAL_REPORT_SCHEMA_VERSION,
  ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION,
  ASSESSMENT_FINAL_REPORT_V4_SCHEMA_VERSION,
  ASSESSMENT_PROVENANCE_SCHEMA_VERSION,
  ASSESSMENT_RECORD_STATES,
  CITATION_ROLES,
  HUMAN_FACT_GUARD_FAILURES,
  HUMAN_FACT_PROPOSAL_STATUSES,
  SEARCH_COVERAGE_SCOPE_KINDS,
  TRACKING_ACTION_REASONS,
  TRACKING_ANOMALY_TYPES,
  TRACKING_CHANGE_TYPES,
  TRACKING_FRESHNESS_STATUSES,
  TRACKING_IMPACT_REASONS,
  TRACKING_RULE_OUTCOMES,
  TRACKING_TRUST_STATUSES,
  TRACKING_UNTRUSTED_REASONS,
} from "./constants.ts";
import {
  factNeedInputSchema,
  factNeedViewSchema,
  normalizedFactNeedAnswerSchema,
} from "./fact-needs.ts";
import {
  ASSESSMENT_REPOSITORY_LIMITS,
  repositoryKeySchema,
  repositoryPinSchema,
  repositorySetDigestSchema,
} from "./repository-set.ts";

const uuidSchema = z.uuid();
const revisionSchema = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);
const identifierSchema = z.string().trim().min(1).max(200);
const privateTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(ASSESSMENT_DOMAIN_LIMITS.MAX_STATEMENT_LENGTH);
const sha256Schema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const commitSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const pathSchema = z
  .string()
  .min(1)
  .max(ASSESSMENT_DOMAIN_LIMITS.MAX_PATH_LENGTH)
  // Repository-relative only: no absolute path, no traversal, no NUL.
  .refine(
    (value) =>
      !value.startsWith("/") &&
      !value.includes("\0") &&
      !value.split("/").includes(".."),
    { message: "Path must be repository-relative without traversal" },
  );

/** Original document coordinates. These are not lines in derived Markdown. */
export const repositoryDocumentLocatorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("PDF_PAGE"), page: z.number().int().min(1).max(100) }),
  z.strictObject({ kind: z.literal("DOCX_PARAGRAPH"), block: z.number().int().min(1).max(2000) }),
  z.strictObject({
    kind: z.literal("DOCX_TABLE_CELL"),
    block: z.number().int().min(1).max(2000),
    row: z.number().int().min(1).max(2000),
    cell: z.number().int().min(1).max(2000),
  }),
]);
export type RepositoryDocumentLocator = z.infer<typeof repositoryDocumentLocatorSchema>;

export const repositoryDocumentEvidencePayloadSchema = z.strictObject({
  path: pathSchema.refine((value) => isCanonicalRepositorySourcePath(value) && !value.split("/").some((part) => part === ".git" || part === ".lcsp")),
  snapshotId: identifierSchema,
  locator: repositoryDocumentLocatorSchema,
  originalSha256: sha256Schema,
  extractor: z.string().max(100).regex(/^(?:pypdf|defusedxml)\/[a-zA-Z0-9.+-]+\/lcsp-document-evidence-v1$/),
}).refine(
  ({ path, locator, extractor }) => locator.kind === "PDF_PAGE"
    ? /\.pdf$/i.test(path) && extractor.startsWith("pypdf/")
    : /\.docx$/i.test(path) && extractor.startsWith("defusedxml/"),
  { path: ["locator"], message: "Document format, extractor and original locator must agree" },
);
export type RepositoryDocumentEvidencePayload = z.infer<typeof repositoryDocumentEvidencePayloadSchema>;


/**
 * Business purpose: Format a validated original document coordinate for evidence, exports and UI.
 * Business rules:
 * - Paths remain exact and the format does not resemble code line ranges.
 * Execution flow:
 * 1. Format the closed locator type and append it to the original path.
 * Failure cases:
 * - Invalid payloads must be rejected by the caller's schema validation before formatting.
 * Side effects:
 * - Pure formatting, no source access or persistence.
 */
export function formatRepositoryDocumentSafeLocator(document: RepositoryDocumentEvidencePayload): string {
  const { path, locator } = document;
  switch (locator.kind) {
    case "PDF_PAGE": return path + ":pdf-page:" + locator.page;
    case "DOCX_PARAGRAPH": return path + ":docx-block:" + locator.block;
    case "DOCX_TABLE_CELL": return path + ":docx-block:" + locator.block + ":row:" + locator.row + ":cell:" + locator.cell;
  }
}

export const repositoryDocumentEvidenceRequestSchema = z.strictObject({
  ...repositoryDocumentEvidencePayloadSchema.shape,
  type: z.literal(ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT),
  repositoryKey: repositoryKeySchema.optional(),
  repositoryCommit: commitSchema,
  excerptSha256: sha256Schema,
}).refine(
  ({ path, snapshotId, locator, originalSha256, extractor }) =>
    repositoryDocumentEvidencePayloadSchema.safeParse({ path, snapshotId, locator, originalSha256, extractor }).success,
  { path: ["locator"], message: "Invalid original document provenance" },
);
export type RepositoryDocumentEvidenceRequest = z.infer<typeof repositoryDocumentEvidenceRequestSchema>;

/** Tool-minted source evidence. The Python tool reads the pinned sandbox range and computes
 * the excerpt hash; the API verifies the pin and identity and mints the evidence ID. Agent
 * text never supplies an evidence ID. */
export const repositorySourceEvidenceRequestSchema = z
  .strictObject({
    type: z.literal(ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE),
    /** Repository the excerpt belongs to; may be omitted only when the assessment pins one repository. */
    repositoryKey: repositoryKeySchema.optional(),
    repositoryCommit: commitSchema,
    path: pathSchema,
    startLine: z.number().int().min(1),
    endLine: z.number().int().min(1),
    excerptSha256: sha256Schema,
  })
  .refine(
    (value) =>
      value.endLine >= value.startLine &&
      value.endLine - value.startLine < ASSESSMENT_DOMAIN_LIMITS.MAX_LINE_SPAN,
    { path: ["endLine"], message: "Invalid or oversized line range" },
  );
export type RepositorySourceEvidenceRequest = z.infer<
  typeof repositorySourceEvidenceRequestSchema
>;

const boundedList = <T extends z.ZodType>(item: T, min = 0) =>
  z.array(item).min(min).max(ASSESSMENT_DOMAIN_LIMITS.MAX_COVERAGE_ITEMS);

/** One place a search pointed at, as the search tool itself reported it. */
export const searchCoverageMatchSchema = z
  .strictObject({
    path: pathSchema,
    startLine: z.number().int().min(1).optional(),
    endLine: z.number().int().min(1).optional(),
  })
  .refine(
    (value) =>
      value.endLine === undefined ||
      (value.startLine !== undefined && value.endLine >= value.startLine),
    { path: ["endLine"], message: "Invalid line range" },
  );
export type SearchCoverageMatch = z.infer<typeof searchCoverageMatchSchema>;

/** Authenticated record of what a search actually covered. The Root decides sufficiency; the
 * server only verifies pin and shape. */
export const searchCoverageEvidenceRequestSchema = z.strictObject({
  type: z.literal(ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE),
  /** Repository the search covered; scope paths are relative to it. Optional only for one-repository assessments. */
  repositoryKey: repositoryKeySchema.optional(),
  repositoryCommit: commitSchema,
  scopes: boundedList(
    z.strictObject({
      kind: z.enum(SEARCH_COVERAGE_SCOPE_KINDS),
      path: pathSchema,
    }),
    1,
  ),
  queries: boundedList(
    z.strictObject({
      tool: identifierSchema,
      query: privateTextSchema,
      resultCount: z.number().int().nonnegative(),
      truncated: z.boolean(),
      matches: z
        .array(searchCoverageMatchSchema)
        .max(ASSESSMENT_DOMAIN_LIMITS.MAX_COVERAGE_MATCHES_PER_QUERY)
        .optional(),
    }),
  ),
  inspectedEntryPoints: boundedList(pathSchema),
  knownGaps: boundedList(privateTextSchema),
  directSourceFallbacks: boundedList(
    z.strictObject({ path: pathSchema, reason: privateTextSchema }),
  ),
});
export type SearchCoverageEvidenceRequest = z.infer<
  typeof searchCoverageEvidenceRequestSchema
>;

export const acceptEvidenceRequestSchema = z.discriminatedUnion("type", [
  repositorySourceEvidenceRequestSchema,
  repositoryDocumentEvidenceRequestSchema,
  searchCoverageEvidenceRequestSchema,
]);
export type AcceptEvidenceRequest = z.infer<typeof acceptEvidenceRequestSchema>;

/** One repository of the pinned set as the provenance record shows it. */
export const assessmentProvenanceRepositoryPinSchema = z.strictObject({
  repositoryKey: repositoryKeySchema,
  ordinal: z.number().int().min(0),
  repositoryFullName: z.string().min(1),
  repositorySnapshotId: identifierSchema,
  repositoryCommit: commitSchema,
  sourcePathPrefix: repositorySourcePathPrefixSchema.nullable().default(null),
});
export type AssessmentProvenanceRepositoryPin = z.infer<
  typeof assessmentProvenanceRepositoryPinSchema
>;

/** Which recorded location to read. Indices only: the path itself always comes from the stored evidence. */
export const assessmentSourceExcerptQuerySchema = z
  .strictObject({
    query: z.coerce.number().int().min(0).optional(),
    match: z.coerce.number().int().min(0).optional(),
  })
  .refine(
    (value) => (value.query === undefined) === (value.match === undefined),
  );
export type AssessmentSourceExcerptQuery = z.infer<
  typeof assessmentSourceExcerptQuerySchema
>;

/** Lines read from the pinned commit for one evidence location. Produced per request, never stored. */
export const assessmentSourceExcerptSchema = z.strictObject({
  path: pathSchema,
  repositoryKey: repositoryKeySchema.nullable(),
  repositoryCommit: commitSchema,
  /** 1-based number of the first returned line. */
  firstLine: z.number().int().min(1),
  /** The lines the evidence pointed at; null when the location names no line. */
  highlight: z
    .strictObject({
      startLine: z.number().int().min(1),
      endLine: z.number().int().min(1),
    })
    .nullable(),
  lines: z.array(z.string()).max(SOURCE_EXCERPT_LIMITS.MAX_LINES),
});
export type AssessmentSourceExcerpt = z.infer<
  typeof assessmentSourceExcerptSchema
>;

export const assessmentEvidenceSchema = z.strictObject({
  evidenceId: uuidSchema,
  assessmentId: uuidSchema,
  type: z.enum(ASSESSMENT_EVIDENCE_TYPES),
  state: z.enum(ASSESSMENT_RECORD_STATES),
  repositoryCommit: commitSchema,
  /** Repository the evidence was gathered from; null for evidence not bound to one repository. */
  repositoryKey: repositoryKeySchema.nullable().default(null),
  contentSha256: sha256Schema,
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.iso.datetime(),
});
export type AssessmentEvidence = z.infer<typeof assessmentEvidenceSchema>;

/** Root proposes an evidence-backed fact. The API validates that every cited evidence is an
 * accepted record of this assessment at the pinned commit. */
export const acceptCaseFactRequestSchema = z.strictObject({
  expectedCaseRevision: revisionSchema,
  kind: z.enum(ASSESSMENT_FACT_KINDS),
  statement: privateTextSchema,
  evidenceIds: z
    .array(uuidSchema)
    .min(1)
    .max(ASSESSMENT_DOMAIN_LIMITS.MAX_EVIDENCE_REFERENCES),
});
export type AcceptCaseFactRequest = z.infer<typeof acceptCaseFactRequestSchema>;

export const assessmentCaseFactSchema = z.strictObject({
  factId: uuidSchema,
  assessmentId: uuidSchema,
  caseRevision: revisionSchema,
  kind: z.enum(ASSESSMENT_FACT_KINDS),
  authority: z.enum(ASSESSMENT_FACT_AUTHORITIES),
  state: z.enum(ASSESSMENT_RECORD_STATES),
  statement: privateTextSchema,
  evidenceIds: z.array(uuidSchema),
  createdAt: z.iso.datetime(),
});
export type AssessmentCaseFact = z.infer<typeof assessmentCaseFactSchema>;

export const submitRuleDecisionRequestSchema = z.strictObject({
  expectedDecisionRevision: revisionSchema,
  idempotencyKey: z.string().min(8).max(128),
  decision: ruleDecisionSchema,
});
export type SubmitRuleDecisionRequest = z.infer<
  typeof submitRuleDecisionRequestSchema
>;

export const ruleDecisionRecordSchema = z.strictObject({
  decisionId: uuidSchema,
  assessmentId: uuidSchema,
  assessmentRuleId: identifierSchema,
  scopeId: identifierSchema,
  decisionRevision: revisionSchema,
  state: z.enum(ASSESSMENT_DECISION_RECORD_STATES),
  decision: ruleDecisionSchema,
  createdAt: z.iso.datetime(),
});
export type RuleDecisionRecord = z.infer<typeof ruleDecisionRecordSchema>;

export const getRuleDecisionQuerySchema = z.strictObject({
  revision: z.coerce
    .number()
    .int()
    .nonnegative()
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
});
export type GetRuleDecisionQueryParameters = z.infer<
  typeof getRuleDecisionQuerySchema
>;

export const getRuleDecisionResultSchema = z.strictObject({
  records: z.array(ruleDecisionRecordSchema).max(1),
});
export type GetRuleDecisionResult = z.infer<typeof getRuleDecisionResultSchema>;

export const decisionCoverageSchema = z.strictObject({
  assessmentRuleId: identifierSchema,
  assessmentRuleVersion: identifierSchema,
  resolutionState: decisionResolutionStateSchema,
  currentDecisionId: uuidSchema.nullable(),
  decisionRevision: revisionSchema,
});
export type DecisionCoverage = z.infer<typeof decisionCoverageSchema>;

export const startRuleInvestigationRequestSchema = z.strictObject({
  assessmentRuleId: identifierSchema,
});
export type StartRuleInvestigationRequest = z.infer<
  typeof startRuleInvestigationRequestSchema
>;

export const assessmentHumanRequestDependencySchema = z.strictObject({
  assessmentRuleId: identifierSchema,
  criterionIds: z.array(identifierSchema),
});
export type AssessmentHumanRequestDependency = z.infer<
  typeof assessmentHumanRequestDependencySchema
>;

export const openAssessmentHumanRequestSchema =
  openHumanResolutionRequestSchema.extend({
    idempotencyKey: z.string().min(8).max(128),
    dependencies: z
      .array(assessmentHumanRequestDependencySchema)
      .max(100)
      .optional(),
    sourceRequestId: uuidSchema.optional(),
    factNeed: factNeedInputSchema.optional(),
  });
export type OpenAssessmentHumanRequest = z.infer<
  typeof openAssessmentHumanRequestSchema
>;
export const openAssessmentHumanRequestResultSchema = z.strictObject({
  requestId: uuidSchema,
  caseRevision: revisionSchema,
  requestRevision: revisionSchema,
  factNeedId: uuidSchema.nullable().optional(),
});
export type OpenAssessmentHumanRequestResult = z.infer<
  typeof openAssessmentHumanRequestResultSchema
>;

export const openAssessmentHumanRequestsBatchSchema = z.strictObject({
  requests: z.array(openAssessmentHumanRequestSchema).min(1).max(20),
});
export type OpenAssessmentHumanRequestsBatch = z.infer<
  typeof openAssessmentHumanRequestsBatchSchema
>;

export const openAssessmentHumanRequestsBatchResultSchema = z.strictObject({
  requests: z.array(openAssessmentHumanRequestResultSchema),
});
export type OpenAssessmentHumanRequestsBatchResult = z.infer<
  typeof openAssessmentHumanRequestsBatchResultSchema
>;

/** Root-authored dependency claim. Shape/provenance validation does not judge obtainability. */
export const reportUnresolvableHumanFactRequestSchema = z.strictObject({
  humanResolutionRequestId: uuidSchema,
  expectedCaseRevision: revisionSchema,
  expectedRequestRevision: revisionSchema,
  rationale: privateTextSchema,
  evidenceIds: z
    .array(uuidSchema)
    .min(1)
    .max(ASSESSMENT_DOMAIN_LIMITS.MAX_EVIDENCE_REFERENCES),
});
export type ReportUnresolvableHumanFactRequest = z.infer<
  typeof reportUnresolvableHumanFactRequestSchema
>;
export const reportUnresolvableHumanFactResultSchema = z.strictObject({
  requestId: uuidSchema,
  caseRevision: revisionSchema,
  lifecycleState: z.literal(ASSESSMENT_LIFECYCLE_STATES.BLOCKED),
  replayed: z.boolean(),
});
export type ReportUnresolvableHumanFactResult = z.infer<
  typeof reportUnresolvableHumanFactResultSchema
>;

const answerAuthorityShape = {
  expectedRequestRevision: revisionSchema,
  idempotencyKey: z.string().min(8).max(128),
};
/** Reuses the frozen fact-only answer contract; adds request CAS and replay identity. */
export const answerAssessmentHumanRequestSchema = z.discriminatedUnion(
  "doesNotKnow",
  [
    answerHumanResolutionRequestSchema.options[0].extend(answerAuthorityShape),
    answerHumanResolutionRequestSchema.options[1].extend(answerAuthorityShape),
  ],
);
export type AnswerAssessmentHumanRequest = z.infer<
  typeof answerAssessmentHumanRequestSchema
>;

export const humanAnswerAuditSchema = z
  .strictObject({
    idempotencyKey: z.string().min(8).max(128),
    requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
    actorId: z.string().min(1),
    answeredAt: z.iso.datetime(),
    caseRevision: revisionSchema,
    requestRevision: revisionSchema,
    doesNotKnow: z.boolean(),
    answer: privateTextSchema.nullable(),
    normalizedAnswer: normalizedFactNeedAnswerSchema.nullable().optional(),
    selectedChoice: z
      .strictObject({
        value: identifierSchema,
        label: privateTextSchema,
      })
      .nullable()
      .optional(),
    checkpointId: uuidSchema.optional(),
    proposalId: uuidSchema.optional(),
    proposalStatus: z.enum(HUMAN_FACT_PROPOSAL_STATUSES).optional(),
    guardFailure: z.enum(HUMAN_FACT_GUARD_FAILURES).nullable().optional(),
  })
  .superRefine((audit, context) => {
    const hasProposalMetadata =
      audit.proposalId !== undefined ||
      audit.proposalStatus !== undefined ||
      audit.guardFailure !== undefined;
    const pending =
      audit.proposalStatus === HUMAN_FACT_PROPOSAL_STATUSES.pendingReview;
    const accepted =
      audit.proposalStatus === HUMAN_FACT_PROPOSAL_STATUSES.accepted;
    if (
      hasProposalMetadata &&
      (!audit.proposalId ||
        !audit.proposalStatus ||
        audit.doesNotKnow ||
        (pending && !audit.guardFailure) ||
        (accepted && audit.guardFailure != null))
    ) {
      context.addIssue({
        code: "custom",
        message: "Human fact proposal metadata has an invalid lifecycle shape",
      });
    }
  });
export type HumanAnswerAudit = z.infer<typeof humanAnswerAuditSchema>;

export const humanRequestCitationBindingSchema = z.strictObject({
  assessmentRuleId: z.string().min(1),
  legalRequirementId: z.string().min(1).nullable().default(null),
  legalRequirementTitle: z.string().nullable().default(null),
  criterionIds: z.array(z.string().min(1)).default([]),
  citationRole: z.enum(CITATION_ROLES),
});
export type HumanRequestCitationBinding = z.infer<
  typeof humanRequestCitationBindingSchema
>;

export const humanRequestLegalCitationSchema = z.strictObject({
  documentId: z.string().min(1),
  documentTitle: z.string().min(1),
  documentNumber: z.string().nullable().default(null),
  documentRowId: uuidSchema.nullable().default(null),
  legalSourceVersionId: uuidSchema.nullable().default(null),
  locator: z.string().min(1),
  sourceUrl: z.string().nullable().default(null),
  effectiveStatus: z.string().nullable().default(null),
  effectiveDate: z.string().nullable().default(null),
  hasOriginal: z.boolean().default(false),
  rawContent: z.string().nullable().default(null),
  // The verified pinned chunk may supply a heading; historical citations can omit it.
  articleHeading: z.string().min(1).nullable().optional(),
  parentContexts: z.array(humanRequestLegalCitationParentSchema).default([]),
  contentSha256: z.string().min(1).nullable().default(null),
  sourceSha256: z.string().min(1).nullable().default(null),
  provenanceVerified: z.boolean().default(false),
  citationRole: z
    .enum(CITATION_ROLES)
    .default(CITATION_ROLES.PRIMARY_FACT_BASIS),
  assessmentRuleId: z.string().min(1).nullable().default(null),
  criterionIds: z.array(z.string().min(1)).default([]),
  legalRequirementId: z.string().min(1).nullable().default(null),
  legalRequirementTitle: z.string().nullable().default(null),
  legalRequirementTitles: z.array(z.string().min(1)).default([]),
  bindings: z.array(humanRequestCitationBindingSchema).default([]),
});
export type HumanRequestLegalCitation = z.infer<
  typeof humanRequestLegalCitationSchema
>;

/** Assessment-authorized pinned legal document & chunk page for historical/active deep-link viewing. */
export const assessmentPinnedLegalSourceChunksResponseSchema = z.strictObject({
  assessmentId: z.string().min(1),
  legalSourceVersionId: uuidSchema,
  sourceName: z.string().min(1),
  version: z.string().min(1),
  document: z.strictObject({
    id: uuidSchema,
    documentId: z.string().min(1),
    title: z.string().min(1),
    sourceUrl: z.string().nullable(),
    sourceEffectStatus: z.string().nullable(),
    effectiveDate: z.string().nullable(),
    chunkCount: z.number().int().nonnegative(),
    hasOriginal: z.boolean(),
  }),
  chunks: legalSourceChunkPageSchema,
  matchedLocator: z.string().nullable(),
});
export type AssessmentPinnedLegalSourceChunksResponse = z.infer<
  typeof assessmentPinnedLegalSourceChunksResponseSchema
>;

// Historical rows predate replay metadata. Accept their exact shape for reads
// while keeping write/replay validation on the full humanAnswerAuditSchema.
const legacyHumanAnswerViewShape = {
  answeredAt: z.iso.datetime(),
  proposalStatus: z.never().optional(),
  selectedChoice: z.never().optional(),
};
const legacyHumanAnswerViewSchema = z.discriminatedUnion("doesNotKnow", [
  z.strictObject({
    ...legacyHumanAnswerViewShape,
    doesNotKnow: z.literal(false),
    // Preserve the stored customer wording, including surrounding whitespace.
    answer: z
      .string()
      .min(1)
      .max(ASSESSMENT_DOMAIN_LIMITS.MAX_STATEMENT_LENGTH),
  }),
  z.strictObject({
    ...legacyHumanAnswerViewShape,
    doesNotKnow: z.literal(true),
    answer: z.null().default(null),
  }),
]);

export const assessmentHumanRequestViewSchema = z.strictObject({
  ...openHumanResolutionRequestSchema.omit({ expectedCaseRevision: true })
    .shape,
  requestId: uuidSchema,
  requestRevision: revisionSchema,
  openedCaseRevision: revisionSchema,
  status: humanResolutionRequestStatusSchema,
  checkpointId: uuidSchema.nullable(),
  resolvedFactId: uuidSchema.nullable(),
  answers: z.array(
    z.union([humanAnswerAuditSchema, legacyHumanAnswerViewSchema]),
  ),
  dependencies: z.array(assessmentHumanRequestDependencySchema).default([]),
  factNeed: factNeedViewSchema.nullable().optional(),
  legalCitations: z.array(humanRequestLegalCitationSchema).optional(),
});
export type AssessmentHumanRequestView = z.infer<
  typeof assessmentHumanRequestViewSchema
>;

export const assessmentHumanRequestsResultSchema = z.strictObject({
  caseRevision: revisionSchema,
  requests: z.array(assessmentHumanRequestViewSchema),
});
export type AssessmentHumanRequestsResult = z.infer<
  typeof assessmentHumanRequestsResultSchema
>;

export const answerAssessmentHumanRequestResultSchema = z.strictObject({
  requestId: uuidSchema,
  requestRevision: revisionSchema,
  caseRevision: revisionSchema,
  status: humanResolutionRequestStatusSchema,
  factId: uuidSchema.nullable(),
  resumed: z.boolean(),
  replayed: z.boolean(),
  proposalId: uuidSchema.optional(),
  proposalStatus: z.enum(HUMAN_FACT_PROPOSAL_STATUSES).optional(),
  guardFailure: z.enum(HUMAN_FACT_GUARD_FAILURES).nullable().optional(),
});
export type AnswerAssessmentHumanRequestResult = z.infer<
  typeof answerAssessmentHumanRequestResultSchema
>;
export const humanRequestRecordSchema = z.strictObject({
  requestId: uuidSchema,
  assessmentId: uuidSchema,
  status: humanResolutionRequestStatusSchema,
  caseRevision: revisionSchema,
  assessmentRuleId: identifierSchema,
  createdAt: z.iso.datetime(),
});
export type HumanRequestRecord = z.infer<typeof humanRequestRecordSchema>;

/** Server-owned run claim. Identity, thread and lease are issued by the API and never
 * supplied by an agent. */
export const claimAssessmentRootRequestSchema = z.strictObject({
  assessmentId: uuidSchema,
  runtimeRunId: uuidSchema.optional(),
  runtimeIncarnationId: uuidSchema.optional(),
});
export const claimAssessmentRootExecutionRequestSchema =
  claimAssessmentRootRequestSchema.omit({ assessmentId: true }).optional();
export type ClaimAssessmentRootExecutionRequest = z.infer<
  typeof claimAssessmentRootExecutionRequestSchema
>;
// An admin must name the exact checkpoint and acknowledge replay of each unknown invocation.
export const adminCheckpointRetryOverrideSchema = z.strictObject({
  checkpointId: uuidSchema,
  // Preserve the provider-independent identifier exactly as billing stores it.
  invocationIds: z
    .array(billableInvocationAdmissionResponseSchema.shape.invocationId)
    .min(1)
    .max(25)
    .refine((ids) => new Set(ids).size === ids.length),
  acceptDuplicateCharges: z.literal(true),
});
export type AdminCheckpointRetryOverride = z.infer<typeof adminCheckpointRetryOverrideSchema>;

export const finishAssessmentRootRequestSchema = z
  .object({
    state: agentExecutionStateSchema,
    checkpointId: uuidSchema.optional(),
    controlRequestId: uuidSchema.optional(),
    requestIds: z.array(uuidSchema).min(1).max(100).optional(),
    recoveryRequired: z.boolean().optional(),
    // A retry hint is scoped to a saved failed execution.
    retryFromCheckpoint: z.boolean().optional(),
    reason: z.string().max(100).optional(),
  })
  .superRefine((value, ctx) => {
    if (
      value.retryFromCheckpoint &&
      (value.state !== AGENT_EXECUTION_STATES.FAILED ||
        !value.checkpointId ||
        value.recoveryRequired)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Retry requires a failed, recoverable native checkpoint",
      });
    }
    if (
      value.recoveryRequired &&
      value.state !== AGENT_EXECUTION_STATES.FAILED
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Uncertain native recovery must fail closed",
      });
    }
    if (
      value.state === AGENT_EXECUTION_STATES.INTERRUPTED &&
      (!value.checkpointId || !value.requestIds?.length)
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "A human interrupt requires its native checkpoint and blockers",
      });
    }
    if (value.state === AGENT_EXECUTION_STATES.PAUSED && !value.checkpointId) {
      ctx.addIssue({
        code: "custom",
        message: "Safe pause requires its native checkpoint",
      });
    }
    if (
      value.state === AGENT_EXECUTION_STATES.PAUSED &&
      !value.controlRequestId &&
      !value.reason
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "Safe pause requires either an authorized Stop request or a pause reason",
      });
    }
    if (
      value.state === AGENT_EXECUTION_STATES.FAILED &&
      value.reason !== undefined &&
      !isRuntimeFailureReason(value.reason)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "A failed run reason must be a bounded runtime failure reason",
      });
    }
  });
export type FinishAssessmentRootRequest = z.infer<
  typeof finishAssessmentRootRequestSchema
>;
export const assessmentRootClaimSchema = z.strictObject({
  assessmentId: uuidSchema,
  threadId: uuidSchema,
  checkpointThreadId: uuidSchema,
  executionId: uuidSchema,
  leaseToken: uuidSchema,
  leaseExpiresAt: z.iso.datetime(),
  checkpointNamespace: z.string().min(1),
  executionState: agentExecutionStateSchema,
  resumeCheckpointId: uuidSchema.nullable(),
  // Operator overrides must resume runnable native work at the pinned checkpoint.
  checkpointRetryOverride: z.boolean().optional(),
  lifecycleState: assessmentLifecycleStateSchema,
  recoveredExecution: z.boolean(),
  humanAnswerReviewRequired: z.boolean().default(false),
  humanAnswerReviewCheckpointId: uuidSchema.nullable().default(null),
  humanAnswerReviewExecutionId: uuidSchema.nullable().default(null),
});
export type AssessmentRootClaim = z.infer<typeof assessmentRootClaimSchema>;

/** What the Root loads at (re)start. Everything is server state: pins, revisions, coverage. */
export const assessmentRootContextSchema = z.strictObject({
  assessmentId: uuidSchema,
  // Lease-authorized workers use the owner to isolate shared Graphify artifacts.
  // Older API responses omit it, leaving graph reuse sandbox-local.
  ownerId: z.string().min(1).optional(),
  threadId: uuidSchema,
  lifecycleState: assessmentLifecycleStateSchema,
  lifecycleRevision: revisionSchema,
  caseRevision: revisionSchema,
  ruleSetVersionId: uuidSchema,
  repositorySnapshotId: z.string().min(1),
  repositoryId: z.string().min(1).max(200),
  repositoryScanJobId: z.string().min(1),
  repositoryCommit: commitSchema,
  sourcePathPrefix: repositorySourcePathPrefixSchema.nullable().default(null),
  /**
   * The complete pinned repository set. The scalar repository fields above describe the primary
   * repository (ordinal 0) and remain for workers that predate the set.
   */
  repositorySetDigest: repositorySetDigestSchema.optional(),
  repositories: z.array(repositoryPinSchema).default([]),
  decisionScopeId: identifierSchema,
  auditRequest: z
    .strictObject({
      requestId: uuidSchema,
      scopeMode: z.enum(RULE_AUDIT_SCOPE_MODES),
      status: z.enum(RULE_AUDIT_STATUSES),
      selectedRuleIds: z.array(identifierSchema).min(1),
    })
    .nullable()
    .default(null),
  coverage: z.array(decisionCoverageSchema),
  facts: z.array(assessmentCaseFactSchema),
  evidence: z.array(assessmentEvidenceSchema),
  openHumanRequestIds: z.array(uuidSchema),
  humanRequests: z.array(assessmentHumanRequestViewSchema).default([]),
  responseLanguage: z.enum(LOCALES).default(DEFAULT_RESPONSE_LANGUAGE),
  budgetState: assessmentBudgetStateSchema.optional(),
});
export type AssessmentRootContext = z.infer<typeof assessmentRootContextSchema>;

export const assessmentCompletionBlockerSchema = z.strictObject({
  code: z.enum(ASSESSMENT_COMPLETION_BLOCKER_CODES),
  reference: identifierSchema.optional(),
});
export type AssessmentCompletionBlocker = z.infer<
  typeof assessmentCompletionBlockerSchema
>;

// Independent persisted business phase; the runtime control lifecycle remains ACTIVE for native HITL.
export const RISK_PHASE_STATES = {
  STARTED: "STARTED",
  COMPLETED: "COMPLETED",
} as const;
// Why a submitted risk pass was refused, so the Root repairs it instead of resubmitting it.
export const RISK_PHASE_REJECTION_REASONS = {
  TOKEN_MISMATCH: "TOKEN_MISMATCH",
  INVALID_CATALOGUE_ROWS: "INVALID_CATALOGUE_ROWS",
  FINDINGS_MISMATCH: "FINDINGS_MISMATCH",
} as const;
export const assessmentCompletionGateResultSchema = z.strictObject({
  riskPhase: z
    .strictObject({
      state: z.enum(RISK_PHASE_STATES),
      token: sha256Schema,
      // Sent while STARTED: `findings` must name exactly these rules, so empty means [].
      expectedFindingRuleIds: z.array(identifierSchema).optional(),
      rejection: z.enum(RISK_PHASE_REJECTION_REASONS).optional(),
    })
    .optional(),
  lifecycleState: assessmentLifecycleStateSchema,
  blockers: z.array(assessmentCompletionBlockerSchema),
});
export type AssessmentCompletionGateResult = z.infer<
  typeof assessmentCompletionGateResultSchema
>;

export {
  findingRiskDimensionProposalSchema,
  findingRiskProposalSchema,
  type FindingRiskProposal,
};

// Root submits only reasoned predicates, never a statutory level or an approval.
export const statutoryRiskPredicateSchema = z.strictObject({
  finding: z.enum(["ESTABLISHED", "REFUTED", "UNKNOWN"]),
  rationale: privateTextSchema,
  evidenceIds: z
    .array(uuidSchema)
    .max(ASSESSMENT_DOMAIN_LIMITS.MAX_EVIDENCE_REFERENCES),
  legalRefs: z
    .array(
      z.strictObject({
        documentId: identifierSchema,
        locator: privateTextSchema,
        contentSha256: sha256Schema,
      }),
    )
    .max(100),
});
export const statutoryRiskProposalSchema = z.strictObject({
  isAiSystem: statutoryRiskPredicateSchema,
  catalogueRows: z
    .array(
      z.strictObject({
        rowId: identifierSchema,
        predicate: statutoryRiskPredicateSchema,
      }),
    )
    .max(46),
  mediumRiskCondition: statutoryRiskPredicateSchema,
  mediumRiskExclusion: statutoryRiskPredicateSchema,
});
export const riskPhaseSubmissionSchema = z.strictObject({
  token: sha256Schema,
  findings: z
    .array(
      z.strictObject({
        assessmentRuleId: identifierSchema,
        riskBasis: findingRiskProposalSchema.nullable(),
      }),
    )
    .max(ASSESSMENT_DOMAIN_LIMITS.MAX_COVERAGE_ITEMS),
  statutory: statutoryRiskProposalSchema,
});
export type RiskPhaseSubmission = z.infer<typeof riskPhaseSubmissionSchema>;
export const requestAssessmentFinalizationSchema = z.strictObject({
  riskAssessment: riskPhaseSubmissionSchema.optional(),
});
export type RequestAssessmentFinalization = z.infer<
  typeof requestAssessmentFinalizationSchema
>;

const finalReportFindingRequestSchema = z.strictObject({
  assessmentRuleId: identifierSchema,
  summary: privateTextSchema,
  recommendations: z.array(privateTextSchema).max(20),
  // Missing = legacy caller; null = attempted but material evidence remains insufficient.
  riskBasis: findingRiskProposalSchema.nullable().optional(),
});

/** Root-authored narrative only. Rule outcomes and provenance are reloaded from accepted state. */
export const submitAssessmentFinalReportRequestSchema = z
  .strictObject({
    kind: z.literal(ASSESSMENT_ARTIFACT_KINDS.FINAL_REPORT),
    summary: privateTextSchema,
    findings: z
      .array(finalReportFindingRequestSchema)
      .min(1)
      .max(ASSESSMENT_DOMAIN_LIMITS.MAX_COVERAGE_ITEMS),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const [index, finding] of value.findings.entries()) {
      if (seen.has(finding.assessmentRuleId)) {
        ctx.addIssue({
          code: "custom",
          path: ["findings", index, "assessmentRuleId"],
          message: "Duplicate final report finding",
        });
      }
      seen.add(finding.assessmentRuleId);
    }
  });
export type SubmitAssessmentFinalReportRequest = z.infer<
  typeof submitAssessmentFinalReportRequestSchema
>;

const reportSourceRefSchema = z.strictObject({
  documentId: z.string().min(1),
  locator: z.string().min(1),
  contentSha256: z.string().min(1),
});
const reportLegalBasisSchema = z.strictObject({
  concept: z.string(),
  legalIntent: z.string(),
  applicabilityGuidance: z.string(),
  legalRequirements: z.array(
    z.strictObject({
      legalRequirementId: identifierSchema,
      title: z.string(),
      applicabilityConditions: z.array(z.string()),
      qualifiers: z.array(z.string()),
      exceptions: z.array(z.string()),
      sources: z.array(reportSourceRefSchema),
    }),
  ),
});
const reportEvidenceSchema = z.strictObject({
  evidenceId: uuidSchema,
  type: z.string(),
  repositoryCommit: z.string(),
  path: z.string().optional(),
  startLine: z.number().int().optional(),
  endLine: z.number().int().optional(),
});
const reportFactSchema = z.strictObject({
  factId: uuidSchema,
  kind: z.string(),
  authority: z.string(),
  statement: z.string(),
});

export const assessmentFinalReportArtifactSchema = z.strictObject({
  schemaVersion: z.literal(ASSESSMENT_FINAL_REPORT_SCHEMA_VERSION),
  artifactId: uuidSchema,
  assessmentId: uuidSchema,
  kind: z.literal(ASSESSMENT_ARTIFACT_KINDS.FINAL_REPORT),
  pins: z.strictObject({
    ruleSetVersionId: uuidSchema,
    repositorySnapshotId: identifierSchema,
    repositoryScanJobId: identifierSchema,
    repositoryCommit: commitSchema,
  }),
  caseRevision: revisionSchema,
  decisionFingerprint: sha256Schema,
  summary: privateTextSchema,
  findings: z.array(
    z.strictObject({
      assessmentRuleId: identifierSchema,
      decisionId: uuidSchema,
      decisionRevision: revisionSchema,
      decision: ruleDecisionSchema,
      summary: privateTextSchema,
      recommendations: z.array(privateTextSchema).max(20),
      /**
       * Server-bound, never Root-authored: the pinned rule and the source-derived elements the
       * decision was made against, so the file explains itself without the database.
       */
      legalBasis: reportLegalBasisSchema.optional(),
      /** The evidence and facts this decision cites, resolved from accepted state. */
      evidence: z.array(reportEvidenceSchema).optional(),
      facts: z.array(reportFactSchema).optional(),
    }),
  ),
  provenance: z.strictObject({
    evidenceIds: z.array(uuidSchema),
    factIds: z.array(uuidSchema),
    searchCoverageEvidenceIds: z.array(uuidSchema),
  }),
});
export type AssessmentFinalReportArtifact = z.infer<
  typeof assessmentFinalReportArtifactSchema
>;

export const assessmentFinalReportResultSchema = z.strictObject({
  artifactId: uuidSchema,
  contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
  sizeBytes: z.number().int().positive(),
  lifecycleState: assessmentLifecycleStateSchema,
  replayed: z.boolean(),
});
export type AssessmentFinalReportResult = z.infer<
  typeof assessmentFinalReportResultSchema
>;

// Why: Customer-triggered report generation supports compiling already-evaluated rules without
//   waiting for unfinished rules in selected or full assessments.
// How: Validate artifact ID, digest, schema version, evaluated/total rule counts, and partial flag.
// Invariant: Exposes bounded metadata only; never marks unfinished assessments COMPLETE.
export const generateAssessmentFinalReportResultSchema = z.strictObject({
  artifactId: uuidSchema,
  contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
  sizeBytes: z.number().int().positive(),
  schemaVersion: z.enum([
    ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION,
    ASSESSMENT_FINAL_REPORT_V4_SCHEMA_VERSION,
  ]),
  evaluatedRulesCount: z.number().int().nonnegative(),
  totalRulesCount: z.number().int().nonnegative(),
  needsReviewCount: z.number().int().nonnegative().optional(),
  isPartial: z.boolean(),
});
export type GenerateAssessmentFinalReportResult = z.infer<
  typeof generateAssessmentFinalReportResultSchema
>;

export const rootActivityRequestSchema = z.strictObject({
  executionId: uuidSchema,
  parentExecutionId: uuidSchema.optional(),
  taskId: identifierSchema.optional(),
  actorType: z.enum([
    ASSESSMENT_EVENT_ACTOR_TYPES.ASSESSMENT_ROOT,
    ASSESSMENT_EVENT_ACTOR_TYPES.SUBAGENT,
    ASSESSMENT_EVENT_ACTOR_TYPES.TOOL,
  ]),
  kind: z.enum(ASSESSMENT_ACTIVITY_KINDS),
  labelKey: z.string().min(3).max(200),
});
export type RootActivityRequest = z.infer<typeof rootActivityRequestSchema>;

/** Customer projections of persisted authorities. No legacy stage/readiness inference. */
export const assessmentArtifactViewSchema = z.strictObject({
  artifactId: uuidSchema,
  kind: z.enum(ASSESSMENT_ARTIFACT_KINDS),
  lifecycleState: artifactLifecycleStateSchema,
  ruleSetVersionId: uuidSchema,
  repositorySnapshotId: identifierSchema,
  repositoryCommit: commitSchema,
  caseRevision: revisionSchema,
  contentSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  sizeBytes: z.number().int().positive().nullable(),
  createdAt: z.iso.datetime(),
});
/** The shared, immutable Compliance Rule Set version this assessment pinned (never "whatever is ACTIVE"). */
export const assessmentRuleSetSummarySchema = z.strictObject({
  ruleSetVersionId: uuidSchema,
  version: z.string().min(1),
  legalSourceVersion: z.string().min(1),
  legalRequirementCount: revisionSchema,
  assessmentRuleCount: revisionSchema,
});
export type AssessmentRuleSetSummary = z.infer<
  typeof assessmentRuleSetSummarySchema
>;
export const assessmentCaseViewSchema = z.strictObject({
  caseRevision: revisionSchema,
  auditRequestRevision: revisionSchema,
  auditMode: z.enum(ASSESSMENT_AUDIT_MODES),
  ruleSetVersionId: uuidSchema.nullable(),
  ruleSet: assessmentRuleSetSummarySchema.nullable(),
  repositorySnapshotId: identifierSchema.nullable(),
  repositoryScanJobId: identifierSchema.nullable(),
  repositoryCommit: commitSchema.nullable(),
  /** Each pinned AssessmentRule with its customer-readable concept (never an id alone). */
  coverage: z.array(
    decisionCoverageSchema.extend({ concept: z.string().min(1) }),
  ),
  decisions: z.array(ruleDecisionRecordSchema),
  facts: z.array(assessmentCaseFactSchema),
  artifacts: z.array(assessmentArtifactViewSchema),
});
export const assessmentUsageSummarySchema = z.strictObject({
  invocationCount: revisionSchema,
  inputTokens: revisionSchema.optional(),
  outputTokens: revisionSchema.optional(),
  totalTokens: revisionSchema.optional(),
  partial: z.boolean(),
});
export type AssessmentUsageSummary = z.infer<
  typeof assessmentUsageSummarySchema
>;

export const assessmentDetailSchema = z.strictObject({
  assessment_id: uuidSchema,
  name: z.string().trim().min(1).max(ASSESSMENT_NAME_MAX_LENGTH),
  owner_id: z.string().min(1),
  lifecycle: assessmentLifecycleSchema.nullable(),
  runtime: assessmentRuntimeSchema.nullable(),
  case: assessmentCaseViewSchema.nullable(),
  usage: assessmentUsageSummarySchema.optional(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  correlationId: z.string(),
});
export type AssessmentDetail = z.infer<typeof assessmentDetailSchema>;

/**
 * Administrative assessment metadata deliberately excludes every customer-content field.
 *
 * Rationale: ADMIN needs operational visibility without receiving case facts, evidence,
 * reports, provenance, usage, or runtime payloads. Consumers must parse this strict
 * allowlist rather than reuse the customer detail contract and accidentally widen access.
 * Backward compatibility: the existing customer detail schema remains unchanged; callers
 * that support both RBAC views use the read union exported below.
 */
export const assessmentAdminMetadataSchema = z.strictObject({
  assessment_id: uuidSchema,
  owner_id: z.string().min(1),
  name: z.string().trim().min(1).max(ASSESSMENT_NAME_MAX_LENGTH),
  lifecycle_state: assessmentLifecycleStateSchema.nullable(),
  execution_state: agentExecutionStateSchema.nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  correlationId: z.string(),
});
export type AssessmentAdminMetadata = z.infer<
  typeof assessmentAdminMetadataSchema
>;

/** RBAC-selected read union; strict member schemas prevent field-set widening. */
export const assessmentReadDetailSchema = z.union([
  assessmentDetailSchema,
  assessmentAdminMetadataSchema,
]);
export type AssessmentReadDetail = z.infer<typeof assessmentReadDetailSchema>;

export const createAssessmentSchema = z.strictObject({
  name: assessmentDetailSchema.shape.name.trim(),
  description: z
    .string()
    .trim()
    .max(ASSESSMENT_DESCRIPTION_MAX_LENGTH)
    .optional(),
});
export const renameAssessmentSchema = createAssessmentSchema.pick({
  name: true,
});

export const assessmentListQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  lifecycleState: assessmentLifecycleStateSchema.optional(),
});
export type AssessmentListQuery = z.infer<typeof assessmentListQuerySchema>;
export const assessmentListSchema = z.strictObject({
  assessments: z.array(
    assessmentDetailSchema
      .omit({
        owner_id: true,
        case: true,
        usage: true,
        correlationId: true,
      })
      .extend({
        // Why: every reassessment is persisted as its own Assessment row, but the customer sees
        // them as versions of ONE assessment. How: the list projects the reassessment lineage
        // (root = version 1, parent = the base it was reassessed from) so clients can nest
        // versions under their root. Optional so older producers/fixtures stay valid; an absent
        // lineage means "standalone assessment, version 1".
        root_assessment_id: assessmentDetailSchema.shape.assessment_id.optional(),
        parent_assessment_id: assessmentDetailSchema.shape.assessment_id
          .nullable()
          .optional(),
        version_number: z.number().int().positive().optional(),
      }),
  ),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  page_size: z.number().int().positive(),
  correlationId: z.string(),
});
export type AssessmentList = z.infer<typeof assessmentListSchema>;

/**
 * Paginated ADMIN metadata projection; list items omit per-response correlation metadata.
 * The item shape is derived from the same strict detail allowlist so list and detail views
 * cannot drift into exposing customer-owned assessment content.
 */
export const assessmentAdminMetadataListSchema = z.strictObject({
  assessments: z.array(
    assessmentAdminMetadataSchema.omit({ correlationId: true }),
  ),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
  page_size: z.number().int().positive(),
  correlationId: z.string(),
});
export type AssessmentAdminMetadataList = z.infer<
  typeof assessmentAdminMetadataListSchema
>;

/** RBAC-selected list union; customer and ADMIN projections remain separate. */
export const assessmentReadListSchema = z.union([
  assessmentListSchema,
  assessmentAdminMetadataListSchema,
]);
export type AssessmentReadList = z.infer<typeof assessmentReadListSchema>;

const repositorySetupConnectionSchema = z.strictObject({
  connectionId: identifierSchema,
  provider: z.enum(CREDENTIAL_PROVIDERS),
  repositoryId: identifierSchema,
  repositoryFullName: identifierSchema,
  canonicalRepositoryUrl: z.url().nullable().optional(),
  defaultBranch: identifierSchema,
  status: z.enum(REPOSITORY_CONNECTION_STATUSES),
});
const repositorySetupSnapshotSchema = z.strictObject({
  id: identifierSchema,
  assessmentId: uuidSchema,
  connectionId: identifierSchema,
  provider: z.enum(CREDENTIAL_PROVIDERS),
  repositoryFullName: identifierSchema,
  branch: identifierSchema.nullable(),
  commitSha: commitSchema,
  sourcePathPrefix: repositorySourcePathPrefixSchema.nullable().default(null),
  createdAt: z.iso.datetime(),
});
const repositorySetupScanJobSchema = z.strictObject({
  id: identifierSchema,
  assessmentId: uuidSchema,
  snapshotId: identifierSchema,
  status: z.enum(REPOSITORY_SCAN_JOB_STATUSES),
  attemptCount: z.number().int().nonnegative(),
  blockedReason: identifierSchema.nullable(),
  updatedAt: z.iso.datetime(),
});

/** One repository chosen for the assessment: its connection and the immutable snapshot taken from it. */
export const assessmentRepositorySetupEntrySchema = z.strictObject({
  /** Set once the repository is pinned; null while the entry is still a candidate. */
  repositoryKey: repositoryKeySchema.nullable().default(null),
  connection: repositorySetupConnectionSchema,
  snapshot: repositorySetupSnapshotSchema.nullable(),
  scanJob: repositorySetupScanJobSchema.nullable(),
});
export type AssessmentRepositorySetupEntry = z.infer<
  typeof assessmentRepositorySetupEntrySchema
>;

/** Repository hydration has resource-local status; it never determines ALS/AES. */
export const assessmentRepositorySetupSchema = z.strictObject({
  assessmentId: uuidSchema,
  lifecycle: assessmentLifecycleSchema.nullable(),
  /** The primary (first) repository; kept for readers that predate multi-repository setup. */
  connection: repositorySetupConnectionSchema.nullable(),
  snapshot: repositorySetupSnapshotSchema.nullable(),
  scanJob: repositorySetupScanJobSchema.nullable(),
  /** Every repository chosen for the assessment, in pin order once the set is pinned. */
  repositories: z.array(assessmentRepositorySetupEntrySchema).default([]),
  repositorySetDigest: repositorySetDigestSchema.nullable().default(null),
  /** How many repositories this assessment may pin; the web never offers more than this. */
  repositoryLimit: z
    .number()
    .int()
    .min(1)
    .max(ASSESSMENT_REPOSITORY_LIMITS.maxRepositories)
    .default(1),
  /** True once the repository set is pinned and can no longer change. */
  setupCompleted: z.boolean().default(false),
});
export type AssessmentRepositorySetup = z.infer<
  typeof assessmentRepositorySetupSchema
>;

/** Names the exact snapshots to pin; when omitted the latest snapshot of the sole active connection is used. */
export const completeAssessmentRepositorySetupRequestSchema = z.strictObject({
  snapshotIds: z
    .array(identifierSchema)
    .min(1)
    .max(ASSESSMENT_REPOSITORY_LIMITS.maxRepositories)
    .optional(),
});
export type CompleteAssessmentRepositorySetupRequest = z.infer<
  typeof completeAssessmentRepositorySetupRequestSchema
>;

/**
 * Wire form of the same request: a client that sends no body at all (an older web bundle) means "no explicit
 * snapshot list", which is the single-repository behaviour.
 */
export const completeAssessmentRepositorySetupBodySchema = z.preprocess(
  (value) => value ?? {},
  completeAssessmentRepositorySetupRequestSchema,
);

export const completeAssessmentRepositorySetupResultSchema = z.strictObject({
  assessment_id: uuidSchema,
  /** Primary (first) repository; kept for readers that predate multi-repository setup. */
  repository_connection_id: identifierSchema,
  snapshot_id: identifierSchema,
  commit_sha: commitSchema,
  repository_set_digest: repositorySetDigestSchema.optional(),
  repositories: z
    .array(
      z.strictObject({
        repository_key: repositoryKeySchema,
        connection_id: identifierSchema,
        snapshot_id: identifierSchema,
        commit_sha: commitSchema,
      }),
    )
    .default([]),
});

export const removeAssessmentRepositoryResultSchema = z.strictObject({
  assessment_id: uuidSchema,
  snapshot_id: identifierSchema,
  connection_id: identifierSchema,
  /** True when no snapshot of the connection remained and the connection itself was revoked. */
  connection_revoked: z.boolean(),
});
export type RemoveAssessmentRepositoryResult = z.infer<
  typeof removeAssessmentRepositoryResultSchema
>;

export const reconcileOrphanedAssessmentResultSchema = z.strictObject({
  assessmentId: z.uuid(),
  state: z.literal(ASSESSMENT_LIFECYCLE_STATES.CANCELLED),
  reconciled: z.boolean(),
});

/** Cursor page of one assessment's canonical events in ascending sequence (the conversation's only source). */
export const assessmentEventsQuerySchema = z.strictObject({
  afterSequence: z.coerce.number().int().min(0).default(0),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(ASSESSMENT_EVENTS_PAGE_LIMIT)
    .default(ASSESSMENT_EVENTS_PAGE_LIMIT),
});
export type AssessmentEventsQuery = z.infer<typeof assessmentEventsQuerySchema>;
export const assessmentEventsPageSchema = z.strictObject({
  assessmentId: uuidSchema,
  events: z.array(assessmentEventSchema),
  hasMore: z.boolean(),
  nextAfterSequence: revisionSchema.nullable(),
});
export type AssessmentEventsPage = z.infer<typeof assessmentEventsPageSchema>;

/**
 * The Root reads the legal text of the Legal Source Version its rule set was prepared from, and
 * only that one. Identity is the pinned source's own (documentId, locator).
 */
export const pinnedLegalSourceTextRequestSchema = z.strictObject({
  documentId: z.string().trim().min(1).max(256),
  locator: z.string().trim().min(1).max(1024),
});
export type PinnedLegalSourceTextRequest = z.infer<
  typeof pinnedLegalSourceTextRequestSchema
>;

export const pinnedLegalSourceTextSchema = z.strictObject({
  documentId: z.string().min(1),
  documentTitle: z.string(),
  locator: z.string().min(1),
  contentSha256: z.string().min(1),
  legalStatus: z.string(),
  legalEffectStatus: z.enum(
    Object.values(LEGAL_SOURCE_CHUNK_STATUSES) as [
      LegalSourceChunkStatus,
      ...LegalSourceChunkStatus[],
    ],
  ),
  legalStatusSourceRef: z.string().nullable(),
  sourceEffectStatus: z.string(),
  hierarchy: z.unknown(),
  content: z.string(),
});
export type PinnedLegalSourceText = z.infer<typeof pinnedLegalSourceTextSchema>;

export const PINNED_LEGAL_SOURCE_SEARCH_LIMITS = {
  MAX_TERMS: 6,
  MAX_RESULTS: 15,
  SNIPPET_RADIUS: 160,
} as const;

export const pinnedLegalSourceSearchRequestSchema = z.strictObject({
  query: z.string().trim().min(2).max(200),
});
export type PinnedLegalSourceSearchRequest = z.infer<
  typeof pinnedLegalSourceSearchRequestSchema
>;

export const pinnedLegalSourceSearchResultSchema = z.strictObject({
  matches: z.array(
    z.strictObject({
      documentId: z.string().min(1),
      locator: z.string().min(1),
      contentSha256: z.string().min(1),
      snippet: z.string(),
    }),
  ),
  truncated: z.boolean(),
});
export type PinnedLegalSourceSearchResult = z.infer<
  typeof pinnedLegalSourceSearchResultSchema
>;

/** Canonical assessment provenance artifact for Story 8.7 / LCSP-58. */
const assessmentProvenanceAuditScopeSchema = z.strictObject({
  auditMode: z.enum(ASSESSMENT_AUDIT_MODES),
  totalPinned: z.number().int().nonnegative(),
  requested: z.number().int().nonnegative(),
  ready: z.number().int().nonnegative(),
  notRequested: z.number().int().nonnegative(),
});

export const assessmentProvenanceArtifactSchema = z.strictObject({
  schemaVersion: z.literal(ASSESSMENT_PROVENANCE_SCHEMA_VERSION),
  assessmentId: uuidSchema,
  name: z.string().trim().min(1),
  ownerId: z.string().min(1),
  generatedAt: z.iso.datetime(),
  contentFingerprintSha256: z.string().regex(/^[a-f0-9]{64}$/),
  checksumSha256: z.string().regex(/^[a-f0-9]{64}$/),
  correlationId: z.string(),
  lifecycle: assessmentLifecycleSchema.nullable(),
  auditScope: assessmentProvenanceAuditScopeSchema.optional(),
  pins: z
    .strictObject({
      ruleSet: assessmentRuleSetSummarySchema.nullable(),
      repositorySnapshotId: identifierSchema.nullable(),
      repositoryScanJobId: identifierSchema.nullable(),
      repositoryCommit: commitSchema.nullable(),
      /** The whole pinned set in pin order; empty for a case written before repository sets existed. */
      repositorySetDigest: repositorySetDigestSchema.nullable().default(null),
      repositories: z
        .array(assessmentProvenanceRepositoryPinSchema)
        .default([]),
      pinnedAt: z.iso.datetime().nullable(),
    })
    .nullable(),
  runtime: assessmentRuntimeSchema.nullable(),
  acceptedFacts: z.array(assessmentCaseFactSchema),
  acceptedEvidence: z.array(assessmentEvidenceSchema),
  humanResolutions: z.array(assessmentHumanRequestViewSchema),
  decisions: z.array(ruleDecisionRecordSchema),
  coverage: z.array(
    decisionCoverageSchema.extend({ concept: z.string().min(1) }),
  ),
  events: z.array(assessmentEventSchema),
  artifacts: z.array(assessmentArtifactViewSchema),
});
export type AssessmentProvenanceArtifact = z.infer<
  typeof assessmentProvenanceArtifactSchema
>;

/** Canonical deterministic downloaded export payload. Excludes request-volatile transport metadata. */
export const assessmentProvenanceExportSchema = z.strictObject({
  schemaVersion: z.literal(ASSESSMENT_PROVENANCE_SCHEMA_VERSION),
  assessmentId: uuidSchema,
  name: z.string().trim().min(1),
  ownerId: z.string().min(1),
  contentFingerprintSha256: z.string().regex(/^[a-f0-9]{64}$/),
  checksumSha256: z.string().regex(/^[a-f0-9]{64}$/),
  lifecycle: assessmentLifecycleSchema.nullable(),
  auditScope: assessmentProvenanceAuditScopeSchema.optional(),
  pins: z
    .strictObject({
      ruleSet: assessmentRuleSetSummarySchema.nullable(),
      repositorySnapshotId: identifierSchema.nullable(),
      repositoryScanJobId: identifierSchema.nullable(),
      repositoryCommit: commitSchema.nullable(),
      /** The whole pinned set in pin order; empty for a case written before repository sets existed. */
      repositorySetDigest: repositorySetDigestSchema.nullable().default(null),
      repositories: z
        .array(assessmentProvenanceRepositoryPinSchema)
        .default([]),
      pinnedAt: z.iso.datetime().nullable(),
    })
    .nullable(),
  runtime: assessmentRuntimeSchema.nullable(),
  acceptedFacts: z.array(assessmentCaseFactSchema),
  acceptedEvidence: z.array(assessmentEvidenceSchema),
  humanResolutions: z.array(assessmentHumanRequestViewSchema),
  decisions: z.array(ruleDecisionRecordSchema),
  coverage: z.array(
    decisionCoverageSchema.extend({ concept: z.string().min(1) }),
  ),
  events: z.array(assessmentEventSchema),
  artifacts: z.array(assessmentArtifactViewSchema),
});
export type AssessmentProvenanceExport = z.infer<
  typeof assessmentProvenanceExportSchema
>;

/** Tracking enum schemas derived from canonical constants. */
export const trackingChangeTypeSchema = z.enum(TRACKING_CHANGE_TYPES);
export const trackingTrustStatusSchema = z.enum(TRACKING_TRUST_STATUSES);
export const trackingFreshnessStatusSchema = z.enum(
  TRACKING_FRESHNESS_STATUSES,
);
export const trackingRuleOutcomeSchema = z.enum(TRACKING_RULE_OUTCOMES);
export const trackingActionReasonSchema = z.enum(TRACKING_ACTION_REASONS);
export const trackingAnomalyTypeSchema = z.enum(TRACKING_ANOMALY_TYPES);
export const trackingUntrustedReasonSchema = z.enum(TRACKING_UNTRUSTED_REASONS);
export const trackingImpactReasonSchema = z.enum(TRACKING_IMPACT_REASONS);

export const customerTrackingActionItemSchema = z.strictObject({
  requestId: uuidSchema,
  assessmentId: uuidSchema,
  assessmentName: z.string().trim().min(1),
  assessmentRuleId: z.string().trim().min(1),
  question: z.string().trim().min(1),
  unresolvedFact: z.string().trim().min(1),
  actionReason: trackingActionReasonSchema,
  createdAt: z.iso.datetime(),
  destinationUrl: z.string().trim().min(1),
});
export type CustomerTrackingActionItem = z.infer<
  typeof customerTrackingActionItemSchema
>;

export const customerTrackingChangeItemSchema = z.strictObject({
  assessmentId: uuidSchema,
  assessmentName: z.string().trim().min(1),
  changeType: trackingChangeTypeSchema,
  titleKey: z.string().trim().min(1),
  descriptionKey: z.string().trim().min(1),
  title: z.string().trim().min(1),
  description: z.string().trim().min(1),
  occurredAt: z.iso.datetime(),
  destinationUrl: z.string().trim().min(1),
});
export type CustomerTrackingChangeItem = z.infer<
  typeof customerTrackingChangeItemSchema
>;

export const customerTrackingComplianceSummarySchema = z.strictObject({
  compliantCount: z.number().int().nonnegative(),
  nonCompliantCount: z.number().int().nonnegative(),
  notApplicableCount: z.number().int().nonnegative(),
  unresolvedCount: z.number().int().nonnegative(),
  totalRulesEvaluated: z.number().int().nonnegative(),
});
export type CustomerTrackingComplianceSummary = z.infer<
  typeof customerTrackingComplianceSummarySchema
>;

export const customerTrackingAssessmentItemSchema = z.strictObject({
  assessmentId: uuidSchema,
  name: z.string().trim().min(1),
  lifecycleState: z.string().nullable(),
  executionState: z.string().nullable(),
  repository: z.strictObject({
    name: z.string().nullable(),
    owner: z.string().nullable(),
    pinnedCommit: z.string().nullable(),
    latestCommit: z.string().nullable(),
    observedAt: z.iso.datetime().nullable(),
    /** Aggregate over every pinned repository: STALE when any of them is stale. */
    freshnessStatus: trackingFreshnessStatusSchema,
    isStale: z.boolean(),
  }),
  /** Every pinned repository in pin order; empty when none could be resolved. The first is also `repository`. */
  repositories: z
    .array(
      z.strictObject({
        repositoryKey: repositoryKeySchema.nullable(),
        name: z.string().nullable(),
        owner: z.string().nullable(),
        pinnedCommit: z.string().nullable(),
        latestCommit: z.string().nullable(),
        observedAt: z.iso.datetime().nullable(),
        freshnessStatus: trackingFreshnessStatusSchema,
        isStale: z.boolean(),
      }),
    )
    .default([]),
  ruleSet: z.strictObject({
    ruleSetVersionId: z.string().nullable(),
    ruleSetName: z.string().nullable(),
    ruleSetVersion: z.string().nullable(),
    isCurrent: z.boolean(),
  }),
  trust: z.strictObject({
    isTrustworthy: z.boolean(),
    trustStatus: trackingTrustStatusSchema,
    reason: z.string().nullable(),
  }),
  compliance: z.strictObject({
    compliantCount: z.number().int().nonnegative(),
    nonCompliantCount: z.number().int().nonnegative(),
    notApplicableCount: z.number().int().nonnegative(),
    unresolvedCount: z.number().int().nonnegative(),
  }),
  report: z.strictObject({
    hasFinalReport: z.boolean(),
    finalReportArtifactId: uuidSchema.nullable(),
    finalReportCreatedAt: z.iso.datetime().nullable(),
    isReady: z.boolean(),
  }),
  pendingActionCount: z.number().int().nonnegative(),
  updatedAt: z.iso.datetime(),
});
export type CustomerTrackingAssessmentItem = z.infer<
  typeof customerTrackingAssessmentItemSchema
>;

export const trackingPaginationSchema = z.strictObject({
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});
export type TrackingPagination = z.infer<typeof trackingPaginationSchema>;

export const customerTrackingOverviewSchema = z.strictObject({
  actions: z.array(customerTrackingActionItemSchema),
  changes: z.array(customerTrackingChangeItemSchema),
  actionsPagination: trackingPaginationSchema.optional(),
  changesPagination: trackingPaginationSchema.optional(),
  complianceSummary: customerTrackingComplianceSummarySchema,
  assessments: z.array(customerTrackingAssessmentItemSchema),
  pagination: trackingPaginationSchema,
  correlationId: z.string().min(1),
  generatedAt: z.iso.datetime(),
});
export type CustomerTrackingOverview = z.infer<
  typeof customerTrackingOverviewSchema
>;

export const customerTrackingOverviewQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  search: z.string().trim().max(120).optional(),
  actionsLimit: z.coerce.number().int().min(1).max(100).optional(),
  actionsOffset: z.coerce.number().int().min(0).optional(),
  changesLimit: z.coerce.number().int().min(1).max(100).optional(),
  changesOffset: z.coerce.number().int().min(0).optional(),
  since: z.preprocess(
    (val) => (val === "" ? undefined : val),
    z.iso.datetime({ offset: true }).optional(),
  ),
  locale: z.preprocess(
    (val) => (val === "" ? undefined : val),
    z.string().trim().max(10).optional(),
  ),
});
export type CustomerTrackingOverviewQuery = z.infer<
  typeof customerTrackingOverviewQuerySchema
>;

export const customerTrackingObligationAssessmentSchema = z.strictObject({
  assessmentId: uuidSchema,
  assessmentName: z.string().trim().min(1),
  outcome: trackingRuleOutcomeSchema,
  freshnessStatus: trackingFreshnessStatusSchema,
  observedAt: z.iso.datetime().nullable(),
  trustStatus: trackingTrustStatusSchema,
});
export type CustomerTrackingObligationAssessment = z.infer<
  typeof customerTrackingObligationAssessmentSchema
>;

export const customerTrackingObligationSchema = z.strictObject({
  ruleSetVersionId: z.string().min(1),
  ruleSetVersion: z.string().nullable(),
  assessmentRuleId: z.string().min(1),
  concept: z.string().trim().min(1),
  mainGroup: z.string().nullable().default(null),
  qualifiers: z.array(z.string()).default([]),
  investigationGoals: z.array(z.string()).default([]),
  compliantCount: z.number().int().nonnegative(),
  nonCompliantCount: z.number().int().nonnegative(),
  notApplicableCount: z.number().int().nonnegative(),
  unresolvedCount: z.number().int().nonnegative(),
  affectedAssessmentCount: z.number().int().nonnegative(),
  assessments: z.array(customerTrackingObligationAssessmentSchema),
});
export type CustomerTrackingObligation = z.infer<
  typeof customerTrackingObligationSchema
>;

export const customerTrackingObligationsSchema = z.strictObject({
  items: z.array(customerTrackingObligationSchema),
  pagination: trackingPaginationSchema,
  evaluationSummary: z.strictObject({
    evaluatedAssessmentCount: z.number().int().nonnegative(),
    notEvaluatedAssessmentCount: z.number().int().nonnegative(),
  }),
  generatedAt: z.iso.datetime(),
});
export type CustomerTrackingObligations = z.infer<
  typeof customerTrackingObligationsSchema
>;

export const customerTrackingObligationAssessmentsQuerySchema = z.strictObject({
  ruleSetVersionId: uuidSchema,
  assessmentRuleId: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  assessmentId: uuidSchema.optional(),
  outcome: trackingRuleOutcomeSchema.optional(),
  freshness: trackingFreshnessStatusSchema.optional(),
});
export type CustomerTrackingObligationAssessmentsQuery = z.infer<
  typeof customerTrackingObligationAssessmentsQuerySchema
>;

export const customerTrackingObligationAssessmentsSchema = z.strictObject({
  items: z.array(customerTrackingObligationAssessmentSchema),
  pagination: trackingPaginationSchema,
  generatedAt: z.iso.datetime(),
});
export type CustomerTrackingObligationAssessments = z.infer<
  typeof customerTrackingObligationAssessmentsSchema
>;

export const customerTrackingReportsSchema = z.strictObject({
  items: z.array(
    z.strictObject({
      assessmentId: uuidSchema,
      assessmentName: z.string().trim().min(1),
      repositoryName: z.string().nullable(),
      repositoryOwner: z.string().nullable(),
      artifactId: uuidSchema,
      createdAt: z.iso.datetime(),
      freshnessStatus: trackingFreshnessStatusSchema,
      observedAt: z.iso.datetime().nullable(),
      trustStatus: trackingTrustStatusSchema,
    }),
  ),
  pagination: trackingPaginationSchema,
  generatedAt: z.iso.datetime(),
});
export type CustomerTrackingReports = z.infer<
  typeof customerTrackingReportsSchema
>;

export const customerTrackingListQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  assessmentId: uuidSchema.optional(),
  outcome: trackingRuleOutcomeSchema.optional(),
  freshness: trackingFreshnessStatusSchema.optional(),
  needsAttention: z.preprocess(
    (value) =>
      typeof value === "string" && (value === "true" || value === "false")
        ? value === "true"
        : value,
    z.boolean().optional(),
  ),
});
export type CustomerTrackingListQuery = z.infer<
  typeof customerTrackingListQuerySchema
>;

export const adminTrackingImpactedAssessmentSchema = z.strictObject({
  assessmentId: uuidSchema,
  ownerId: z.string().min(1),
  name: z.string().trim().min(1),
  lifecycleState: z.string().nullable(),
  executionState: z.string().nullable(),
  blockerReason: z.string().nullable(),
  impactReason: trackingImpactReasonSchema,
  lastActivityAt: z.iso.datetime(),
});
export type AdminTrackingImpactedAssessment = z.infer<
  typeof adminTrackingImpactedAssessmentSchema
>;

export const adminTrackingExecutionAnomalySchema = z.strictObject({
  assessmentId: uuidSchema,
  executionId: z.string().nullable(),
  executionState: z.string(),
  rootAgentVersion: z.string().nullable(),
  anomalyType: trackingAnomalyTypeSchema,
  durationSeconds: z.number().int().nonnegative().nullable(),
  detectedAt: z.iso.datetime(),
});
export type AdminTrackingExecutionAnomaly = z.infer<
  typeof adminTrackingExecutionAnomalySchema
>;

export const adminTrackingUnreconciledUsageSchema = z.strictObject({
  eventId: uuidSchema,
  assessmentId: uuidSchema.nullable(),
  model: z.string(),
  promptTokens: z.number().int().nonnegative().nullable(),
  completionTokens: z.number().int().nonnegative().nullable(),
  totalTokens: z.number().int().nonnegative().nullable(),
  reconciled: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type AdminTrackingUnreconciledUsage = z.infer<
  typeof adminTrackingUnreconciledUsageSchema
>;

export const adminTrackingUntrustedProjectionSchema = z.strictObject({
  assessmentId: uuidSchema,
  name: z.string().trim().min(1),
  untrustedReason: trackingUntrustedReasonSchema,
  detail: z.string().trim().min(1),
  detectedAt: z.iso.datetime(),
});
export type AdminTrackingUntrustedProjection = z.infer<
  typeof adminTrackingUntrustedProjectionSchema
>;

export const adminTrackingPlatformHealthSchema = z.strictObject({
  totalActiveAssessments: z.number().int().nonnegative(),
  totalFailedAssessments: z.number().int().nonnegative(),
  totalBlockedAssessments: z.number().int().nonnegative(),
  totalExecutionAnomalies: z.number().int().nonnegative(),
  totalUnreconciledUsageEvents: z.number().int().nonnegative(),
  totalUntrustedProjections: z.number().int().nonnegative(),
});
export type AdminTrackingPlatformHealth = z.infer<
  typeof adminTrackingPlatformHealthSchema
>;

export const adminTrackingOperationalSchema = z.strictObject({
  platformHealth: adminTrackingPlatformHealthSchema,
  impactedAssessments: z.array(adminTrackingImpactedAssessmentSchema),
  executionAnomalies: z.array(adminTrackingExecutionAnomalySchema),
  unreconciledUsage: z.array(adminTrackingUnreconciledUsageSchema),
  untrustedProjections: z.array(adminTrackingUntrustedProjectionSchema),
  correlationId: z.string().min(1),
  generatedAt: z.iso.datetime(),
});
export type AdminTrackingOperational = z.infer<
  typeof adminTrackingOperationalSchema
>;
