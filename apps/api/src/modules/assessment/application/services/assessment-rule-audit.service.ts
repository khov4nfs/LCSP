import { ASSESSMENT_RUNTIME_CONTROL_STATES } from "@lcsp/contracts/evidence";
import {
  ADMISSION_STATES,
  RECONCILIATION_CASE_STATES,
  BILLING_ERROR_CODES,
} from "@lcsp/contracts/billing";
import { redactAssessmentPublicValue } from "../../../../platform/text/assessment-public-redaction.js";
import { z } from "zod";
import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_LIFECYCLE_STATES,
  DECISION_RESOLUTION_STATES,
  decisionDependencyGraphIsComplete,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
  RULE_DECISION_REFERENCE_TYPES,
  ruleDecisionReferences,
  ruleDecisionSchema,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_AUDIT_MODES,
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES,
  ASSESSMENT_DOMAIN_ERROR_CODES,
  ASSESSMENT_ROOT_BOUNDARY,
  ASSESSMENT_ROOT_COMMAND_TYPES,
  LEGAL_DEPENDENCY_COMPLETENESS,
  RULE_AUDIT_DISPATCH_STATES,
  RULE_AUDIT_EXPORT_KINDS,
  RULE_AUDIT_EXPORT_SCHEMA_VERSION,
  RULE_AUDIT_PROGRESS_STATES,
  RULE_AUDIT_SCOPE_MODES,
  RULE_AUDIT_STATUSES,
  RULE_CATALOG_REVIEW_STATES,
  ruleAuditAllowsNewRequest,
  ruleAuditCatalogSchema,
  ruleAuditExportMetadataSchema,
  ruleAuditExportSchema,
  ruleAuditRequestViewSchema,
  type LegalDependencyManifest,
  type RuleAuditExport,
  type SubmitRuleAudit,
} from "@lcsp/contracts/assessment-domain";
import {
  AUDIT_ACTOR_IDS,
  AUDIT_ACTOR_TYPES,
  AUDIT_EVENT_RESULTS,
  AUDIT_REDACTION_STATUSES,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import {
  buildOutboxMessageInput,
  OUTBOX_AGGREGATE_TYPES,
} from "@lcsp/contracts/outbox";
import { SHARED_ERROR_CODES } from "@lcsp/contracts/shared";
import { HttpStatus, Injectable, Logger } from "@nestjs/common";
import { AssessmentAuditMode, OutboxStatus, Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { assertOwnerHasSpendableBillingBalanceInTx } from "../../../../platform/billing/spendable-balance.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import { LegalDependencyManifestService } from "../../../compliance-rule-set/application/services/legal-dependency-manifest.service.js";
import { validateRuleDecision } from "../../domain/decision-validator.js";
import { canonicalJson, sha256Hex } from "../../domain/domain-ids.js";
import { projectReassessmentLaw } from "../../domain/reassessment-planner.js";
import { pinnedRepositorySetMatches } from "../../domain/repository-set-pin.js";
import { AssessmentCaseSupport } from "../../infrastructure/persistence/assessment-case-support.service.js";
import {
  verifyAndProjectPinnedChunk,
  type PinnedProvenanceChunkInput,
} from "../../infrastructure/persistence/pinned-legal-citation.helper.js";
import { legalIntentForDisplay } from "./legal-intent-display.js";
import {
  assertReassessmentLineage,
  loadDecisionLegalManifests,
} from "./reassessment-legal-impact.service.js";
import { reassessmentLegalProjectionChanged } from "./reassessment-legal-problems.js";

const ORCHESTRATOR = {
  id: AUDIT_ACTOR_IDS.assessmentOrchestrator,
  type: AUDIT_ACTOR_TYPES.service,
} as const;

const RULE_AUDIT_EXPORT_IDEMPOTENCY_CONSTRAINT =
  "AssessmentRuleAuditExport_requestId_idempotencyKey_key";

type Tx = Prisma.TransactionClient;

/**
 * Business purpose: Map persisted scope membership and accepted decisions to truthful customer progress.
 * Business rules:
 * - Absence from every request is NOT_SELECTED, never a legal applicability result.
 * Execution flow:
 * 1. Inspect membership, current coverage, human wait and runtime outcome.
 * 2. Return RESULT_READY only for a currently accepted resolved decision.
 * Failure cases:
 * - Invalidated coverage or decision is STALE, and failed work never fabricates a verdict.
 * Side effects:
 * - None; this is a pure projection of authoritative rows.
 */
/**
 * Business purpose: Tell the customer what stage one selected rule is in, so a running audit never looks idle.
 * Business rules:
 * - Unselected, stale and accepted-result rules keep their own stage regardless of the request.
 * - A rule waiting for customer input, or in a failed or interrupted request, reports that stage first.
 * - An unresolved rule in a request the runtime is executing (RUNNING) is being investigated: researchers read the repository for every selected rule long before a decision is saved, and the coverage row only moves to INVESTIGATING inside the decision transaction.
 * - Only a rule whose request has not started (QUEUED) reports queued.
 * Execution flow:
 * 1. Resolve selection, staleness and accepted results.
 * 2. Resolve customer wait, failure and interruption.
 * 3. Report investigating for a coverage row already investigating or a running request, otherwise queued.
 * Failure cases:
 * - A missing request status leaves an unresolved rule queued.
 * Side effects:
 * - None; pure projection over durable state.
 */
function progressOf(input: {
  selected: boolean;
  resolutionState?: string;
  decisionId?: string | null;
  decisionState?: string | null;
  hasOpenRequest?: boolean;
  requestStatus?: string;
}) {
  if (!input.selected) return RULE_AUDIT_PROGRESS_STATES.NOT_SELECTED;
  if (
    input.resolutionState === DECISION_RESOLUTION_STATES.INVALIDATED ||
    (input.decisionId &&
      input.decisionState !== ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED)
  )
    return RULE_AUDIT_PROGRESS_STATES.STALE;
  if (
    input.resolutionState === DECISION_RESOLUTION_STATES.RESOLVED &&
    input.decisionId &&
    input.decisionState === ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED
  )
    return RULE_AUDIT_PROGRESS_STATES.RESULT_READY;
  if (
    input.hasOpenRequest ||
    input.resolutionState === DECISION_RESOLUTION_STATES.WAITING_FOR_INPUT
  )
    return RULE_AUDIT_PROGRESS_STATES.WAITING_FOR_CUSTOMER;
  if (input.requestStatus === RULE_AUDIT_STATUSES.FAILED)
    return RULE_AUDIT_PROGRESS_STATES.FAILED;
  if (input.requestStatus === RULE_AUDIT_STATUSES.INTERRUPTED)
    return RULE_AUDIT_PROGRESS_STATES.INTERRUPTED;
  if (
    input.resolutionState === DECISION_RESOLUTION_STATES.INVESTIGATING ||
    input.requestStatus === RULE_AUDIT_STATUSES.RUNNING
  )
    return RULE_AUDIT_PROGRESS_STATES.INVESTIGATING;
  return RULE_AUDIT_PROGRESS_STATES.QUEUED;
}

/**
 * Business purpose: Tell the customer how many pieces of repository evidence back a rule's current result, so the rule table can show an honest Evidence count.
 * Business rules:
 * - Only references of the assessment-evidence kind count; confirmed customer facts are not repository evidence.
 * - A stored decision that no longer parses against the decision contract reports no count rather than a guess.
 * Execution flow:
 * 1. Parse the persisted decision JSON with the decision contract.
 * 2. Collect decision, criterion and applicability references and keep the evidence ones.
 * Failure cases:
 * - Missing or malformed decision JSON returns null, which the web renders as an em dash.
 * Side effects:
 * - None; this is a pure projection of an already accepted decision row.
 */
function acceptedEvidenceCount(decision: unknown): number | null {
  if (!decision) return null;
  const parsed = ruleDecisionSchema.safeParse(decision);
  if (!parsed.success) return null;
  return ruleDecisionReferences(parsed.data).filter(
    (reference) =>
      reference.type === RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
  ).length;
}

/**
 * Business purpose: Prove that database uniqueness metadata names only the partial-export idempotency columns.
 * Business rules:
 * - The field set must contain exactly requestId and idempotencyKey, independent of adapter ordering.
 * - Missing, duplicate, non-string or additional fields are not the export replay boundary.
 * Execution flow:
 * 1. Validate a two-element array.
 * 2. Compare its unique field set with the canonical composite columns.
 * Failure cases:
 * - Malformed or broader targets return false so their original persistence error propagates.
 * Side effects:
 * - None; this helper performs pure structural classification.
 */
function isExactExportIdempotencyFields(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 2) return false;
  // adapter-pg may preserve PostgreSQL identifier quotes in `constraint.fields`.
  // Strip only a complete, balanced identifier wrapper so malformed metadata
  // cannot cross the exact composite-constraint replay boundary.
  const fields = new Set<string>();
  for (const field of value as unknown[]) {
    if (typeof field !== "string") return false;
    fields.add(/^"[A-Za-z0-9_]+"$/.test(field) ? field.slice(1, -1) : field);
  }
  return (
    fields.size === 2 && fields.has("requestId") && fields.has("idempotencyKey")
  );
}

/**
 * Business purpose: Recognize the sole unique conflict that may safely converge to a committed export winner.
 * Business rules:
 * - The error must be Prisma P2002 for the exact requestId/idempotencyKey composite boundary.
 * - Compatibility target metadata and Prisma 7 adapter-pg nested metadata are accepted only on exact match.
 * Execution flow:
 * 1. Verify the stable Prisma error code.
 * 2. Check an exact column-array or generated constraint-name target.
 * 3. Check adapter-pg's UniqueConstraintViolation field set.
 * Failure cases:
 * - Other codes, malformed metadata and unrelated constraints return false and remain unmasked.
 * Side effects:
 * - None; classification does not query, retry or mutate persistence.
 */
function isRuleAuditExportIdempotencyRace(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const record = error as Record<string, unknown>;
  if (record.code !== "P2002") return false;
  const meta = record.meta;
  if (typeof meta !== "object" || meta === null) return false;
  const metaRecord = meta as Record<string, unknown>;
  const target = metaRecord.target;
  if (isExactExportIdempotencyFields(target)) return true;
  if (typeof target === "string") {
    // Accept only a balanced PostgreSQL identifier with an optional schema.
    // Removing quotes globally would turn malformed metadata into a false match.
    const constraintTargetPattern = new RegExp(
      `^(?:(?:"public"|public)\\.)?(?:"${RULE_AUDIT_EXPORT_IDEMPOTENCY_CONSTRAINT}"|${RULE_AUDIT_EXPORT_IDEMPOTENCY_CONSTRAINT})$`,
    );
    if (constraintTargetPattern.test(target)) {
      return true;
    }
  }
  const driverAdapterError = metaRecord.driverAdapterError;
  if (typeof driverAdapterError !== "object" || driverAdapterError === null)
    return false;
  const cause = (driverAdapterError as Record<string, unknown>).cause;
  if (typeof cause !== "object" || cause === null) return false;
  const causeRecord = cause as Record<string, unknown>;
  if (causeRecord.kind !== "UniqueConstraintViolation") return false;
  const constraint = causeRecord.constraint;
  if (typeof constraint !== "object" || constraint === null) return false;
  return isExactExportIdempotencyFields(
    (constraint as Record<string, unknown>).fields,
  );
}

@Injectable()
export class AssessmentRuleAuditService {
  private readonly logger = new Logger(AssessmentRuleAuditService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxRepository,
    private readonly support: AssessmentCaseSupport,
    private readonly auditWriter: AuditWriterService,
    private readonly manifests?: LegalDependencyManifestService,
  ) {}

  /**
   * Business purpose: Give an owner a complete, paged choice of pinned legal rules and current progress.
   * Business rules:
   * - The catalog uses the assessment's immutable pins.
   * Execution flow:
   * 1. Verify owner and ready pins.
   * 2. Read the ordered page, linked legal titles and qualifiers, rule investigation goals, and persisted request/decision state.
   * 3. Return original rule content with current selection and progress information.
   * Failure cases:
   * - Missing owner or pins fails closed with NOT_FOUND or PINS_NOT_READY.
   * Side effects:
   * - None; all data is read from canonical assessment tables.
   */
  async catalog(
    assessmentId: string,
    ownerId: string,
    correlationId: string,
    offset: number,
    limit: number,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const { assessment, domainCase, ruleSet } = await this.readyCase(
        tx,
        assessmentId,
        ownerId,
        correlationId,
      );
      // Serialize scope admission with Discovery start/settlement under the same case lock.
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM "AssessmentCase" WHERE "assessmentId" = ${assessmentId} FOR UPDATE`,
      );
      void assessment;
      const [total, rules, allItems, coverage, openRequests, latestRequest] =
        await Promise.all([
          tx.assessmentRule.count({ where: { ruleSetVersionId: ruleSet.id } }),
          tx.assessmentRule.findMany({
            where: { ruleSetVersionId: ruleSet.id },
            orderBy: [{ ordinal: "asc" }, { assessmentRuleId: "asc" }],
            skip: offset,
            take: limit,
            include: {
              legalRequirementLinks: {
                include: {
                  legalRequirement: {
                    include: {
                      provenance: {
                        orderBy: { ordinal: "asc" },
                        include: {
                          chunk: {
                            select: {
                              legalSourceVersionId: true,
                              documentId: true,
                              locator: true,
                              content: true,
                              contentSha256: true,
                              hierarchy: true,
                              sourceDocument: {
                                select: {
                                  id: true,
                                  legalSourceVersionId: true,
                                  documentId: true,
                                  title: true,
                                  sourceUrl: true,
                                  sourceSha256: true,
                                  sourceEffectStatus: true,
                                  effectiveDate: true,
                                  originalFileName: true,
                                  blobSha256: true,
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          }),
          // Why: Include each item's request status and revision so an unresolved rule from an earlier failed request keeps FAILED progress even after a separate rule runs later.
          // How: Query the owning request's status/revision alongside each item and pick the highest revision per rule below.
          // Invariant: Existing owner-scoped request boundaries and mocks omitting `request` continue to work safely.
          tx.assessmentRuleAuditItem.findMany({
            where: { request: { assessmentId } },
            select: {
              assessmentRuleId: true,
              request: { select: { status: true, requestRevision: true } },
            },
          }),
          tx.assessmentDecisionCoverage.findMany({
            where: { assessmentId },
            include: {
              currentDecision: {
                select: { state: true, compliance: true, decision: true },
              },
            },
          }),
          tx.assessmentHumanRequest.findMany({
            where: {
              assessmentId,
              status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
            },
            select: {
              assessmentRuleId: true,
              dependencies: { select: { assessmentRuleId: true } },
            },
          }),
          tx.assessmentRuleAuditRequest.findFirst({
            where: { assessmentId },
            orderBy: { requestRevision: "desc" },
            select: {
              requestId: true,
              status: true,
              rules: { select: { assessmentRuleId: true } },
            },
          }),
        ]);
      const memberships = await tx.ruleCatalogGroupMembership.findMany({
        where: {
          ruleSetVersionId: ruleSet.id,
          state: RULE_CATALOG_REVIEW_STATES.APPROVED,
        },
        orderBy: [{ ordinal: "asc" }, { assessmentRuleId: "asc" }],
      });
      const allRules = await tx.assessmentRule.findMany({
        where: { ruleSetVersionId: ruleSet.id },
        select: { assessmentRuleId: true, assessmentRuleVersion: true },
      });
      const byMembership = new Map(
        memberships.map((row) => [row.assessmentRuleId, row]),
      );
      const groupingComplete =
        allRules.length > 0 &&
        memberships.length === allRules.length &&
        allRules.every(
          (rule) =>
            byMembership.get(rule.assessmentRuleId)?.assessmentRuleVersion ===
            rule.assessmentRuleVersion,
        );
      // Grouping only organises the list: an unreviewed grouping still lists every pinned rule as a flat table
      // (Figma 76 has no group bands), and the group bands appear once the grouping is approved.
      const selectableTotal = total;
      const visibleRules = rules;
      const groups = groupingComplete
        ? [...new Set(memberships.map((row) => row.groupId))].map((groupId) => {
            const members = memberships.filter(
              (row) => row.groupId === groupId,
            );
            const first = members[0];
            return {
              groupId,
              taxonomyVersion: first.taxonomyVersion,
              nameEn: first.nameEn,
              nameVi: first.nameVi,
              descriptionEn: first.descriptionEn,
              descriptionVi: first.descriptionVi,
              count: members.length,
              ruleIds: members.map((row) => row.assessmentRuleId),
            };
          })
        : [];
      const selected = new Set(allItems.map((item) => item.assessmentRuleId));
      const latestIds = new Set(
        latestRequest?.rules.map((item) => item.assessmentRuleId) ?? [],
      );
      // Why: A rule that failed in an earlier request would appear QUEUED if later requests excluded it and lacked a per-rule request status lookup.
      // How: Track the status from the highest requestRevision each rule actually participated in, falling back to latestRequest for matching IDs.
      // Invariant: Only unresolved rules consult requestStatus in progressOf(); accepted RESULT_READY decisions are unaffected.
      const latestRuleRequestByRule = new Map<
        string,
        { status: string; requestRevision: number }
      >();
      for (const item of allItems as Array<{
        assessmentRuleId: string;
        request?: { status?: string; requestRevision?: number } | null;
      }>) {
        if (!item.request?.status) continue;
        const revision = item.request.requestRevision ?? 0;
        const previous = latestRuleRequestByRule.get(item.assessmentRuleId);
        if (!previous || revision >= previous.requestRevision) {
          latestRuleRequestByRule.set(item.assessmentRuleId, {
            status: item.request.status,
            requestRevision: revision,
          });
        }
      }
      const covered = new Map(
        coverage.map((row) => [row.assessmentRuleId, row]),
      );
      const waiting = new Set(
        openRequests.flatMap((row) => [
          row.assessmentRuleId,
          ...(row.dependencies?.map((d) => d.assessmentRuleId) ?? []),
        ]),
      );
      return ruleAuditCatalogSchema.parse({
        groups,
        groupingState: groupingComplete
          ? RULE_CATALOG_REVIEW_STATES.APPROVED
          : RULE_CATALOG_REVIEW_STATES.REVIEW_REQUIRED,
        excludedRuleCount: total - selectableTotal,
        assessmentId,
        auditMode: domainCase.auditMode,
        auditRevision: domainCase.auditRequestRevision,
        ruleSetVersionId: ruleSet.id,
        ruleSetDigest: ruleSet.ruleSetDigest,
        repositorySnapshotId: domainCase.repositorySnapshotId,
        repositoryCommit: domainCase.repositoryCommit,
        repositorySetDigest: domainCase.repositorySetDigest ?? undefined,
        latestRequestId: latestRequest?.requestId ?? null,
        latestRequestStatus: latestRequest?.status ?? null,
        total: selectableTotal,
        offset,
        nextOffset:
          offset + visibleRules.length < selectableTotal
            ? offset + visibleRules.length
            : null,
        rules: visibleRules.map((rule) => {
          const row = covered.get(rule.assessmentRuleId);
          const membership = byMembership.get(rule.assessmentRuleId);
          return {
            membership:
              groupingComplete && membership
                ? {
                    groupId: membership.groupId,
                    ordinal: membership.ordinal,
                    taxonomyVersion: membership.taxonomyVersion,
                    rationaleEn: membership.rationaleEn,
                    rationaleVi: membership.rationaleVi,
                    actor: membership.actor,
                    lifecycleStage: membership.lifecycleStage,
                    sourceReferences: membership.sourceReferences,
                  }
                : null,
            assessmentRuleId: rule.assessmentRuleId,
            assessmentRuleVersion: rule.assessmentRuleVersion,
            concept: rule.concept,
            summary: legalIntentForDisplay(
              rule.legalIntent,
              rule.legalRequirementLinks.map(
                (link) => link.legalRequirement.legalRequirementId,
              ),
            ),
            // Published context comes only from the pinned rule and its explicitly linked requirements.
            qualifiers: [
              ...new Set(
                rule.legalRequirementLinks.flatMap(({ legalRequirement }) =>
                  Array.isArray(legalRequirement.qualifiers)
                    ? legalRequirement.qualifiers.filter(
                        (value): value is string =>
                          typeof value === "string" && Boolean(value.trim()),
                      )
                    : [],
                ),
              ),
            ],
            investigationGoals:
              z
                .array(z.string())
                .safeParse(
                  (rule.contract as Prisma.JsonObject | null)
                    ?.investigationGoals,
                ).data ?? [],
            legalRequirements: rule.legalRequirementLinks.map((link) => ({
              legalRequirementId: link.legalRequirement.legalRequirementId,
              title: link.legalRequirement.title,
              sources: link.legalRequirement.provenance.map((source) => {
                const candidate =
                  source as unknown as Partial<PinnedProvenanceChunkInput>;
                if (
                  candidate.chunk?.sourceDocument &&
                  candidate.legalSourceVersionId &&
                  candidate.contentSha256
                ) {
                  return verifyAndProjectPinnedChunk(
                    candidate as PinnedProvenanceChunkInput,
                  );
                }
                return {
                  documentId: source.documentId,
                  locator: source.locator,
                };
              }),
            })),
            progress: progressOf({
              selected:
                domainCase.auditMode === ASSESSMENT_AUDIT_MODES.LEGACY_FULL ||
                selected.has(rule.assessmentRuleId),
              resolutionState: row?.resolutionState,
              decisionId: row?.currentDecisionId,
              decisionState: row?.currentDecision?.state,
              hasOpenRequest: waiting.has(rule.assessmentRuleId),
              requestStatus: latestIds.has(rule.assessmentRuleId)
                ? latestRequest?.status
                : latestRuleRequestByRule.get(rule.assessmentRuleId)?.status,
            }),
            decisionId:
              row?.currentDecision?.state ===
              ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED
                ? row.currentDecisionId
                : null,
            // The previous result and its evidence come only from a currently accepted decision.
            previousCompliance:
              row?.currentDecision?.state ===
              ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED
                ? (row.currentDecision.compliance ?? null)
                : null,
            evidenceCount:
              row?.currentDecision?.state ===
              ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED
                ? acceptedEvidenceCount(row.currentDecision.decision)
                : null,
          };
        }),
      });
    });
  }

  /**
   * Business purpose: Freeze a customer's exact audit choice and authorize one Root dispatch.
   * Business rules:
   * - Only the owner of a ready customer-selected assessment can start a nonempty, current, wholly pinned scope; one active request and one Root lease exist at a time.
   * - An active Discovery batch must settle before a new audit may be authorized; terminal failures remain recoverable by Root.
   * - A new scope may follow a COMPLETED, FAILED or CANCELLED request, so an abandoned failed run never forces a retry; it is superseded because retry only accepts the request bound to the current audit revision.
   * - Accepted decisions at the current case revision are reusable; older decisions require an exact complete dependency ledger so unrelated new facts do not force redundant assessment.
   * - A fresh audit reopens one selected rule while retaining its previous decision record and revision.
   * - Reassessment execution requires the legal projection reviewed by the customer; an ordinary audit can proceed without a projection.
   * Execution flow:
   * 1. Lock assessment and replay a matching idempotency key before comparing revisions.
   * 2. Validate the complete server catalog and reject duplicate, foreign or stale IDs.
   * 3. Select only dependency-safe reusable decisions, store immutable request/items, advance revision and enqueue its Root command atomically.
   * Failure cases:
   * - Conflicting replay, stale pins/revision, invalid lifecycle or scope aborts the transaction.
   * - Projection drift rejects planned execution before dispatch. Read failures on ordinary audits leave the dependency snapshot unknown.
   * Side effects:
   * - Writes request, new coverage, runtime target and transactional outbox once.
   * - Marks discovery runs with an expired worker lease FAILED so they stop blocking.
   */
  async submit(
    assessmentId: string,
    ownerId: string,
    correlationId: string,
    body: SubmitRuleAudit,
    options?: {
      legalEvaluationDate?: string;
      expectedLegalProjectionDigest?: string;
      expectedLegalLineage?: { baseRuleSetVersionId: string; digest: string };
    },
  ) {
    const digest = sha256Hex(canonicalJson(body));
    const legalEvaluationAt = options?.legalEvaluationDate
      ? new Date(`${options.legalEvaluationDate}T00:00:00.000Z`)
      : new Date();
    let legalManifests = new Map<string, LegalDependencyManifest>();
    if (!options?.expectedLegalProjectionDigest && this.manifests) {
      // Check the owner's pinned rule set before the potentially expensive best-effort snapshot, outside the write transaction.
      try {
        const owned = await this.prisma.assessment.findFirst({
          where: {
            id: assessmentId,
            ownerId,
            domainCase: { ruleSetVersionId: body.ruleSetVersionId },
          },
          select: { id: true },
        });
        if (owned)
          legalManifests = await this.manifests.build(this.prisma, {
            ruleSetVersionId: body.ruleSetVersionId,
            evaluatedAt: legalEvaluationAt,
            ...(body.scopeMode !== RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET
              ? {
                  ruleIds: body.rules.map(
                    ({ assessmentRuleId }) => assessmentRuleId,
                  ),
                }
              : {}),
          });
      } catch {
        this.logger.warn(
          "Legal dependency snapshot unavailable for rule audit submission",
        );
      }
    }
    const requestId = await this.prisma.$transaction(async (tx) => {
      // Scoped row lock with ownerId prevents Cross-Tenant Row-Lock DoS (BOLA) during rule audit submission.
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM "Assessment" WHERE "id" = ${assessmentId} AND "ownerId" = ${ownerId} FOR UPDATE`,
      );
      const { assessment, domainCase, ruleSet } = await this.readyCase(
        tx,
        assessmentId,
        ownerId,
        correlationId,
      );
      if (
        domainCase.auditMode !== AssessmentAuditMode.CUSTOMER_SELECTED ||
        assessment.lifecycleState !== ASSESSMENT_LIFECYCLE_STATES.ACTIVE
      )
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.NOT_ACTIVE,
          correlationId,
          { status: HttpStatus.CONFLICT },
        );
      const replay = await tx.assessmentRuleAuditRequest.findUnique({
        where: {
          assessmentId_idempotencyKey: {
            assessmentId,
            idempotencyKey: body.idempotencyKey,
          },
        },
      });
      if (replay) {
        if (replay.requestDigest !== digest)
          throw problemException(
            ASSESSMENT_DOMAIN_ERROR_CODES.IDEMPOTENCY_CONFLICT,
            correlationId,
            { status: HttpStatus.CONFLICT },
          );
        return replay.requestId;
      }
      if (
        domainCase.auditRequestRevision !== body.expectedAuditRevision ||
        ruleSet.id !== body.ruleSetVersionId ||
        ruleSet.ruleSetDigest !== body.ruleSetDigest ||
        domainCase.repositorySnapshotId !== body.repositorySnapshotId ||
        !pinnedRepositorySetMatches(body, domainCase)
      )
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.DECISION_REVISION_STALE,
          correlationId,
          { status: HttpStatus.CONFLICT },
        );
      const previous = await tx.assessmentRuleAuditRequest.findFirst({
        where: { assessmentId },
        orderBy: { requestRevision: "desc" },
        select: { status: true },
      });
      // A COMPLETED, FAILED or CANCELLED request no longer blocks a new scope; an active one still does.
      if (!ruleAuditAllowsNewRequest(previous?.status))
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.NOT_ACTIVE,
          correlationId,
          { status: HttpStatus.CONFLICT },
        );
      const catalog = await tx.assessmentRule.findMany({
        where: { ruleSetVersionId: ruleSet.id },
        orderBy: [{ ordinal: "asc" }, { assessmentRuleId: "asc" }],
        select: { assessmentRuleId: true, assessmentRuleVersion: true },
      });
      const byId = new Map(
        catalog.map((rule) => [rule.assessmentRuleId, rule]),
      );
      // Grouping is presentation only: the exact rule ids and versions below are the authority, so an
      // unreviewed grouping no longer blocks a selected-rule audit.
      const chosen =
        body.scopeMode === RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET
          ? catalog
          : body.rules;
      const ids = new Set(chosen.map((rule) => rule.assessmentRuleId));
      if (
        catalog.length === 0 ||
        chosen.length === 0 ||
        ids.size !== chosen.length ||
        // Fresh intent applies to one pinned rule and never resets a full audit.
        (body.forceFresh &&
          (body.scopeMode !== RULE_AUDIT_SCOPE_MODES.SELECTED_RULES ||
            chosen.length !== 1)) ||
        (body.scopeMode === RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET &&
          body.rules.length !== 0) ||
        chosen.some(
          (rule) =>
            byId.get(rule.assessmentRuleId)?.assessmentRuleVersion !==
            rule.assessmentRuleVersion,
        )
      )
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
          correlationId,
          { status: HttpStatus.UNPROCESSABLE_ENTITY },
        );
      const runtime = await tx.assessmentRuntime.findUniqueOrThrow({
        where: { assessmentId },
      });
      if (
        runtime.leaseToken ||
        runtime.executionState === AGENT_EXECUTION_STATES.RUNNING
      )
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.EXECUTION_LEASE_HELD,
          correlationId,
          { status: HttpStatus.CONFLICT },
        );
      // Why: Fail fast with 402 PAYMENT_REQUIRED when a customer has zero tokens/credits before enqueueing Root work.
      // How: Verify spendable owner balance after replay/lifecycle/lease checks and before persisting the audit request.
      // Invariant: Empty customer wallets never enqueue a QUEUED audit run that immediately stalls downstream.
      await assertOwnerHasSpendableBillingBalanceInTx(tx, {
        ownerId,
        correlationId,
      });
      const nextRevision = domainCase.auditRequestRevision + 1;
      const id = randomUUID();
      if (options?.expectedLegalProjectionDigest) {
        // An incremental audit checks the full target projection under the legal source lock before Root can be queued.
        let currentProjection: string | undefined;
        try {
          if (this.manifests) {
            legalManifests = await this.manifests.build(tx, {
              ruleSetVersionId: ruleSet.id,
              evaluatedAt: legalEvaluationAt,
              lockLegalProjection: true,
            });
            currentProjection = projectReassessmentLaw(
              legalEvaluationAt,
              legalManifests,
            );
          }
        } catch {
          this.logger.warn(
            "Unable to verify the planned legal projection for reassessment audit",
          );
        }
        if (currentProjection !== options.expectedLegalProjectionDigest) {
          throw reassessmentLegalProjectionChanged(correlationId);
        }
        if (options.expectedLegalLineage) {
          // Recheck reviewer decisions under the same fence before admitting Root work for the frozen scope.
          await assertReassessmentLineage(tx, {
            baseRuleSetVersionId:
              options.expectedLegalLineage.baseRuleSetVersionId,
            targetRuleSetVersionId: ruleSet.id,
            digest: options.expectedLegalLineage.digest,
            correlationId,
          });
        }
      }
      const currentCoverage = await tx.assessmentDecisionCoverage.findMany({
        where: {
          assessmentId,
          assessmentRuleId: { in: chosen.map((rule) => rule.assessmentRuleId) },
        },
        include: {
          currentDecision: {
            include: {
              evidenceDependencies: { select: { evidenceId: true } },
              factDependencies: { select: { factId: true } },
            },
          },
        },
      });
      // The shared origin reader handles both original agent decisions and the first audit of a seeded decision.
      const historical =
        legalManifests.size > 0
          ? await loadDecisionLegalManifests(tx, {
              assessmentId,
              ownerId,
              decisions: currentCoverage.flatMap(({ currentDecision }) =>
                currentDecision ? [currentDecision] : [],
              ),
            })
          : new Map<string, LegalDependencyManifest>();
      const changedLegalCoverage = currentCoverage.filter(
        ({ assessmentRuleId, currentDecision, resolutionState }) => {
          if (resolutionState !== DECISION_RESOLUTION_STATES.RESOLVED)
            return false;
          const target = legalManifests.get(assessmentRuleId);
          const previous = currentDecision
            ? historical.get(currentDecision.decisionId)
            : null;
          return (
            target?.completeness === LEGAL_DEPENDENCY_COMPLETENESS.UNRESOLVED ||
            Boolean(
              previous &&
              target?.completeness === LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE &&
              previous.dependencyDigest !== target.dependencyDigest,
            )
          );
        },
      );
      const changedLegalIds = new Set(
        changedLegalCoverage.map(({ assessmentRuleId }) => assessmentRuleId),
      );
      if (changedLegalIds.size > 0) {
        // Root and completion read coverage as well as audit items, so known legal drift invalidates resolved coverage atomically.
        await tx.assessmentDecisionCoverage.updateMany({
          where: {
            assessmentId,
            assessmentRuleId: { in: [...changedLegalIds] },
            resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
          },
          data: { resolutionState: DECISION_RESOLUTION_STATES.INVALIDATED },
        });
      }
      if (body.forceFresh) {
        // PostgreSQL only allows RESOLVED -> INVALIDATED. Root's existing
        // investigation flow advances INVALIDATED -> INVESTIGATING before
        // accepting a replacement; retain the previous decision and revision.
        await tx.assessmentDecisionCoverage.updateMany({
          where: {
            assessmentId,
            assessmentRuleId: chosen[0].assessmentRuleId,
            resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
          },
          data: { resolutionState: DECISION_RESOLUTION_STATES.INVALIDATED },
        });
      }
      const reusable = new Map(
        currentCoverage.flatMap((row) => {
          const decision = row.currentDecision;
          const parsed = decision
            ? ruleDecisionSchema.safeParse(decision.decision)
            : null;
          const supportedCaseRevision =
            decision?.caseRevision === domainCase.caseRevision ||
            (decision != null &&
              decision.caseRevision < domainCase.caseRevision &&
              parsed?.success === true &&
              decisionDependencyGraphIsComplete(parsed.data, decision));
          return !body.forceFresh &&
            row.resolutionState === DECISION_RESOLUTION_STATES.RESOLVED &&
            !changedLegalIds.has(row.assessmentRuleId) &&
            row.assessmentRuleVersion ===
              byId.get(row.assessmentRuleId)?.assessmentRuleVersion &&
            decision?.state === ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED &&
            supportedCaseRevision &&
            pinnedRepositorySetMatches(decision, domainCase) &&
            decision.ruleSetVersionId === ruleSet.id
            ? [[row.assessmentRuleId, decision.decisionId] as const]
            : [];
        }),
      );
      await tx.assessmentRuleAuditRequest.create({
        data: {
          requestId: id,
          assessmentId,
          requestRevision: nextRevision,
          idempotencyKey: body.idempotencyKey,
          requestDigest: digest,
          scopeMode: body.scopeMode,
          ruleSetVersionId: ruleSet.id,
          ruleSetDigest: ruleSet.ruleSetDigest,
          repositorySnapshotId: domainCase.repositorySnapshotId,
          repositoryCommit: domainCase.repositoryCommit,
          repositorySetDigest: domainCase.repositorySetDigest,
          legalEvaluationAt,
          rules: {
            create: chosen.map((rule, ordinal) => ({
              ...rule,
              ordinal,
              reusedDecisionId: reusable.get(rule.assessmentRuleId) ?? null,
              legalDependencyDigest:
                legalManifests.get(rule.assessmentRuleId)?.dependencyDigest ??
                null,
              legalDependencyManifest:
                legalManifests.get(rule.assessmentRuleId) ?? Prisma.DbNull,
            })),
          },
        },
      });
      await tx.assessmentDecisionCoverage.createMany({
        data: chosen.map((rule) => ({
          assessmentId,
          ruleSetVersionId: ruleSet.id,
          ...rule,
        })),
        skipDuplicates: true,
      });
      await tx.assessmentCase.update({
        where: { assessmentId },
        data: { auditRequestRevision: nextRevision },
      });
      await tx.assessmentRuntime.update({
        where: { assessmentId },
        data: {
          currentAuditRequestId: id,
          currentExecutionId: null,
          checkpointId: null,
          executionState: AGENT_EXECUTION_STATES.QUEUED,
        },
      });
      await this.outbox.enqueue(
        buildOutboxMessageInput({
          aggregateType: OUTBOX_AGGREGATE_TYPES.assessment,
          aggregateId: assessmentId,
          assessmentId,
          eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
          correlationId,
          causationId: correlationId,
          actor: ORCHESTRATOR,
          result: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
          redactionStatus: AUDIT_REDACTION_STATUSES.none,
          idempotencyKey: `rule-audit:${id}:start`,
          payload: { assessmentId, auditRequestId: id },
        }),
        tx,
      );
      return id;
    });
    return this.request(assessmentId, ownerId, correlationId, requestId);
  }

  /**
   * Business purpose: Resume one failed frozen audit without selecting more rules or losing its checkpoint.
   * Business rules:
   * - Only the owner can retry the current failed request; replaying its retry key is read-only.
   * - Reconciliation must finish before retrying an interrupted paid execution, with a bound checkpoint for the retry.
   * Execution flow:
   * 1. Lock and verify the assessment, request, current revision, pins and released lease.
   * 2. Move the request back to QUEUED and enqueue one Root command with a stable retry key.
   * Failure cases:
   * - A different scope, active worker, stale pins, unresolved billing or missing required checkpoint rejects transactionally.
   * Side effects:
   * - Updates the request retry journal and writes one transactional outbox command.
   */
  async retry(
    assessmentId: string,
    ownerId: string,
    correlationId: string,
    requestId: string,
    idempotencyKey: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      // Scoped row lock with ownerId prevents Cross-Tenant Row-Lock DoS (BOLA) during rule audit retry.
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM "Assessment" WHERE "id" = ${assessmentId} AND "ownerId" = ${ownerId} FOR UPDATE`,
      );
      const { assessment, domainCase, ruleSet } = await this.readyCase(
        tx,
        assessmentId,
        ownerId,
        correlationId,
      );
      const request = await tx.assessmentRuleAuditRequest.findUnique({
        where: { requestId },
      });
      if (!request || request.assessmentId !== assessmentId)
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.RUNTIME_NOT_FOUND,
          correlationId,
          { status: HttpStatus.NOT_FOUND },
        );
      if (request.lastRetryKey === idempotencyKey) return;
      const runtime = await tx.assessmentRuntime.findUniqueOrThrow({
        where: { assessmentId },
      });
      if (
        assessment.lifecycleState !== ASSESSMENT_LIFECYCLE_STATES.ACTIVE ||
        request.status !== RULE_AUDIT_STATUSES.FAILED ||
        runtime.executionState !== AGENT_EXECUTION_STATES.FAILED ||
        runtime.leaseToken ||
        runtime.currentAuditRequestId !== requestId ||
        request.requestRevision !== domainCase.auditRequestRevision ||
        request.ruleSetVersionId !== ruleSet.id ||
        request.ruleSetDigest !== ruleSet.ruleSetDigest ||
        request.repositorySnapshotId !== domainCase.repositorySnapshotId ||
        !pinnedRepositorySetMatches(request, domainCase)
      )
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.NOT_ACTIVE,
          correlationId,
          { status: HttpStatus.CONFLICT },
        );
      // Billing admissions belong to the failed execution, not to the latest
      // request in another scope. Keep the audit failed until authoritative
      // reconciliation clears all unsettled attempts from that execution.
      if (runtime.currentExecutionId) {
        const blocking = await tx.billableInvocationAdmission.findFirst({
          where: {
            assessmentId,
            runId: runtime.currentExecutionId,
            OR: [
              {
                state: {
                  in: [
                    ADMISSION_STATES.ADMITTED,
                    ADMISSION_STATES.IN_FLIGHT,
                    ADMISSION_STATES.OUTCOME_UNKNOWN,
                    ADMISSION_STATES.DISPATCH_UNKNOWN,
                    ADMISSION_STATES.USAGE_PENDING,
                    ADMISSION_STATES.PRICING_PENDING,
                    ADMISSION_STATES.BILLING_INTEGRITY_REVIEW,
                  ],
                },
              },
              {
                reconciliationState: {
                  in: [
                    RECONCILIATION_CASE_STATES.OPEN,
                    RECONCILIATION_CASE_STATES.EVIDENCE_PENDING,
                    RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW,
                    RECONCILIATION_CASE_STATES.ESCALATED,
                  ],
                },
              },
            ],
          },
          select: { id: true },
        });
        if (blocking) {
          throw problemException(
            BILLING_ERROR_CODES.reconciliationCaseInvalidState,
            correlationId,
            { status: HttpStatus.CONFLICT },
          );
        }
        // A reconciled invocation can continue only from its existing selected
        // audit checkpoint. Match the completed turn before queueing so claim
        // cannot silently fall back to starting a fresh graph.
        const reconciled = await tx.billableInvocationAdmission.findFirst({
          where: {
            assessmentId,
            runId: runtime.currentExecutionId,
            reconciliationCaseId: { not: null },
          },
          select: { id: true },
        });
        if (reconciled) {
          const turn =
            runtime.checkpointId &&
            (await tx.assessmentRuntimeTurn.findFirst({
              where: {
                id: runtime.currentExecutionId,
                assessmentId,
                threadId: runtime.threadId,
                boundary: ASSESSMENT_ROOT_BOUNDARY,
                state: ASSESSMENT_RUNTIME_CONTROL_STATES.completed,
                AND: [
                  {
                    contextJson: {
                      path: ["auditRequestId"],
                      equals: requestId,
                    },
                  },
                  {
                    contextJson: {
                      path: ["checkpointThreadId"],
                      equals: requestId,
                    },
                  },
                  {
                    checkpointJson: {
                      path: ["checkpointId"],
                      equals: runtime.checkpointId,
                    },
                  },
                ],
              },
              select: { id: true },
            }));
          if (!turn) {
            throw problemException(
              ASSESSMENT_DOMAIN_ERROR_CODES.CHECKPOINT_INVALID,
              correlationId,
              { status: HttpStatus.CONFLICT },
            );
          }
        }
      }
      // Enforce the same spendable balance guard when retrying a failed selected-rule audit.
      await assertOwnerHasSpendableBillingBalanceInTx(tx, {
        ownerId,
        correlationId,
      });
      await tx.assessmentRuleAuditRequest.update({
        where: { requestId },
        data: {
          status: RULE_AUDIT_STATUSES.QUEUED,
          lastRetryKey: idempotencyKey,
          retryAttempt: { increment: 1 },
        },
      });
      await this.outbox.enqueue(
        buildOutboxMessageInput({
          aggregateType: OUTBOX_AGGREGATE_TYPES.assessment,
          aggregateId: assessmentId,
          assessmentId,
          eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
          correlationId,
          causationId: correlationId,
          actor: ORCHESTRATOR,
          result: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
          redactionStatus: AUDIT_REDACTION_STATUSES.none,
          idempotencyKey: `rule-audit:${requestId}:retry:${idempotencyKey}`,
          payload: { assessmentId, auditRequestId: requestId },
        }),
        tx,
      );
    });
    return this.request(assessmentId, ownerId, correlationId, requestId);
  }

  /**
   * Business purpose: Explain why a queued audit has not started Root.
   * Business rules:
   * - Only the latest Root command with the exact owner-authorized request binding is eligible.
   * - Transport publication is not worker receipt; a reserved slot is not rule investigation.
   * Execution flow:
   * 1. Read the latest command, admission receipt and unreleased slot.
   * 2. Verify membership and project its durable transport stage.
   * Failure cases:
   * - Missing or inconsistent bookkeeping returns unavailable; terminal delivery is blocked.
   * Side effects:
   * - Read-only diagnostic; does not dispatch, retry or change leases.
   */
  private async queuedDispatchState(assessmentId: string, requestId: string) {
    const command = await this.prisma.outboxMessage.findFirst({
      where: {
        aggregateType: OUTBOX_AGGREGATE_TYPES.assessment,
        aggregateId: assessmentId,
        eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        status: true,
        payload: true,
        rootAdmissionRequest: {
          select: {
            deliveredAt: true,
            completedAt: true,
            slots: {
              where: { releasedAt: null },
              select: { runId: true },
              take: 1,
            },
          },
        },
      },
    });
    if (
      !command ||
      (command.payload as Prisma.JsonObject | null)?.auditRequestId !==
        requestId
    )
      return RULE_AUDIT_DISPATCH_STATES.UNAVAILABLE;
    const admission = command.rootAdmissionRequest;
    if (admission?.slots.length) return RULE_AUDIT_DISPATCH_STATES.STARTING;
    if (
      command.status === OutboxStatus.DLQ ||
      command.status === OutboxStatus.CANCELLED
    )
      return RULE_AUDIT_DISPATCH_STATES.BLOCKED;
    if (admission?.completedAt) return RULE_AUDIT_DISPATCH_STATES.UNAVAILABLE;
    if (admission?.deliveredAt)
      return RULE_AUDIT_DISPATCH_STATES.WAITING_FOR_CAPACITY;
    if (command.status === OutboxStatus.PUBLISHED)
      return RULE_AUDIT_DISPATCH_STATES.WAITING_FOR_WORKER;
    return RULE_AUDIT_DISPATCH_STATES.WAITING_FOR_DISPATCH;
  }

  /**
   * Business purpose: Return durable selected-scope progress, including results already accepted while siblings work.
   * Business rules:
   * - Read is owner-scoped and counts only members of this immutable request.
   * Execution flow:
   * 1. Load request, its items, current coverage and human requests.
   * 2. Project each item's current state and count ready decisions.
   * Failure cases:
   * - Missing or foreign request returns NOT_FOUND without revealing membership.
   * Side effects:
   * - None; read-only authoritative projection.
   */
  async request(
    assessmentId: string,
    ownerId: string,
    correlationId: string,
    requestId: string,
  ) {
    const row = await this.prisma.assessmentRuleAuditRequest.findUnique({
      where: { requestId },
      include: {
        assessmentCase: { include: { assessment: true } },
        rules: { orderBy: { ordinal: "asc" } },
      },
    });
    if (
      !row ||
      row.assessmentId !== assessmentId ||
      row.assessmentCase.assessment.ownerId !== ownerId
    )
      throw problemException(
        ASSESSMENT_DOMAIN_ERROR_CODES.RUNTIME_NOT_FOUND,
        correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    const [
      totalPinned,
      coverage,
      openRequests,
      requestDecisions,
      earlierDecisions,
    ] = await Promise.all([
      this.prisma.assessmentRule.count({
        where: { ruleSetVersionId: row.ruleSetVersionId },
      }),
      this.prisma.assessmentDecisionCoverage.findMany({
        where: {
          assessmentId,
          assessmentRuleId: {
            in: row.rules.map((rule) => rule.assessmentRuleId),
          },
        },
        include: { currentDecision: { select: { state: true } } },
      }),
      this.prisma.assessmentHumanRequest.findMany({
        where: {
          assessmentId,
          status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
        },
        select: {
          assessmentRuleId: true,
          dependencies: { select: { assessmentRuleId: true } },
        },
      }),
      this.prisma.assessmentRuleDecision.findMany({
        where: { auditRequestId: requestId },
        orderBy: { decisionRevision: "desc" },
        select: { assessmentRuleId: true, decisionId: true, state: true },
      }),
      // The verdict each rule held before this request started (Figma 77 "Previous result").
      this.prisma.assessmentRuleDecision.findMany({
        where: {
          assessmentId,
          assessmentRuleId: {
            in: row.rules.map((rule) => rule.assessmentRuleId),
          },
          createdAt: { lt: row.requestedAt },
          NOT: { auditRequestId: requestId },
        },
        orderBy: { decisionRevision: "desc" },
        select: { assessmentRuleId: true, compliance: true },
      }),
    ]);
    const byId = new Map(coverage.map((item) => [item.assessmentRuleId, item]));
    const decided = new Map<string, (typeof requestDecisions)[number]>();
    for (const decision of requestDecisions)
      if (!decided.has(decision.assessmentRuleId))
        decided.set(decision.assessmentRuleId, decision);
    const previousByRule = new Map<string, string | null>();
    for (const earlier of earlierDecisions)
      if (!previousByRule.has(earlier.assessmentRuleId))
        previousByRule.set(earlier.assessmentRuleId, earlier.compliance);
    const waiting = new Set(
      openRequests.flatMap((item) => [
        item.assessmentRuleId,
        ...(item.dependencies?.map((d) => d.assessmentRuleId) ?? []),
      ]),
    );
    const rules = row.rules.map((item) => {
      const current = byId.get(item.assessmentRuleId);
      const own = decided.get(item.assessmentRuleId);
      const decisionId = own?.decisionId ?? item.reusedDecisionId;
      const isCurrent = Boolean(
        decisionId && current?.currentDecisionId === decisionId,
      );
      const progress = progressOf({
        selected: true,
        resolutionState:
          decisionId && !isCurrent
            ? DECISION_RESOLUTION_STATES.INVALIDATED
            : current?.resolutionState,
        decisionId: isCurrent ? decisionId : null,
        decisionState: isCurrent ? current?.currentDecision?.state : null,
        hasOpenRequest: waiting.has(item.assessmentRuleId),
        requestStatus: row.status,
      });
      return {
        assessmentRuleId: item.assessmentRuleId,
        assessmentRuleVersion: item.assessmentRuleVersion,
        ordinal: item.ordinal,
        progress,
        decisionId:
          progress === RULE_AUDIT_PROGRESS_STATES.RESULT_READY
            ? decisionId
            : null,
        previousCompliance: previousByRule.get(item.assessmentRuleId) ?? null,
      };
    });
    return ruleAuditRequestViewSchema.parse({
      requestId: row.requestId,
      assessmentId,
      requestRevision: row.requestRevision,
      scopeMode: row.scopeMode,
      status: row.status,
      dispatchState:
        row.status === RULE_AUDIT_STATUSES.QUEUED
          ? await this.queuedDispatchState(assessmentId, requestId)
          : undefined,
      ruleSetVersionId: row.ruleSetVersionId,
      ruleSetDigest: row.ruleSetDigest,
      repositorySnapshotId: row.repositorySnapshotId,
      repositoryCommit: row.repositoryCommit,
      repositorySetDigest: row.repositorySetDigest ?? undefined,
      requestedAt: row.requestedAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
      totalPinned,
      requested: rules.length,
      ready: rules.filter(
        (rule) => rule.progress === RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
      ).length,
      notRequested: Math.max(0, totalPinned - rules.length),
      rules,
    });
  }

  /**
   * Business purpose: Freeze only currently accepted selected-rule results in a labelled partial export.
   * Business rules:
   * - Export is owner-scoped, idempotent and includes no pending, invalidated, dependency-incomplete historical, or unrequested verdict.
   * - Only the exact requestId/idempotencyKey P2002 may converge to a committed winner after rollback.
   * Execution flow:
   * 1. Verify request ownership and return an existing export for the same key.
   * 2. Revalidate each available decision against current pins, facts and evidence.
   * 3. Persist one immutable JSON snapshot with exact decision revisions and legal basis.
   * 4. If the exact unique race loses, reload owner-scoped winner metadata outside the failed transaction.
   * Failure cases:
   * - No valid result or invalid pins rejects without creating an empty report.
   * - Wrong/malformed unique metadata or a missing committed winner rethrows the original persistence error.
   * Side effects:
   * - Creates one immutable database export; replay performs one metadata-only read and no duplicate write.
   */
  async createExport(
    assessmentId: string,
    ownerId: string,
    correlationId: string,
    requestId: string,
    idempotencyKey: string,
  ) {
    const transaction = this.prisma.$transaction(async (tx) => {
      const { domainCase, ruleSet } = await this.readyCase(
        tx,
        assessmentId,
        ownerId,
        correlationId,
      );
      const request = await tx.assessmentRuleAuditRequest.findUnique({
        where: { requestId },
        include: { rules: { orderBy: { ordinal: "asc" } } },
      });
      if (!request || request.assessmentId !== assessmentId)
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.RUNTIME_NOT_FOUND,
          correlationId,
          { status: HttpStatus.NOT_FOUND },
        );
      const existing = await tx.assessmentRuleAuditExport.findUnique({
        where: { requestId_idempotencyKey: { requestId, idempotencyKey } },
      });
      if (existing)
        return ruleAuditExportMetadataSchema.parse({
          exportId: existing.exportId,
          requestId,
          contentSha256: existing.contentSha256,
          createdAt: existing.createdAt.toISOString(),
        });
      if (
        request.ruleSetVersionId !== ruleSet.id ||
        request.ruleSetDigest !== ruleSet.ruleSetDigest ||
        request.repositorySnapshotId !== domainCase.repositorySnapshotId ||
        !pinnedRepositorySetMatches(request, domainCase)
      )
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.PINS_NOT_READY,
          correlationId,
          { status: HttpStatus.CONFLICT },
        );
      const pins = await this.support.loadPins(tx, assessmentId, correlationId);
      const pinnedRules = await tx.assessmentRule.findMany({
        where: {
          ruleSetVersionId: ruleSet.id,
          assessmentRuleId: {
            in: request.rules.map((rule) => rule.assessmentRuleId),
          },
        },
        include: {
          legalRequirementLinks: {
            include: {
              legalRequirement: { include: { provenance: true } },
            },
          },
        },
      });
      const legalById = new Map(
        pinnedRules.map((rule) => [rule.assessmentRuleId, rule]),
      );
      const results: RuleAuditExport["results"] = [];
      for (const item of request.rules) {
        const coverage = await tx.assessmentDecisionCoverage.findUnique({
          where: {
            assessmentId_assessmentRuleId: {
              assessmentId,
              assessmentRuleId: item.assessmentRuleId,
            },
          },
          include: {
            currentDecision: {
              include: {
                evidenceDependencies: { select: { evidenceId: true } },
                factDependencies: { select: { factId: true } },
              },
            },
          },
        });
        const record = coverage?.currentDecision;
        if (
          record?.auditRequestId !== requestId &&
          record?.decisionId !== item.reusedDecisionId
        )
          continue;
        if (
          coverage?.resolutionState !== DECISION_RESOLUTION_STATES.RESOLVED ||
          record?.state !== ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED ||
          record.caseRevision > pins.caseRevision ||
          !pinnedRepositorySetMatches(record, {
            ...pins,
            repositoryCount: pins.repositories.length,
          }) ||
          record.assessmentRuleVersion !== item.assessmentRuleVersion
        )
          continue;
        const parsed = ruleDecisionSchema.safeParse(record.decision);
        if (
          !parsed.success ||
          parsed.data.assessmentRuleId !== item.assessmentRuleId
        )
          continue;
        const historicalDependencyGraphComplete =
          record.caseRevision < pins.caseRevision &&
          decisionDependencyGraphIsComplete(parsed.data, record);
        if (
          record.caseRevision < pins.caseRevision &&
          !historicalDependencyGraphComplete
        )
          continue;
        const context = await this.support.buildValidationContext(tx, {
          assessmentId,
          pins,
          decision: parsed.data,
        });
        if (
          validateRuleDecision(parsed.data, {
            ...context,
            allowHistoricalCaseRevision: historicalDependencyGraphComplete,
          }).length > 0
        )
          continue;
        const legal = legalById.get(item.assessmentRuleId);
        if (!legal) continue;
        const references = [
          ...parsed.data.references,
          ...parsed.data.criteria.flatMap((criterion) => criterion.references),
          ...(parsed.data.applicabilityBasis ?? []).flatMap(
            (basis) => basis.references,
          ),
        ];
        const citedEvidence = new Set(
          references.flatMap((reference) =>
            reference.type === RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE
              ? [reference.evidenceId]
              : [],
          ),
        );
        results.push({
          assessmentRuleId: item.assessmentRuleId,
          assessmentRuleVersion: item.assessmentRuleVersion,
          decisionId: record.decisionId,
          decisionRevision: record.decisionRevision,
          decision: parsed.data,
          evidence: [...context.evidence.entries()]
            .filter(([evidenceId]) => citedEvidence.has(evidenceId))
            .map(([evidenceId, source]) => ({
              evidenceId,
              type: source.type,
              repositoryCommit: source.repositoryCommit,
              repositoryKey: source.repositoryKey ?? null,
              payload: source.payload,
            })),
          legalBasis: {
            concept: legal.concept,
            legalIntent: legal.legalIntent,
            legalRequirements: legal.legalRequirementLinks.map((link) => ({
              legalRequirementId: link.legalRequirement.legalRequirementId,
              title: link.legalRequirement.title,
              sources: link.legalRequirement.provenance.map((source) => ({
                documentId: source.documentId,
                locator: source.locator,
              })),
            })),
          },
        });
      }
      if (results.length === 0)
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.COMPLETION_GATE_BLOCKED,
          correlationId,
          { status: HttpStatus.CONFLICT },
        );
      const totalPinned = await tx.assessmentRule.count({
        where: { ruleSetVersionId: ruleSet.id },
      });
      const exportId = randomUUID();
      const now = new Date();
      const content = ruleAuditExportSchema.parse({
        schemaVersion: RULE_AUDIT_EXPORT_SCHEMA_VERSION,
        kind: RULE_AUDIT_EXPORT_KINDS.PARTIAL_SELECTED_RULE_AUDIT,
        exportId,
        requestId,
        assessmentId,
        requestRevision: request.requestRevision,
        ruleSetVersionId: request.ruleSetVersionId,
        ruleSetDigest: request.ruleSetDigest,
        repositorySnapshotId: request.repositorySnapshotId,
        repositoryCommit: request.repositoryCommit,
        repositorySetDigest: request.repositorySetDigest ?? undefined,
        repositories: pins.repositories.map((pin) => ({
          repositoryKey: pin.repositoryKey,
          repositoryFullName: pin.repositoryFullName,
          repositoryCommit: pin.repositoryCommit,
          sourcePathPrefix: pin.sourcePathPrefix,
        })),
        requestedRuleIds: request.rules.map((rule) => rule.assessmentRuleId),
        includedRuleIds: results.map((item) => item.assessmentRuleId),
        notRequestedRuleCount: Math.max(0, totalPinned - request.rules.length),
        exportedAt: now.toISOString(),
        results,
      });
      const contentSha256 = sha256Hex(canonicalJson(content));
      await tx.assessmentRuleAuditExport.create({
        data: {
          exportId,
          requestId,
          assessmentId,
          idempotencyKey,
          contentSha256,
          content: content as Prisma.InputJsonValue,
          createdAt: now,
        },
      });
      return ruleAuditExportMetadataSchema.parse({
        exportId,
        requestId,
        contentSha256,
        createdAt: now.toISOString(),
      });
    });
    try {
      return await transaction;
    } catch (error) {
      if (!isRuleAuditExportIdempotencyRace(error)) throw error;
      // PostgreSQL resolves the unique conflict only after the winning transaction
      // commits. Reload through the root client because the losing transaction is rolled back.
      const winner = await this.prisma.assessmentRuleAuditExport.findFirst({
        // The rollback ends the earlier authorization boundary. Rebind the
        // aggregate and owner here, and never hydrate the sensitive JSON body.
        where: {
          assessmentId,
          requestId,
          idempotencyKey,
          request: {
            assessmentId,
            assessmentCase: { assessment: { ownerId } },
          },
        },
        select: {
          exportId: true,
          requestId: true,
          contentSha256: true,
          createdAt: true,
        },
      });
      if (!winner) throw error;
      return ruleAuditExportMetadataSchema.parse({
        exportId: winner.exportId,
        requestId: winner.requestId,
        contentSha256: winner.contentSha256,
        createdAt: winner.createdAt.toISOString(),
      });
    }
  }

  /**
   * Business purpose: Download a privacy-safe copy of the immutable partial export created by the owner.
   * Business rules:
   * - Export identity, request ownership, schema and content checksum must match.
   * - Validate the original first, then hash the redacted public copy.
   * Execution flow:
   * 1. Load the owner-bound export and validate its stored payload.
   * 2. Recalculate checksum and persist the owner-bound business audit receipt.
   * 3. Return canonical JSON bytes only after the receipt is durable.
   * Failure cases:
   * - Foreign, missing or tampered exports fail closed; audit unavailability returns safe 503 without bytes.
   * Side effects:
   * - Writes one sanitized canonical AuditEvent before returning immutable export bytes.
   */
  async downloadExport(
    assessmentId: string,
    ownerId: string,
    correlationId: string,
    requestId: string,
    exportId: string,
  ) {
    const row = await this.prisma.assessmentRuleAuditExport.findFirst({
      // Scope every identity and owner at the database boundary so a foreign
      // export is never hydrated before BOLA rejection.
      where: {
        exportId,
        assessmentId,
        requestId,
        request: {
          assessmentCase: { assessment: { ownerId } },
        },
      },
      include: {
        request: {
          include: { assessmentCase: { include: { assessment: true } } },
        },
      },
    });
    if (!row)
      throw problemException(
        ASSESSMENT_DOMAIN_ERROR_CODES.RUNTIME_NOT_FOUND,
        correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    const parsed = ruleAuditExportSchema.safeParse(row.content);
    if (
      !parsed.success ||
      parsed.data.exportId !== exportId ||
      sha256Hex(canonicalJson(parsed.data)) !== row.contentSha256
    )
      throw problemException(
        ASSESSMENT_DOMAIN_ERROR_CODES.FINAL_REPORT_INVALID,
        correlationId,
        { status: HttpStatus.CONFLICT },
      );
    try {
      await this.auditWriter.write({
        eventType:
          ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES.RULE_AUDIT_EXPORT_DOWNLOADED,
        actorId: ownerId,
        assessmentId,
        resourceType: AUDIT_RESOURCE_TYPES.assessment,
        resourceId: exportId,
        reasonCode: null,
        correlationId,
        causationId: requestId,
        result: AUDIT_EVENT_RESULTS.success,
        redactionStatus: AUDIT_REDACTION_STATUSES.redacted,
        actor: { id: ownerId, type: AUDIT_ACTOR_TYPES.user },
        sessionId: null,
        decision: null,
        payload: { requestId, exportId, contentSha256: row.contentSha256 },
      });
    } catch (error) {
      // Sensitive bytes remain in-process when mandatory business audit is
      // unavailable. Log only bounded exception identity and correlation.
      this.logger.error(
        `Rule-audit export download audit unavailable correlationId=${correlationId} failure=${error instanceof Error ? error.name : typeof error}`,
      );
      throw problemException(
        SHARED_ERROR_CODES.upstreamUnavailable,
        correlationId,
        { status: HttpStatus.SERVICE_UNAVAILABLE },
      );
    }
    // Stored bytes and their authority remain immutable; ETag describes the actual safe download.
    const publicContent = canonicalJson(
      redactAssessmentPublicValue(parsed.data),
    );
    return {
      content: Buffer.from(publicContent),
      contentSha256: sha256Hex(publicContent),
      sourceArtifactSha256: row.contentSha256,
    };
  }

  /**
   * Business purpose: Resolve authoritative owner and immutable pins before catalog or request work.
   * Business rules:
   * - Only a customer owner with a pinned Rule Set and ready snapshot may see choices.
   * Execution flow:
   * 1. Read owner and case.
   * 2. Verify rule-set and snapshot identities before returning them.
   * Failure cases:
   * - Foreign/missing assessment is NOT_FOUND; incomplete pins are PINS_NOT_READY.
   * Side effects:
   * - None; read-only transaction helper.
   */
  private async readyCase(
    tx: Tx,
    assessmentId: string,
    ownerId: string,
    correlationId: string,
  ) {
    const assessment = await tx.assessment.findUnique({
      where: { id: assessmentId },
      include: { domainCase: true },
    });
    if (!assessment || assessment.ownerId !== ownerId)
      throw problemException(
        ASSESSMENT_DOMAIN_ERROR_CODES.RUNTIME_NOT_FOUND,
        correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    const domainCase = assessment.domainCase;
    if (
      !domainCase?.ruleSetVersionId ||
      !domainCase.repositorySnapshotId ||
      !domainCase.repositoryCommit
    )
      throw problemException(
        ASSESSMENT_DOMAIN_ERROR_CODES.PINS_NOT_READY,
        correlationId,
        { status: HttpStatus.CONFLICT },
      );
    const ruleSet = await tx.complianceRuleSetVersion.findUnique({
      where: { id: domainCase.ruleSetVersionId },
    });
    if (!ruleSet)
      throw problemException(
        ASSESSMENT_DOMAIN_ERROR_CODES.PINS_NOT_READY,
        correlationId,
        { status: HttpStatus.CONFLICT },
      );
    // The guard above proves the scalar pins exist; expose that to callers.
    return {
      assessment,
      domainCase: domainCase as typeof domainCase & {
        ruleSetVersionId: string;
        repositorySnapshotId: string;
        repositoryCommit: string;
      },
      ruleSet,
    };
  }
}
