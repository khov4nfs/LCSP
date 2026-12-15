import { z } from "zod";
import { AGENT_EXECUTION_STATES } from "../assessment/agentic-runtime.ts";
import { RULE_CATALOG_GROUP_IDS } from "../assessment-domain/rule-groups.ts";
import {
  assessmentRuleAuthoringSchema,
  assessmentRuleCriterionSchema,
  assessmentRuleSchema,
  complianceRuleSetPacketSchema,
  legalContextRelationSchema,
  legalRequirementSchema,
} from "../compliance-rule-set/schemas.ts";
import { PREPARATION_SCOPE_STAGES } from "../compliance-rule-set/scope-review.ts";
import {
  LEGAL_REFERENCE_RESOLUTION_STATES,
  legalDocumentNodeSchema,
} from "../legal-source/document-graph.ts";

export const LEGAL_RULE_PREPARATION_STATES = {
  NOT_PREPARED: "NOT_PREPARED",
  PREPARED: "PREPARED",
  FAILED: "FAILED",
  RUNNING: "RUNNING",
  STALE: "STALE",
  INELIGIBLE: "INELIGIBLE",
} as const;
export const LEGAL_RULE_SELECTION_MODES = {
  EXPLICIT: "EXPLICIT",
  ALL_MATCHING: "ALL_MATCHING",
} as const;
export const LEGAL_RULE_CATALOG_ERRORS = {
  INVALID: "LEGAL_RULE_CATALOG_REQUEST_INVALID",
  NOT_FOUND: "LEGAL_RULE_CATALOG_NOT_FOUND",
  STALE: "LEGAL_RULE_CATALOG_REVISION_STALE",
  INELIGIBLE: "LEGAL_RULE_SOURCE_INELIGIBLE",
  EMPTY: "LEGAL_RULE_SELECTION_EMPTY",
  CONFLICT: "LEGAL_RULE_PREPARATION_CONFLICT",
  TOO_LARGE: "LEGAL_RULE_SELECTION_TOO_LARGE",
  SOURCE_CONTEXT_TOO_LARGE: "LEGAL_RULE_SOURCE_CONTEXT_TOO_LARGE",
  RESULT_INVALID: "LEGAL_RULE_RESULT_INVALID",
  SCOPE_REVIEW_REQUIRED: "LEGAL_RULE_SCOPE_REVIEW_REQUIRED",
  VERSION_EXISTS: "LEGAL_RULE_CATALOG_VERSION_EXISTS",
  REMOVAL_ACKNOWLEDGEMENT_REQUIRED:
    "LEGAL_RULE_REMOVAL_ACKNOWLEDGEMENT_REQUIRED",
  /** A catalog of a superseded or draft source cannot replace the ACTIVE Rule Set unless the Admin names the ACTIVE version they reviewed. */
  SOURCE_NOT_ACTIVE: "LEGAL_RULE_SOURCE_NOT_ACTIVE",
} as const;
// Why: Public validation diagnostics must not expose the nested authoring schema or item indexes.
// How: API responses use this bounded category set while keeping exact paths server-side.
// Invariant: These stable codes are safe to localize without reflecting submitted values.
export const LEGAL_RULE_VALIDATION_ISSUES = {
  OUTPUT_INVALID: "OUTPUT_INVALID",
  SOURCE_REFERENCE_INVALID: "SOURCE_REFERENCE_INVALID",
  REQUIREMENT_LINK_INVALID: "REQUIREMENT_LINK_INVALID",
  IDENTITY_INVALID: "IDENTITY_INVALID",
  APPLICABILITY_INVALID: "APPLICABILITY_INVALID",
} as const;
export const LEGAL_RULE_CATALOG_EVENTS = {
  SAVED: "event.legal-rule-catalog.saved.v1",
  SELECTED: "event.legal-rule-catalog.selected.v1",
  PREPARATION_REQUESTED: "event.legal-rule-catalog.preparation-requested.v1",
  RESULT_RECORDED: "event.legal-rule-catalog.result-recorded.v1",
  RESULT_IMPORTED: "event.legal-rule-catalog.result-imported.v1",
  // Import declarations are audit evidence, not server-approved scope decisions.
  IMPORT_EXCLUSIONS_RECORDED:
    "event.legal-rule-catalog.import-exclusions-recorded.v1",
  SCOPE_AUTHORIZATION_SUBMITTED:
    "event.legal-rule-catalog.scope-authorization-submitted.v1",
  SCOPE_AUTHORIZATION_APPROVED:
    "event.legal-rule-catalog.scope-authorization-approved.v1",
  SCOPE_AUTHORIZATION_REVOKED:
    "event.legal-rule-catalog.scope-authorization-revoked.v1",
  SCOPE_AUTHORIZATION_SELF_ATTESTED:
    "event.legal-rule-catalog.scope-authorization-self-attested.v1",
  DELETED: "event.legal-rule-catalog.deleted.v1",
} as const;
export const LEGAL_RULE_INELIGIBILITY_REASONS = {
  SOURCE_UNAVAILABLE: "SOURCE_UNAVAILABLE",
  INDEX_UNAVAILABLE: "INDEX_UNAVAILABLE",
  CITATION_INVALID: "CITATION_INVALID",
  CATALOG_EMPTY: "CATALOG_EMPTY",
} as const;
export const LEGAL_RULE_LIMITS = {
  catalogRules: 10000,
  pageSize: 50,
  preparedArtifacts: 256,
  // Why: Interactive import validates and locks each selected rule inside one transaction.
  // How: Cap one request below the general prepared-artifact ceiling to bound pool occupancy.
  // Invariant: Dry-run and write payloads share the same transport limit.
  importBatchItems: 100,
} as const;
export const LEGAL_RULE_SOURCE_PROVISION_LEVELS = {
  ARTICLE: "ARTICLE",
  CLAUSE: "CLAUSE",
  POINT: "POINT",
} as const;
export const LEGAL_RULE_SOURCE_PROVISION_LIMITATIONS = {
  CONTEXT_TOO_LARGE: "SOURCE_CONTEXT_TOO_LARGE",
  CONTEXT_UNRESOLVED: "SOURCE_CONTEXT_UNRESOLVED",
  EFFECT_NOT_EFFECTIVE: "EFFECT_NOT_EFFECTIVE",
  STRUCTURAL_ONLY: "STRUCTURAL_ONLY",
  UNCLASSIFIED: "UNCLASSIFIED",
} as const;
const id = z.string().uuid();
const text = z.string().trim().min(1).max(12000);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/u);
export const legalRuleCitationSchema = z.strictObject({
  documentId: z.string().trim().min(1).max(256),
  locator: z.string().trim().min(1).max(512),
});
export const legalRuleWriteSchema = z.strictObject({
  legalRuleId: z.string().trim().min(1).max(128),
  title: text.max(512),
  description: text,
  citationLocatorRefs: z.array(legalRuleCitationSchema).min(1).max(64),
  expectedRevision: z.number().int().positive(),
});
export type LegalRuleWrite = z.infer<typeof legalRuleWriteSchema>;
export const legalRuleSourceProvisionQuerySchema = z.strictObject({
  sourceVersionId: id,
  documentId: z.string().trim().min(1).max(256),
  // Why: Re-opening the picker to add more rules must not offer rules the catalog already holds.
  // How: When a catalog is named, leaves already saved in it are removed from the projection.
  // Invariant: Omitting it keeps the full, unfiltered projection.
  catalogId: id.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(LEGAL_RULE_LIMITS.pageSize)
    .default(LEGAL_RULE_LIMITS.pageSize),
});
export type LegalRuleSourceProvisionQuery = z.infer<
  typeof legalRuleSourceProvisionQuerySchema
