import {
  ASSESSMENT_ARTIFACT_KINDS,
  ASSESSMENT_DOMAIN_LIMITS,
  ASSESSMENT_EVIDENCE_TYPES,
  repositoryDocumentEvidencePayloadSchema,
  formatRepositoryDocumentSafeLocator,
  ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION,
  ASSESSMENT_RECORD_STATES,
  SEARCH_COVERAGE_SCOPE_KINDS,
  searchCoverageEvidenceRequestSchema,
  type SubmitAssessmentFinalReportRequest,
} from "@lcsp/contracts/assessment-domain";
import {
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
} from "@lcsp/contracts/assessment";
import type { LegalContextRelationKind } from "@lcsp/contracts/compliance-rule-set";
import {
  ASSESSMENT_REPORT_ACTION_PRIORITIES,
  ASSESSMENT_REPORT_SOURCE_SCOPE_MODES,
  ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS,
  ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES,
  ASSESSMENT_REPORT_V3_LIMITS,
  ASSESSMENT_REPORT_V3_REFERENCE_ORIGINS,
  assessmentFinalReportV3Schema,
  countReportOutcomes,
  searchCoverageRecordSchemaV3,
  type AssessmentFinalReportV3,
  type AssessmentReportActionPriority,
  type AssessmentReportSourceScopeMode,
  type AssessmentReportSourceVisibilityLimitationReason,
  type AssessmentReportSourceVisibilityState,
  type SearchCoverageRecordV3,
} from "@lcsp/contracts/assessment-report";
import { RepositoryScanJobStatus, type Prisma } from "@prisma/client";

import type { AssessmentFinalizationSnapshot } from "../../services/assessment-completion-gate.service.js";
import { decisionFingerprint } from "../../../domain/decision-fingerprint.js";

type Narrative = SubmitAssessmentFinalReportRequest["findings"][number];

/** Marks authoritative report inputs that cannot form a valid final report. */
export class FinalReportAssemblyError extends Error {}

/**
 * Business purpose: Safely inspect persisted JSON-shaped rule metadata while projecting a report.
 *
 * Business rules:
 * - Only non-array objects may supply structured metadata; malformed JSON is not interpreted.
 *
 * Execution flow:
 * 1. Check that the value is a non-null object and not an array.
 * 2. Return the object view or null for all other values.
 *
 * Failure cases:
 * - Missing or malformed metadata returns null so optional presentation fields remain absent.
 *
 * Side effects:
 * - Pure function; reads an in-memory value without state or persistence modifications.
 */
function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Business purpose: Accept non-empty text metadata used to link the report to pinned source records.
 *
 * Business rules:
 * - Preserve accepted strings exactly; do not coerce other JSON values into identities or text.
 *
 * Execution flow:
 * 1. Require a string with at least one character.
 * 2. Return the original value or null.
 *
 * Failure cases:
 * - Empty strings and non-string values are omitted from the report projection.
 *
 * Side effects:
 * - Pure function; performs an in-memory shape check only.
 */
function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Business purpose: Read legal-source chunk identities declared by a pinned rule contract.
 *
 * Business rules:
 * - Retain only string identities from the stored sourceChunkIds array; do not invent provenance.
 *
 * Execution flow:
 * 1. Inspect the contract object for sourceChunkIds.
 * 2. Return its string members in stored order, or an empty list.
 *
 * Failure cases:
 * - Missing, malformed, or non-array metadata produces no source identities and is rejected by provenance validation when required.
 *
 * Side effects:
 * - Pure function; reads pinned rule metadata without persistence changes.
 */
function sourceChunkIds(contract: unknown): string[] {
  const value = record(contract)?.sourceChunkIds;
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/**
 * Business purpose: Project the rule's declared criteria statements into the immutable V3 report catalog.
 *
 * Business rules:
 * - Include a criterion only when both its identifier and description are stored as non-empty strings.
 *
 * Execution flow:
 * 1. Read the criteria array from the pinned rule contract.
 * 2. Validate each entry's identity and statement and preserve valid entries in order.
 *
 * Failure cases:
 * - Missing arrays and incomplete entries are omitted; the report schema determines whether the resulting report is acceptable.
 *
 * Side effects:
 * - Pure function; creates an in-memory projection of authoritative rule data.
 */
function criteria(
  contract: unknown,
): Array<{ criterionId: string; statement: string }> {
  const value = record(contract)?.criteria;
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = record(item);
    const criterionId = stringValue(row?.criterionId);
    const statement = stringValue(row?.statement);
    return criterionId && statement ? [{ criterionId, statement }] : [];
  });
}

/**
 * Business purpose: Expose a repository evidence location only when its path and line range are valid and bounded.
 *
 * Business rules:
 * - Only repository-source evidence may produce a locator; line numbers must be positive integers with an ordered range within MAX_LINE_SPAN.
 *
 * Execution flow:
 * 1. Confirm the evidence type and payload shape.
 * 2. Validate path, line bounds, and maximum line span limits, then format the stable path-and-range reference.
 *
 * Failure cases:
 * - Unsupported evidence types, malformed locations, or out-of-span ranges return null rather than a misleading citation.
 *
 * Side effects:
 * - Pure function; formats the accepted evidence locator in memory.
 */
