import { randomUUID } from "node:crypto";

import {
  ASSESSMENT_ERROR_CODES,
  ASSESSMENT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_AUDIT_MODES,
  ASSESSMENT_DOMAIN_ERROR_CODES,
  MAX_REASSESSMENT_CONTEXT_CANDIDATES,
  REASSESSMENT_BUSINESS_CONTEXT_MODES,
  REASSESSMENT_ERROR_CODES,
  REASSESSMENT_EXECUTION_MODES,
  REASSESSMENT_LEGAL_VERSION_TYPES,
  REASSESSMENT_NEW_RULE_SCOPES,
  REASSESSMENT_PLAN_STATUSES,
  REASSESSMENT_SCOPE_TYPES,
  REASSESSMENT_SELECTOR_TYPES,
  REASSESSMENT_TRIGGER_TYPES,
  RULE_SET_ADMISSION_PURPOSES,
  RULE_AUDIT_SCOPE_MODES,
  reassessmentPlanPayloadSchema,
  reassessmentPreviewResponseSchema,
  ruleAuditAllowsNewRequest,
  type ReassessmentContextCandidate,
  type ReassessmentPlanPayload,
  type ReassessmentPreviewRequest,
  type ReassessmentPreviewResponse,
  type ReassessmentSelector,
  type ReassessmentTriggerType,
  type RuleSetAdmissionPurpose,
} from "@lcsp/contracts/assessment-domain";
import { HttpStatus, Injectable } from "@nestjs/common";
import {
  AssessmentFactAuthority,
  AssessmentRecordState,
  Prisma,
} from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { RepositoryRevisionResolver } from "../../../github-integration/application/services/repository-revision-resolver.service.js";
import {
  codeImpactAnalysisEnabled,
  codeReuseCountsTowardEstimate,
} from "../../domain/code-reuse-mode.js";
import { changeSetTouchedPaths } from "../../domain/code-impact.js";
import { canonicalJson, sha256Hex } from "../../domain/domain-ids.js";
import {
  ReassessmentCodeImpactService,
  type CodeImpactRepositoryRequest,
} from "./reassessment-code-impact.service.js";
import { ReassessmentDecisionReuseService } from "./reassessment-decision-reuse.service.js";
import { ReassessmentLegalImpactService } from "./reassessment-legal-impact.service.js";
import { mapReassessmentRules } from "./reassessment-rule-mapper.js";
import { RuleSetAdmissionService } from "./rule-set-admission.service.js";

/** How long a confirmed-nowhere plan stays valid; after this the customer previews again. */
export const REASSESSMENT_PLAN_TTL_MS = 30 * 60 * 1000;

/** Accept paused bases so users can create a separate version without resuming the original. */
export const REASSESSMENT_ELIGIBLE_BASE_STATES: ReadonlySet<string> = new Set([
  ASSESSMENT_LIFECYCLE_STATES.COMPLETE,
  ASSESSMENT_LIFECYCLE_STATES.FAILED,
  ASSESSMENT_LIFECYCLE_STATES.CANCELLED,
  ASSESSMENT_LIFECYCLE_STATES.PAUSED,
]);

/**
 * Business purpose: Decide whether an assessment may be the starting point of a reassessment, so the customer can rerun
 * on new code or a new legal version without waiting for an assessment that never "finishes".
 * Business rules:
 * - A finished or paused assessment passes the lifecycle check.
 * - A customer-selected assessment stays active between rule runs; it is eligible while active only if it has run at
 *   least once and its latest rule run is closed (completed, failed or cancelled). A run that is queued, running or
 *   waiting for the customer blocks it, so a reassessment never copies a moving target.
 * - Any other state (blocked, waiting for a person, still preparing) is not eligible, and a full-run (legacy)
 *   assessment that is still active is not eligible.
 * - The base is only read: starting a reassessment never changes it.
 * Execution flow:
 * 1. Accept finished and paused assessments immediately.
 * 2. For an active customer-selected assessment, read the status of its newest rule-audit request.
 * 3. Eligible only when that request exists and allows a new request (it is closed).
 * Failure cases:
 * - Returns false (never throws); callers reject with REASSESSMENT_BASE_NOT_ELIGIBLE (409).
 * Side effects:
 * - Reads at most one audit-request row; nothing is written.
 */