>;
export const legalRuleSourceProvisionImportSchema = z.strictObject({
  documentId: z.string().trim().min(1).max(256),
  locator: z.string().trim().min(1).max(512),
  expectedRevision: z.number().int().positive(),
});
export type LegalRuleSourceProvisionImport = z.infer<
  typeof legalRuleSourceProvisionImportSchema
>;
// Why: "Select the whole open document" needs every eligible leaf identity, not just one 50-item page.
// How: The identity query returns only the stable leaf keys, never descriptions or reference previews.
// Invariant: Identities come from the same server projection as importable provisions.
export const legalRuleSourceProvisionIdentityQuerySchema = z.strictObject({
  sourceVersionId: id,
  documentId: z.string().trim().min(1).max(256),
  // Leaves already saved in this catalog are excluded, matching the paged picker.
  catalogId: id.optional(),
});
export type LegalRuleSourceProvisionIdentityQuery = z.infer<
  typeof legalRuleSourceProvisionIdentityQuerySchema
>;
export const legalRuleSourceProvisionIdentitySchema = z.strictObject({
  legalRuleId: z.string().trim().min(1).max(128),
  locator: z.string().trim().min(1).max(512),
});
export const legalRuleSourceProvisionIdentityListSchema = z.strictObject({
  sourceVersionId: id,
  documentId: z.string().trim().min(1).max(256),
  total: z.number().int().min(0),
  // Leaves hidden because the catalog already holds them.
  alreadyInCatalogCount: z.number().int().min(0).optional(),
  items: z.array(legalRuleSourceProvisionIdentitySchema),
});
export type LegalRuleSourceProvisionIdentityList = z.infer<
  typeof legalRuleSourceProvisionIdentityListSchema
>;
// Why: One request per selected leaf recomputed the whole document and took a catalog lock each time.
// How: A batch names many leaves of one catalog and is written in a single revision-checked transaction.
// Invariant: Clients still send identities only; the server recomposes text, citations and rule ids.
export const legalRuleSourceProvisionBatchImportSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        documentId: z.string().trim().min(1).max(256),
        locator: z.string().trim().min(1).max(512),
      }),
    )
    .min(1)
    .max(LEGAL_RULE_LIMITS.importBatchItems),
  expectedRevision: z.number().int().positive(),
});
export type LegalRuleSourceProvisionBatchImport = z.infer<
  typeof legalRuleSourceProvisionBatchImportSchema
>;
export const legalRuleSourceProvisionBatchImportResultSchema = z.strictObject({
  importedCount: z.number().int().min(1),
  catalogRevision: z.number().int().positive(),
});
// Bound preview payloads separately from exact source citations and rule descriptions.
export const LEGAL_RULE_REFERENCE_PREVIEW_LIMITS = {
  references: 8,
  excerptCharacters: 1200,
} as const;
export const legalRuleSourceReferenceContextSchema = z.strictObject({
  referenceId: fingerprint,
  text: z.string().min(1),
  resolutionState: z.enum(LEGAL_REFERENCE_RESOLUTION_STATES),
  // Explicit instrument name & number (e.g. "Luật Trí tuệ nhân tạo số 134/2025/QH15") when target is missing from this version.
  requiredInstrument: z.string().min(1).optional(),
  target: z
    .strictObject({
      documentId: z.string().min(1),
      documentTitle: z.string(),
      locator: z.string().min(1),
      excerpt: z
        .string()
        .max(LEGAL_RULE_REFERENCE_PREVIEW_LIMITS.excerptCharacters),
      truncated: z.boolean(),
    })
    .nullable(),
});
export type LegalRuleSourceReferenceContext = z.infer<
  typeof legalRuleSourceReferenceContextSchema