function safeLocator(type: string, payload: unknown): string | null {
  const value = record(payload);
  if (type === ASSESSMENT_EVIDENCE_TYPES.OCI_ARTIFACT) {
    // A digest identifies the observed artifact without inventing a repository range.
    const digest = value?.imageDigest;
    return typeof digest === "string" && /^sha256:[0-9a-f]{64}$/.test(digest)
      ? digest
      : null;
  }
  if (type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT) {
    const parsed = repositoryDocumentEvidencePayloadSchema.safeParse(payload);
    return parsed.success
      ? formatRepositoryDocumentSafeLocator(parsed.data)
      : null;
  }
  if (type !== ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE || !value) {
    return null;
  }
  const path = stringValue(value.path);
  const startLine = value.startLine;
  const endLine = value.endLine;
  if (
    !path ||
    typeof startLine !== "number" ||
    typeof endLine !== "number" ||
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine ||
    endLine - startLine >= ASSESSMENT_DOMAIN_LIMITS.MAX_LINE_SPAN
  ) {
    return null;
  }
  return `${path}:${startLine}-${endLine}`;
}

/**
 * Business purpose: Bind a report citation to the pinned legal-source version and source chunk.
 *
 * Business rules:
 * - Preserve source version, document, locator, and content hash from the immutable provenance records.
 * - Copy a non-empty display title only from the pinned LegalSourceDocument metadata for this source version.
 *
 * Execution flow:
 * 1. Combine the pinned source identity with the selected chunk's citation fields.
 * 2. Add the pinned document title when it is available and return the traceable source reference.
 *
 * Failure cases:
 * - Missing required values are rejected by upstream provenance/schema validation rather than replaced.
 *
 * Side effects:
 * - Pure function; constructs an in-memory reference and does not modify legal-source records.
 */
function sourceRef(
  source: { id: string; version: string },
  chunk: {
    documentId: string;
    documentTitle?: string;
    locator: string;
    contentSha256: string;
  },
) {
  return {
    legalSourceVersionId: source.id,
    legalSourceVersion: source.version,
    documentId: chunk.documentId,
    ...(chunk.documentTitle ? { documentTitle: chunk.documentTitle } : {}),
    locator: chunk.locator,
    contentSha256: chunk.contentSha256,
  };
}

/**
 * Business purpose: Parse and enforce platform scan completeness verification for SEARCH_COVERAGE evidence records in V3 reports.
 *
 * Business rules:
 * - Derive executed queries, inspected entry points, truncated queries, known gaps, and direct fallback counts from the evidence payload.
 * - Enforce the P1-05/P1-06 scan completeness gate: verifiedCompleteness is true ONLY when platform scan job completed cleanly without blockers, truncated queries count is 0, known gaps count is 0, and meaningful search activity exists (at least one query or entry point).
 * - Agent self-reported completeness cannot elevate verifiedCompleteness without an authoritative platform scan completion.
 *
 * Execution flow:
 * 1. Attempt parsing the payload as a structured SearchCoverageRecordV3 or raw searchCoverageEvidenceRequestSchema.
 * 2. Extract query, entry point, gap, and fallback counts.
 * 3. Enforce the scan completeness gate conjunction.
 * 4. Return the normalized SearchCoverageRecordV3 projection, or null if unparseable.
 *
 * Failure cases:
 * - Malformed payloads return null so callers omit invalid searchCoverage metadata.
 *
 * Side effects:
 * - Pure function; computes normalized coverage metadata in memory.
 */
function parseSearchCoverageRecord(
  payload: unknown,
  platformScanSuccess: boolean,
): SearchCoverageRecordV3 | null {
  const obj = record(payload);
  if (!obj) return null;

  const structured = searchCoverageRecordSchemaV3.safeParse(obj);
  if (structured.success) {
    const data = structured.data;
    const verifiedCompleteness =
      platformScanSuccess &&
      data.verifiedCompleteness &&
      data.truncatedQueriesCount === 0 &&
      data.knownGapsCount === 0 &&
      (data.executedQueriesCount >= 1 || data.inspectedEntryPointsCount >= 1);
    return {
      ...data,
      verifiedCompleteness,
    };
  }

  const raw =
    searchCoverageEvidenceRequestSchema.safeParse(obj).data ??
    searchCoverageEvidenceRequestSchema
      .omit({ type: true, repositoryCommit: true })
      .safeParse(obj).data;
  if (!raw) return null;

  const executedQueriesCount = raw.queries.length;
  const inspectedEntryPointsCount = raw.inspectedEntryPoints.length;
  const truncatedQueriesCount = raw.queries.filter((q) => q.truncated).length;
  const knownGapsCount = raw.knownGaps.length;
  const directFallbackCount = raw.directSourceFallbacks.length;

  const verifiedCompleteness =
    platformScanSuccess &&
    truncatedQueriesCount === 0 &&
    knownGapsCount === 0 &&
    (executedQueriesCount >= 1 || inspectedEntryPointsCount >= 1);

  return {
    scopes: raw.scopes.map((scope) => ({
      kind: scope.kind,
      path: scope.path,
    })),
    executedQueriesCount,
    inspectedEntryPointsCount,
    truncatedQueriesCount,
    knownGapsCount,
    directFallbackCount,
    verifiedCompleteness,
  };
}