export async function isReassessmentBaseEligibleInTx(
  tx: Prisma.TransactionClient,
  base: {
    id: string;
    lifecycleState: string | null;
    auditMode: string | null | undefined;
  },
): Promise<boolean> {
  if (!base.lifecycleState) return false;
  if (REASSESSMENT_ELIGIBLE_BASE_STATES.has(base.lifecycleState)) return true;
  if (
    base.lifecycleState !== ASSESSMENT_LIFECYCLE_STATES.ACTIVE ||
    base.auditMode !== ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED
  ) {
    return false;
  }
  const latest = await tx.assessmentRuleAuditRequest.findFirst({
    where: { assessmentId: base.id },
    orderBy: { requestRevision: "desc" },
    select: { status: true },
  });
  return latest != null && ruleAuditAllowsNewRequest(latest.status);
}

interface BasePin {
  repositoryKey: string;
  ordinal: number;
  connectionId: string;
  repositoryId: string;
  repositoryFullName: string;
  repositorySnapshotId: string;
  repositoryCommit: string;
  sourcePathPrefix: string | null;
}

/**
 * Builds and stores the resolved, digest-bound plan a customer confirms before a reassessment is created.
 */
@Injectable()
export class ReassessmentPlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly admission: RuleSetAdmissionService,
    private readonly revisions: RepositoryRevisionResolver,
    private readonly impact: ReassessmentLegalImpactService,
    private readonly reuse: ReassessmentDecisionReuseService,
    private readonly codeImpact: ReassessmentCodeImpactService,
  ) {}

  /**
   * Business purpose: Show the customer exactly which commits, Rule Set and rules a reassessment would use,
   * resolved to concrete identifiers, before anything is created or billed.
   * Business rules:
   * - Only the owner of a finished assessment with a pinned case may preview; others see "not found".
   * - Every base repository must be named once; `latest`, branches and tags are resolved to exact commits now
   *   and the plan keeps those commits, so later branch movement cannot change what the customer confirmed.
   * - SAME_COMMIT never calls the provider; any other selector never falls back to HEAD or the default branch.
   * - The Rule Set must pass the shared admission policy for the stated purpose; a historical basis is flagged.
   * - Rules that do not exist in the target Rule Set are listed, never dropped.
   * - Business facts are always collected again; with CONFIRM_PREVIOUS the base's accepted human-provided answers are
   *   listed in the plan as re-confirmation hints and never become facts of the new assessment by themselves.
   * - Code impact (D3/D4/D8): only an INCREMENTAL plan with a changed repository and a reuse mode other than OFF is
   *   analysed; the change set digests, classifications and per-rule verdicts are pinned in `codeImpact` so the plan
   *   digest covers them. OFF and FULL plans keep the historical payload. Decisions about changed code count in the
   *   reuse estimate only in ENFORCED.
   * - Graph impact (Stage B): a behavioural change is narrowed only by a concluded Graphify analysis of that exact
   *   change set; while it is PENDING the plan stays conservative (graphImpactStatus PENDING) and the analysis is
   *   already enqueued, so a later preview gets the narrowed plan. The graph result digest is part of the impact digest.
   *   Narrowed verdicts are always recorded; they change execution only when the pinned mode is ENFORCED.
   * - `persist: false` returns an advisory plan without storing it, so monitoring can show a summary without leaving
   *   confirmable plans behind.
   * - `monitored: true` marks a plan proposed by continuous monitoring: the stored trigger is MONITORED_* instead of MANUAL_*.
   * Execution flow:
   * 1. Load the owner's base assessment, its repository pins and previously selected rules.
   * 2. Resolve each repository to an exact target commit; gather code changes when code impact applies (outside any
   *    database transaction).
   * 3. Resolve and admit the target Rule Set, then map the rule scope onto its catalog.
   * 4. Compute per-rule code verdicts, resolve legal impact, freeze the executable scope and estimate conditional reuse.
   * 5. Persist the plan with its digest and expiry (unless persist is false) and return it.
   * Failure cases:
   * - ASSESSMENT_NOT_FOUND (404); REASSESSMENT_BASE_NOT_ELIGIBLE (409); invalid coverage or empty scope (422);
   *   repository access or revision problems from the resolver; REASSESSMENT_RULE_SET_NOT_ADMITTED (422).
   * - Failed change detection or file reads never fail the preview; they make the affected rules UNKNOWN.
   * Side effects:
   * - Calls the repository provider (revisions, comparisons, file reads), may store RepositoryChangeSet rows, may store
   *   one CodeImpactAnalysis row and enqueue its worker command per changed repository, and inserts one
   *   ReassessmentPlan unless persist is false; the base assessment is never modified.
   */
  async preview(input: {
    baseAssessmentId: string;
    ownerId: string;
    correlationId: string;
    request: ReassessmentPreviewRequest;
    now?: Date;
    /** False returns an advisory plan without storing it (it can then never be confirmed). Default true. */
    persist?: boolean;
    /** True when continuous monitoring proposes the plan: the trigger is recorded as MONITORED_*. Default false. */
    monitored?: boolean;
  }): Promise<ReassessmentPreviewResponse> {
    const now = input.now ?? new Date();
    const base = await this.prisma.$transaction((tx) =>
      this.loadBaseInTx(tx, input),
    );
    const repositories = await this.resolveRepositories(base.pins, input);
    const codeChanged = repositories.some((repository) => repository.changed);
    const incremental =
      input.request.executionMode === REASSESSMENT_EXECUTION_MODES.INCREMENTAL;
    const reuseMode = this.codeImpact.reuseMode();
    // FULL re-investigates every rule anyway, so its payload stays exactly as before code impact existed.
    const collected =
      incremental && codeChanged && codeImpactAnalysisEnabled(reuseMode)
        ? await this.codeImpact.collect({
            ownerId: input.ownerId,
            baseAssessmentId: base.id,
            correlationId: input.correlationId,
            assessmentRepositoryCount: base.pins.length,
            repositories: codeImpactRequests(base.pins, repositories),
          })
        : null;

    return this.prisma.$transaction(async (tx) => {
      const legalRequested =
        input.request.legalVersion.type !==
        REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET;
      const admissionPurpose: RuleSetAdmissionPurpose = legalRequested
        ? RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT
        : codeChanged
          ? RULE_SET_ADMISSION_PURPOSES.CODE_REASSESSMENT
          : RULE_SET_ADMISSION_PURPOSES.HISTORICAL_REPLAY;
      const requestedRuleSetVersionId =
        input.request.legalVersion.type ===
        REASSESSMENT_LEGAL_VERSION_TYPES.SPECIFIC_RULE_SET
          ? input.request.legalVersion.ruleSetVersionId
          : input.request.legalVersion.type ===
              REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET
            ? base.ruleSetVersionId
            : undefined;
      const admitted = await this.admission.admitInTx(tx, {
        ...(requestedRuleSetVersionId ? { requestedRuleSetVersionId } : {}),
        purpose: admissionPurpose,
      });
      if (!admitted.admitted) {
        throw problemException(
          REASSESSMENT_ERROR_CODES.RULE_SET_NOT_ADMITTED,
          input.correlationId,
          {
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            meta: { reason: admitted.reason },
          },
        );
      }

      const legalChanged = admitted.ruleSetVersionId !== base.ruleSetVersionId;
      const targetCatalog = await tx.assessmentRule.findMany({
        where: { ruleSetVersionId: admitted.ruleSetVersionId },
        orderBy: [{ ordinal: "asc" }, { assessmentRuleId: "asc" }],
        select: { assessmentRuleId: true, assessmentRuleVersion: true },
      });
      const previousSelected =
        input.request.scope.type ===
        REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES
          ? await this.previousSelectedRulesInTx(tx, input)
          : [];
      const mapping = mapReassessmentRules({
        scopeType: input.request.scope.type,
        previousSelected,
        customRules: input.request.scope.rules,
        targetCatalog,
      });
      const legalEvaluationDate = now.toISOString().slice(0, 10);
      const code = collected
        ? await this.codeImpact.analyzeInTx(tx, {
            baseAssessmentId: base.id,
            ownerId: input.ownerId,
            baseRuleSetVersionId: base.ruleSetVersionId,
            ruleIds: targetCatalog.map((rule) => rule.assessmentRuleId),
            collected,
            reuseMode,
          })
        : null;
      // Same-version incremental requests still need legal proof because relation review can change after publication.
      const impact =
        legalChanged || incremental
          ? await this.impact.compute(tx, {
              baseAssessmentId: base.id,
              ownerId: input.ownerId,
              baseRuleSetVersionId: base.ruleSetVersionId,
              targetRuleSetVersionId: admitted.ruleSetVersionId,
              selectedRules: mapping.selectedRules,
              targetCatalog,
              evaluatedAt: new Date(`${legalEvaluationDate}T00:00:00.000Z`),
              newRuleScope:
                input.request.newRuleScope ??
                REASSESSMENT_NEW_RULE_SCOPES.NOTIFY_ONLY,
              code: { codeChanged, verdicts: code?.verdicts ?? null },
            })
          : null;
      const selectedRules = impact?.selectedRules ?? mapping.selectedRules;
      // A full-catalog legal reassessment also acknowledges obligations retired from the preceding catalog.
      const unmappedRules =
        mapping.scopeMode === RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET
          ? (impact?.legalImpact.removedRules ?? mapping.unmappedRules)
          : mapping.unmappedRules;
      if (
        selectedRules.length === 0 &&
        !impact?.legalImpact.reviewRules.length &&
        (!impact ||
          (!unmappedRules.length && !impact.legalImpact.newRules.length))
      ) {
        throw this.invalidRequest(input.correlationId);
      }
      // Submitting FULL_RULE_SET would re-expand scope and include excluded rules. Freeze exact IDs when filtered.
      const scopeMode =
        selectedRules.length === targetCatalog.length
          ? mapping.scopeMode
          : RULE_AUDIT_SCOPE_MODES.SELECTED_RULES;
      const selectedIds = new Set(
        selectedRules.map((rule) => rule.assessmentRuleId),
      );
      const previousVersions = new Map(
        [...previousSelected, ...input.request.scope.rules].map((rule) => [
          rule.assessmentRuleId,
          rule.assessmentRuleVersion,
        ]),
      );
      // Decisions about changed code count as reusable only once code reuse is ENFORCED (D8).
      const reusableCount =
        incremental &&
        impact &&
        (!codeChanged || codeReuseCountsTowardEstimate(reuseMode))
          ? await this.reuse.estimate(tx, {
              baseAssessmentId: base.id,
              ownerId: input.ownerId,
              rulePlan: impact.legalImpact.rulePlan.filter((entry) =>
                selectedIds.has(entry.assessmentRuleId),
              ),
              repositories: code
                ? repositories.map((repository) => ({
                    ...repository,
                    changedPaths: repository.changed
                      ? changeSetTouchedPaths(
                          collected?.repositories.find(
                            (entry) =>
                              entry.repositoryKey === repository.repositoryKey,
                          )?.changeSet,
                        )
                      : [],
                  }))
                : repositories,
              ...(code ? { reuseMode: code.codeImpact.reuseMode } : {}),
            })
          : 0;

      const contextCandidates = await this.contextCandidatesInTx(tx, input);
      const triggerType = deriveTrigger(
        codeChanged,
        legalChanged,
        input.monitored === true,
      );
      const payload: ReassessmentPlanPayload =
        reassessmentPlanPayloadSchema.parse({
          baseAssessmentId: base.id,
          triggerType,
          executionMode: input.request.executionMode,
          purpose: derivePurpose(
            codeChanged,
            legalChanged,
            admitted.historical,
          ),
          businessContextMode: input.request.businessContextMode,
          repositories,
          ruleSetVersionId: admitted.ruleSetVersionId,
          ruleSetDigest: admitted.ruleSetDigest,
          legalSourceVersionId: admitted.legalSourceVersionId,
          historicalLegalBasis: admitted.historical,
          legalEvaluationDate,
          scopeMode,
          selectedRules,
          unmappedRules,
          versionChangedRuleCount: selectedRules.filter(
            (rule) =>
              previousVersions.has(rule.assessmentRuleId) &&
              previousVersions.get(rule.assessmentRuleId) !==
                rule.assessmentRuleVersion,
          ).length,
          ...(impact ? { legalImpact: impact.legalImpact } : {}),
          ...(code ? { codeImpact: code.codeImpact } : {}),
          contextCandidates,
        });
      const planDigest = `sha256:${sha256Hex(canonicalJson(payload))}`;
      const planId = randomUUID();
      const expiresAt = new Date(now.getTime() + REASSESSMENT_PLAN_TTL_MS);
      if (input.persist !== false) {
        await tx.reassessmentPlan.create({
          data: {
            id: planId,
            baseAssessmentId: base.id,
            ownerId: input.ownerId,
            planDigest,
            payload,
            status: REASSESSMENT_PLAN_STATUSES.OPEN,
            expiresAt,
          },
        });
      }
      return reassessmentPreviewResponseSchema.parse({
        planId,
        planDigest,
        expiresAt: expiresAt.toISOString(),
        plan: payload,
        selectedRuleCount: payload.selectedRules.length,
        estimatedRulesToExecute: payload.selectedRules.length - reusableCount,
        ...(incremental ? { reuseEstimateProvisional: true } : {}),
      });
    });
  }

  /**
   * Business purpose: Load the owner's finished base assessment with its pinned repositories so a plan can be built from it.
   * Business rules:
   * - Only the owner's assessment is visible; a running assessment, an unpinned case or a case without repositories is not eligible.
   * Execution flow:
   * 1. Read the owner's assessment with its case and repository pins ordered by ordinal.
   * 2. Reject missing, foreign or ineligible bases.
   * Failure cases:
   * - ASSESSMENT_NOT_FOUND (404) for missing or foreign; REASSESSMENT_BASE_NOT_ELIGIBLE (409) for ineligible bases.
   * Side effects:
   * - Reads assessment, case and pin rows; nothing is written.
   */
  private async loadBaseInTx(
    tx: Prisma.TransactionClient,
    input: { baseAssessmentId: string; ownerId: string; correlationId: string },
  ) {
    const base = await tx.assessment.findFirst({
      where: { id: input.baseAssessmentId, ownerId: input.ownerId },
      select: {
        id: true,
        ownerId: true,
        lifecycleState: true,
        domainCase: {
          select: {
            auditMode: true,
            ruleSetVersionId: true,
            repositorySetDigest: true,
            repositories: {
              orderBy: { ordinal: "asc" },
              select: {
                repositoryKey: true,
                ordinal: true,
                connectionId: true,
                repositoryId: true,
                repositoryFullName: true,
                repositorySnapshotId: true,
                repositoryCommit: true,
                sourcePathPrefix: true,
              },
            },
          },
        },
      },
    });
    if (!base) {
      throw problemException(
        ASSESSMENT_ERROR_CODES.notFound,
        input.correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    }
    const domainCase = base.domainCase;
    if (
      !(await isReassessmentBaseEligibleInTx(tx, {
        id: base.id,
        lifecycleState: base.lifecycleState,
        auditMode: domainCase?.auditMode,
      })) ||
      !domainCase?.ruleSetVersionId ||
      domainCase.repositories.length === 0
    ) {
      throw problemException(
        REASSESSMENT_ERROR_CODES.BASE_NOT_ELIGIBLE,
        input.correlationId,
        { status: HttpStatus.CONFLICT },
      );
    }
    return {
      id: base.id,
      ruleSetVersionId: domainCase.ruleSetVersionId,
      pins: domainCase.repositories as BasePin[],
    };
  }

  /**
   * Business purpose: Offer the customer the business answers they gave in the base assessment so they can re-confirm them instead of retyping.
   * Business rules:
   * - Only when the customer chose CONFIRM_PREVIOUS; otherwise nothing is offered and facts are collected from scratch.
   * - Only accepted, human-provided facts of the base qualify; evidence-cited facts describe the old commit and are not offered.
   * - The result is a hint with provenance (source fact, use case, question), never an accepted fact of the new assessment.
   * - The list is capped so the plan stays reviewable, oldest answers first.
   * Execution flow:
   * 1. Return an empty list unless the mode is CONFIRM_PREVIOUS.
   * 2. Read the base's accepted human-provided facts in case-revision order, with the interview question that produced each.
   * 3. Map each fact to a candidate carrying its source fact id.
   * Failure cases:
   * - None; a base without such facts simply offers nothing.
   * Side effects:
   * - Reads fact and interview rows of the base; nothing is written.
   */
  private async contextCandidatesInTx(
    tx: Prisma.TransactionClient,
    input: {
      baseAssessmentId: string;
      request: ReassessmentPreviewRequest;
    },
  ): Promise<ReassessmentContextCandidate[]> {
    if (
      input.request.businessContextMode !==
      REASSESSMENT_BUSINESS_CONTEXT_MODES.CONFIRM_PREVIOUS
    ) {
      return [];
    }
    const facts = await tx.assessmentCaseFact.findMany({
      where: {
        assessmentId: input.baseAssessmentId,
        authority: AssessmentFactAuthority.HUMAN_PROVIDED,
        state: AssessmentRecordState.ACCEPTED,
      },
      orderBy: { caseRevision: "asc" },
      take: MAX_REASSESSMENT_CONTEXT_CANDIDATES,
      select: {
        factId: true,
        kind: true,
        statement: true,
        discoveryInterviewAcceptances: {
          take: 1,
          select: { useCaseId: true, question: true },
        },
      },
    });
    return facts.map((fact) => ({
      baseFactId: fact.factId,
      kind: fact.kind,
      statement: fact.statement,
      useCaseId: fact.discoveryInterviewAcceptances[0]?.useCaseId ?? null,
      question: fact.discoveryInterviewAcceptances[0]?.question ?? null,
    }));
  }

  /**
   * Business purpose: Recover all rules evaluated across the base assessment (plus its latest audit request), so 'previous selection' reflects every rule the customer already assessed.
   * Business rules:
   * - Combine decided coverage across all earlier audit requests with the latest audit request; a base with neither is ineligible.
   * Execution flow:
   * 1. Read the newest audit request and all decided coverage rows for the base assessment.
   * 2. Merge and deduplicate while preserving rule order.
   * Failure cases:
   * - REASSESSMENT_BASE_NOT_ELIGIBLE (409) when the base never requested an audit and has no decided coverage.
   * Side effects:
   * - Reads audit request and decision coverage rows; nothing is written.
   */
  private async previousSelectedRulesInTx(
    tx: Prisma.TransactionClient,
    input: { baseAssessmentId: string; correlationId: string },
  ) {
    const [latest, decidedCoverage] = await Promise.all([
      tx.assessmentRuleAuditRequest.findFirst({
        where: { assessmentId: input.baseAssessmentId },
        orderBy: { requestRevision: "desc" },
        select: {
          rules: {
            orderBy: { ordinal: "asc" },
            select: { assessmentRuleId: true, assessmentRuleVersion: true },
          },
        },
      }),
      // Why: Rules evaluated in earlier audit revisions must remain part of PREVIOUS_SELECTED_RULES
      // even when a later revision audited only a subset of rules.
      tx.assessmentDecisionCoverage.findMany({
        where: {
          assessmentId: input.baseAssessmentId,
          currentDecisionId: { not: null },
        },
        orderBy: [
          { assessmentRule: { ordinal: "asc" } },
          { assessmentRuleId: "asc" },
        ],
        select: { assessmentRuleId: true, assessmentRuleVersion: true },
      }),
    ]);
    if (!latest && decidedCoverage.length === 0) {
      throw problemException(
        REASSESSMENT_ERROR_CODES.BASE_NOT_ELIGIBLE,
        input.correlationId,
        { status: HttpStatus.CONFLICT },
      );
    }
    const merged = new Map<
      string,
      { assessmentRuleId: string; assessmentRuleVersion: string }
    >();
    for (const row of decidedCoverage) {
      merged.set(row.assessmentRuleId, row);
    }
    for (const row of latest?.rules ?? []) {
      if (!merged.has(row.assessmentRuleId)) {
        merged.set(row.assessmentRuleId, row);
      }
    }
    return [...merged.values()];
  }

  /**
   * Business purpose: Resolve every base repository to the exact target commit the customer will confirm.
   * Business rules:
   * - The request must name every base repository exactly once; SAME_COMMIT keeps the pinned commit without a provider call.
   * - Other selectors go through the base connection and never fall back to HEAD or the default branch.
   * Execution flow:
   * 1. Verify the request covers the base pins exactly.
   * 2. For each pin keep the old commit or resolve the selector to a commit, then record whether it changed.
   * Failure cases:
   * - REQUEST_INVALID (422) for incomplete or foreign coverage; provider problems from the resolver propagate.
   * Side effects:
   * - Calls the repository provider for changed selectors; writes nothing.
   */
  private async resolveRepositories(
    pins: BasePin[],
    input: {
      baseAssessmentId: string;
      ownerId: string;
      correlationId: string;
      request: ReassessmentPreviewRequest;
    },
  ): Promise<ReassessmentPlanPayload["repositories"]> {
    const requested = new Map(
      input.request.repositories.map((entry) => [
        entry.baseRepositorySnapshotId,
        entry.selector,
      ]),
    );
    const covers =
      requested.size === pins.length &&
      pins.every((pin) => requested.has(pin.repositorySnapshotId));
    if (!covers) throw this.invalidRequest(input.correlationId);

    const resolved: ReassessmentPlanPayload["repositories"] = [];
    for (const pin of pins) {
      const selector = requested.get(pin.repositorySnapshotId)!;
      const previousCommit = pin.repositoryCommit.toLowerCase();
      const resolvedRevision =
        selector.type === REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT
          ? { commitSha: previousCommit, requestedRevision: previousCommit }
          : await this.revisions.resolveForReassessment({
              actorId: input.ownerId,
              assessmentId: input.baseAssessmentId,
              connectionId: pin.connectionId,
              selector: toResolverSelector(selector),
              correlationId: input.correlationId,
            });
      const targetCommit = resolvedRevision.commitSha;
      resolved.push({
        baseRepositorySnapshotId: pin.repositorySnapshotId,
        repositoryKey: pin.repositoryKey,
        repositoryId: pin.repositoryId,
        repositoryFullName: pin.repositoryFullName,
        sourcePathPrefix: pin.sourcePathPrefix,
        selectorType: selector.type,
        requestedRevision: resolvedRevision.requestedRevision,
        previousCommit,
        targetCommit,
        changed: targetCommit !== previousCommit,
      });
    }
    return resolved;
  }

  /**
   * Business purpose: Build the shared validation problem used when a reassessment request is structurally acceptable but semantically wrong.
   * Business rules:
   * - Covers incomplete repository coverage, an empty rule scope and unsupported business-context modes.
   * Execution flow:
   * 1. Create the ASSESSMENT_DOMAIN_REQUEST_INVALID problem with HTTP 422.
   * Failure cases:
   * - Callers throw the returned problem; this builder never throws.
   * Side effects:
   * - Pure construction of an error object with no persistence.
   */
  private invalidRequest(correlationId: string) {
    return problemException(
      ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
      correlationId,
      { status: HttpStatus.UNPROCESSABLE_ENTITY },
    );
  }
}