>;
export const legalRuleSourceProvisionSchema = z.strictObject({
  sourceVersionId: id,
  documentId: z.string().trim().min(1).max(256),
  documentTitle: z.string().trim().min(1).max(512),
  locator: z.string().trim().min(1).max(512),
  legalRuleId: z.string().trim().min(1).max(128),
  title: text.max(512),
  description: text,
  citationLocatorRefs: z.array(legalRuleCitationSchema).min(1).max(64),
  level: z.enum(LEGAL_RULE_SOURCE_PROVISION_LEVELS),
  // Older responses and fixtures can omit this display-only evidence.
  referenceContext: z
    .array(legalRuleSourceReferenceContextSchema)
    .max(LEGAL_RULE_REFERENCE_PREVIEW_LIMITS.references)
    .optional(),
});
export const legalRuleSourceProvisionLimitationSchema = z.strictObject({
  locator: z.string().trim().min(1).max(512),
  reason: z.enum(LEGAL_RULE_SOURCE_PROVISION_LIMITATIONS),
});
export type LegalRuleSourceProvisionLimitation = z.infer<
  typeof legalRuleSourceProvisionLimitationSchema
>;
export const legalRuleSourceProvisionPageSchema = z.strictObject({
  sourceVersionId: id,
  documentId: z.string().trim().min(1).max(256),
  // Total counts only leaves still offered; hidden ones are reported separately.
  total: z.number().int().min(0),
  // Older responses and fixtures can omit this display-only count.
  alreadyInCatalogCount: z.number().int().min(0).optional(),
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  items: z.array(legalRuleSourceProvisionSchema),
  limitations: z.array(legalRuleSourceProvisionLimitationSchema),
});
export type LegalRuleSourceProvisionPage = z.infer<
  typeof legalRuleSourceProvisionPageSchema
>;
export type LegalRuleSourceProvision = z.infer<
  typeof legalRuleSourceProvisionSchema
