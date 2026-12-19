import {
  DECISION_RESOLUTION_STATES,
  ruleDecisionSchema,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES,
  ASSESSMENT_EVIDENCE_TYPES,
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS,
  DECISION_EXECUTION_METHODS,
  DECISION_REUSE_FAILURE_CODES as FAILURE,
  DECISION_REUSE_OUTCOMES,
  DECISION_SOURCES,
  LEGAL_DEPENDENCY_COMPLETENESS,
  REASSESSMENT_EXECUTION_MODES,
  REASSESSMENT_RULE_ACTIONS,
  REASSESSMENT_STATUSES,
  reassessmentPlanPayloadSchema,
  repositoryDocumentEvidencePayloadSchema,
  type CodeReuseMode,
  type CodeRuleVerdict,
  type DecisionReuseFailureCode,
  type DecisionTechnicalManifest,
  type LegalDependencyManifest,
  type ReassessmentPlanPayload,
  type ReassessmentRuleAction,
} from "@lcsp/contracts/assessment-domain";
import {
  AUDIT_DECISIONS,
  AUDIT_REDACTION_STATUSES,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import {
  isCanonicalRepositorySourcePath,
  isRepositoryPathInSourceScope,
} from "@lcsp/contracts/github-integration";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { LegalDependencyManifestService } from "../../../compliance-rule-set/application/services/legal-dependency-manifest.service.js";
import { evaluateRuleDecisionGate } from "../../domain/autonomous-decision-gate.js";
import { changeSetTouchedPaths } from "../../domain/code-impact.js";
import {
  validateDecisionReuse,
  rebindDecision,
  type EvidenceRebinding,
  type ReuseCandidate,
  type ReuseRepository,
} from "../../domain/decision-reuse.js";
import { buildDecisionTechnicalManifest } from "../../domain/decision-technical-manifest.js";
import {
  assessmentEvidenceId,
  sourceEvidenceRecord,
} from "../commands/accept-assessment-evidence/evidence-identity.js";
import { EvidenceRevalidationService } from "./evidence-revalidation.service.js";
import { readPinnedCodeChangeSets } from "./reassessment-code-impact.service.js";
import { readPinnedCodeImpactAnalyses } from "./code-impact-graph.service.js";
import {
  canonicalJson,
  deterministicUuid,
  sha256Hex,
} from "../../domain/domain-ids.js";
import { projectReassessmentLaw } from "../../domain/reassessment-planner.js";
import {
  AssessmentCaseSupport,
  type PinnedCase,
} from "../../infrastructure/persistence/assessment-case-support.service.js";
import {
  DECISION_REUSE_AUDIT_ACTOR,
  RuleDecisionRecorder,
} from "../commands/submit-rule-decision/rule-decision-recorder.js";
import { AssessmentEventAppender } from "./assessment-event-appender.service.js";
import { loadDecisionLegalManifests } from "./reassessment-legal-impact.service.js";
import { reassessmentLegalProjectionChanged } from "./reassessment-legal-problems.js";

type PlanEntry = NonNullable<
  ReassessmentPlanPayload["legalImpact"]
>["rulePlan"][number];
type ReuseEntry = Pick<
  PlanEntry,
  "assessmentRuleId" | "action" | "baseDecisionId" | "targetDependencyDigest"
> &
  Partial<Pick<PlanEntry, "codeVerdict">>;
interface BaseSelection {
  baseAssessmentId: string;
  ownerId: string;
  rulePlan: readonly ReuseEntry[];
  repositories: readonly ReuseRepository[];
  /** The code-reuse mode pinned in the plan's code-impact block; absent when no code was analysed. */
  reuseMode?: CodeReuseMode;
}
interface SeedInput {
  reassessmentId: string;
  ownerId: string;
  correlationId: string;
  /**
   * Why: Deferred reassessments carry over every valid/rebindable decision instead of running
   * all rules immediately; when true, SHADOW code-reuse plans are upgraded to ENFORCED for
   * seeding (OFF remains disabled).
   */
  enforceCodeReuse?: boolean;
}
/** One rule a SHADOW dry run says incremental code reuse would have carried. */
export interface ShadowDryRunEntry {
  assessmentRuleId: string;
  codeVerdict: CodeRuleVerdict;
  legalAction: ReassessmentRuleAction;
  baseDecisionId: string;
}
interface SeedRule extends SeedInput {
  targetAssessmentId: string;
  source: BaseSelection;
  entry: ReuseEntry;
  target: LegalDependencyManifest;
  repositories: ReassessmentPlanPayload["repositories"];
  /** Proven target locations of changed-pin source evidence; null when no rebinding was attempted. */
  evidenceRebinding: EvidenceRebinding[] | null;
}

/** What a seed needs to carry decisions across a code change, read once per reassessment. */
interface CodeChangeContext {
  /** Pinned at preview; never the current configuration. */
  reuseMode: CodeReuseMode | undefined;
  /** Plan repositories with the touched paths of their stored change sets (null when unproven). */
  repositories: ReuseRepository[];
  /** Identical renames per repository key, old path to new path. */
  renames: Map<string, Map<string, string>>;
  /** The target case's own repository pins (connection, scope, commit); null when they cannot be read. */
  targetPins: PinnedCase | null;
}
type HistoricDecision = NonNullable<
  Awaited<ReturnType<typeof readCurrentDecisions>>[number]["currentDecision"]
>;

interface SeedRejection {
  failure: DecisionReuseFailureCode;
  checks?: Prisma.InputJsonObject[];
  baseDigest?: string;
}
class ReuseRejected extends Error {
  constructor(readonly rejection: SeedRejection) {
    super(rejection.failure);
  }
}

@Injectable()
export class ReassessmentDecisionReuseService {
  private readonly logger = new Logger(ReassessmentDecisionReuseService.name);
  private readonly recorder: RuleDecisionRecorder;

  constructor(
    private readonly prisma: PrismaService,
    private readonly support: AssessmentCaseSupport,
    events: AssessmentEventAppender,
    private readonly audit: AuditWriterService,
    private readonly manifests: LegalDependencyManifestService,
    // Without it no evidence can be rebound, so changed-code reuse always falls back to Root.
    @Optional() private readonly revalidation?: EvidenceRevalidationService,
  ) {
    this.recorder = new RuleDecisionRecorder(support, events, audit);
  }

  /**
   * Business purpose: Estimate how many of the owner's planned revalidation rules could avoid investigation.
   * Business rules:
   * - Only REVALIDATE rules with a current decision, historical legal proof and unchanged repository support count.
   * - Across a code change, a rule counts only in the plan's ENFORCED mode with a CLEAN or REBIND_REQUIRED verdict and
   *   untouched coverage; its source evidence is assumed rebindable because the preview cannot read files.
   * Execution flow:
   * 1. Load the owner-scoped current decisions and their audit-time manifests in batches.
   * 2. Count those whose dependency preconditions pass against the preview's target digests.
   * Failure cases:
   * - An absent or superseded decision contributes zero. Gate and rebinding are deferred to seeding.
   * Side effects:
   * - Read-only database queries and no evidence cloning.
   */
  async estimate(
    db: Prisma.TransactionClient,
    input: BaseSelection,
  ): Promise<number> {
    return (await eligibleEntries(db, input)).length;
  }

  /**
   * Business purpose: Tell the shadow gate which rules incremental code reuse WOULD have carried, without carrying any,
   * so the real FULL run can later be compared against exactly those decisions (D8).
   * Business rules:
   * - Applies only to a prepared, unsubmitted INCREMENTAL reassessment whose plan pinned the SHADOW mode and whose
   *   repository changed; every other mode (OFF, ENFORCED) or an unchanged repository records nothing.
   * - A rule qualifies only if the plan marks it REVALIDATE with a CLEAN or REBIND_REQUIRED code verdict, it is part of
   *   the confirmed scope, and the same pure reuse checks seeding runs would pass if the mode were ENFORCED: the
   *   current base decision, fact-free dependencies, accepted evidence, untouched coverage, a proven stored change set
   *   and an intact pinned graph analysis.
   * - This is an approximation: source evidence is assumed rebindable (as in the preview estimate) because a dry run
   *   reads no files, so a rule whose excerpt could not really be re-located at the target commit is still reported.
   * Execution flow:
   * 1. Load the owner's prepared lineage and return nothing unless it is an unsubmitted SHADOW code reassessment.
   * 2. Read the pinned change sets and graph analyses once (drifted ones leave their repository unproven).
   * 3. Run the pure reuse validation per candidate rule with the mode overridden to ENFORCED.
   * Failure cases:
   * - A missing lineage, unreadable decision or unproven change set yields no entry for that rule; nothing throws for
   *   a rule that would fall back to Root.
   * Side effects:
   * - Read-only database queries. No decision, evidence clone, receipt or audit record is written and no file is read.
   */
  async dryRunCodeReuse(input: SeedInput): Promise<ShadowDryRunEntry[]> {
    const lineage = await this.prisma.assessmentReassessment.findFirst({
      where: {
        id: input.reassessmentId,
        baseAssessment: { ownerId: input.ownerId },
        targetAssessment: {
          ownerId: input.ownerId,
          domainCase: { auditRequestRevision: 0 },
        },
        status: REASSESSMENT_STATUSES.READY_FOR_AUDIT,
        executionMode: REASSESSMENT_EXECUTION_MODES.INCREMENTAL,
      },
      select: {
        baseAssessmentId: true,
        targetAssessmentId: true,
        plan: { select: { payload: true } },
      },
    });
    if (!lineage?.targetAssessmentId) return [];
    const payload = reassessmentPlanPayloadSchema.parse(lineage.plan.payload);
    const impact = payload.legalImpact;
    if (
      !impact ||
      payload.codeImpact?.reuseMode !== CODE_REUSE_MODES.SHADOW ||
      !payload.repositories.some((repository) => repository.changed)
    ) {
      return [];
    }
    const selected = new Set(
      payload.selectedRules.map(({ assessmentRuleId }) => assessmentRuleId),
    );
    const candidates = impact.rulePlan.filter(
      (entry) =>
        selected.has(entry.assessmentRuleId) &&
        (entry.codeVerdict === CODE_RULE_VERDICTS.CLEAN ||
          entry.codeVerdict === CODE_RULE_VERDICTS.REBIND_REQUIRED),
    );
    if (candidates.length === 0) return [];
    const code = await this.codeChangeContext(
      payload,
      lineage.targetAssessmentId,
      input.ownerId,
      input.correlationId,
      input.enforceCodeReuse,
    );
    const eligible = await eligibleEntries(this.prisma, {
      baseAssessmentId: lineage.baseAssessmentId,
      ownerId: input.ownerId,
      rulePlan: candidates,
      repositories: code.repositories,
      reuseMode: CODE_REUSE_MODES.ENFORCED,
    });
    return eligible.flatMap((entry) =>
      entry.baseDecisionId && entry.codeVerdict
        ? [
            {
              assessmentRuleId: entry.assessmentRuleId,
              codeVerdict: entry.codeVerdict,
              legalAction: entry.action,
              baseDecisionId: entry.baseDecisionId,
            },
          ]
        : [],
    );
  }

  /**
   * Business purpose: Pre-seed verified decisions for an incremental reassessment before the first audit starts.
   * Business rules:
   * - Both assessments belong to the owner. The same legal projection must still be current and only selected REVALIDATE entries are eligible.
   * - Across a code change, the reuse mode and per-rule verdicts pinned in the plan govern, never the current
   *   configuration; the stored change sets the plan pinned are re-read and an unproven one makes every rule fall back.
   * - Only in ENFORCED mode, and only for CLEAN or REBIND_REQUIRED rules, are the cited source excerpts re-located in
   *   the target commit through the target case's own connection, outside any database transaction.
   * Execution flow:
   * 1. Load the prepared lineage and validate the legal projection at the plan's pinned evaluation time.
   * 2. When code changed, read the pinned change sets and the target pins once.
   * 3. Per eligible rule, rebind its changed-pin source evidence (ENFORCED only), then seed it under its own case
   *    transaction and persist rejection receipts for unsuccessful attempts.
   * Failure cases:
   * - Legal drift rejects with 409. A rule-specific validation, rebinding or write failure falls through to Root.
   * Side effects:
   * - Reads files at the target commit through the provider (ENFORCED code changes only); writes target decisions,
   *   related evidence and audit metadata, and reuse receipts. Existing receipts are replay fences.
   */
  async seed(input: SeedInput): Promise<void> {
    const lineage = await this.prisma.assessmentReassessment.findFirst({
      where: {
        id: input.reassessmentId,
        baseAssessment: { ownerId: input.ownerId },
        // The audit may already have committed while confirm was waiting to update lineage.
        targetAssessment: {
          ownerId: input.ownerId,
          domainCase: { auditRequestRevision: 0 },
        },
        status: REASSESSMENT_STATUSES.READY_FOR_AUDIT,
        executionMode: REASSESSMENT_EXECUTION_MODES.INCREMENTAL,
      },
      select: {
        baseAssessmentId: true,
        targetAssessmentId: true,
        targetRuleSetVersionId: true,
        plan: { select: { payload: true } },
      },
    });
    if (!lineage?.targetAssessmentId) return;
    const payload = reassessmentPlanPayloadSchema.parse(lineage.plan.payload);
    const impact = payload.legalImpact;
    const date = new Date(`${payload.legalEvaluationDate}T00:00:00.000Z`);
    // Hold the source's shared review lock while reading the entire projection. Audit admission
    // checks again before dispatch so changes between the isolated seed transactions cannot run.
    const target = await this.prisma.$transaction((tx) =>
      this.manifests.build(tx, {
        ruleSetVersionId: lineage.targetRuleSetVersionId,
        evaluatedAt: date,
        lockLegalProjection: true,
      }),
    );
    if (
      !impact ||
      projectReassessmentLaw(date, target) !== impact.legalProjectionDigest
    ) {
      throw reassessmentLegalProjectionChanged(input.correlationId);
    }
    const selected = new Set(
      payload.selectedRules.map(({ assessmentRuleId }) => assessmentRuleId),
    );
    const code = await this.codeChangeContext(
      payload,
      lineage.targetAssessmentId,
      input.ownerId,
      input.correlationId,
      input.enforceCodeReuse,
    );
    for (const entry of impact.rulePlan) {
      if (
        entry.action !== REASSESSMENT_RULE_ACTIONS.REVALIDATE ||
        !selected.has(entry.assessmentRuleId)
      )
        continue;
      const manifest = target.get(entry.assessmentRuleId);
      if (
        !manifest ||
        manifest.dependencyDigest !== entry.targetDependencyDigest
      ) {
        throw reassessmentLegalProjectionChanged(input.correlationId);
      }
      const prepared: Omit<SeedRule, "evidenceRebinding"> = {
        ...input,
        entry,
        target: manifest,
        targetAssessmentId: lineage.targetAssessmentId,
        source: {
          baseAssessmentId: lineage.baseAssessmentId,
          ownerId: input.ownerId,
          rulePlan: [entry],
          repositories: code.repositories,
          reuseMode: code.reuseMode,
        },
        repositories: payload.repositories,
      };
      let evidenceRebinding: EvidenceRebinding[] | null = null;
      try {
        evidenceRebinding = await this.rebindEvidence(prepared, code);
      } catch {
        // An unexpected failure proves nothing: the missing rebinding rejects the rule below.
        this.logger.warn(
          `Evidence rebinding failed for ${input.reassessmentId} / ${entry.assessmentRuleId}`,
        );
      }
      const attempt: SeedRule = { ...prepared, evidenceRebinding };
      try {
        await this.prisma.$transaction((tx) => this.seedRuleInTx(tx, attempt));
      } catch (error: unknown) {
        const rejection =
          error instanceof ReuseRejected
            ? error.rejection
            : { failure: FAILURE.REUSE_PERSISTENCE_FAILED };
        if (!(error instanceof ReuseRejected)) {
          this.logger.warn(
            `Decision reuse fell back to Root for ${input.reassessmentId} / ${entry.assessmentRuleId}`,
          );
        }
        // The first transaction has rolled back. Create a rejection only if a concurrent seed has not won.
        await this.prisma.$transaction(async (tx) => {
          if (await lockPendingAttempt(tx, attempt)) {
            await tx.assessmentDecisionReuseReceipt.create({
              data: {
                ...receiptIdentity(attempt, rejection.baseDigest),
                outcome: DECISION_REUSE_OUTCOMES.REJECTED,
                failureCodes: [rejection.failure],
                checks: rejection.checks ?? [],
              },
            });
          }
        });
      }
    }
  }

  /**
   * Business purpose: Gather once per reassessment what carrying decisions across a code change depends on.
   * Business rules:
   * - The rollout mode is the one pinned in the plan (a plan previewed in SHADOW is never executed as ENFORCED).
   * - Changed paths come only from the stored change sets the plan pinned (D5); a missing, incomplete or mismatching
   *   set leaves its repository unproven, so every rule touching changed code falls back to Root.
   * - The same applies to a concluded graph analysis the plan pinned: if the owner's stored row no longer has the
   *   pinned status and digest, the repository is unproven (the graph-narrowed verdict cannot be trusted).
   * - Only identical renames are followed when re-locating evidence.
   * - The target pins (connection, scope, commit) are read only when ENFORCED can actually rebind.
   * Execution flow:
   * 1. Without changed code or code impact, return the plan repositories unchanged.
   * 2. Re-read the pinned change sets and graph analyses and attach each changed repository's touched paths (none for
   *    a drifted repository) and renames.
   * 3. In ENFORCED, read the target case pins in a short transaction.
   * Failure cases:
   * - Unreadable target pins yield null, which makes every rebinding (and so every changed-code reuse) fail.
   * Side effects:
   * - Read-only database queries.
   */
  private async codeChangeContext(
    payload: ReassessmentPlanPayload,
    targetAssessmentId: string,
    ownerId: string,
    correlationId: string,
    enforceCodeReuse?: boolean,
  ): Promise<CodeChangeContext> {
    const pinnedMode = payload.codeImpact?.reuseMode;
    // Deferred runs rely on carrying over unchanged/rebindable decisions across commits even when
    // the environment defaults to SHADOW rollout.
    const reuseMode =
      enforceCodeReuse && pinnedMode === CODE_REUSE_MODES.SHADOW
        ? CODE_REUSE_MODES.ENFORCED
        : pinnedMode;
    const unchanged: CodeChangeContext = {
      reuseMode,
      repositories: payload.repositories,
      renames: new Map(),
      targetPins: null,
    };
    if (
      !payload.codeImpact ||
      !payload.repositories.some((repository) => repository.changed)
    ) {
      return unchanged;
    }
    const { changeSets } = await readPinnedCodeChangeSets(this.prisma, payload);
    const { driftedRepositoryKeys } = await readPinnedCodeImpactAnalyses(
      this.prisma,
      { payload, ownerId },
    );
    for (const key of driftedRepositoryKeys) changeSets.delete(key);
    let targetPins: PinnedCase | null = null;
    if (reuseMode === CODE_REUSE_MODES.ENFORCED) {
      try {
        targetPins = await this.prisma.$transaction((tx) =>
          this.support.loadPins(tx, targetAssessmentId, correlationId),
        );
      } catch {
        targetPins = null;
      }
    }
    return {
      reuseMode,
      repositories: payload.repositories.map((repository) => ({
        ...repository,
        changedPaths: repository.changed
          ? changeSetTouchedPaths(changeSets.get(repository.repositoryKey))
          : [],
      })),
      renames: new Map(
        [...changeSets].map(([key, changeSet]) => [
          key,
          new Map(
            changeSet.renamedFiles
              .filter((rename) => rename.identical)
              .map((rename) => [rename.oldPath, rename.newPath]),
          ),
        ]),
      ),
      targetPins,
    };
  }

  /**
   * Business purpose: Prove where each source excerpt a base decision cited now lives in the target commit, so a
   * decision about code that only moved can be carried instead of investigated again (D6).
   * Business rules:
   * - Attempted only in the plan's ENFORCED mode, for CLEAN or REBIND_REQUIRED rules, when every changed repository's
   *   change set is proven and the rule has no receipt yet (receipts are replay fences, so no file is read twice).
   * - Each changed repository is revalidated separately with a manifest narrowed to that repository, through the
   *   target case's own connection, at the plan's target commit and inside the target pin's source scope.
   * - Search coverage is never sent to the file reader: it is carried or rejected by the validator from the change set.
   * - A repository whose revalidation fails contributes no entry, so its evidence is rejected (EVIDENCE_REBIND_FAILED).
   * Execution flow:
   * 1. Return null when rebinding does not apply.
   * 2. Read the base decision's current evidence (owner-scoped) and, per changed repository, its positive evidence.
   * 3. Revalidate the narrowed manifest and map every rebound excerpt back to its base evidence row.
   * Failure cases:
   * - Null or missing entries for anything not proven; provider failures are returned as failed revalidations.
   * Side effects:
   * - Read-only database queries and provider file reads; no persistence.
   */
  private async rebindEvidence(
    attempt: Omit<SeedRule, "evidenceRebinding">,
    code: CodeChangeContext,
  ): Promise<EvidenceRebinding[] | null> {
    const verdict = attempt.entry.codeVerdict;
    const changed = code.repositories.filter(
      (repository) => repository.changed,
    );
    const pins = code.targetPins;
    if (
      code.reuseMode !== CODE_REUSE_MODES.ENFORCED ||
      !this.revalidation ||
      !pins ||
      (verdict !== CODE_RULE_VERDICTS.CLEAN &&
        verdict !== CODE_RULE_VERDICTS.REBIND_REQUIRED) ||
      changed.length === 0 ||
      changed.some((repository) => !Array.isArray(repository.changedPaths))
    ) {
      return null;
    }
    const receipt = await this.prisma.assessmentDecisionReuseReceipt.findUnique(
      {
        where: {
          reassessmentId_assessmentRuleId: {
            reassessmentId: attempt.reassessmentId,
            assessmentRuleId: attempt.entry.assessmentRuleId,
          },
        },
        select: { receiptId: true },
      },
    );
    if (receipt) return null;
    const [row] = await readCurrentDecisions(this.prisma, attempt.source);
    const base = row?.currentDecision;
    if (!base || base.decisionId !== attempt.entry.baseDecisionId) return null;
    // Files are read only for a rule that every other check would already accept.
    const legal = await loadDecisionLegalManifests(this.prisma, {
      assessmentId: attempt.source.baseAssessmentId,
      ownerId: attempt.ownerId,
      decisions: [base],
    });
    const provisional = validateDecisionReuse(
      toCandidate(
        base,
        legal.get(base.decisionId) ?? null,
        attempt.target,
        attempt.entry.targetDependencyDigest ?? "",
        code.repositories,
        {
          codeVerdict: verdict,
          reuseMode: code.reuseMode,
          evidenceRebinding: null,
        },
      ),
      { rebindingProvisional: true },
    );
    if (!provisional.ok) return null;
    const rebinding: EvidenceRebinding[] = [];
    for (const repository of changed) {
      const rows = base.evidenceDependencies
        .map(({ evidence }) => evidence)
        .filter(
          (evidence) =>
            evidence.type !== ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE &&
            evidence.type !== ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER &&
            (evidence.repositoryKey === repository.repositoryKey ||
              (evidence.repositoryKey === null &&
                code.repositories.length === 1)),
        );
      if (rows.length === 0) continue;
      const planned = attempt.repositories.find(
        (entry) => entry.repositoryKey === repository.repositoryKey,
      );
      const pin = pins.repositories.find(
        (entry) => entry.repositoryKey === repository.repositoryKey,
      );
      if (
        !planned ||
        !pin ||
        pin.repositoryCommit.toLowerCase() !==
          planned.targetCommit.toLowerCase()
      ) {
        continue;
      }
      const manifest = technicalManifest(base, rows);
      const result = await this.revalidation.revalidate({
        ownerId: attempt.ownerId,
        connectionId: pin.connectionId,
        repositoryFullName: planned.repositoryFullName,
        targetCommit: planned.targetCommit,
        sourcePathPrefix: pin.sourcePathPrefix,
        manifest,
        renameMap: code.renames.get(repository.repositoryKey) ?? new Map(),
        correlationId: attempt.correlationId,
      });
      if (!result.ok) continue;
      for (const evidence of rows) {
        if (evidence.type !== ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE) {
          continue;
        }
        const [item] = technicalManifest(base, [evidence]).positiveEvidence;
        const index = item
          ? manifest.positiveEvidence.findIndex(
              (candidate) => canonicalJson(candidate) === canonicalJson(item),
            )
          : -1;
        const found = index >= 0 ? result.rebound[index] : undefined;
        if (found?.ok) {
          rebinding.push({
            baseEvidenceId: evidence.evidenceId,
            path: found.path,
            startLine: found.startLine,
            endLine: found.endLine,
          });
        }
      }
    }
    return rebinding;
  }

  /**
   * Business purpose: Give the target case an accepted, traceable decision only after server revalidation succeeds.
   * Business rules:
   * - The new case still owns the pinned repository set and has untouched rule coverage.
   * - Across a code change, only the pre-proven rebinding is used; the receipt records every rebound excerpt.
   * Execution flow:
   * 1. Lock and verify the target attempt, then check the base decision's current coverage and recorded manifest.
   * 2. Build the target evidence mapping (cloned or rebound onto the target commit), rebind the result to target pins
   *    and run its decision gate.
   * 3. Resolve coverage with the shared recorder and append the accepted receipt and reuse audit.
   * Failure cases:
   * - Missing authority, references or gate acceptance leaves no partial decision or evidence.
   * Side effects:
   * - Writes only to the target case and its reassessment lineage in the per-rule transaction.
   */
  private async seedRuleInTx(
    tx: Prisma.TransactionClient,
    input: SeedRule,
  ): Promise<void> {
    if (!(await lockPendingAttempt(tx, input))) return;
    const {
      entry,
      target,
      source,
      targetAssessmentId: assessmentId,
      correlationId,
    } = input;
    const [row] = await readCurrentDecisions(tx, source);
    const base = row?.currentDecision;
    if (!base || base.decisionId !== entry.baseDecisionId) {
      throw new ReuseRejected({ failure: FAILURE.BASE_DECISION_NOT_ACCEPTED });
    }
    const manifests = await loadDecisionLegalManifests(tx, {
      assessmentId: source.baseAssessmentId,
      ownerId: input.ownerId,
      decisions: [base],
    });
    const baseManifest = manifests.get(base.decisionId) ?? null;
    const check = validateDecisionReuse(
      toCandidate(
        base,
        baseManifest,
        target,
        entry.targetDependencyDigest ?? "",
        source.repositories,
        {
          codeVerdict: entry.codeVerdict ?? null,
          reuseMode: source.reuseMode,
          evidenceRebinding: input.evidenceRebinding,
        },
      ),
    );
    const baseDigest = baseManifest?.dependencyDigest;
    const checks: Prisma.InputJsonObject[] = check.checks.map((record) => ({
      ...record,
    }));
    if (!check.ok) {
      await tx.assessmentDecisionReuseReceipt.create({
        data: {
          ...receiptIdentity(input, baseDigest),
          outcome: DECISION_REUSE_OUTCOMES.REJECTED,
          failureCodes: check.failures,
          checks,
        },
      });
      return;
    }

    await this.support.lockCase(tx, assessmentId);
    const pins = await this.support.loadPins(
      tx,
      assessmentId,
      correlationId,
      true,
    );
    // The confirmed plan is the membership authority before the first audit exists.
    // The Root-facing requireCoverage guard requires an audit item in selected mode.
    const coverage = await tx.assessmentDecisionCoverage.findFirst({
      where: {
        assessmentId,
        assessmentRuleId: entry.assessmentRuleId,
        ruleSetVersionId: pins.ruleSetVersionId,
        assessmentCase: {
          auditRequestRevision: 0,
          assessment: { ownerId: input.ownerId },
        },
      },
    });
    if (
      !coverage ||
      coverage.currentDecisionId ||
      coverage.decisionRevision !== 0 ||
      coverage.resolutionState !== DECISION_RESOLUTION_STATES.PENDING
    ) {
      throw new ReuseRejected({
        failure: FAILURE.GATE_REJECTED,
        checks,
        baseDigest,
      });
    }
    const decision = ruleDecisionSchema.parse(base.decision);
    // Only the gate context's rule metadata is needed before cloning. Rebuild the full context after cloning.
    const rule = (
      await this.support.buildValidationContext(tx, {
        assessmentId,
        pins,
        decision,
      })
    ).rule;
    if (!rule)
      throw new ReuseRejected({
        failure: FAILURE.REBIND_REFERENCE_MISSING,
        checks,
        baseDigest,
      });
    const evidenceMap = await cloneEvidence(
      tx,
      input,
      pins,
      base,
      checks,
      baseDigest,
    );
    // The receipt records where every rebound excerpt was proven to live in the target commit.
    const movedEvidence = (input.evidenceRebinding ?? []).flatMap((entry) => {
      const targetEvidenceId = evidenceMap.get(entry.baseEvidenceId);
      return targetEvidenceId ? [{ ...entry, targetEvidenceId }] : [];
    });
    if (movedEvidence.length > 0) {
      checks.push({ evidenceRebinding: movedEvidence });
    }
    const rebound = rebindDecision(decision, {
      ruleSetVersionId: pins.ruleSetVersionId,
      repositorySnapshotId: pins.repositorySnapshotId,
      repositoryCommit: pins.repositoryCommit,
      caseRevision: pins.caseRevision,
      assessmentRuleVersion: rule.assessmentRuleVersion,
      evidenceIdMap: evidenceMap,
      legalContextIds: rule.legalContextIds,
    });
    if (!rebound.ok)
      throw new ReuseRejected({ failure: rebound.failure, checks, baseDigest });
    const current = await this.support.buildValidationContext(tx, {
      assessmentId,
      pins,
      decision: rebound.decision,
    });
    const gate = evaluateRuleDecisionGate(rebound.decision, current);
    if (!gate.accepted) {
      throw new ReuseRejected({
        failure: FAILURE.GATE_REJECTED,
        baseDigest,
        checks: [
          ...checks,
          {
            gateFailures: [
              ...gate.validationFailures.map(
                ({ code, ref }) => `${code}:${ref}`,
              ),
              ...gate.semanticFailures,
              ...gate.sufficiency.failedCriteria.map(
                (criterion) => `SUFFICIENCY_${criterion}`,
              ),
            ],
          },
        ],
      });
    }
    const receiptId = deterministicUuid(
      `reuse-receipt:${input.reassessmentId}:${entry.assessmentRuleId}`,
    );
    const { decisionId } = await this.recorder.recordAcceptedInTx(tx, {
      assessmentId,
      correlationId,
      auditRequestId: null,
      pins,
      decision: rebound.decision,
      requestDigest: sha256Hex(canonicalJson(rebound.decision)),
      idempotencyKey: `reuse:${input.reassessmentId}:${entry.assessmentRuleId}`,
      expectedDecisionRevision: 0,
      coverageState: coverage.resolutionState,
      gateResult: {
        ...gate,
        traceRecord: {
          ...gate.traceRecord,
          decisionSource: DECISION_SOURCES.SERVER_VERIFIED,
        },
      },
      provenance: {
        derivedFromDecisionId: base.decisionId,
        executionMethod: DECISION_EXECUTION_METHODS.REVALIDATED_REUSE,
        validationReceiptId: receiptId,
      },
    });
    await tx.assessmentDecisionReuseReceipt.create({
      data: {
        ...receiptIdentity(input, baseDigest),
        receiptId,
        targetDecisionId: decisionId,
        outcome: DECISION_REUSE_OUTCOMES.ACCEPTED,
        checks,
      },
    });
    await this.audit.writeInTx(
      {
        eventType: ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES.RULE_DECISION_REUSED,
        actorId: DECISION_REUSE_AUDIT_ACTOR.id,
        actor: DECISION_REUSE_AUDIT_ACTOR,
        assessmentId,
        correlationId,
        resourceType: AUDIT_RESOURCE_TYPES.assessment,
        resourceId: assessmentId,
        decision: AUDIT_DECISIONS.allow,
        redactionStatus: AUDIT_REDACTION_STATUSES.none,
        payload: {
          decisionId,
          reassessmentId: input.reassessmentId,
          derivedFromDecisionId: base.decisionId,
          receiptId,
        },
      },
      tx,
    );
  }
}

/**
 * Business purpose: Find the planned revalidation rules whose pure reuse checks pass, which is what the preview
 * estimates and what the shadow gate reports as "would be reused".
 * Business rules:
 * - Only REVALIDATE entries with a current base decision and a target legal digest are considered.
 * - The reuse validator runs in provisional-rebinding mode: files are never read, so source evidence counts as
 *   rebindable. Verdict, mode, coverage and change-set checks are exact.
 * Execution flow:
 * 1. Load the owner-scoped current decisions and their audit-time legal manifests in batches.
 * 2. Keep each entry whose decision passes the pure validation against the entry's target digest.
 * Failure cases:
 * - An absent or superseded decision, or any failed check, drops that entry.
 * Side effects:
 * - Read-only database queries.
 */
async function eligibleEntries(
  db: Prisma.TransactionClient,
  input: BaseSelection,
): Promise<ReuseEntry[]> {
  const rulePlan = input.rulePlan.filter(
    (entry) =>
      entry.action === REASSESSMENT_RULE_ACTIONS.REVALIDATE &&
      entry.baseDecisionId &&
      entry.targetDependencyDigest,
  );
  if (!rulePlan.length) return [];
  const decisions = await readCurrentDecisions(db, { ...input, rulePlan });
  const current = decisions.flatMap(({ currentDecision }) =>
    currentDecision ? [currentDecision] : [],
  );
  const decisionById = new Map(
    current.map((decision) => [decision.decisionId, decision]),
  );
  const manifests = await loadDecisionLegalManifests(db, {
    assessmentId: input.baseAssessmentId,
    ownerId: input.ownerId,
    decisions: current,
  });
  return rulePlan.filter((entry) => {
    const decision =
      entry.baseDecisionId && decisionById.get(entry.baseDecisionId);
    if (!decision || !entry.targetDependencyDigest) return false;
    return validateDecisionReuse(
      toCandidate(
        decision,
        manifests.get(decision.decisionId) ?? null,
        {
          assessmentRuleId: entry.assessmentRuleId,
          completeness: LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE,
          dependencyDigest: entry.targetDependencyDigest,
        },
        entry.targetDependencyDigest,
        input.repositories,
        {
          codeVerdict: entry.codeVerdict ?? null,
          reuseMode: input.reuseMode,
          evidenceRebinding: null,
        },
      ),
      { rebindingProvisional: true },
    ).ok;
  });
}

/**
 * Business purpose: Read the exact historical decisions still current for the owner's source assessment.
 * Business rules:
 * - Coverage must be resolved and pinned to the same case and decision ids recorded in preview.
 * Execution flow:
 * 1. Load owner-scoped coverage, its current decision and the decision's persisted dependencies.
 * Failure cases:
 * - Missing or no-longer-current decisions cannot seed a reassessment.
 * Side effects:
 * - Read-only query.
 */
function readCurrentDecisions(
  db: Prisma.TransactionClient,
  input: BaseSelection,
) {
  return db.assessmentDecisionCoverage.findMany({
    where: {
      assessmentId: input.baseAssessmentId,
      assessmentCase: { assessment: { ownerId: input.ownerId } },
      resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
      OR: input.rulePlan.map((entry) => ({
        assessmentRuleId: entry.assessmentRuleId,
        currentDecisionId: entry.baseDecisionId,
      })),
    },
    select: {
      currentDecision: {
        include: {
          evidenceDependencies: { include: { evidence: true } },
          factDependencies: { select: { factId: true } },
        },
      },
    },
  });
}

/**
 * Business purpose: Serialize retries and keep reuse limited to the owner's prepared target.
 * Business rules:
 * - A seed may proceed only while the target still owns a READY_FOR_AUDIT lineage without a receipt.
 * Execution flow:
 * 1. Lock the target Assessment row scoped to owner, then inspect the lineage and receipt.
 * Failure cases:
 * - Return false for completed, missing, or foreign attempts.
 * Side effects:
 * - Takes a transaction-local row lock and performs read-only queries.
 */
async function lockPendingAttempt(
  tx: Prisma.TransactionClient,
  input: SeedRule,
): Promise<boolean> {
  const locked = await tx.$queryRaw<Array<{ owned: number }>>(
    Prisma.sql`SELECT 1 AS owned FROM "Assessment" WHERE "id" = ${input.targetAssessmentId} AND "ownerId" = ${input.ownerId} FOR UPDATE`,
  );
  if (!locked.length) return false;
  const lineage = await tx.assessmentReassessment.findFirst({
    where: {
      id: input.reassessmentId,
      targetAssessmentId: input.targetAssessmentId,
      status: REASSESSMENT_STATUSES.READY_FOR_AUDIT,
      targetAssessment: {
        ownerId: input.ownerId,
        domainCase: { auditRequestRevision: 0 },
      },
    },
    select: { id: true },
  });
  if (!lineage) return false;
  const receipt = await tx.assessmentDecisionReuseReceipt.findUnique({
    where: {
      reassessmentId_assessmentRuleId: {
        reassessmentId: input.reassessmentId,
        assessmentRuleId: input.entry.assessmentRuleId,
      },
    },
    select: { receiptId: true },
  });
  return !receipt;
}

/**
 * Business purpose: Bind portable historical evidence to the target case's verified repository pins.
 * Business rules:
 * - On an unchanged pin, evidence retains its content identity and immutable commit. A document snapshot locator follows its verified source pin.
 * - On a changed pin, evidence must come from the pin's previous commit and is written on the target commit: source
 *   evidence only with a proven rebinding (new path and lines, same excerpt hash, identity recomputed exactly as an
 *   accepted Root citation would be), search coverage unchanged (the validator proved no changed file touches it).
 *   Anything else cannot be carried.
 * Execution flow:
 * 1. Resolve each historical evidence pin against both plan and target, including legacy single-pin evidence.
 * 2. Derive the target content, payload and id (stable clone id, or the citation identity for rebound source).
 * 3. Upsert the evidence, then verify a previous row still has the same authority.
 * Failure cases:
 * - An absent or inconsistent pin, document locator or conflicting clone rejects the attempt
 *   (EVIDENCE_PIN_UNCHANGED_REQUIRED); unrebindable changed-pin evidence rejects with EVIDENCE_REBIND_FAILED.
 * Side effects:
 * - Creates target evidence inside the current rule transaction. Existing matching evidence is left intact; base rows are never written.
 */
async function cloneEvidence(
  tx: Prisma.TransactionClient,
  input: SeedRule,
  pins: PinnedCase,
  base: HistoricDecision,
  checks: Prisma.InputJsonObject[],
  baseDigest: string | undefined,
): Promise<Map<string, string>> {
  const evidenceMap = new Map<string, string>();
  const rejected = {
    failure: FAILURE.EVIDENCE_PIN_UNCHANGED_REQUIRED,
    checks,
    baseDigest,
  };
  const unrebindable = { ...rejected, failure: FAILURE.EVIDENCE_REBIND_FAILED };
  const rebinding = new Map(
    (input.evidenceRebinding ?? []).map((entry) => [
      entry.baseEvidenceId,
      entry,
    ]),
  );
  for (const { evidence } of base.evidenceDependencies) {
    const key =
      evidence.repositoryKey ??
      (pins.repositories.length === 1
        ? pins.repositories[0].repositoryKey
        : null);
    const pin = pins.repositories.find((repo) => repo.repositoryKey === key);
    const planned = input.repositories.find(
      (repo) => repo.repositoryKey === key,
    );
    if (!pin || !planned || !pins.repositorySetRecorded) {
      throw new ReuseRejected(rejected);
    }
    let payload = evidence.payload;
    let contentSha256 = evidence.contentSha256;
    let evidenceId = deterministicUuid(
      `${input.targetAssessmentId}:${evidence.evidenceId}`,
    );
    if (!planned.changed) {
      if (pin.repositoryCommit !== evidence.repositoryCommit) {
        throw new ReuseRejected(rejected);
      }
      if (evidence.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT) {
        const parsed =
          repositoryDocumentEvidencePayloadSchema.safeParse(payload);
        if (
          !parsed.success ||
          parsed.data.snapshotId !== planned.baseRepositorySnapshotId
        )
          throw new ReuseRejected(rejected);
        payload = { ...parsed.data, snapshotId: pin.repositorySnapshotId };
      }
    } else {
      const moved = rebinding.get(evidence.evidenceId);
      if (
        evidence.repositoryCommit !== planned.previousCommit ||
        pin.repositoryCommit.toLowerCase() !==
          planned.targetCommit.toLowerCase()
      ) {
        throw new ReuseRejected(unrebindable);
      }
      if (evidence.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE) {
        if (
          !moved ||
          !isCanonicalRepositorySourcePath(moved.path) ||
          !isRepositoryPathInSourceScope(moved.path, pin.sourcePathPrefix)
        ) {
          throw new ReuseRejected(unrebindable);
        }
        const record = sourceEvidenceRecord({
          ...moved,
          excerptSha256: evidence.contentSha256,
        });
        payload = record.payload;
        contentSha256 = record.contentSha256;
        evidenceId = assessmentEvidenceId({
          assessmentId: input.targetAssessmentId,
          repositoryKey: pin.repositoryKey,
          repositoryCommit: pin.repositoryCommit,
          identity: record.identity,
          repositoryCount: pins.repositories.length,
        });
      } else if (evidence.type !== ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE) {
        throw new ReuseRejected(unrebindable);
      }
    }
    const clone = await tx.assessmentEvidence.upsert({
      where: {
        evidenceId_assessmentId: {
          evidenceId,
          assessmentId: input.targetAssessmentId,
        },
      },
      update: {},
      create: {
        evidenceId,
        assessmentId: input.targetAssessmentId,
        state: evidence.state,
        type: evidence.type,
        repositoryCommit: pin.repositoryCommit,
        repositoryKey: pin.repositoryKey,
        contentSha256,
        payload: payload === null ? Prisma.JsonNull : payload,
      },
    });
    if (
      clone.state !== evidence.state ||
      clone.type !== evidence.type ||
      clone.repositoryKey !== pin.repositoryKey ||
      clone.repositoryCommit !== pin.repositoryCommit ||
      clone.contentSha256 !== contentSha256 ||
      canonicalJson(clone.payload) !== canonicalJson(payload)
    ) {
      throw new ReuseRejected(rejected);
    }
    evidenceMap.set(evidence.evidenceId, evidenceId);
  }
  return evidenceMap;
}

/**
 * Business purpose: Describe the positive evidence of a base decision the way impact analysis does, so rebinding
 * re-locates exactly the excerpts the plan's verdict was computed from.
 * Business rules:
 * - Uses the shared manifest builder; rows that fail their contract schema mark the manifest incomplete, which the
 *   revalidation service refuses to rebind.
 * Execution flow:
 * 1. Build the technical manifest of the given evidence rows without fact dependencies.
 * Failure cases:
 * - None: invalid rows are expressed as an incomplete manifest.
 * Side effects:
 * - Pure function.
 */
function technicalManifest(
  base: HistoricDecision,
  rows: HistoricDecision["evidenceDependencies"][number]["evidence"][],
): DecisionTechnicalManifest {
  return buildDecisionTechnicalManifest({
    assessmentRuleId: base.assessmentRuleId,
    decisionId: base.decisionId,
    pins: {},
    evidence: rows.map((row) => ({
      evidenceId: row.evidenceId,
      type: row.type,
      state: row.state,
      repositoryKey: row.repositoryKey,
      repositoryCommit: row.repositoryCommit,
      contentSha256: row.contentSha256,
      payload: row.payload,
    })),
    factIds: [],
  });
}

/**
 * Business purpose: Supply the same historical validation inputs to preview and execution.
 * Business rules:
 * - The evidence and fact ledger linked to the current decision is the complete dependency inventory.
 * - Code-change inputs (pinned verdict, pinned reuse mode, proven rebinding) are passed through unchanged.
 * Execution flow:
 * 1. Extract exact dependency ids and combine them with the pinned manifests, repository checks and code inputs.
 * Failure cases:
 * - The caller's validator rejects incomplete proof.
 * Side effects:
 * - Pure conversion of loaded records.
 */
function toCandidate(
  base: HistoricDecision,
  baseManifest: LegalDependencyManifest | null,
  targetManifest: ReuseCandidate["targetManifest"],
  planDependencyDigest: string,
  repositories: readonly ReuseRepository[],
  code: Pick<ReuseCandidate, "codeVerdict" | "reuseMode" | "evidenceRebinding">,
): ReuseCandidate {
  return {
    ...code,
    baseDecision: {
      ...base,
      evidenceDependencyIds: base.evidenceDependencies.map(
        ({ evidenceId }) => evidenceId,
      ),
      factDependencyIds: base.factDependencies.map(({ factId }) => factId),
    },
    baseManifest,
    targetManifest,
    planDependencyDigest,
    repositories,
    baseEvidence: base.evidenceDependencies.map(({ evidence }) => evidence),
  };
}

/**
 * Business purpose: Identify the same attempted reuse in accepted, rejected and replayed receipts.
 * Business rules:
 * - Null base digest means the historical legal proof was unavailable.
 * Execution flow:
 * 1. Copy the frozen rule and decision ids and dependency digests from the attempt.
 * Failure cases:
 * - The caller's eligibility and uniqueness checks govern whether a receipt can be written.
 * Side effects:
 * - Pure construction of receipt data.
 */
function receiptIdentity(input: SeedRule, baseDigest?: string) {
  return {
    reassessmentId: input.reassessmentId,
    targetAssessmentId: input.targetAssessmentId,
    assessmentRuleId: input.entry.assessmentRuleId,
    baseDecisionId: input.entry.baseDecisionId,
    baseDependencyDigest: baseDigest ?? null,
    targetDependencyDigest: input.target.dependencyDigest,
  };
}