/**
 * Business purpose: Translate the customer's selector into the form the repository resolver understands.
 * Business rules:
 * - Only branch, commit and ref selectors are remote; SAME_COMMIT is answered locally and must never be sent to the provider.
 * Execution flow:
 * 1. Map each remote selector type to its resolver field.
 * Failure cases:
 * - Throws a programming error if SAME_COMMIT reaches it, which would mean a provider call for an unchanged commit.
 * Side effects:
 * - Pure mapping with no persistence.
 */
function toResolverSelector(selector: ReassessmentSelector) {
  switch (selector.type) {
    case REASSESSMENT_SELECTOR_TYPES.BRANCH:
      return { branch: selector.branch };
    case REASSESSMENT_SELECTOR_TYPES.COMMIT:
      return { commitSha: selector.commitSha };
    case REASSESSMENT_SELECTOR_TYPES.REF:
      return { ref: selector.ref };
    default:
      // SAME_COMMIT is answered from the base pin and never reaches the provider.
      throw new Error("same-commit selector must not be resolved remotely");
  }
}

/**
 * Business purpose: Name the repositories whose code changed, with the base connection that may read them, so code
 * impact is computed for exactly the commit pairs the customer will confirm.
 * Business rules:
 * - Only changed repositories are compared; each comparison runs from the pinned commit to the resolved target commit
 *   through the base assessment's own connection.
 * Execution flow:
 * 1. Pair each changed planned repository with its base pin by repository key.
 * Failure cases:
 * - Throws a programming error if a changed repository has no base pin, because silently skipping it would hide its
 *   change from every rule.
 * Side effects:
 * - Pure mapping: no provider call, persistence or audit.
 */
