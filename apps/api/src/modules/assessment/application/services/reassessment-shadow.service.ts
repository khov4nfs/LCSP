import {
  ASSESSMENT_LIFECYCLE_STATES,
  DECISION_RESOLUTION_STATES,
} from "@lcsp/contracts/assessment";
import {
  DECISION_EXECUTION_METHODS,
  REASSESSMENT_EXECUTION_MODES,
  REASSESSMENT_STATUSES,
  SHADOW_OUTCOMES,
  type ShadowMetrics,
  type ShadowMismatchFields,
  type ShadowOutcome,
} from "@lcsp/contracts/assessment-domain";
import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import {
  fromPrismaCodeRuleVerdict,
  fromPrismaShadowOutcome,
  toPrismaCodeRuleVerdict,
  toPrismaReassessmentRuleAction,
  toPrismaShadowOutcome,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import {
  buildShadowMetrics,
  compareShadowDecisions,
  toComparableDecision,
  type ShadowGroupCount,
} from "../../domain/reassessment-shadow.js";
import { ReassessmentDecisionReuseService } from "./reassessment-decision-reuse.service.js";

/** A real audit is over once its assessment can no longer produce another decision for the rule. */
const TERMINAL_TARGET_STATES = [
  ASSESSMENT_LIFECYCLE_STATES.COMPLETE,
  ASSESSMENT_LIFECYCLE_STATES.FAILED,
  ASSESSMENT_LIFECYCLE_STATES.CANCELLED,
];
/** Bounds the lazy comparison a single metrics read performs; the next read continues where this one stopped. */
const COMPARISON_BATCH_REASSESSMENTS = 50;

export interface ShadowComparisonSummary {
  /** Rows that received an outcome in this call (zero when nothing was pending or the audit is still running). */
  compared: number;
}

/**
 * Evaluates incremental code reuse without acting on it (D8 SHADOW mode): records which rules reuse would have
 * carried, then compares those decisions with the real FULL run once its audit is over.
 *
 * Completion hook: the code base has no event for "the target audit finished" (only the confirm service writes
 * AUDIT_SUBMITTED, and that means the audit was queued). The comparison is therefore an idempotent method,
 * {@link ReassessmentShadowService.compareShadowVerdicts}, that the metrics read calls lazily for every reassessment
 * with unresolved rows whose target assessment is terminal. The monitoring reconciler (C6) can call the same method.
 */
@Injectable()
export class ReassessmentShadowService {
  private readonly logger = new Logger(ReassessmentShadowService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reuse: ReassessmentDecisionReuseService,
  ) {}

  /**
   * Business purpose: Remember which rules incremental code reuse would have carried for a reassessment, before the
   * real audit starts, so the shadow gate can later prove or disprove that reuse would have been correct.
   * Business rules:
   * - Only a SHADOW-mode, changed-repository, INCREMENTAL reassessment records anything; ENFORCED and OFF write no row.
   * - Nothing is carried: no decision, evidence clone or receipt exists, so Root investigates every rule and its
   *   decisions stay the independent reference for the comparison.
   * - Recording is best effort and must never block or fail the customer's audit start.
   * - One row per rule: replaying confirm (a retry after a transient failure) re-records nothing.
   * - Approximation: the dry run reads no files, so a rule whose excerpt could not truly be re-located at the target
   *   commit may still be recorded; the comparison then measures that optimism instead of hiding it.
   * Execution flow:
   * 1. Ask the reuse service which planned rules pass the reuse checks as if the mode were ENFORCED.
   * 2. Insert one shadow row per such rule with its verdict, legal action and base decision, skipping duplicates.
   * Failure cases:
   * - Any error is logged with the reassessment id and swallowed; the audit proceeds with no shadow rows.
   * Side effects:
   * - Inserts rows into ReassessmentShadowVerdict; reads decisions, change sets and graph analyses. No external calls.
   */
  async recordWouldReuse(input: {
    reassessmentId: string;
    ownerId: string;
    correlationId: string;
  }): Promise<number> {
    try {
      const entries = await this.reuse.dryRunCodeReuse(input);
      if (entries.length === 0) return 0;
      const created = await this.prisma.reassessmentShadowVerdict.createMany({
        data: entries.map((entry) => ({
          reassessmentId: input.reassessmentId,
          assessmentRuleId: entry.assessmentRuleId,
          wouldReuse: true,
          codeVerdict: toPrismaCodeRuleVerdict(entry.codeVerdict),
          legalAction: toPrismaReassessmentRuleAction(entry.legalAction),
          baseDecisionId: entry.baseDecisionId,
        })),
        skipDuplicates: true,
      });
      return created.count;
    } catch {
      this.logger.warn(
        `Shadow verdicts were not recorded for reassessment ${input.reassessmentId}`,
      );
      return 0;
    }
  }

  /**
   * Business purpose: Judge, once the real audit is over, whether each decision incremental reuse would have carried
   * is the decision the real FULL run actually reached.
   * Business rules:
   * - Runs only when the target assessment is terminal (COMPLETE, FAILED or CANCELLED); earlier calls change nothing.
   * - The comparison covers applicability, compliance and every criterion id with its outcome. Wording, rationale and
   *   evidence references are ignored.
   * - A rule the real run did not resolve, resolved by reuse itself, or whose decision no longer validates is
   *   NOT_COMPARABLE; it never counts toward accuracy.
   * - A compared row is final: re-running never rewrites an outcome, so the call is idempotent and safe to repeat
   *   from the metrics read and from the monitoring reconciler.
   * Execution flow:
   * 1. Load the lineage and stop unless its target assessment is terminal.
   * 2. Load the unresolved rows, the base decisions they would have reused and the target's current decisions.
   * 3. Compare each row and store MATCH, MISMATCH (with the differing fields) or NOT_COMPARABLE plus the compared
   *    decision id, writing only rows still unresolved.
   * Failure cases:
   * - An unknown reassessment or a non-terminal target returns zero compared rows. Database errors propagate.
   * Side effects:
   * - Updates unresolved ReassessmentShadowVerdict rows only. No decision, evidence or audit record is changed.
   */
  async compareShadowVerdicts(
    reassessmentId: string,
  ): Promise<ShadowComparisonSummary> {
    const lineage = await this.prisma.assessmentReassessment.findUnique({
      where: { id: reassessmentId },
      select: {
        baseAssessmentId: true,
        targetAssessmentId: true,
        targetAssessment: { select: { lifecycleState: true } },
      },
    });
    const state = lineage?.targetAssessment?.lifecycleState;
    if (
      !lineage?.targetAssessmentId ||
      !state ||
      !TERMINAL_TARGET_STATES.some((terminal) => terminal === state)
    ) {
      return { compared: 0 };
    }
    const rows = await this.prisma.reassessmentShadowVerdict.findMany({
      where: { reassessmentId, shadowOutcome: null },
      select: { id: true, assessmentRuleId: true, baseDecisionId: true },
    });
    if (rows.length === 0) return { compared: 0 };
    const baseDecisions = await this.prisma.assessmentRuleDecision.findMany({
      where: {
        assessmentId: lineage.baseAssessmentId,
        decisionId: { in: rows.map((row) => row.baseDecisionId) },
      },
      select: { decisionId: true, decision: true },
    });
    const targetCoverage =
      await this.prisma.assessmentDecisionCoverage.findMany({
        where: {
          assessmentId: lineage.targetAssessmentId,
          assessmentRuleId: { in: rows.map((row) => row.assessmentRuleId) },
          resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
        },
        select: {
          assessmentRuleId: true,
          currentDecision: {
            select: {
              decisionId: true,
              decision: true,
              executionMethod: true,
            },
          },
        },
      });
    const baseById = new Map(
      baseDecisions.map((decision) => [decision.decisionId, decision]),
    );
    const targetByRule = new Map(
      targetCoverage.map((coverage) => [
        coverage.assessmentRuleId,
        coverage.currentDecision,
      ]),
    );
    let compared = 0;
    for (const row of rows) {
      const verdict = judge({
        base: baseById.get(row.baseDecisionId)?.decision,
        target: targetByRule.get(row.assessmentRuleId) ?? null,
      });
      const updated = await this.prisma.reassessmentShadowVerdict.updateMany({
        where: { id: row.id, shadowOutcome: null },
        data: {
          shadowOutcome: toPrismaShadowOutcome(verdict.outcome),
          comparedDecisionId: verdict.comparedDecisionId,
          mismatchFields: verdict.mismatch ?? Prisma.DbNull,
        },
      });
      compared += updated.count;
    }
    return { compared };
  }

  /**
   * Business purpose: Make sure every finished real audit has been compared before an administrator reads the gate
   * figures, without needing a completion event.
   * Business rules:
   * - Considers only reassessments with unresolved rows whose target assessment is terminal, in a bounded batch, so a
   *   single read cannot run unbounded work; the next read continues.
   * - A failure comparing one reassessment is logged and does not stop the others.
   * Execution flow:
   * 1. Find the distinct reassessments with unresolved rows and a terminal target.
   * 2. Compare each one through the idempotent comparator.
   * Failure cases:
   * - Per-reassessment errors are logged and skipped; the lookup error propagates.
   * Side effects:
   * - Updates unresolved shadow rows through the comparator.
   */
  async compareResolvable(): Promise<number> {
    const pending = await this.prisma.reassessmentShadowVerdict.findMany({
      where: {
        shadowOutcome: null,
        reassessment: {
          targetAssessment: { lifecycleState: { in: TERMINAL_TARGET_STATES } },
        },
      },
      select: { reassessmentId: true },
      distinct: ["reassessmentId"],
      orderBy: { reassessmentId: "asc" },
      take: COMPARISON_BATCH_REASSESSMENTS,
    });
    let compared = 0;
    for (const { reassessmentId } of pending) {
      try {
        compared += (await this.compareShadowVerdicts(reassessmentId)).compared;
      } catch {
        this.logger.warn(
          `Shadow comparison failed for reassessment ${reassessmentId}`,
        );
      }
    }
    return compared;
  }

  /**
   * Business purpose: Give an administrator the evidence needed to decide whether code reuse may move from SHADOW to
   * ENFORCED: how often reuse would have been wrong, how accurate it was, and how much work it would have saved.
   * Business rules:
   * - Reading the metrics first compares every finished real audit, so the figures are current.
   * - Plan-based ratios use the shadow-mode incremental reassessments whose audit was started: their selected rules
   *   are the denominator, the recorded would-reuse rows the numerator. The fallback rate is the complement.
   * - Model-call, latency and gateway-retry figures are not produced here: shadow adds no calls, and those figures
   *   come from the usage receipts of the real runs.
   * - No data is not an error: counts are zero and ratios are null.
   * Execution flow:
   * 1. Run the lazy comparison.
   * 2. Group the rows by verdict and outcome and total the observed plans.
   * 3. Build the read model.
   * Failure cases:
   * - Database errors propagate as server errors; there is no domain failure.
   * Side effects:
   * - May update unresolved shadow rows through the comparison; otherwise read-only.
   */
  async getMetrics(now: Date = new Date()): Promise<ShadowMetrics> {
    await this.compareResolvable();
    const grouped = await this.prisma.reassessmentShadowVerdict.groupBy({
      by: ["codeVerdict", "shadowOutcome"],
      where: { wouldReuse: true },
      _count: { _all: true },
    });
    const groups: ShadowGroupCount[] = grouped.map((group) => ({
      codeVerdict: fromPrismaCodeRuleVerdict(group.codeVerdict),
      shadowOutcome: group.shadowOutcome
        ? fromPrismaShadowOutcome(group.shadowOutcome)
        : null,
      count: group._count._all,
    }));
    const [totals] = await this.prisma.$queryRaw<
      Array<{ reassessments: number; rules: number }>
    >(Prisma.sql`
      SELECT COUNT(*)::int AS "reassessments",
             COALESCE(SUM(jsonb_array_length(p."payload"->'selectedRules')), 0)::int AS "rules"
      FROM "AssessmentReassessment" r
      JOIN "ReassessmentPlan" p ON p."id" = r."planId"
      WHERE r."executionMode" = ${REASSESSMENT_EXECUTION_MODES.INCREMENTAL}::"ReassessmentExecutionMode"
        AND r."status" <> ${REASSESSMENT_STATUSES.PREPARING}::"ReassessmentStatus"
        AND p."payload"->'codeImpact'->>'reuseMode' = 'SHADOW'
        AND jsonb_path_exists(p."payload", '$.repositories[*] ? (@.changed == true)')
    `);
    return buildShadowMetrics({
      groups,
      plans: {
        observedReassessments: totals?.reassessments ?? 0,
        observedPlanRules: totals?.rules ?? 0,
      },
      generatedAt: now,
    });
  }
}

interface Judgement {
  outcome: ShadowOutcome;
  comparedDecisionId: string | null;
  mismatch: ShadowMismatchFields | null;
}

/**
 * Business purpose: Express that a would-reuse rule could not be fairly compared, so it is excluded from accuracy
 * instead of being counted as agreement or disagreement.
 * Business rules:
 * - NOT_COMPARABLE carries no mismatch detail; it keeps the real decision id when one existed, for traceability.
 * Execution flow:
 * 1. Build the NOT_COMPARABLE judgement for the given compared decision id.
 * Failure cases:
 * - None: every input yields a judgement, and a missing decision is the very case this outcome describes.
 * Side effects:
 * - Pure function: no persistence and no external calls.
 */
function notComparable(comparedDecisionId: string | null): Judgement {
  return {
    outcome: SHADOW_OUTCOMES.NOT_COMPARABLE,
    comparedDecisionId,
    mismatch: null,
  };
}

/**
 * Business purpose: Decide how one would-reuse rule compares with the real run's decision for the same rule.
 * Business rules:
 * - A missing base decision, a missing real decision, a real decision that was itself produced by reuse, or a
 *   decision that fails the current contract cannot be compared fairly and is NOT_COMPARABLE.
 * - Otherwise applicability, compliance and criterion outcomes must all agree for a MATCH.
 * Execution flow:
 * 1. Reject incomparable inputs.
 * 2. Compare the two decisions and carry the target decision id.
 * Failure cases:
 * - None; every input maps to an outcome.
 * Side effects:
 * - Pure function: no persistence and no external calls.
 */
function judge(input: {
  base: unknown;
  target: {
    decisionId: string;
    decision: unknown;
    executionMethod: string;
  } | null;
}): Judgement {
  const target = input.target;
  if (!target) return notComparable(null);
  // A decision that was itself carried by reuse is not an independent real run.
  if (target.executionMethod === DECISION_EXECUTION_METHODS.REVALIDATED_REUSE) {
    return notComparable(target.decisionId);
  }
  const base = toComparableDecision(input.base);
  const real = toComparableDecision(target.decision);
  if (!base || !real) return notComparable(target.decisionId);
  const comparison = compareShadowDecisions(base, real);
  return {
    outcome: comparison.outcome,
    comparedDecisionId: target.decisionId,
    mismatch: comparison.mismatch,
  };
}