>;
export const legalRuleCatalogWriteSchema = z.strictObject({
  version: z.string().trim().min(1).max(128),
  legalSourceVersionId: id,
});
export const legalRuleFilterSchema = z.strictObject({
  search: z.string().trim().max(128).default(""),
  // List reads and selection snapshots use the same exact citation document identity.
  documentId: legalRuleCitationSchema.shape.documentId.optional(),
  state: z.enum(LEGAL_RULE_PREPARATION_STATES).optional(),
  withAssessmentRules: z
    .preprocess(
      (value) => (value === "true" ? true : value === "false" ? false : value),
      z.boolean(),
    )
    .optional(),
});
export const legalRuleListSchema = legalRuleFilterSchema.extend({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type LegalRuleFilter = z.infer<typeof legalRuleFilterSchema>;
export type LegalRuleList = z.infer<typeof legalRuleListSchema>;
export const legalRuleSelectionSchema = z.strictObject({
  catalogVersionId: id,
  expectedRevision: z.number().int().positive(),
  mode: z.enum(LEGAL_RULE_SELECTION_MODES),
  filters: legalRuleFilterSchema,
  ruleIds: z.array(id).max(LEGAL_RULE_LIMITS.catalogRules).default([]),
});
export type LegalRuleSelection = z.infer<typeof legalRuleSelectionSchema>;
export const legalRuleBulkSchema = z.strictObject({
  selectionId: id,
  idempotencyKey: id,
});
export const legalRuleRetrySchema = legalRuleBulkSchema.pick({
  idempotencyKey: true,
});
export const legalRuleRegenerateSchema = z.strictObject({
  idempotencyKey: id,
  expectedResultId: id,
  useLatestInputs: z.boolean().default(false),
});
// Unlike the catalog preview, preparation receives every resolved target node in full.
export const preparationReferenceContextSchema = z.strictObject({
  materializationId: fingerprint,
  references: z.array(
    z.strictObject({
      referenceId: fingerprint,
      fromNodeId: fingerprint,
      text: z.string().min(1),
      resolutionState: z.enum(LEGAL_REFERENCE_RESOLUTION_STATES),
      target: z
        .strictObject({
          documentId: z.string().min(1),
          documentTitle: z.string(),
          locator: z.string().min(1),
          nodes: z
            .array(
              legalDocumentNodeSchema.pick({
                nodeId: true,
                structuralPath: true,
                nodeType: true,
                content: true,
                legalEffectStatus: true,
                pageStart: true,
                pageEnd: true,
              }),
            )
            .min(1),
        })
        .nullable(),
    }),
  ),
});

export const preparationRuleInputSchema = z.strictObject({
  ruleId: id,
  legalRuleId: z.string(),
  title: text.max(512),
  description: text,
  catalogVersionId: id,
  catalogVersion: z.string(),
  catalogRevision: z.number().int().positive(),
  legalSourceVersionId: id,
  sourceVersion: z.string(),
  indexId: id,
  indexContentHash: z.string(),
  referenceContext: preparationReferenceContextSchema.optional(),
  citations: z
    .array(
      z.strictObject({
        chunkId: z.string(),
        documentId: z.string(),
        locator: z.string(),
        contentSha256: z.string(),
        content: z.string().min(1).max(2000000),
        // Preserve every stored hierarchy field, including future finer levels.
        // Metadata describes context; only exact pinned source content authorizes duties.
        hierarchy: z.json().optional(),
      }),
    )
    .min(1)
    .max(64),
});
export type PreparationRuleInput = z.infer<typeof preparationRuleInputSchema>;

export const SEMANTIC_VALIDATION_STATUSES = {
  passed: "PASSED",
  failed: "FAILED",
} as const;
export type SemanticValidationStatus =
  (typeof SEMANTIC_VALIDATION_STATUSES)[keyof typeof SEMANTIC_VALIDATION_STATUSES];

export const SEMANTIC_VALIDATION_VERDICTS = {
  grounded: "GROUNDED",
  ungrounded: "UNGROUNDED",
  contradictory: "CONTRADICTORY",
  uncertain: "UNCERTAIN",
} as const;
export type SemanticValidationVerdict =
  (typeof SEMANTIC_VALIDATION_VERDICTS)[keyof typeof SEMANTIC_VALIDATION_VERDICTS];

export const semanticValidationCheckSchema = z.strictObject({
  assessmentRuleId: z.string().min(1).max(256),
  legalRequirementId: z.string().min(1).max(256),
  verdict: z.enum([
    SEMANTIC_VALIDATION_VERDICTS.grounded,
    SEMANTIC_VALIDATION_VERDICTS.ungrounded,
    SEMANTIC_VALIDATION_VERDICTS.contradictory,
    SEMANTIC_VALIDATION_VERDICTS.uncertain,
  ]),
  rationale: text.min(1).max(4000),
  sourceRefs: legalRequirementSchema.shape.sourceRefs.unwrap().min(1).max(64),
});

export const semanticValidationSchema = z.strictObject({
  status: z.enum([
    SEMANTIC_VALIDATION_STATUSES.passed,
    SEMANTIC_VALIDATION_STATUSES.failed,
  ]),
  verifier: z.literal("DEEP_AGENT_SEMANTIC_VALIDATOR"),
  checks: z.array(semanticValidationCheckSchema).min(1).max(256),
});

/**
 * Business purpose: Apply the existing downstream authoring contract to one selected LegalRule result.
 * Business rules:
 * - Derived assessment prose comes from canonical parent bindings; coverage and context retain existing validation.
 * Execution flow:
 * 1. Parse the downstream packet with its shared contract.
 * 2. Forward validation issues or return the normalized packet with the analysis and optional semanticValidation.
 * Failure cases:
 * - Invalid coverage or malformed downstream artifacts become schema issues rather than fabricated output.
 * Side effects:
 * - Pure normalization; no source, catalog or assessment state is changed.
 */
function normalizeSelectedRuleOutput(
  payload: {
    analysis: string;
    legalRequirements: unknown[];
    assessmentRules: unknown[];
    contextRelations: unknown[];
    semanticValidation?: z.infer<typeof semanticValidationSchema>;
  },
  ctx: z.RefinementCtx,
) {
  const { analysis, semanticValidation, ...packet } = payload;
  const parsed = complianceRuleSetPacketSchema.safeParse(packet);
  if (!parsed.success) {
    for (const issue of parsed.error.issues)
      ctx.addIssue({
        code: "custom",
        path: issue.path,
        message: issue.message,
      });
    return z.NEVER;
  }
  return {
    analysis,
    ...(semanticValidation ? { semanticValidation } : {}),
    ...parsed.data,
  };
}
export const preparationRuleOutputSchema = z
  .strictObject({
    analysis: text.max(100000),
    legalRequirements: z
      .array(legalRequirementSchema)
      .max(LEGAL_RULE_LIMITS.preparedArtifacts),
    assessmentRules: z
      .array(assessmentRuleAuthoringSchema)
      .max(LEGAL_RULE_LIMITS.preparedArtifacts),
    contextRelations: z
      .array(legalContextRelationSchema)
      .max(LEGAL_RULE_LIMITS.preparedArtifacts)
      .default([]),
    semanticValidation: semanticValidationSchema.optional(),
  })
  .transform(normalizeSelectedRuleOutput);
export type PreparationRuleOutput = z.infer<typeof preparationRuleOutputSchema>;
// Source-level semantic authority is separate from a selected-run result or a client
// scope flag. Existing import/worker output schemas remain unchanged. An independent
// reviewer can approve an exact normative candidate once; subsequent identical
// imports/regenerations can consume that authority without a model invocation.
const scopeHash = z.string().regex(/^[a-f0-9]{64}$/);
export const selectedScopeDecisionSchema = z.strictObject({
  legalRequirementId: z.string().min(1).max(128),
  stage: z.enum(PREPARATION_SCOPE_STAGES),
  rationale: z.string().trim().min(8).max(8000),
  technicalDeliverable: z.string().trim().min(1).max(8000).nullable(),
  // Offsets are UTF-16 code units, like other pinned legal source spans.
  sourceSupport: z
    .array(
      z.strictObject({
        chunkId: z.string().min(1),
        startOffset: z.number().int().nonnegative(),
        endOffset: z.number().int().positive(),
        contentSha256: scopeHash,
      }),
    )
    .min(1)
    .max(256),
});
export const selectedScopeAuthorizationSubmitSchema = z.strictObject({
  ruleId: id,
  expectedCatalogRevision: z.number().int().positive(),
  expectedReviewRevision: z.number().int().nonnegative(),
  output: preparationRuleOutputSchema,
  decisions: z
    .array(selectedScopeDecisionSchema)
    .min(1)
    .max(LEGAL_RULE_LIMITS.preparedArtifacts),
});
export const selectedScopeAuthorizationApproveSchema = z.strictObject({
  ruleId: id,
  expectedCatalogRevision: z.number().int().positive(),
  scopeKey: scopeHash,
  expectedReviewRevision: z.number().int().positive(),
  decisionDigest: scopeHash,
  confirmsLegalReview: z.literal(true),
});
export const selectedScopeAuthorizationRevokeSchema = z.strictObject({
  expectedCatalogRevision: z.number().int().positive(),
  scopeKey: scopeHash,
  expectedReviewRevision: z.number().int().positive(),
  reason: text.max(2000),
  confirmsRevocation: z.literal(true),
});
export const SELECTED_SCOPE_AUTHORIZATION_STATES = {
  DRAFT: "DRAFT",
  APPROVED: "APPROVED",
  REJECTED: "REJECTED",
} as const;
export const selectedScopeAuthorizationSummarySchema = z.object({
  scopeKey: scopeHash,
  decisionDigest: scopeHash,
  revision: z.number().int().positive(),
  state: z.enum(SELECTED_SCOPE_AUTHORIZATION_STATES),
});
export const selectedScopeAuthorizationListSchema = z.object({
  authorizations: z.array(selectedScopeAuthorizationSummarySchema),
});
export const selectedScopeAuthorizationDetailSchema = z.object({
  scopeKey: scopeHash,
  ruleId: id,
  state: z.enum(SELECTED_SCOPE_AUTHORIZATION_STATES),
  revision: z.number().int().positive(),
  catalogRevision: z.number().int().positive(),
  decisionDigest: scopeHash,
  submittedBy: z.string().min(1),
  approvedBy: z.string().nullable(),
  approvedAt: z.coerce.date().nullable(),
  legalSourceVersionId: id,
  output: preparationRuleOutputSchema,
  decisions: z.array(selectedScopeDecisionSchema),
  citations: z.array(
    z.object({
      chunkId: z.string().min(1),
      documentId: z.string().min(1),
      locator: z.string().min(1),
      contentSha256: z.string().min(1),
      content: z.string(),
    }),
  ),
});
export type SelectedScopeDecision = z.infer<typeof selectedScopeDecisionSchema>;
export type SelectedScopeAuthorizationSubmit = z.infer<
  typeof selectedScopeAuthorizationSubmitSchema
>;
export type SelectedScopeAuthorizationApprove = z.infer<
  typeof selectedScopeAuthorizationApproveSchema
>;
export type SelectedScopeAuthorizationRevoke = z.infer<
  typeof selectedScopeAuthorizationRevokeSchema
>;

/** Version of the externally authored Assessment Rule Import document. */
export const ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION = 1 as const;
/** Why a reviewed Legal Rule (or part of one) was deliberately not imported. */
export const ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS = {
  CONTEXT_ONLY: "CONTEXT_ONLY",
  OUT_OF_SCOPE: "OUT_OF_SCOPE",
  NON_ASSESSABLE: "NON_ASSESSABLE",
  NEEDS_REVIEW: "NEEDS_REVIEW",
} as const;
/** Fixed analysis text stored when an import item supplies none. */
export const ASSESSMENT_RULE_IMPORT_DEFAULT_ANALYSIS =
  "Imported via Assessment Rule Import v1.";
const importId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u);
// The import omits server-derived prose (legalIntent, applicabilityGuidance, criteria[].statement,
// unresolvedConditions, contextRelationIds) so a stray value is rejected instead of silently trusted.
const assessmentRuleImportRuleSchema = assessmentRuleAuthoringSchema
  .omit({
    legalIntent: true,
    applicabilityGuidance: true,
    unresolvedConditions: true,
    contextRelationIds: true,
    semanticAuthority: true,
    criteria: true,
  })
  .extend({
    mainGroup: z.enum(RULE_CATALOG_GROUP_IDS),
    criteria: z
      .array(
        assessmentRuleCriterionSchema.omit({ statement: true }).extend({
          legalRequirementIds: z.array(importId).min(1).max(64),
        }),
      )
      .min(1)
      .max(64),
  })
  // Agent-oriented investigation hints are optional in v1; the importer stores them empty.
  .partial({
    investigationGoals: true,
    startingNodeTypes: true,
    targetNodeTypes: true,
    edgeStrategies: true,
    graphQueries: true,
    keywords: true,
    commonApis: true,
    commonLibraries: true,
    patterns: true,
    supportingEvidence: true,
    negativeEvidence: true,
  });
export type AssessmentRuleImportRule = z.infer<
  typeof assessmentRuleImportRuleSchema
>;
// Why: A catalog row id changes whenever a Legal Rule is added again, which made authored files fragile.
// How: A document may name a rule by its catalog row id or by its stable source-derived legalRuleId.
// Invariant: Exactly one reference is given, and the server resolves it inside the target catalog only.
// Why: A legalRuleId is derived from one Legal Source Version, so a document authored for one catalog cannot name the rules of another.
// How: An entry may also carry the citations it was authored against; the server then finds the same provision in the target catalog by locator and normalized legal text.
// Invariant: Only text that is identical after whitespace and Unicode normalization is re-bound; changed text is reported, never imported.
const importSourceCitationSchema = z.strictObject({
  documentId: z.string().trim().min(1).max(256),
  locator: z.string().trim().min(1).max(512),
  normalizedContentSha256: z.string().regex(/^[0-9a-f]{64}$/u),
});
export type AssessmentRuleImportSourceCitation = z.infer<
  typeof importSourceCitationSchema
>;
const importSourceSchema = z.strictObject({
  // The provision the rule stands for (for example art-7::cl-5); it separates rules that cite the same text.
  provisionLocator: z.string().trim().min(1).max(512).optional(),
  citations: z.array(importSourceCitationSchema).min(1).max(64),
});
export type AssessmentRuleImportSource = z.infer<typeof importSourceSchema>;
const importRuleReference = {
  ruleId: id.optional(),
  legalRuleId: z.string().trim().min(1).max(128).optional(),
  source: importSourceSchema.optional(),
};
/** Why a portable import entry could not be matched to a rule of the target catalog. */
export const ASSESSMENT_RULE_IMPORT_UNMATCHED_REASONS = {
  NOT_IN_CATALOG: "NOT_IN_CATALOG",
  SOURCE_TEXT_CHANGED: "SOURCE_TEXT_CHANGED",
  AMBIGUOUS: "AMBIGUOUS",
} as const;
export type AssessmentRuleImportUnmatchedReason =
  (typeof ASSESSMENT_RULE_IMPORT_UNMATCHED_REASONS)[keyof typeof ASSESSMENT_RULE_IMPORT_UNMATCHED_REASONS];
/**
 * Business purpose: Make every import entry name its rule unambiguously.
 * Business rules:
 * - An entry names its rule by either the catalog row id or the legalRuleId, never both and never neither.
 * Execution flow:
 * 1. Compare which of the two references is present.
 * Failure cases:
 * - Both or neither present fails the contract and the document is rejected before any work.
 * Side effects:
 * - Pure check; nothing is persisted.
 */
const hasExactlyOneRuleReference = (item: {
  ruleId?: string | undefined;
  legalRuleId?: string | undefined;
}) => (item.ruleId === undefined) !== (item.legalRuleId === undefined);
const exactlyOneRuleReference = {
  message: "name each rule by exactly one of ruleId or legalRuleId",
  path: ["ruleId"],
};
export const assessmentRuleImportItemSchema = z
  .strictObject({
    ...importRuleReference,
    analysis: text.max(100000).optional(),
    legalRequirements: z
      .array(legalRequirementSchema)
      .min(1)
      .max(LEGAL_RULE_LIMITS.preparedArtifacts),
    contextRelations: z
      .array(legalContextRelationSchema)
      .max(LEGAL_RULE_LIMITS.preparedArtifacts)
      .default([]),
    assessmentRules: z
      .array(assessmentRuleImportRuleSchema)
      .min(1)
      .max(LEGAL_RULE_LIMITS.preparedArtifacts),
  })
  .refine(hasExactlyOneRuleReference, exactlyOneRuleReference);
export type AssessmentRuleImportItem = z.infer<
  typeof assessmentRuleImportItemSchema
>;
export const assessmentRuleImportExcludedItemSchema = z
  .strictObject({
    ...importRuleReference,
    reasonCode: z.enum(ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS),
    reason: text,
  })
  .refine(hasExactlyOneRuleReference, exactlyOneRuleReference);
export const assessmentRuleImportRequestSchema = z
  .strictObject({
    schemaVersion: z.literal(ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION),
    // Why: These pins only guarded against importing into a catalog that changed after export.
    // How: Each is optional; when supplied it must still match, otherwise the target catalog from the URL is used.
    // Invariant: A supplied identity is never ignored, so a foreign or stale document is still rejected.
    catalogVersionId: id.optional(),
    expectedCatalogRevision: z.number().int().positive().optional(),
    legalSourceVersionId: id.optional(),
    // When true the document is fully validated and previewed but nothing is written.
    dryRun: z.boolean().default(false),
    // Optional server-signed check receipt issued by a prior dry-run validation so confirmed import
    // does not repeat identical static/portable rule validation when live catalog state is unchanged.
    checkToken: z.string().min(1).max(4096).optional(),
    // Why: Model-free imports normally need a second reviewer's approval for each rule.
    // How: An Admin may explicitly confirm the document personally; the API records SELF_ATTESTED approvals and audits the reason.
    // Invariant: Absent means the independent-review requirement applies unchanged.
    selfAttestation: z
      .strictObject({
        confirmsSelfAttestation: z.literal(true),
        reason: text.max(2000),
      })
      .optional(),
    items: z
      .array(assessmentRuleImportItemSchema)
      .max(LEGAL_RULE_LIMITS.importBatchItems),
    excludedItems: z
      .array(assessmentRuleImportExcludedItemSchema)
      .max(LEGAL_RULE_LIMITS.catalogRules)
      .default([]),
  })
  .refine(
    (request) =>
      new Set(request.items.map((item) => item.ruleId ?? item.legalRuleId))
        .size === request.items.length,
    { message: "each rule may appear once in items", path: ["items"] },
  );
export type AssessmentRuleImportRequest = z.infer<
  typeof assessmentRuleImportRequestSchema
>;
export const assessmentRuleImportResultSchema = z.strictObject({
  catalogVersionId: id,
  catalogRevision: z.number().int().positive(),
  legalSourceVersionId: id,
  dryRun: z.boolean(),
  // Returned on dry-run checks so the subsequent confirmed import can reuse the verified server check.
  checkToken: z.string().min(1).max(4096).optional(),
  imported: z.array(
    z.strictObject({
      ruleId: id,
      // Display metadata from the resolved, server-pinned Legal Rule.
      title: z.string().min(1).optional(),
      // Null in a dry run, where no result is recorded; `revision` is then the revision an import would record.
      resultId: id.nullable(),
      revision: z.number().int().positive(),
      assessmentRuleCount: z.number().int().min(0),
      // True when an identical prepared result already existed and nothing was written.
      replayed: z.boolean(),
      // Hydrated statutory provision text and assessment rule summaries for dry-run inspection.
      sourceContent: z.string().min(1).optional(),
      sourceHierarchy: z
        .strictObject({
          article: z.string().min(1).optional(),
          clause: z.string().min(1).optional(),
          point: z.string().min(1).optional(),
        })
        .optional(),
      assessmentRules: z
        .array(
          z.strictObject({
            assessmentRuleId: z.string().trim().min(1),
            concept: z.string().trim().min(1),
            mainGroup: z.string().trim().min(1).optional(),
            qualifiers: z.array(z.string()).default([]),
            investigationGoals: z.array(z.string()).default([]),
          }),
        )
        .optional(),
    }),
  ),
  excludedItems: z.array(assessmentRuleImportExcludedItemSchema),
  // Portable entries whose provision was not found with identical text in this catalog; they were skipped, not imported.
  unmatched: z
    .array(
      z.strictObject({
        legalRuleId: z.string().trim().min(1).max(128),
        excluded: z.boolean(),
        reason: z.enum(ASSESSMENT_RULE_IMPORT_UNMATCHED_REASONS),
      }),
    )
    .default([]),
});
export type AssessmentRuleImportResult = z.infer<
  typeof assessmentRuleImportResultSchema
>;
export const preparationInstructionReceiptSchema = z.strictObject({
  revision: z.string().trim().min(1).max(256),
  content: z.string().min(1).max(200000),
  // Deprecated receipt fields remain optional to read historical result records.
  fingerprint: fingerprint.optional(),
  bundleFingerprint: fingerprint.optional(),
});
export const preparationRuleCompleteSchema = z.strictObject({
  preparationRunId: id,
  executionState: z
    .enum(AGENT_EXECUTION_STATES)
    .extract([
      AGENT_EXECUTION_STATES.SUCCEEDED,
      AGENT_EXECUTION_STATES.FAILED,
      AGENT_EXECUTION_STATES.INTERRUPTED,
      AGENT_EXECUTION_STATES.CANCELLED,
    ]),
  output: preparationRuleOutputSchema.nullable(),
  failureCode: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{0,127}$/u)
    .nullable(),
});
export type PreparationRuleComplete = z.infer<
  typeof preparationRuleCompleteSchema