/**
 * Business purpose: Decide what the report may claim about how much of one repository's source was visible.
 *
 * Business rules:
 * - A pinned source prefix makes the scope a subtree; otherwise the whole repository is in scope.
 * - Full visibility requires verified, untruncated, gap-free search coverage of the scope root, backed by a
 *   completed platform scan; anything else is recorded as limited, with the reasons.
 *
 * Execution flow:
 * 1. Choose the scope mode from the pinned prefix.
 * 2. Check that the repository's own coverage verifies the scope root.
 * 3. Return full visibility or limited visibility with its limitation reasons.
 *
 * Failure cases:
 * - No coverage evidence yields limited visibility, never full.
 *
 * Side effects:
 * - Pure derivation without persistence.
 */
function deriveSourceScope(
  pinnedPrefix: string | null,
  searchCoverageItems: ReadonlyArray<{
    evidenceId: string;
    searchCoverage: SearchCoverageRecordV3;
  }>,
) {
  const mode =
    pinnedPrefix !== null
      ? ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.SUBTREE
      : ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.WHOLE_REPOSITORY;
  const searchCoverageEvidenceIds = searchCoverageItems.map(
    (item) => item.evidenceId,
  );
  const expectedRoot = pinnedPrefix === null ? "." : pinnedPrefix;
  const hasVerifiedRootCoverage =
    searchCoverageItems.length > 0 &&
    searchCoverageItems.every(
      (entry) =>
        entry.searchCoverage.verifiedCompleteness &&
        entry.searchCoverage.truncatedQueriesCount === 0 &&
        entry.searchCoverage.knownGapsCount === 0 &&
        (entry.searchCoverage.executedQueriesCount >= 1 ||
          entry.searchCoverage.inspectedEntryPointsCount >= 1),
    ) &&
    searchCoverageItems.some((entry) =>
      entry.searchCoverage.scopes.some(
        (scope) =>
          scope.kind === SEARCH_COVERAGE_SCOPE_KINDS.SOURCE_DIRECTORY &&
          scope.path === expectedRoot,
      ),
    );

  let visibility: AssessmentReportSourceVisibilityState;
  const limitationReasons: AssessmentReportSourceVisibilityLimitationReason[] =
    [];
  if (hasVerifiedRootCoverage) {
    visibility = ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_FULL;
  } else {
    visibility = ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_LIMITED;
    if (
      searchCoverageItems.some(
        (item) => item.searchCoverage.truncatedQueriesCount > 0,
      )
    ) {
      limitationReasons.push(
        ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.SEARCH_TRUNCATED,
      );
    }
    limitationReasons.push(
      ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.PARTIAL_COVERAGE_RECORDED,
    );
  }
  return {
    mode,
    visibility,
    sourcePathPrefix: pinnedPrefix,
    excludedPaths: [] as never[],
    limitationReasons,
    searchCoverageEvidenceIds,
  };
}

export interface BuildAssessmentFinalReportV3Input {
  tx: Prisma.TransactionClient;
  assessmentId: string;
  artifactId: string;
  request: SubmitAssessmentFinalReportRequest;
  snapshot: AssessmentFinalizationSnapshot;
  allowPartial?: boolean;
}

/**
 * Business purpose: Construct the canonical, schema-valid V3 Assessment Final Report artifact from accepted decisions, authoritative pins, source scope, and rule-set relations.
 *
 * Business rules:
 * - P1-01: Bind pins.sourcePathPrefix and sourceScope directly to the authoritative repository snapshot.
 * - P1-02: Criteria statements are defined on ruleDetails[].criteria only; criteriaDecisions contains only criterionId, outcome, rationale, and references.
 * - P1-03: Bounded action plan items are derived from rule recommendations via deterministic indexing and priorities; no independently authored action summaries.
 * - P1-04: Related legal contexts are derived strictly from pinned rule-set relations (LegalRequirementContextRelation with toRuleId != null).
 * - P1-05/P1-06: KNOWN_FULL visibility is gated on verified platform scan completeness with zero truncations/gaps and root directory coverage. Otherwise, visibility remains KNOWN_LIMITED.
 *
 * Execution flow:
 * 1. Load pinned rule set, legal source documents, repository snapshot, and scan job status.
 * 2. Load rules, legal requirements, source chunks, and related legal context relations.
 * 3. Load accepted facts, evidence, and search coverage records; verify all cited items exist and are accepted.
 * 4. Project rules, criteria decisions, applicability basis references, and fact-to-evidence transitive closures.
 * 5. Determine sourceScope mode, visibility, exclusions, and limitations.
 * 6. Derive the bounded action plan highlights from rule recommendations.
 * 7. Assemble the complete V3 report structure and validate against assessmentFinalReportV3Schema.
 *
 * Failure cases:
 * - Missing pinned source records, unaccepted evidence, divergent coverage, or invalid schema structure throw an error.
 *
 * Side effects:
 * - Read-only queries against the database transaction; produces an in-memory validated V3 report artifact without mutating persistence.
 */