function codeImpactRequests(
  pins: readonly BasePin[],
  repositories: ReassessmentPlanPayload["repositories"],
): CodeImpactRepositoryRequest[] {
  const pinByKey = new Map(pins.map((pin) => [pin.repositoryKey, pin]));
  return repositories
    .filter((repository) => repository.changed)
    .map((repository) => {
      const pin = pinByKey.get(repository.repositoryKey);
      if (!pin) throw new Error("changed repository has no base pin");
      return {
        repositoryKey: repository.repositoryKey,
        connectionId: pin.connectionId,
        repositoryFullName: repository.repositoryFullName,
        sourcePathPrefix: repository.sourcePathPrefix,
        previousCommit: repository.previousCommit,
        targetCommit: repository.targetCommit,
      };
    });
}

/**
 * Business purpose: Name why this reassessment exists so lineage and reports distinguish code, legal and combined changes.
 * Business rules:
 * - Code change and legal change are independent; neither changed means a plain manual rerun.
 * - A plan proposed by continuous monitoring records the MONITORED trigger of the same change, so history shows the
 *   system proposed it; every other plan keeps its MANUAL trigger.
 * Execution flow:
 * 1. Combine the code-changed and legal-changed flags (and whether monitoring proposed the plan) into one trigger value.
 * Failure cases:
 * - None; every combination maps to a trigger.
 * Side effects:
 * - Pure calculation with no persistence.
 */