>;
// Dry-run request: the worker asks the API to apply the settlement validation before it accepts a result.
export const preparationRuleValidateSchema = preparationRuleCompleteSchema
  .pick({ preparationRunId: true })
  .extend({ output: preparationRuleOutputSchema });
export type PreparationRuleValidate = z.infer<
  typeof preparationRuleValidateSchema
>;
export const preparationRuleClaimSchema = z.strictObject({
  preparationRunId: id,
});
export const preparationRuleClaimedSchema = z.strictObject({
  preparationRunId: id,
  resultId: id,
  revision: z.number().int().positive(),
  input: preparationRuleInputSchema,
  inputFingerprint: fingerprint,
});
export const preparationRuleRefusedSchema = z.strictObject({
  preparationRunId: id,
  resultId: id,
  refused: z.literal(true),
  failureCode: z.literal(LEGAL_RULE_CATALOG_ERRORS.INELIGIBLE),
});
export const preparationRuleClaimResponseSchema = z.union([
  preparationRuleClaimedSchema,
  preparationRuleRefusedSchema,
]);
export const preparationRuleInstructionsSchema = z.strictObject({
  preparationRunId: id,
  receipt: preparationInstructionReceiptSchema,
});

export const legalRuleCatalogSchema = z.object({
  id,
  version: z.string(),
  revision: z.number().int(),
  legalSourceVersionId: id,
});
export const legalRuleCatalogListSchema = z.array(legalRuleCatalogSchema);
export const legalRuleCatalogDeleteResponseSchema = z.strictObject({
  id,
  deleted: z.literal(true),
});
export type LegalRuleCatalogDeleteResponse = z.infer<
  typeof legalRuleCatalogDeleteResponseSchema
