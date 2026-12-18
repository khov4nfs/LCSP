import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  ArtifactLifecycleState,
  AssessmentRuleLineageVerificationState,
  type Prisma,
} from "@prisma/client";
import {
  LEGAL_DEPENDENCY_COMPLETENESS,
  legalDependencyManifestSchema,
  type LegalDependencyManifest,
} from "@lcsp/contracts/assessment-domain";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
  legalScopePolicySchema,
  type ComplianceChangeEventKind,
} from "@lcsp/contracts/compliance-monitoring";

import {
  toPrismaComplianceChangeEventKind,
  toPrismaComplianceChangeEventState,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import {
  canonicalJson,
  sha256Hex,
} from "../../../assessment/domain/domain-ids.js";
import { LegalChangeAnalyzerService } from "../../../compliance-rule-set/application/services/legal-change-analyzer.service.js";
import { LegalDependencyManifestService } from "../../../compliance-rule-set/application/services/legal-dependency-manifest.service.js";
import {
  COMPLIANCE_MONITORING_OPTIONS,
  DEFAULT_LEGAL_SWEEP_INTERVAL_MS,
  type ComplianceMonitoringOptions,
} from "../../config/compliance-monitoring.config.js";
import { PENDING_EVENT_STATES } from "../shared/event-transitions.js";
import { lockMonitor } from "../shared/monitor-transitions.js";
import { FreshnessProjectorService } from "./freshness-projector.service.js";

type MonitorIdentity = { id: string; ownerId: string };

const reviewStates = [
  AssessmentRuleLineageVerificationState.PENDING_ADMIN_REVIEW,
  AssessmentRuleLineageVerificationState.ADMIN_REJECTED,
] satisfies AssessmentRuleLineageVerificationState[];

interface LegalObservation {
  kind: ComplianceChangeEventKind;
  key: string;
  payload: Prisma.InputJsonObject;
}

@Injectable()
export class LegalChangeSweeperService {
  private readonly logger = new Logger(LegalChangeSweeperService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly analyzer: LegalChangeAnalyzerService,
    private readonly manifests: LegalDependencyManifestService,
    private readonly projector: FreshnessProjectorService,
    @Inject(COMPLIANCE_MONITORING_OPTIONS)
    private readonly options: ComplianceMonitoringOptions,
  ) {}

  /**
   * Business purpose: Check published law periodically, including when an activation message was missed.
   * Business rules:
   * - Only enabled, unpaused monitors opted into legal tracking are claimed, with one lease at a time.
   * Execution flow:
   * 1. Claim the oldest due monitors with a short transaction and schedule their next check.
   * 2. Inspect each monitor independently so one incomplete legal projection cannot block the rest.
   * Failure cases:
   * - Log an individual failure. Its lease expires at the next regular sweep.
   * Side effects:
   * - Advances check times and records supported changes through the owner-scoped legal check.
   */
  async sweep(now: Date): Promise<void> {
    const nextCheck = new Date(
      now.getTime() +
        (this.options.legalSweepIntervalMs ?? DEFAULT_LEGAL_SWEEP_INTERVAL_MS),
    );
    const claims = await this.prisma.$queryRaw<MonitorIdentity[]>`
      WITH due AS (
        SELECT "id" FROM "ComplianceMonitor"
        WHERE "enabled" AND "monitorLegalChanges" AND "pausedReason" IS NULL
          AND "nextLegalCheckAt" <= ${now}
        ORDER BY "nextLegalCheckAt", "id"
        LIMIT ${this.options.batchSize}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "ComplianceMonitor" AS monitor
      SET "nextLegalCheckAt" = ${nextCheck}
      FROM due WHERE monitor."id" = due."id"
      RETURNING monitor."id", monitor."ownerId"
    `;
    for (const claim of claims) {
      try {
        await this.check(claim, now);
      } catch (error: unknown) {
        this.logger.error(
          `Legal monitoring check failed for monitor ${claim.id}`,
          error,
        );
      }
    }
  }

  /**
   * Business purpose: Detect changes in approved law relevant to a customer's pinned assessment.
   * Business rules:
   * - Respect the owner's activation and effective-date preferences. Discovery and draft publications have no authority.
   * - A date-driven change must be grounded in a verified stored manifest and a complete comparison.
   * Execution flow:
   * 1. Read the monitor, the active published rule set and the baseline's pinned legal inputs.
   * 2. Analyse the active rule set or compare date-driven manifests for the same rule set.
   * 3. Lock the monitor and verify its configuration and baseline before recording the observation.
   * Failure cases:
   * - A legacy baseline cannot prove an effective-date change and receives the unverifiable reason.
   * - A stale observation is ignored and checked again on a later sweep.
   * Side effects:
   * - Updates the monitor and its legal change events only. The existing planner decides how to handle ready events.
   */
  async check(identity: MonitorIdentity, now: Date): Promise<void> {
    const { id: monitorId, ownerId } = identity;
    const monitor = await this.prisma.complianceMonitor.findFirst({
      where: { id: monitorId, ownerId },
      select: {
        enabled: true,
        monitorLegalChanges: true,
        pausedReason: true,
        legalScopePolicy: true,
        baselineAssessmentId: true,
        updatedAt: true,
        baselineAssessment: {
          select: { domainCase: { select: { ruleSetVersionId: true } } },
        },
      },
    });
    if (
      !monitor?.enabled ||
      !monitor.monitorLegalChanges ||
      monitor.pausedReason
    )
      return;

    const baseRuleSetVersionId =
      monitor.baselineAssessment.domainCase?.ruleSetVersionId;
    const policy = legalScopePolicySchema.parse(monitor.legalScopePolicy);
    const today = new Date(now.toISOString().slice(0, 10));
    const active = await this.prisma.complianceRuleSetVersion.findFirst({
      where: { lifecycleState: ArtifactLifecycleState.ACTIVE },
      orderBy: [{ activatedAt: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    let observation: LegalObservation | null = null;
    let unverifiable = false;
    if (baseRuleSetVersionId && active) {
      const base = await this.auditManifests(
        monitor.baselineAssessmentId,
        baseRuleSetVersionId,
      );
      if (baseRuleSetVersionId !== active.id && policy.trackRuleSetActivation) {
        const report = await this.analyzer.analyze(
          baseRuleSetVersionId,
          active.id,
          today,
          base ?? new Map(),
        );
        const needsReview = await this.prisma.assessmentRuleLineage.findFirst({
          where: {
            sourceRuleSetVersionId: baseRuleSetVersionId,
            targetRuleSetVersionId: active.id,
            verificationState: { in: reviewStates },
          },
          select: { id: true },
        });
        if (
          report.changes.length ||
          report.uncoveredNewProvisions.length ||
          needsReview
        ) {
          const kind = COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_RULE_SET_ACTIVATED;
          observation = {
            kind,
            key: `${kind}:${monitorId}:${baseRuleSetVersionId}:${active.id}`,
            payload: {
              baseRuleSetVersionId,
              targetRuleSetVersionId: active.id,
              changedProvisionCount: report.changes.length,
              uncoveredProvisionCount: report.uncoveredNewProvisions.length,
              needsReview: !!needsReview,
            },
          };
        }
      } else if (
        baseRuleSetVersionId === active.id &&
        policy.trackEffectDates
      ) {
        unverifiable = base === null;
        if (base) {
          const result = await this.checkEffectDates(
            base,
            baseRuleSetVersionId,
            monitorId,
            today,
          );
          observation = result.observation;
          unverifiable = result.unverifiable;
        }
      }
    } else {
      unverifiable = policy.trackEffectDates || policy.trackRuleSetActivation;
    }

    await this.prisma.$transaction(async (tx) => {
      if (!(await lockMonitor(tx, { monitorId, ownerId }))) return;
      const current = await tx.complianceMonitor.findFirst({
        where: { id: monitorId, ownerId, updatedAt: monitor.updatedAt },
        select: { baselineAssessmentId: true },
      });
      if (current?.baselineAssessmentId !== monitor.baselineAssessmentId)
        return;

      // The active rule set can change while manifests are built. Skip an outdated comparison.
      const published = await tx.complianceRuleSetVersion.findFirst({
        where: { lifecycleState: ArtifactLifecycleState.ACTIVE },
        orderBy: [{ activatedAt: "desc" }, { id: "desc" }],
        select: { id: true },
      });
      if (published?.id !== active?.id) return;
      if (observation) {
        await this.recordEvent(tx, identity, observation);
      }
      await tx.complianceMonitor.updateMany({
        where: { id: monitorId, ownerId },
        data: { legalBaselineUnverifiable: unverifiable },
      });
      await this.projector.project(tx, { monitorId, ownerId, now });
    });
  }

  /**
   * Business purpose: Recover the legal footprint captured at the baseline's latest audit.
   * Business rules:
   * - Only manifests belonging to the pinned rule set and matching the stored rule identity and digest are usable.
   * Execution flow:
   * 1. Read the latest pinned audit and parse its selected-rule manifests.
   * 2. Verify that each row describes its own rule and digest.
   * Failure cases:
   * - Return null when the baseline predates manifest storage or any selected rule lacks verified legal evidence.
   * Side effects:
   * - Read-only; historical legal inputs are never rematerialized in place.
   */
  private async auditManifests(
    assessmentId: string,
    ruleSetVersionId: string,
  ): Promise<Map<string, LegalDependencyManifest> | null> {
    const audit = await this.prisma.assessmentRuleAuditRequest.findFirst({
      where: { assessmentId, ruleSetVersionId },
      orderBy: { requestRevision: "desc" },
      select: {
        rules: {
          select: {
            assessmentRuleId: true,
            legalDependencyManifest: true,
            legalDependencyDigest: true,
          },
        },
      },
    });
    if (!audit?.rules.length) return null;
    const manifests = new Map<string, LegalDependencyManifest>();
    for (const row of audit.rules) {
      const manifest = legalDependencyManifestSchema.safeParse(
        row.legalDependencyManifest,
      );
      if (
        !manifest.success ||
        manifest.data.assessmentRuleId !== row.assessmentRuleId ||
        manifest.data.dependencyDigest !== row.legalDependencyDigest
      )
        return null;
      manifests.set(row.assessmentRuleId, manifest.data);
    }
    return manifests;
  }

  /**
   * Business purpose: Recognise effects that became applicable since the baseline was assessed.
   * Business rules:
   * - A difference is attributable to time only when projecting the stored assessment date still reproduces its digest.
   * - Incomplete projections cannot trigger an automated reassessment.
   * Execution flow:
   * 1. Compare the current projection to stored manifests.
   * 2. For changed rules, reproduce the historical date before attributing a difference to time.
   * 3. Build a content-addressed observation for verified changes.
   * Failure cases:
   * - Incomplete or drifting historical inputs mark the baseline unverifiable.
   * Side effects:
   * - Reads legal manifests. Does not publish or execute a reassessment.
   */
  private async checkEffectDates(
    base: Map<string, LegalDependencyManifest>,
    ruleSetVersionId: string,
    monitorId: string,
    today: Date,
  ): Promise<{ observation: LegalObservation | null; unverifiable: boolean }> {
    const current = await this.manifests.build(this.prisma, {
      ruleSetVersionId,
      evaluatedAt: today,
      ruleIds: [...base.keys()],
    });
    const verified: Array<{ rule: string; digest: string }> = [];
    let unverifiable = false;
    for (const [rule, previous] of base) {
      const latest = current.get(rule);
      if (
        !latest ||
        latest.completeness !== LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE ||
        previous.completeness !== LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE
      ) {
        unverifiable = true;
        continue;
      }
      if (latest.dependencyDigest === previous.dependencyDigest) continue;
      const rebuilt = await this.manifests.build(this.prisma, {
        ruleSetVersionId,
        evaluatedAt: new Date(previous.effectiveDate),
        ruleIds: [rule],
      });
      if (rebuilt.get(rule)?.dependencyDigest !== previous.dependencyDigest) {
        unverifiable = true;
        continue;
      }
      verified.push({ rule, digest: latest.dependencyDigest });
    }
    if (unverifiable || verified.length === 0)
      return { observation: null, unverifiable };
    verified.sort((a, b) => a.rule.localeCompare(b.rule));
    const kind = COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_EFFECT_BECAME_APPLICABLE;
    return {
      unverifiable: false,
      observation: {
        kind,
        key: `${kind}:${monitorId}:${ruleSetVersionId}:${sha256Hex(canonicalJson(verified))}`,
        payload: {
          baseRuleSetVersionId: ruleSetVersionId,
          targetRuleSetVersionId: ruleSetVersionId,
          affectedRuleIds: verified.map(({ rule }) => rule),
          evaluatedAt: today.toISOString().slice(0, 10),
        },
      },
    };
  }

  /**
   * Business purpose: Keep only the latest pending legal change of its kind and preserve event history.
   * Business rules:
   * - The owner-scoped monitor lock serializes deduplication, supersession and event creation.
   * - A settled delivery or a running reassessment is never overwritten.
   * Execution flow:
   * 1. Look up the stable observation identity.
   * 2. Supersede older pending events of that kind, then insert the new ready event.
   * Failure cases:
   * - A repeated observation is a no-op. Persistence failures roll back the supersession.
   * Side effects:
   * - Writes legal events only in the caller's transaction.
   */
  private async recordEvent(
    tx: Prisma.TransactionClient,
    identity: MonitorIdentity,
    observation: LegalObservation,
  ) {
    const { id: monitorId, ownerId } = identity;
    const existing = await tx.complianceChangeEvent.findUnique({
      where: { monitorId_dedupeKey: { monitorId, dedupeKey: observation.key } },
      select: { id: true },
    });
    if (existing) return;
    const kind = toPrismaComplianceChangeEventKind(observation.kind);
    await tx.complianceChangeEvent.updateMany({
      where: {
        monitorId,
        ownerId,
        kind,
        state: {
          in: PENDING_EVENT_STATES.map(toPrismaComplianceChangeEventState),
        },
      },
      data: {
        state: toPrismaComplianceChangeEventState(
          COMPLIANCE_CHANGE_EVENT_STATES.SUPERSEDED,
        ),
      },
    });
    await tx.complianceChangeEvent.create({
      data: {
        monitorId,
        ownerId,
        kind,
        dedupeKey: observation.key,
        state: toPrismaComplianceChangeEventState(
          COMPLIANCE_CHANGE_EVENT_STATES.READY,
        ),
        payload: observation.payload,
      },
    });
  }
}