export async function buildAssessmentFinalReportV3(
  input: BuildAssessmentFinalReportV3Input,
): Promise<AssessmentFinalReportV3> {
  const parts = await buildAssessmentFinalReportParts(input);
  const { snapshot, request, assessmentId, artifactId } = input;
  const [only] = parts.repositories;
  if (parts.multi || !only) {
    throw new Error("A V3 report describes exactly one repository");
  }
  const report = {
    schemaVersion: ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION,
    artifactId,
    assessmentId,
    kind: ASSESSMENT_ARTIFACT_KINDS.FINAL_REPORT,
    identity: {
      repositorySnapshotId: snapshot.pins.repositorySnapshotId,
      repositoryCommit: snapshot.pins.repositoryCommit,
    },
    pins: {
      ruleSetVersionId: parts.ruleSet.id,
      repositorySnapshotId: snapshot.pins.repositorySnapshotId,
      repositoryScanJobId: snapshot.pins.repositoryScanJobId,
      repositoryCommit: snapshot.pins.repositoryCommit,
      legalSourceVersionId: parts.source.id,
      legalSourceVersion: parts.source.version,
      ruleSetVersion: parts.ruleSet.version,
      ruleSetDigest: parts.ruleSet.ruleSetDigest,
      sourcePathPrefix: only.sourcePathPrefix,
    },
    caseRevision: snapshot.caseRevision,
    decisionFingerprint: decisionFingerprint(parts.ruleDetails),
    sourceScope: only.sourceScope,
    legalRequirements: parts.legalRequirements,
    ruleDetails: parts.ruleDetails,
    factIndex: parts.factIndex,
    evidenceIndex: parts.evidenceIndex,
    outcomeSummary: parts.outcomeSummary,
    boundedNarrative: {
      summary: request.summary,
      scopeLimitations: only.sourceScope.limitationReasons,
    },
    boundedActionPlan: parts.boundedActionPlan,
    publicationProvenance: {
      sourceManifestDigest: null,
      publishedAt: null,
    },
  };

  return assessmentFinalReportV3Schema.parse(report);
}

/** A pinned repository as the report builder receives it (unkeyed for a single-repository report). */
interface ReportRepositoryPinInput {
  repositoryKey: string | null;
  ordinal: number;
  repositoryFullName: string | null;
  repositorySnapshotId: string;
  repositoryScanJobId: string;
  repositoryCommit: string;
}

/** A pinned repository with its authoritative source prefix and scan completeness. */
interface ReportRepositoryState extends ReportRepositoryPinInput {
  pinnedPrefix: string | null;
  platformScanSuccess: boolean;
}

/** One repository of the report with the facts the builder derived from its snapshot and evidence. */
export interface ReportRepositoryParts {
  repositoryKey: string | null;
  repositoryFullName: string | null;
  ordinal: number;
  repositorySnapshotId: string;
  repositoryScanJobId: string;
  repositoryCommit: string;
  sourcePathPrefix: string | null;
  sourceScope: {
    mode: AssessmentReportSourceScopeMode;
    visibility: AssessmentReportSourceVisibilityState;
    sourcePathPrefix: string | null;
    excludedPaths: never[];
    limitationReasons: AssessmentReportSourceVisibilityLimitationReason[];
    searchCoverageEvidenceIds: string[];
  };
}

/**
 * Business purpose: Assemble everything a final report states that does not depend on the report version:
 * the legal basis, each rule's decision, the fact and evidence indexes, the outcome and action plan, and the
 * source scope of every pinned repository.
 *
 * Business rules:
 * - A single pinned repository yields one unkeyed repository, which is the V3 shape.
 * - Several pinned repositories yield one keyed entry each; every repository gets its own source prefix,
 *   scan-job completeness check and source scope from its own search-coverage evidence.
 * - Repository evidence must be bound to a pinned repository; evidence of an unknown repository fails the report.
 * - Only accepted decisions, facts and evidence that can be reloaded from the database are reported.
 *
 * Execution flow:
 * 1. Load the pinned rule set, legal source, rules, requirements and relations.
 * 2. Load each pinned repository's snapshot scope and scan completeness.
 * 3. Reload accepted facts and evidence (with search coverage of every repository) and index them.
 * 4. Derive each repository's source scope and visibility from its own coverage.
 * 5. Project rule details, the action plan and the outcome summary.
 *
 * Failure cases:
 * - Missing pinned source, unaccepted or unbound evidence, or divergent coverage throws an error.
 *
 * Side effects:
 * - Read-only queries against the transaction.
 */