>;
export const legalRuleListItemSchema = z.object({
  id,
  legalRuleId: z.string(),
  title: z.string(),
  description: z.string(),
  citationLocatorRefs: z.array(legalRuleCitationSchema),
  state: z.enum(LEGAL_RULE_PREPARATION_STATES),
  ineligibleReason: z.enum(LEGAL_RULE_INELIGIBILITY_REASONS).nullable(),
  lastResultId: id.nullable(),
  lastRunId: id.nullable(),
  lastResultRevision: z.number().int().positive().nullable(),
  lastOutcome: z.enum(AGENT_EXECUTION_STATES).nullable(),
  assessmentRuleCount: z.number().int().nonnegative(),
  // Optional resolved cross-reference previews (e.g., "khoản 1 Điều này") for rule selection UI.
  referenceContext: z.array(legalRuleSourceReferenceContextSchema).optional(),
});
export type LegalRuleListItem = z.infer<typeof legalRuleListItemSchema>;
export const legalRuleSavedSchema = z.object({
  rule: z.object({ id }),
  catalogRevision: z.number().int(),
});
export const legalRulePageSchema = z.object({
  catalogVersionId: id,
  catalogVersion: z.string(),
  catalogRevision: z.number().int(),
  legalSourceVersionId: id,
  total: z.number().int(),
  eligibleTotal: z.number().int(),
  page: z.number().int(),
  limit: z.number().int(),
  items: z.array(legalRuleListItemSchema),
});
export const legalRuleSelectionResultSchema = z.object({
  selectionId: id,
  selectedCount: z.number().int().positive(),
  ruleIds: z.array(id),
  catalogRevision: z.number().int(),
  scope: legalRuleSelectionSchema,
  fingerprint,
});
export const legalRuleActivationRequestSchema = z
  .strictObject({
    expectedRevision: z.number().int().positive(),
    idempotencyKey: id,
    results: z
      .array(
        z.strictObject({
          ruleId: id,
          resultId: id,
          revision: z.number().int().positive(),
        }),
      )
      .min(1)
      .max(LEGAL_RULE_LIMITS.catalogRules),
    acknowledgeRemovals: z.boolean().optional(),
    expectedActiveRuleSetVersionId: z.uuid().optional(),
  })
  .superRefine((request, context) => {
    if (
      request.acknowledgeRemovals === true &&
      request.expectedActiveRuleSetVersionId === undefined
    )
      context.addIssue({
        code: "custom",
        path: ["expectedActiveRuleSetVersionId"],
        message:
          "An acknowledgement must name the ACTIVE Rule Set version it reviewed",
      });
    const ruleIds = new Set(request.results.map((item) => item.ruleId));
    const resultIds = new Set(request.results.map((item) => item.resultId));
    if (
      ruleIds.size !== request.results.length ||
      resultIds.size !== request.results.length
    )
      context.addIssue({
        code: "custom",
        path: ["results"],
        message: "Selected result identities must be unique",
      });
  });
