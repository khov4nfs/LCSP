import { Inject, Injectable, Logger } from "@nestjs/common";
import { ASSESSMENT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_AUDIT_MODES,
  REASSESSMENT_STATUSES,
  RULE_AUDIT_STATUSES,
} from "@lcsp/contracts/assessment-domain";
import {
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITOR_RUN_STATUSES,
} from "@lcsp/contracts/compliance-monitoring";

import {
  toPrismaComplianceChangeEventState,
  toPrismaComplianceMonitorRunStatus,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { ReassessmentShadowService } from "../../../assessment/application/services/reassessment-shadow.service.js";
import {
  COMPLIANCE_MONITORING_OPTIONS,
  type ComplianceMonitoringOptions,
} from "../../config/compliance-monitoring.config.js";
import { recordFailure, recordSuccess } from "../../domain/circuit-breaker.js";
import { lockMonitor, pauseMonitor } from "../shared/monitor-transitions.js";
import { FreshnessProjectorService } from "./freshness-projector.service.js";
import { MonitorEmailEnqueuerService } from "./monitor-email-enqueuer.service.js";

type LinkedRun = { monitorId: string; ownerId: string; reassessmentId: string };

@Injectable()
export class MonitorReconcilerService {
  private readonly logger = new Logger(MonitorReconcilerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly projector: FreshnessProjectorService,
    private readonly notifier: MonitorEmailEnqueuerService,
    private readonly shadow: ReassessmentShadowService,
    @Inject(COMPLIANCE_MONITORING_OPTIONS)
    private readonly options: ComplianceMonitoringOptions,
  ) {}

  /**
   * Business purpose: Close finished monitored runs so the subscription follows the last successful assessment.
   * Business rules:
   * - Finish linked runs even when the owner paused monitoring while the audit was underway.
   * - Keep scanning beyond ongoing runs so an earlier unfinished audit cannot starve a later completion.
   * Execution flow:
   * 1. Read pages of running ledger entries linked to reassessments.
   * 2. Reconcile each entry independently, then compare shadow verdicts after a terminal transition commits.
   * Failure cases:
   * - Log failures per run and continue the sweep. The next tick retries rolled-back entries.
   * Side effects:
   * - Updates monitor state through reconciliation and schedules the existing shadow comparison.
   */
  async reconcile(now: Date): Promise<void> {
    let after: string | undefined;
    for (;;) {
      const runs = await this.prisma.complianceMonitorRun.findMany({
        where: {
          id: after ? { gt: after } : undefined,
          status: toPrismaComplianceMonitorRunStatus(
            COMPLIANCE_MONITOR_RUN_STATUSES.RUNNING,
          ),
          reassessmentId: { not: null },
        },
        orderBy: { id: "asc" },
        take: this.options.batchSize,
        select: {
          id: true,
          monitorId: true,
          reassessmentId: true,
          monitor: { select: { ownerId: true } },
        },
      });

      for (const run of runs) {
        if (!run.reassessmentId) continue;
        try {
          const settled = await this.settle(
            {
              monitorId: run.monitorId,
              ownerId: run.monitor.ownerId,
              reassessmentId: run.reassessmentId,
            },
            now,
          );
          if (settled)
            await this.shadow.compareShadowVerdicts(run.reassessmentId);
        } catch (error: unknown) {
          this.logger.error(
            `Monitor reconciliation failed for run ${run.id}`,
            error,
          );
        }
      }

      if (runs.length < this.options.batchSize) return;
      after = runs.at(-1)?.id;
    }
  }

  /**
   * Business purpose: Advance a monitor to the commits actually audited or count a failed attempt toward its circuit breaker.
   * Business rules:
   * - Only a linked run belonging to the owner can settle. An in-progress audit leaves the previous baseline in service.
   * - A newer baseline wins over a late completion from an earlier baseline.
   * Execution flow:
   * 1. Lock the monitor and read the owner-scoped lineage and its target audit.
   * 2. Close the running ledger and executing events, then advance the baseline on success or count a failure.
   * 3. Recompute freshness from remaining open events and observed commits.
   * Failure cases:
   * - A missing monitor, incomplete audit or already-settled run is a no-op. Failed persistence rolls back all monitor changes.
   * Side effects:
   * - Updates the monitor, its pins, events and ledger in one transaction. May enqueue a circuit breaker email.
   */
  private async settle(run: LinkedRun, now: Date): Promise<boolean> {
    const { ownerId, monitorId, reassessmentId } = run;
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockMonitor(tx, run))) return false;
      const monitor = await tx.complianceMonitor.findUnique({
        where: { id_ownerId: { id: monitorId, ownerId } },
        select: {
          baselineAssessmentId: true,
          consecutiveFailures: true,
          pausedReason: true,
        },
      });
      if (!monitor) return false;
      const lineage = await tx.assessmentReassessment.findFirst({
        where: { id: reassessmentId, baseAssessment: { ownerId } },
        select: {
          status: true,
          baseAssessmentId: true,
          targetAssessment: {
            select: {
              id: true,
              ownerId: true,
              lifecycleState: true,
              domainCase: { select: { auditMode: true } },
            },
          },
          repositories: { select: { repositoryKey: true, targetCommit: true } },
        },
      });
      if (!lineage) return false;
      const target = lineage.targetAssessment;
      if (target && target.ownerId !== ownerId) return false;

      // Customer-selected assessments remain ACTIVE after their audit closes. A failed or
      // cancelled audit can be a manual reassessment base, but cannot advance a monitor.
      const latest =
        target?.lifecycleState === ASSESSMENT_LIFECYCLE_STATES.ACTIVE &&
        target.domainCase?.auditMode ===
          ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED
          ? await tx.assessmentRuleAuditRequest.findFirst({
              where: { assessmentId: target.id },
              orderBy: { requestRevision: "desc" },
              select: { status: true },
            })
          : null;
      const failed =
        lineage.status === REASSESSMENT_STATUSES.FAILED ||
        target?.lifecycleState === ASSESSMENT_LIFECYCLE_STATES.FAILED ||
        target?.lifecycleState === ASSESSMENT_LIFECYCLE_STATES.CANCELLED ||
        latest?.status === RULE_AUDIT_STATUSES.FAILED ||
        latest?.status === RULE_AUDIT_STATUSES.CANCELLED;
      const complete =
        target?.lifecycleState === ASSESSMENT_LIFECYCLE_STATES.COMPLETE ||
        latest?.status === RULE_AUDIT_STATUSES.COMPLETED;
      if (!failed && !complete) return false;

      // The conditional ledger update is the idempotency guard for merged events and overlapping ticks.
      const closed = await tx.complianceMonitorRun.updateMany({
        where: {
          monitorId,
          reassessmentId,
          status: toPrismaComplianceMonitorRunStatus(
            COMPLIANCE_MONITOR_RUN_STATUSES.RUNNING,
          ),
        },
        data: {
          status: toPrismaComplianceMonitorRunStatus(
            failed
              ? COMPLIANCE_MONITOR_RUN_STATUSES.FAILED
              : COMPLIANCE_MONITOR_RUN_STATUSES.COMPLETED,
          ),
          completedAt: now,
        },
      });
      if (closed.count === 0) return false;
      await tx.complianceChangeEvent.updateMany({
        where: {
          monitorId,
          ownerId,
          reassessmentId,
          state: toPrismaComplianceChangeEventState(
            COMPLIANCE_CHANGE_EVENT_STATES.EXECUTING,
          ),
        },
        data: {
          state: toPrismaComplianceChangeEventState(
            failed
              ? COMPLIANCE_CHANGE_EVENT_STATES.FAILED
              : COMPLIANCE_CHANGE_EVENT_STATES.COMPLETED,
          ),
        },
      });

      const where = { id: monitorId, ownerId };
      if (failed) {
        const next = recordFailure(
          monitor.consecutiveFailures,
          this.options.failureThreshold,
        );
        await tx.complianceMonitor.updateMany({
          where,
          data: { consecutiveFailures: next.consecutiveFailures },
        });
        if (next.open && !monitor.pausedReason) {
          const pause = {
            ownerId,
            monitorId,
            reason: COMPLIANCE_MONITOR_PAUSE_REASONS.CIRCUIT_OPEN,
          };
          await pauseMonitor(tx, pause);
          await this.notifier.enqueuePauseEmail(tx, { ...pause, now });
        }
      } else if (
        target &&
        monitor.baselineAssessmentId === lineage.baseAssessmentId
      ) {
        // Only the monitor's baseline and watched pins move. Preserve the observed head so
        // freshness still reflects pushes made since the assessment's target was pinned.
        await tx.complianceMonitor.updateMany({
          where,
          data: {
            baselineAssessmentId: target.id,
            consecutiveFailures: recordSuccess(),
            // The previous baseline's verification status does not describe the new audit.
            legalBaselineUnverifiable: false,
            nextLegalCheckAt: now,
          },
        });
        for (const { repositoryKey, targetCommit } of lineage.repositories) {
          await tx.complianceMonitorRepository.updateMany({
            where: { monitorId, repositoryKey },
            data: { baselineCommit: targetCommit },
          });
        }
      }

      await this.projector.project(tx, { ownerId, monitorId, now });
      return true;
    });
  }
}