export async function buildAssessmentFinalReportParts(
  input: BuildAssessmentFinalReportV3Input,
) {
  const { tx, assessmentId, request, snapshot, allowPartial = false } = input;

  const ruleSet = await tx.complianceRuleSetVersion.findUnique({
    where: { id: snapshot.pins.ruleSetVersionId },
    select: {
      id: true,
      version: true,
      ruleSetDigest: true,
      legalSourceVersion: {
        select: {
          id: true,
          version: true,
          integrityManifestRef: true,
          documents: { select: { documentId: true, title: true } },
        },
      },
    },
  });

  if (!ruleSet?.legalSourceVersion) {
    throw new FinalReportAssemblyError("Pinned rule-set source is unavailable");
  }
  const source = ruleSet.legalSourceVersion;
  const documentTitleById = new Map(
    source.documents
      .filter((document) => document.title.trim().length > 0)
      .map((document) => [document.documentId, document.title.trim()]),
  );

  const pinnedSet =
    (snapshot.pins.repositories?.length ?? 0) > 1
      ? (snapshot.pins.repositories ?? [])
      : null;
  const multi = pinnedSet !== null;
  const pinInputs: ReportRepositoryPinInput[] = pinnedSet ?? [
    {
      repositoryKey: null,
      ordinal: 0,
      repositoryFullName: null,
      repositorySnapshotId: snapshot.pins.repositorySnapshotId,
      repositoryScanJobId: snapshot.pins.repositoryScanJobId,
      repositoryCommit: snapshot.pins.repositoryCommit,
    },
  ];
  const repositoryStates: ReportRepositoryState[] = await Promise.all(
    pinInputs.map(async (pin) => {
      const snapshotRecord = tx.repositorySnapshot
        ? await tx.repositorySnapshot.findUnique({
            where: { id: pin.repositorySnapshotId },
            select: {
              id: true,
              sourcePathPrefix: true,
            },
          })
        : null;
      const scanJob = tx.repositoryScanJob
        ? await tx.repositoryScanJob.findUnique({
            where: { id: pin.repositoryScanJobId },
            select: {
              id: true,
              status: true,
              blockedReason: true,
            },
          })
        : null;
      return {
        ...pin,
        pinnedPrefix: snapshotRecord?.sourcePathPrefix ?? null,
        platformScanSuccess:
          scanJob !== null &&
          scanJob.status === RepositoryScanJobStatus.COMPLETED &&
          !scanJob.blockedReason,
      };
    }),
  );
  const stateByKey = new Map(
    repositoryStates.map((state) => [state.repositoryKey, state]),
  );
  const singleState = repositoryStates[0];

  const rules = await tx.assessmentRule.findMany({
    where: { ruleSetVersionId: snapshot.pins.ruleSetVersionId },
    orderBy: { ordinal: "asc" },
    select: {
      assessmentRuleId: true,
      assessmentRuleVersion: true,
      concept: true,
      legalIntent: true,
      applicabilityGuidance: true,
      criteria: true,
      contract: true,
      legalRequirementLinks: { select: { legalRequirementRowId: true } },
    },
  });

  const requirements = await tx.legalRequirement.findMany({
    where: { ruleSetVersionId: snapshot.pins.ruleSetVersionId },
    orderBy: { ordinal: "asc" },
    select: {
      id: true,
      legalRequirementId: true,
      title: true,
      proposition: true,
      applicabilityConditions: true,
      qualifiers: true,
      exceptions: true,
      nonRepositoryDuty: true,
      coverageState: true,
      provenance: {
        orderBy: { ordinal: "asc" },
        select: {
          legalSourceVersionId: true,
          documentId: true,
          locator: true,
          contentSha256: true,
        },
      },
    },
  });
  const requirementById = new Map(requirements.map((r) => [r.id, r]));

  const chunkIds = [
    ...new Set(rules.flatMap((rule) => sourceChunkIds(rule.contract))),
  ];
  const chunks = await tx.legalDocumentChunk.findMany({
    where: {
      legalSourceVersionId: source.id,
      id: { in: chunkIds },
    },
    select: {
      id: true,
      documentId: true,
      locator: true,
      contentSha256: true,
      legalSourceVersionId: true,
      legalStatus: true,
    },
  });
  const chunkById = new Map(chunks.map((chunk) => [chunk.id, chunk]));

  const contextRelations = tx.legalRequirementContextRelation
    ? await tx.legalRequirementContextRelation.findMany({
        where: {
          ruleSetVersionId: snapshot.pins.ruleSetVersionId,
          toRuleId: { not: null },
        },
        orderBy: { ordinal: "asc" },
        select: {
          id: true,
          relationId: true,
          kind: true,
          fromRuleId: true,
          toRuleId: true,
          toChunkId: true,
          ordinal: true,
        },
      })
    : [];

  const decisionByRule = new Map(
    snapshot.decisions.map((item) => [item.decision.assessmentRuleId, item]),
  );
  const narrativeByRule = new Map(
    request.findings.map((finding) => [finding.assessmentRuleId, finding]),
  );

  const referencedEvidenceIds = new Set<string>();
  const referencedFactIds = new Set<string>();
  for (const item of snapshot.decisions) {
    for (const reference of [
      ...item.decision.references,
      ...item.decision.criteria.flatMap((criterion) => criterion.references),
      ...(item.decision.applicabilityBasis ?? []).flatMap(
        (basis) => basis.references,
      ),
    ]) {
      if (
        reference.type === RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE
      ) {
        referencedEvidenceIds.add(reference.evidenceId);
      } else {
        referencedFactIds.add(reference.factId);
      }
    }
  }

  const facts = await tx.assessmentCaseFact.findMany({
    where: {
      assessmentId,
      factId: { in: [...referencedFactIds] },
    },
    select: {
      factId: true,
      caseRevision: true,
      kind: true,
      authority: true,
      statement: true,
      evidenceLinks: { select: { evidenceId: true } },
    },
  });
  const factById = new Map(facts.map((fact) => [fact.factId, fact]));

  const allEvidenceIds = new Set(referencedEvidenceIds);
  for (const fact of facts) {
    for (const link of fact.evidenceLinks) allEvidenceIds.add(link.evidenceId);
  }

  const searchCoverageEvidence = await tx.assessmentEvidence.findMany({
    where: {
      assessmentId,
      type: ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
      state: ASSESSMENT_RECORD_STATES.ACCEPTED,
      repositoryCommit: multi
        ? { in: repositoryStates.map((state) => state.repositoryCommit) }
        : snapshot.pins.repositoryCommit,
    },
    select: {
      evidenceId: true,
      type: true,
      state: true,
      repositoryCommit: true,
      repositoryKey: true,
      contentSha256: true,
      payload: true,
    },
  });
  for (const sc of searchCoverageEvidence) {
    allEvidenceIds.add(sc.evidenceId);
  }

  const evidence = await tx.assessmentEvidence.findMany({
    where: {
      assessmentId,
      evidenceId: { in: [...allEvidenceIds] },
    },
    select: {
      evidenceId: true,
      type: true,
      state: true,
      repositoryCommit: true,
      repositoryKey: true,
      contentSha256: true,
      payload: true,
    },
  });
  const allEvidence = evidence.filter((item) =>
    allEvidenceIds.has(item.evidenceId),
  );
  if (
    allEvidence.length !== allEvidenceIds.size ||
    facts.length !== referencedFactIds.size ||
    allEvidence.some((item) => item.state !== ASSESSMENT_RECORD_STATES.ACCEPTED)
  ) {
    throw new FinalReportAssemblyError(
      "Accepted report references could not be reloaded",
    );
  }

  const evidenceIndex = [...allEvidence]
    .sort((left, right) => left.evidenceId.localeCompare(right.evidenceId))
    .map((item) => {
      const locator = safeLocator(item.type, item.payload);
      if (
        (item.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE ||
          item.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT) &&
        !locator
      ) {
        throw new FinalReportAssemblyError(
          "Repository evidence is missing a safe canonical locator",
        );
      }
      const owner = multi
        ? stateByKey.get(item.repositoryKey ?? null)
        : singleState;
      if (
        multi &&
        item.type !== ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER &&
        !owner
      ) {
        throw new Error(
          "Repository evidence is not bound to a pinned repository",
        );
      }
      const searchCoverage =
        item.type === ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE
          ? parseSearchCoverageRecord(
              item.payload,
              owner?.platformScanSuccess ?? false,
            )
          : null;
      return {
        evidenceId: item.evidenceId,
        type: item.type,
        contentSha256: item.contentSha256,
        repositoryCommit: item.repositoryCommit,
        safeLocator: locator,
        ...(item.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT
          ? {
              documentProvenance: repositoryDocumentEvidencePayloadSchema.parse(
                item.payload,
              ),
            }
          : {}),
        ...(searchCoverage !== null ? { searchCoverage } : {}),
        ...(multi ? { repositoryKey: item.repositoryKey ?? null } : {}),
      };
    });

  // Why: Partial reports compile only rules that already have an accepted, verified decision,
  //   instead of failing when pending, paused, failed, or unselected rules have not completed.
  // How: Filter `rules` to `decisionByRule` entries when `allowPartial` is true, falling back to
  //   each decision's canonical rationale if no separate finding narrative was submitted.
  // Invariant: Strict full-report mode (`allowPartial === false`) preserves exact 1:1 coverage enforcement.
  const targetRules = allowPartial
    ? rules.filter((rule) => decisionByRule.has(rule.assessmentRuleId))
    : rules;
  if (allowPartial && targetRules.length === 0) {
    throw new FinalReportAssemblyError(
      "No resolved rule decisions available for partial final report",
    );
  }

  const ruleDetails = targetRules.map((rule) => {
    const decision = decisionByRule.get(rule.assessmentRuleId);
    const authoredNarrative: Narrative | undefined = narrativeByRule.get(
      rule.assessmentRuleId,
    );
    if (!decision || (!allowPartial && !authoredNarrative)) {
      throw new FinalReportAssemblyError(
        "Canonical rule coverage and narrative diverged",
      );
    }
    const narrative: Narrative = authoredNarrative ?? {
      assessmentRuleId: rule.assessmentRuleId,
      summary: decision.decision.rationale,
      recommendations: [],
    };
    const sourceRefs = sourceChunkIds(rule.contract).map((chunkId) => {
      const chunk = chunkById.get(chunkId);
      if (!chunk || chunk.legalSourceVersionId !== source.id) {
        throw new FinalReportAssemblyError(
          "Rule source chunk could not be verified",
        );
      }
      return sourceRef(source, {
        ...chunk,
        documentTitle: documentTitleById.get(chunk.documentId),
      });
    });
    if (sourceRefs.length === 0) {
      throw new FinalReportAssemblyError(
        "Rule has no verified source references",
      );
    }

    const ruleCriteria = criteria(rule.contract);
    const decisionReferences = decision.decision.references.map(
      (reference) => ({
        origin: ASSESSMENT_REPORT_V3_REFERENCE_ORIGINS.decision,
        reference,
      }),
    );
    const criteriaDecisions = decision.decision.criteria.map((criterion) => ({
      criterionId: criterion.criterionId,
      outcome: criterion.outcome,
      rationale: criterion.rationale,
      references: criterion.references.map((reference) => ({
        origin: ASSESSMENT_REPORT_V3_REFERENCE_ORIGINS.criterion,
        reference,
      })),
      // A criterion the auditor could not settle names its gap, so the report can say what is missing.
      ...(criterion.gap ? { gap: criterion.gap } : {}),
    }));

    const applicabilityBasisReferences = (
      decision.decision.applicabilityBasis ?? []
    ).flatMap((basisEntry) =>
      basisEntry.references.map((reference) => ({
        origin: ASSESSMENT_REPORT_V3_REFERENCE_ORIGINS.applicabilityBasis,
        legalRequirementId: basisEntry.legalRequirementId,
        kind: basisEntry.kind,
        index: basisEntry.index,
        reference,
      })),
    );

    const factIds = new Set<string>();
    const directEvidenceIds = new Set<string>();
    for (const reference of [
      ...decision.decision.references,
      ...decision.decision.criteria.flatMap(
        (criterion) => criterion.references,
      ),
      ...(decision.decision.applicabilityBasis ?? []).flatMap(
        (basis) => basis.references,
      ),
    ]) {
      if (reference.type === RULE_DECISION_REFERENCE_TYPES.CONFIRMED_FACT) {
        factIds.add(reference.factId);
      } else {
        directEvidenceIds.add(reference.evidenceId);
      }
    }

    const sortedFactIds = [...factIds].sort();
    const factEvidenceReferences = sortedFactIds.flatMap((factId) => {
      const fact = factById.get(factId);
      if (!fact) return [];
      return fact.evidenceLinks.map((link) => ({
        origin: ASSESSMENT_REPORT_V3_REFERENCE_ORIGINS.factEvidence,
        factId,
        reference: {
          type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
          evidenceId: link.evidenceId,
        },
      }));
    });

    const allRuleEvidenceIds = new Set(directEvidenceIds);
    for (const ref of factEvidenceReferences) {
      allRuleEvidenceIds.add(ref.reference.evidenceId);
    }
    const sortedEvidenceIds = [...allRuleEvidenceIds].sort();

    const linkedRowIds = new Set(
      rule.legalRequirementLinks.map((link) => link.legalRequirementRowId),
    );
    const seenRelationIds = new Set<string>();
    const seenRelationTuples = new Set<string>();
    const relatedLegalContexts: Array<{
      relationId: string;
      kind: LegalContextRelationKind;
      fromLegalRequirementId: string;
      toLegalRequirementId: string;
      sourceRefs: Array<ReturnType<typeof sourceRef>>;
    }> = [];

    for (const relation of contextRelations) {
      if (!linkedRowIds.has(relation.fromRuleId) || !relation.toRuleId) {
        continue;
      }
      const fromReq = requirementById.get(relation.fromRuleId);
      const toReq = requirementById.get(relation.toRuleId);
      if (!fromReq || !toReq) continue;

      const tuple = `${fromReq.legalRequirementId}:${toReq.legalRequirementId}:${relation.kind}`;
      if (
        seenRelationIds.has(relation.relationId) ||
        seenRelationTuples.has(tuple)
      ) {
        continue;
      }

      const relSourceRefs: Array<ReturnType<typeof sourceRef>> = [];
      if (relation.toChunkId) {
        const chunk = chunkById.get(relation.toChunkId);
        if (chunk && chunk.legalSourceVersionId === source.id) {
          relSourceRefs.push(
            sourceRef(source, {
              ...chunk,
              documentTitle: documentTitleById.get(chunk.documentId),
            }),
          );
        }
      }
      if (relSourceRefs.length === 0 && toReq.provenance.length > 0) {
        for (const prov of toReq.provenance) {
          relSourceRefs.push(
            sourceRef(source, {
              ...prov,
              documentTitle: documentTitleById.get(prov.documentId),
            }),
          );
        }
      }
      if (relSourceRefs.length === 0) continue;

      seenRelationIds.add(relation.relationId);
      seenRelationTuples.add(tuple);
      relatedLegalContexts.push({
        relationId: relation.relationId,
        kind: relation.kind,
        fromLegalRequirementId: fromReq.legalRequirementId,
        toLegalRequirementId: toReq.legalRequirementId,
        sourceRefs: relSourceRefs,
      });
    }

    return {
      assessmentRuleId: rule.assessmentRuleId,
      assessmentRuleVersion: rule.assessmentRuleVersion,
      legalRequirementIds: rule.legalRequirementLinks.map(
        (link) =>
          requirements.find(
            (requirement) => requirement.id === link.legalRequirementRowId,
          )?.legalRequirementId ?? link.legalRequirementRowId,
      ),
      relatedLegalContexts,
      concept: rule.concept,
      legalIntent: rule.legalIntent,
      applicabilityGuidance: rule.applicabilityGuidance,
      criteria: ruleCriteria,
      decisionId: decision.decisionId,
      decisionRevision: decision.decisionRevision,
      decision: decision.decision,
      ...(decision.dependencyValidation
        ? { dependencyValidation: decision.dependencyValidation }
        : {}),
      decisionReferences,
      applicabilityBasisReferences,
      factEvidenceReferences,
      criteriaDecisions,
      narrative: {
        summary: narrative.summary,
        recommendations: narrative.recommendations,
      },
      factIds: sortedFactIds,
      evidenceIds: sortedEvidenceIds,
      sourceRefs,
    };
  });

  const legalRequirements = requirements.map((requirement) => ({
    legalRequirementId: requirement.legalRequirementId,
    title: requirement.title,
    proposition: requirement.proposition,
    applicabilityConditions: Array.isArray(requirement.applicabilityConditions)
      ? requirement.applicabilityConditions.filter(
          (item): item is string => typeof item === "string",
        )
      : [],
    qualifiers: Array.isArray(requirement.qualifiers)
      ? requirement.qualifiers.filter(
          (item): item is string => typeof item === "string",
        )
      : [],
    exceptions: Array.isArray(requirement.exceptions)
      ? requirement.exceptions.filter(
          (item): item is string => typeof item === "string",
        )
      : [],
    nonRepositoryDuty: requirement.nonRepositoryDuty,
    coverageState: requirement.coverageState,
    sourceRefs: requirement.provenance.map((ref) =>
      sourceRef(source, {
        ...ref,
        documentTitle: documentTitleById.get(ref.documentId),
      }),
    ),
  }));

  const factIndex = [...facts]
    .sort((left, right) => left.factId.localeCompare(right.factId))
    .map((fact) => ({
      factId: fact.factId,
      caseRevision: fact.caseRevision,
      kind: fact.kind,
      authority: fact.authority,
      statement: fact.statement,
      evidenceIds: fact.evidenceLinks.map((link) => link.evidenceId).sort(),
    }));

  const repositories: ReportRepositoryParts[] = repositoryStates.map(
    (state) => {
      const ownCoverage = evidenceIndex.filter(
        (
          item,
        ): item is typeof item & {
          searchCoverage: NonNullable<typeof item.searchCoverage>;
        } =>
          item.type === ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE &&
          item.searchCoverage !== null &&
          item.searchCoverage !== undefined &&
          (!multi ||
            (item as { repositoryKey?: string | null }).repositoryKey ===
              state.repositoryKey),
      );
      return {
        repositoryKey: state.repositoryKey,
        repositoryFullName: state.repositoryFullName,
        ordinal: state.ordinal,
        repositorySnapshotId: state.repositorySnapshotId,
        repositoryScanJobId: state.repositoryScanJobId,
        repositoryCommit: state.repositoryCommit,
        sourcePathPrefix: state.pinnedPrefix,
        sourceScope: deriveSourceScope(state.pinnedPrefix, ownCoverage),
      };
    },
  );

  const allHighlightItems: Array<{
    actionId: string;
    assessmentRuleId: string;
    ruleDetailRef: string;
    recommendationIndex: number;
    priority: AssessmentReportActionPriority;
  }> = [];

  for (const [ruleIndex, rule] of ruleDetails.entries()) {
    // A proven violation is urgent; an unsettled rule needs follow-up to be settled; a compliant rule is routine.
    const priority =
      rule.decision.compliance ===
      RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT
        ? ASSESSMENT_REPORT_ACTION_PRIORITIES.HIGH
        : rule.decision.compliance ===
            RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE
          ? ASSESSMENT_REPORT_ACTION_PRIORITIES.MEDIUM
          : ASSESSMENT_REPORT_ACTION_PRIORITIES.LOW;

    for (const [recIndex] of rule.narrative.recommendations.entries()) {
      allHighlightItems.push({
        actionId: `${rule.assessmentRuleId}#${recIndex}`,
        assessmentRuleId: rule.assessmentRuleId,
        ruleDetailRef: `/ruleDetails/${ruleIndex}`,
        recommendationIndex: recIndex,
        priority,
      });
    }
  }

  const totalRecommendations = allHighlightItems.length;
  const maxHighlightItems =
    ASSESSMENT_REPORT_V3_LIMITS.MAX_ACTION_PLAN_HIGHLIGHTS;
  const includedCount = Math.min(totalRecommendations, maxHighlightItems);
  const omittedCount = Math.max(0, totalRecommendations - maxHighlightItems);
  const truncated = totalRecommendations > maxHighlightItems;
  const boundedActionPlan = {
    maxHighlightItems,
    totalRecommendations,
    omittedCount,
    truncated,
    items: allHighlightItems.slice(0, includedCount),
  };

  // One total classification: a rule the auditor could not settle is counted on its own, never as non-compliant.
  const outcomeSummary = {
    totalRules: ruleDetails.length,
    ...countReportOutcomes(ruleDetails.map((rule) => rule.decision)),
  };

  return {
    multi,
    source,
    ruleSet,
    repositories,
    legalRequirements,
    ruleDetails,
    totalRuleCount: rules.length,
    factIndex,
    evidenceIndex,
    outcomeSummary,
    boundedActionPlan,
  };
}