export type LegalRuleActivationRequest = z.infer<
  typeof legalRuleActivationRequestSchema
>;
export const legalRuleActivationResultSchema = z.strictObject({
  activationRecordId: id,
  ruleSetVersionId: id,
  version: z.string().min(1),
  assessmentRuleCount: z.number().int().positive(),
  selectedResultCount: z.number().int().positive(),
  previousActiveRuleSetVersionId: id.nullable(),
  replayed: z.boolean(),
});
export type LegalRuleActivationResult = z.infer<
  typeof legalRuleActivationResultSchema
>;
const preparationRuleBatchItemSchema = z.object({
  ruleId: id,
  resultId: id,
  skipped: z.boolean(),
  legalRuleId: z.string(),
  title: z.string(),
  revision: z.number().int(),
  preparationRunId: id,
  executionState: z.enum(AGENT_EXECUTION_STATES),
  failureCode: z.string().nullable(),
  output: preparationRuleOutputSchema.nullable(),
});
export const preparationRuleBatchSchema = z.object({
  id,
  selectionId: id,
  requestedBy: z.string(),
  createdAt: z.string(),
  scope: legalRuleSelectionSchema,
  selected: z.number().int(),
  prepared: z.number().int(),
  failed: z.number().int(),
  skipped: z.number().int(),
  complete: z.boolean(),
  items: z.array(preparationRuleBatchItemSchema),
  ruleSet: z.object({
    legalRequirements: z.array(legalRequirementSchema),
    assessmentRules: z.array(assessmentRuleSchema),
    contextRelations: z.array(legalContextRelationSchema).default([]),
  }),
});
export type PreparationRuleBatch = z.infer<typeof preparationRuleBatchSchema>;
export const preparationRuleHistoryQuerySchema = z.strictObject({
  beforeRevision: z.coerce.number().int().positive().optional(),
});
export const preparationRuleHistorySchema = z.object({
  nextBeforeRevision: z.number().int().positive().nullable().default(null),
  ruleId: id,
  currentResultId: id.nullable(),
  latestResultId: id.nullable(),
  results: z.array(
    z.object({
      id,
      revision: z.number().int(),
      batchId: id,
      preparationRunId: id,
      executionState: z.enum(AGENT_EXECUTION_STATES),
      requestedBy: z.string(),
      createdAt: z.string(),
      startedAt: z.string().nullable(),
      completedAt: z.string().nullable(),
      inputFingerprint: fingerprint,
      input: preparationRuleInputSchema,
      instructionReceipt: preparationInstructionReceiptSchema.nullable(),
      output: preparationRuleOutputSchema.nullable(),
      failureCode: z.string().nullable(),
    }),
  ),
});
export type PreparationRuleHistory = z.infer<
  typeof preparationRuleHistorySchema
