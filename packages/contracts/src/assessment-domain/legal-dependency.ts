import { z } from "zod";
import {
  LEGAL_EFFECTIVE_PROVISION_ISSUES,
  LEGAL_SOURCE_CHUNK_STATUSES,
} from "../legal-source/index.ts";

// Missing historical inputs fall through to execution. A known blocking legal effect requires review.
export const LEGAL_DEPENDENCY_COMPLETENESS = {
  COMPLETE: "COMPLETE",
  INCOMPLETE: "INCOMPLETE",
  UNRESOLVED: "UNRESOLVED",
} as const;

// Stable diagnostic components let a reassessment distinguish wording from applicability and policy.
export const MANIFEST_COMPONENTS = {
  PROVISIONS: "PROVISIONS",
  EFFECTIVE_CONTENT: "EFFECTIVE_CONTENT",
  DEFINITIONS: "DEFINITIONS",
  EXCEPTIONS: "EXCEPTIONS",
  APPLICABILITY: "APPLICABILITY",
  SEMANTIC_CLOSURE: "SEMANTIC_CLOSURE",
  INCOMING_RELATIONS: "INCOMING_RELATIONS",
  RULE_CONTENT: "RULE_CONTENT",
  EFFECT_POLICY: "EFFECT_POLICY",
} as const;

export type ManifestComponent =
  (typeof MANIFEST_COMPONENTS)[keyof typeof MANIFEST_COMPONENTS];

// Capture why the loader could not verify legal dependencies so historical nulls remain distinguishable.
export const LEGAL_DEPENDENCY_INCOMPLETE_REASONS = {
  NO_DOCUMENT_GRAPH: "NO_DOCUMENT_GRAPH",
  PROVISION_MAPPING_MISSING: "PROVISION_MAPPING_MISSING",
  PROVENANCE_MISSING: "PROVENANCE_MISSING",
  RULE_CONTENT_MISSING: "RULE_CONTENT_MISSING",
  SEMANTIC_CLOSURE_UNAVAILABLE: "SEMANTIC_CLOSURE_UNAVAILABLE",
} as const;

// Stable source identity excludes materialization, node membership, and chunk row ids.
export const provisionRefSchema = z.strictObject({
  documentId: z.string().min(1),
  locator: z.string().min(1),
  contentSha256: z.string().min(1),
  legalEffectStatus: z.enum(LEGAL_SOURCE_CHUNK_STATUSES).optional(),
  effectiveContentDigest: z.string().min(1).optional(),
});

// Preserve the audit-time projection because later relation decisions cannot reconstruct history.
export const legalDependencyManifestSchema = z.strictObject({
  assessmentRuleId: z.string().min(1),
  primaryProvisions: z.array(provisionRefSchema),
  definitions: z.array(provisionRefSchema),
  exceptions: z.array(provisionRefSchema),
  exceptionTextDigests: z.array(z.string()),
  applicabilityConditions: z.array(z.string()),
  semanticClaimIds: z.array(z.string()),
  effectDependencies: z.array(
    z.strictObject({
      relationId: z.string(),
      issue: z.enum(LEGAL_EFFECTIVE_PROVISION_ISSUES).nullable(),
    }),
  ),
  incomingRelations: z.array(
    z.strictObject({
      matchKey: z.string(),
      kind: z.string(),
      reviewState: z.string(),
      fromDocumentId: z.string(),
      evidenceSha256: z.string(),
    }),
  ),
  effectiveDate: z.iso.date(),
  effectPolicyRevision: z.string().min(1),
  semanticClosureDigest: z.string(),
  effectiveContentDigest: z.string(),
  incomingRelationsDigest: z.string(),
  ruleContentDigest: z.string(),
  dependencyDigest: z.string(),
  completeness: z.enum(LEGAL_DEPENDENCY_COMPLETENESS),
  incompleteReasons: z.array(z.enum(LEGAL_DEPENDENCY_INCOMPLETE_REASONS)),
});

export type LegalDependencyManifest = z.infer<
  typeof legalDependencyManifestSchema
>;
export type LegalDependencyProvisionRef = z.infer<typeof provisionRefSchema>;

// Reports use stable, deduplicated provision changes that can carry multiple affected rules.
export const LEGAL_CHANGE_TYPES = {
  PROVISION_ADDED: "PROVISION_ADDED",
  PROVISION_REMOVED: "PROVISION_REMOVED",
  PROVISION_AMENDED: "PROVISION_AMENDED",
  EFFECT_STATUS_CHANGED: "EFFECT_STATUS_CHANGED",
  DEFINITION_CHANGED: "DEFINITION_CHANGED",
  EXCEPTION_ADDED: "EXCEPTION_ADDED",
  APPLICABILITY_CHANGED: "APPLICABILITY_CHANGED",
  REFERENCE_CHANGED: "REFERENCE_CHANGED",
  UNRESOLVED_EFFECT: "UNRESOLVED_EFFECT",
} as const;

export const legalProvisionIdentitySchema = provisionRefSchema.pick({
  documentId: true,
  locator: true,
});

export const legalChangeSchema = legalProvisionIdentitySchema.extend({
  type: z.enum(LEGAL_CHANGE_TYPES),
  affectedRuleIds: z.array(z.string()),
});

export const legalChangeReportSchema = z.strictObject({
  baseLegalVersion: z.string(),
  targetLegalVersion: z.string(),
  changes: z.array(legalChangeSchema),
  uncoveredNewProvisions: z.array(legalProvisionIdentitySchema),
});

export type LegalChange = z.infer<typeof legalChangeSchema>;
export type LegalChangeReport = z.infer<typeof legalChangeReportSchema>;