function deriveTrigger(
  codeChanged: boolean,
  legalChanged: boolean,
  monitored = false,
): ReassessmentTriggerType {
  if (codeChanged && legalChanged) {
    return monitored
      ? REASSESSMENT_TRIGGER_TYPES.MONITORED_CODE_AND_LEGAL_REASSESSMENT
      : REASSESSMENT_TRIGGER_TYPES.MANUAL_CODE_AND_LEGAL_REASSESSMENT;
  }
  if (codeChanged) {
    return monitored
      ? REASSESSMENT_TRIGGER_TYPES.MONITORED_CODE_REASSESSMENT
      : REASSESSMENT_TRIGGER_TYPES.MANUAL_CODE_REASSESSMENT;
  }
  if (legalChanged) {
    return monitored
      ? REASSESSMENT_TRIGGER_TYPES.MONITORED_LEGAL_REASSESSMENT
      : REASSESSMENT_TRIGGER_TYPES.MANUAL_LEGAL_REASSESSMENT;
  }
  return REASSESSMENT_TRIGGER_TYPES.MANUAL_RERUN;
}

/**
 * Business purpose: Pick the admission purpose that describes how the target Rule Set is being used.
 * Business rules:
 * - A different Rule Set is a legal reassessment, a different commit alone is a code reassessment, and an unchanged rerun is current or historical by the Rule Set's state.
 * Execution flow:
 * 1. Check legal change first, then code change, then whether the unchanged Rule Set is historical.
 * Failure cases:
 * - None; every combination maps to a purpose.
 * Side effects:
 * - Pure calculation with no persistence.
 */
function derivePurpose(
  codeChanged: boolean,
  legalChanged: boolean,
  historical: boolean,
): RuleSetAdmissionPurpose {
  if (legalChanged) return RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT;
  if (codeChanged) return RULE_SET_ADMISSION_PURPOSES.CODE_REASSESSMENT;
  return historical
    ? RULE_SET_ADMISSION_PURPOSES.HISTORICAL_REPLAY
    : RULE_SET_ADMISSION_PURPOSES.CURRENT_ASSESSMENT;
}