>;

// Full legal source & catalog structure exported to support external rule preparation and JSON import with exact locators.
export const legalRuleCatalogExportStructureSchema = z.strictObject({
  schemaVersion: z.literal(ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION),
  exportedAt: z.string(),
  catalogVersionId: id,
  catalogVersion: z.string(),
  expectedCatalogRevision: z.number().int().positive(),
  legalSourceVersionId: id,
  allowedMainGroups: z.array(z.enum(RULE_CATALOG_GROUP_IDS)),
  documents: z.array(
    z.strictObject({
      id: z.string(),
      documentId: z.string(),
      title: z.string(),
      corpusRole: z.string(),
      sourceEffectStatus: z.string(),
      effectiveDate: z.string().nullable(),
      chunks: z.array(
        z.strictObject({
          locator: z.string(),
          contentSha256: z.string(),
          hierarchy: z.record(z.string(), z.unknown()),
          content: z.string(),
          pageStart: z.number().int().nullable(),
          pageEnd: z.number().int().nullable(),
        }),
      ),
    }),
  ),
  catalogRules: z.array(
    z.strictObject({
      ruleId: z.string(),
      legalRuleId: z.string(),
      title: z.string(),
      description: z.string(),
      citationLocatorRefs: z.array(legalRuleCitationSchema),
    }),
  ),
  importTemplate: z.strictObject({
    schemaVersion: z.literal(ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION),
    catalogVersionId: id,
    expectedCatalogRevision: z.number().int().positive(),
    legalSourceVersionId: id,
    dryRun: z.boolean(),
    items: z.array(
      z.strictObject({
        ruleId: z.string(),
        legalRuleId: z.string(),
        title: z.string(),
        description: z.string(),
        sourceRefs: z.array(
          z.strictObject({
            documentId: z.string(),
            locator: z.string(),
            contentSha256: z.string(),
          }),
        ),
        legalRequirements: z.array(z.unknown()),
        contextRelations: z.array(z.unknown()),
        assessmentRules: z.array(z.unknown()),
      }),
    ),
    excludedItems: z.array(z.unknown()),
  }),
});
export type LegalRuleCatalogExportStructure = z.infer<
  typeof legalRuleCatalogExportStructureSchema
>;

export * from "./activation-guard.ts";
export * from "./carry-forward.ts";
