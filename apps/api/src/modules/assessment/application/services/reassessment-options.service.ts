import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import {
  MAX_REASSESSMENT_HISTORICAL_RULE_SETS,
  REASSESSMENT_ERROR_CODES,
  RULE_SET_ADMISSION_PURPOSES,
  reassessmentOptionsSchema,
  type ReassessmentOptions,
} from "@lcsp/contracts/assessment-domain";
import { HttpStatus, Injectable } from "@nestjs/common";
import {
  ArtifactLifecycleState,
  ComplianceRuleSetValidationOutcome,
  Prisma,
} from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { isReassessmentBaseEligibleInTx } from "./reassessment-plan.service.js";
import { RuleSetAdmissionService } from "./rule-set-admission.service.js";

/** Read model behind the create-reassessment screen. */
@Injectable()
export class ReassessmentOptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly admission: RuleSetAdmissionService,
  ) {}

  /**
   * Business purpose: Give the customer one consistent view of what a reassessment can be built from, so the form
   * only offers repositories, legal bases and rules that the preview can actually accept.
   * Business rules:
   * - Only the owner of a finished, pinned assessment sees options; anyone else sees "not found".
   * - A historical legal basis is offered only when it passes the same admission policy the preview applies.
   * - The current legal basis is offered only when it is admitted now; otherwise the form must not promise it.
   * - Rules to choose from are the base Rule Set's own catalog, and the previous selection is the base's latest audit.
   * Execution flow:
   * 1. Load the owner's base with its pinned repositories and verify it can be reassessed.
   * 2. Resolve the base and current Rule Set labels and filter recent superseded Rule Sets through admission.
   * 3. Read the base catalog and the rules of its latest audit request, then validate and return the view.
   * Failure cases:
   * - ASSESSMENT_NOT_FOUND (404) for a missing or foreign assessment; REASSESSMENT_BASE_NOT_ELIGIBLE (409) when the
   *   base is still running, unpinned or has no repositories.
   * Side effects:
   * - Reads only; nothing is written and no provider is contacted.
   */
  async getOptions(
    baseAssessmentId: string,
    ownerId: string,
    correlationId: string,
  ): Promise<ReassessmentOptions> {
    return this.prisma.$transaction(async (tx) => {
      const base = await tx.assessment.findFirst({
        where: { id: baseAssessmentId, ownerId },
        select: {
          name: true,
          lifecycleState: true,
          domainCase: {
            select: {
              auditMode: true,
              ruleSetVersionId: true,
              repositories: {
                orderBy: { ordinal: "asc" },
                select: {
                  repositoryKey: true,
                  repositoryFullName: true,
                  repositorySnapshotId: true,
                  repositoryCommit: true,
                  sourcePathPrefix: true,
                  snapshot: { select: { branch: true } },
                },
              },
            },
          },
        },
      });
      if (!base) {
        throw problemException(ASSESSMENT_ERROR_CODES.notFound, correlationId, {
          status: HttpStatus.NOT_FOUND,
        });
      }
      const domainCase = base.domainCase;
      if (
        !(await isReassessmentBaseEligibleInTx(tx, {
          id: baseAssessmentId,
          lifecycleState: base.lifecycleState,
          auditMode: domainCase?.auditMode,
        })) ||
        !domainCase?.ruleSetVersionId ||
        domainCase.repositories.length === 0
      ) {
        throw problemException(
          REASSESSMENT_ERROR_CODES.BASE_NOT_ELIGIBLE,
          correlationId,
          { status: HttpStatus.CONFLICT },
        );
      }

      const baseRuleSet = await tx.complianceRuleSetVersion.findUniqueOrThrow({
        where: { id: domainCase.ruleSetVersionId },
        select: { id: true, version: true },
      });
      const current = await this.admission.admitInTx(tx, {
        purpose: RULE_SET_ADMISSION_PURPOSES.CURRENT_ASSESSMENT,
      });
      const currentRuleSet = current.admitted
        ? await tx.complianceRuleSetVersion.findUniqueOrThrow({
            where: { id: current.ruleSetVersionId },
            select: { id: true, version: true },
          })
        : null;
      const historicalRuleSets = await this.admittedHistoricalInTx(tx);

      const rules = await tx.assessmentRule.findMany({
        where: { ruleSetVersionId: baseRuleSet.id },
        orderBy: [{ ordinal: "asc" }, { assessmentRuleId: "asc" }],
        select: {
          assessmentRuleId: true,
          assessmentRuleVersion: true,
          concept: true,
        },
      });
      const [latestAudit, decidedCoverage] = await Promise.all([
        tx.assessmentRuleAuditRequest.findFirst({
          where: { assessmentId: baseAssessmentId },
          orderBy: { requestRevision: "desc" },
          select: {
            rules: {
              orderBy: { ordinal: "asc" },
              select: { assessmentRuleId: true },
            },
          },
        }),
        // Why: A customer-selected assessment can evaluate rules across multiple audit requests;
        // reading only the latest request would drop rules evaluated in earlier revisions.
        tx.assessmentDecisionCoverage.findMany({
          where: {
            assessmentId: baseAssessmentId,
            currentDecisionId: { not: null },
          },
          select: { assessmentRuleId: true },
        }),
      ]);
      const previouslyEvaluatedIds = new Set<string>([
        ...(latestAudit?.rules.map((rule) => rule.assessmentRuleId) ?? []),
        ...decidedCoverage.map((row) => row.assessmentRuleId),
      ]);

      return reassessmentOptionsSchema.parse({
        assessmentName: base.name,
        repositories: domainCase.repositories.map((pin) => ({
          baseRepositorySnapshotId: pin.repositorySnapshotId,
          repositoryKey: pin.repositoryKey,
          repositoryFullName: pin.repositoryFullName,
          sourcePathPrefix: pin.sourcePathPrefix,
          commit: pin.repositoryCommit.toLowerCase(),
          branch: pin.snapshot?.branch ?? null,
        })),
        baseRuleSet,
        currentRuleSet,
        historicalRuleSets,
        rules,
        previousSelectedRuleIds: rules
          .map((rule) => rule.assessmentRuleId)
          .filter((id) => previouslyEvaluatedIds.has(id)),
      });
    });
  }

  /**
   * Business purpose: List the older legal bases a customer may still choose, never offering one that would be refused.
   * Business rules:
   * - Only superseded Rule Sets that passed validation are candidates, newest first and capped.
   * - Each candidate must pass the shared admission policy for historical replay.
   * Execution flow:
   * 1. Read the newest superseded, validated Rule Sets.
   * 2. Keep those the admission policy accepts.
   * Failure cases:
   * - None thrown for policy; a candidate that is not admitted is simply left out.
   * Side effects:
   * - Reads only; nothing is written.
   */
  private async admittedHistoricalInTx(tx: Prisma.TransactionClient) {
    const candidates = await tx.complianceRuleSetVersion.findMany({
      where: {
        lifecycleState: ArtifactLifecycleState.SUPERSEDED,
        validationOutcome: ComplianceRuleSetValidationOutcome.PASSED,
      },
      orderBy: { supersededAt: "desc" },
      take: MAX_REASSESSMENT_HISTORICAL_RULE_SETS,
      select: {
        id: true,
        version: true,
        activatedAt: true,
        supersededAt: true,
      },
    });
    const offered: Array<{
      id: string;
      version: string;
      activatedAt: string | null;
      supersededAt: string | null;
    }> = [];
    for (const candidate of candidates) {
      const decision = await this.admission.admitInTx(tx, {
        requestedRuleSetVersionId: candidate.id,
        purpose: RULE_SET_ADMISSION_PURPOSES.HISTORICAL_REPLAY,
      });
      if (!decision.admitted) continue;
      offered.push({
        id: candidate.id,
        version: candidate.version,
        activatedAt: candidate.activatedAt?.toISOString() ?? null,
        supersededAt: candidate.supersededAt?.toISOString() ?? null,
      });
    }
    return offered;
  }
}
