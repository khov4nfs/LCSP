import { randomUUID } from "node:crypto";

import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_ERROR_CODES,
  ASSESSMENT_EVENT_ACTOR_TYPES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_ARTIFACT_KINDS,
  ASSESSMENT_DOMAIN_ERROR_CODES,
  ASSESSMENT_FINAL_REPORT_V4_SCHEMA_VERSION,
  generateAssessmentFinalReportResultSchema,
  type GenerateAssessmentFinalReportResult,
  type SubmitAssessmentFinalReportRequest,
} from "@lcsp/contracts/assessment-domain";
import {
  assessmentFinalReportV3Schema,
  assessmentFinalReportV4Schema,
  countReportOutcomes,
  deriveAutomaticReportRiskAssessment,
  UNASSESSED_REPORT_RISK_SNAPSHOT,
  type AssessmentFinalReportV3,
  type AssessmentFinalReportV4,
} from "@lcsp/contracts/assessment-report";
import { AUDIT_ACTOR_TYPES } from "@lcsp/contracts/audit";
import { AUTH_ERROR_CODES, AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { HttpException, HttpStatus, Logger } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import {
  ArtifactLifecycleState,
  AssessmentArtifactKind,
  AssessmentDecisionRecordState,
  Prisma,
} from "@prisma/client";
import { ZodError } from "zod";

import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import {
  ArtifactStorageService,
  buildChunkedManifest,
} from "../../../../../platform/storage/artifact-storage.service.js";
import { canonicalJson, sha256Hex } from "../../../domain/domain-ids.js";
import { AssessmentCompletionGate } from "../../services/assessment-completion-gate.service.js";
import { AssessmentEventAppender } from "../../services/assessment-event-appender.service.js";
import {
  completedRiskPhase,
  verifyStatutoryRisk,
} from "../../services/assessment-risk-phase.js";
import {
  classifyFinalReportFailure,
  finalReportFailureCode,
  FinalReportIntegrityError,
  isFinalReportDependencyUnavailable,
  withFinalReportDependencyDeadline,
} from "../../services/final-report-error-classifier.js";
import {
  buildAssessmentFinalReportV3,
  FinalReportAssemblyError,
} from "../submit-assessment-final-report/assessment-final-report-v3.builder.js";
import {
  buildAssessmentFinalReportV4,
  finalReportNeedsRepositorySet,
} from "../submit-assessment-final-report/assessment-final-report-v4.builder.js";
import { GenerateAssessmentFinalReportCommand } from "./generate-assessment-final-report.command.js";

const MAX_REVISION_RETRIES = 2;

/**
 * Business purpose: Build a neutral executive summary for a customer-generated FINAL_REPORT covering evaluated rules.
 *
 * Business rules:
 * - State exact evaluated vs. total rule counts and outcome totals without emitting unresolved sentinel tokens.
 * - Rules the auditor could not settle are reported as "not determined (insufficient evidence)" so they are never
 *   folded into the compliant or non-compliant totals; the clause appears only when such rules exist.
 *
 * Execution flow:
 * 1. Summarize outcome counts across evaluated decisions, adding the undetermined count only when present.
 * 2. Distinguish full coverage from partial coverage using plain prose.
 *
 * Failure cases:
 * - Pure deterministic formatting over verified integer counts; cannot fail.
 *
 * Side effects:
 * - Pure read-only formatting without persistence or state changes.
 */
export function buildCustomerReportSummary(input: {
  evaluatedRulesCount: number;
  totalRulesCount: number;
  compliantCount: number;
  nonCompliantCount: number;
  notApplicableCount: number;
  insufficientEvidenceCount: number;
  needsReviewCount?: number;
}): string {
  // The undetermined count is stated only when present, so older wording is unchanged for settled assessments.
  const undetermined =
    input.insufficientEvidenceCount > 0
      ? `, ${input.insufficientEvidenceCount} not determined (insufficient evidence)`
      : "";
  const counts = `${input.compliantCount} compliant, ${input.nonCompliantCount} non-compliant, ${input.notApplicableCount} not applicable${undetermined}`;
  const reviewNote =
    (input.needsReviewCount ?? 0) > 0
      ? ` ${input.needsReviewCount} additional evaluated rules need evidence or verification review before inclusion.`
      : "";
  if (input.evaluatedRulesCount >= input.totalRulesCount) {
    return `Compliance assessment report covering ${input.evaluatedRulesCount} evaluated rules (${counts}).${reviewNote}`;
  }
  return `Compliance assessment report generated from ${input.evaluatedRulesCount} of ${input.totalRulesCount} evaluated rules (${counts}).${reviewNote} Remaining rules had not completed evaluation when generated.`;
}

@CommandHandler(GenerateAssessmentFinalReportCommand)
export class GenerateAssessmentFinalReportHandler implements ICommandHandler<GenerateAssessmentFinalReportCommand> {
  private readonly logger = new Logger(
    GenerateAssessmentFinalReportHandler.name,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ArtifactStorageService,
    private readonly gate: AssessmentCompletionGate,
    private readonly events: AssessmentEventAppender,
  ) {}

  /**
   * Business purpose: Allow an authorized customer to generate or refresh an ACTIVE FINAL_REPORT artifact once at least one rule decision has resolved, even when remaining selected or pinned rules have not finished.
   *
   * Business rules:
   * - Only the owning customer may trigger report generation; foreign or non-customer requests fail with masked 404.
   * - Owner capability settings (`artifactsEnabled === false`) are enforced with 403 before storage writes.
   * - Pin integrity, legal provenance, and per-decision evidence validation remain strictly enforced via `inspectInTx(..., { allowPartial: true })`.
   * - At least one valid resolved decision is required; incomplete, paused, failed, or HITL-blocked rules are excluded cleanly when partial.
   * - Generating or refreshing a partial report does NOT alter `Assessment.lifecycleState`, preserving in-flight execution or HITL resumption.
   *
   * Execution flow:
   * 1. Authorize customer ownership and capability, inspect partial gate snapshot, and assemble a schema-valid V3/V4 report payload.
   * 2. Persist immutable report bytes to chunked storage outside database locks.
   * 3. Upsert the unique FINAL_REPORT artifact as ACTIVE in a short transaction verifying `caseRevision` stability and emit ARTIFACT_CHANGED if a runtime exists.
   *
   * Failure cases:
   * - Zero resolved decisions or pin/provenance violations return 409 COMPLETION_GATE_BLOCKED; assembly errors return 422 FINAL_REPORT_INVALID; storage outages return 503.
   *
   * Side effects:
   * - Writes immutable chunked bytes to storage, upserts one AssessmentArtifact row, and appends one ARTIFACT_CHANGED event when runtime exists.
   */
  async execute(
    command: GenerateAssessmentFinalReportCommand,
  ): Promise<GenerateAssessmentFinalReportResult> {
    if (command.subjectRole !== AUTH_USER_ROLES.customer) {
      throw problemException(
        ASSESSMENT_ERROR_CODES.notFound,
        command.correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    }

    try {
      for (let attempt = 0; attempt < MAX_REVISION_RETRIES; attempt += 1) {
        const prepared = await this.assembleInReadTx(command);
        const stored = await withFinalReportDependencyDeadline(
          this.storage.writeImmutableArtifact(
            prepared.artifactId,
            prepared.content,
          ),
        );
        if (
          stored.manifest.hash !== prepared.hash ||
          stored.sizeBytes !== prepared.sizeBytes ||
          JSON.stringify(stored.manifest) !== JSON.stringify(prepared.manifest)
        ) {
          throw new FinalReportIntegrityError(
            "Immutable storage returned metadata inconsistent with generated report",
          );
        }
        const persisted = await this.commitArtifactIfRevisionCurrent(
          command,
          prepared,
        );
        if (persisted) {
          return persisted;
        }
      }

      // Why: Bounded retries guard against concurrent worker writes advancing `caseRevision` during assembly.
      // How: Fail cleanly with conflict rather than looping indefinitely or storing stale revision metadata.
      // Invariant: No ACTIVE artifact is left pointing at a mismatched `caseRevision`.
      throw problemException(
        ASSESSMENT_DOMAIN_ERROR_CODES.COMPLETION_GATE_BLOCKED,
        command.correlationId,
        {
          status: HttpStatus.CONFLICT,
          meta: { blockers: "STALE_DECISION" },
        },
      );
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      const failureCode = finalReportFailureCode(error);
      this.logger.error(
        `Customer final report generation failed; correlationId=${command.correlationId}; failure=${error instanceof Error ? error.name : typeof error}; code=${typeof failureCode === "string" ? failureCode : "UNCLASSIFIED"}`,
      );
      throw classifyFinalReportFailure(
        error,
        command.correlationId,
        ASSESSMENT_DOMAIN_ERROR_CODES.FINAL_REPORT_INVALID,
      );
    }
  }

  /**
   * Business purpose: Read-authorize the customer assessment and assemble deterministic V3/V4 report bytes from currently resolved rules.
   *
   * Business rules:
   * - Enforce owner BOLA, capability toggle (`artifactsEnabled`), partial gate inspection, and strict V3/V4 schema validation in one read transaction.
   *
   * Execution flow:
   * 1. Validate assessment ownership and artifact capability settings.
   * 2. Run partial completion gate to collect verified resolved decisions.
   * 3. Map each accepted decision's rationale and stored recommendations into report findings, then assemble V3 or V4 report plus risk snapshot and serialize chunked manifest.
   *
   * Failure cases:
   * - Throws 404 on ownership mismatch, 403 on disabled artifact capability, 409 when no resolved decisions are ready, or 422 on report assembly errors.
   *
   * Side effects:
   * - Read-only database transaction; does not mutate assessment rows or storage.
   */
  private async assembleInReadTx(
    command: GenerateAssessmentFinalReportCommand,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        const assessment = await tx.assessment.findUnique({
          where: { id: command.assessmentId },
          select: { id: true, ownerId: true },
        });
        if (!assessment || assessment.ownerId !== command.actorUserId) {
          throw problemException(
            ASSESSMENT_ERROR_CODES.notFound,
            command.correlationId,
            { status: HttpStatus.NOT_FOUND },
          );
        }
        if (this.prisma.capabilitySetting) {
          const capabilitySetting = await tx.capabilitySetting.findUnique({
            where: { userId: command.actorUserId },
            select: { artifactsEnabled: true },
          });
          if (capabilitySetting?.artifactsEnabled === false) {
            throw problemException(
              AUTH_ERROR_CODES.rbacDenied,
              command.correlationId,
              { status: HttpStatus.FORBIDDEN },
            );
          }
        }

        const inspection = await this.gate.inspectInTx(
          tx,
          command.assessmentId,
          { allowPartial: true },
        );
        if (
          !inspection.snapshot ||
          inspection.snapshot.decisions.length === 0
        ) {
          throw problemException(
            ASSESSMENT_DOMAIN_ERROR_CODES.COMPLETION_GATE_BLOCKED,
            command.correlationId,
            {
              status: HttpStatus.CONFLICT,
              meta: {
                blockers:
                  inspection.blockers.map((b) => b.code).join(",") ||
                  "DECISION_UNRESOLVED",
              },
            },
          );
        }

        const snapshot = inspection.snapshot;
        const totalRulesCount = await tx.assessmentRule.count({
          where: { ruleSetVersionId: snapshot.pins.ruleSetVersionId },
        });
        // Why: Track accepted rule decisions that failed evidence/pin validation so the report summary
        // and UI explain why some evaluated rules were excluded rather than silently dropping them.
        const acceptedDecisionsCount =
          typeof tx.assessmentRuleDecision?.count === "function"
            ? await tx.assessmentRuleDecision.count({
                where: {
                  assessmentId: command.assessmentId,
                  state: AssessmentDecisionRecordState.ACCEPTED,
                },
              })
            : snapshot.decisions.length;
        const needsReviewCount = Math.max(
          0,
          acceptedDecisionsCount - snapshot.decisions.length,
        );
        // One total classification: an unsettled rule is counted on its own, never as non-compliant.
        const outcomeCounts = countReportOutcomes(
          snapshot.decisions.map((entry) => entry.decision),
        );

        const request: SubmitAssessmentFinalReportRequest = {
          kind: ASSESSMENT_ARTIFACT_KINDS.FINAL_REPORT,
          summary: buildCustomerReportSummary({
            evaluatedRulesCount: snapshot.decisions.length,
            totalRulesCount,
            compliantCount: outcomeCounts.applicableCompliant,
            nonCompliantCount: outcomeCounts.applicableNonCompliant,
            notApplicableCount: outcomeCounts.notApplicable,
            insufficientEvidenceCount: outcomeCounts.insufficientEvidence,
            needsReviewCount,
          }),
          findings: snapshot.decisions.map((item) => ({
            assessmentRuleId: item.decision.assessmentRuleId,
            summary: item.decision.rationale,
            // Why: Customer-generated partial/selected-rule reports never call submit_final_report, so action plans must read recommendations persisted on each accepted RuleDecision.
            // How: Forward decision.recommendations when present on APPLICABLE decisions, falling back to [] for historical rows authored before this field existed.
            // Invariants: ruleDecisionSchema bounds items to 20 trimmed strings matching finalReportFindingRequestSchema.
            recommendations:
              "recommendations" in item.decision &&
              Array.isArray(item.decision.recommendations)
                ? item.decision.recommendations
                : [],
          })),
        };
        const requestDigest = sha256Hex(canonicalJson(request));
        const artifactId = randomUUID();
        const buildInput = {
          tx,
          assessmentId: command.assessmentId,
          artifactId,
          request,
          snapshot,
          allowPartial: true,
        };

        let report: AssessmentFinalReportV3 | AssessmentFinalReportV4;
        try {
          report = finalReportNeedsRepositorySet(buildInput)
            ? await buildAssessmentFinalReportV4(buildInput)
            : await buildAssessmentFinalReportV3(buildInput);
        } catch (error) {
          if (isFinalReportDependencyUnavailable(error)) throw error;
          if (
            error instanceof FinalReportAssemblyError ||
            error instanceof ZodError
          ) {
            throw problemException(
              ASSESSMENT_DOMAIN_ERROR_CODES.FINAL_REPORT_INVALID,
              command.correlationId,
              { status: HttpStatus.UNPROCESSABLE_ENTITY },
            );
          }
          throw error;
        }

        const riskPhase = completedRiskPhase(command.assessmentId, snapshot);
        if (riskPhase) {
          const verified = await verifyStatutoryRisk(
            tx,
            snapshot,
            riskPhase.statutory.predicates,
            riskPhase.asOfDate,
          );
          if (
            canonicalJson(verified) === canonicalJson(riskPhase.statutory) &&
            report.schemaVersion === ASSESSMENT_FINAL_REPORT_V4_SCHEMA_VERSION
          ) {
            report = {
              ...report,
              statutoryRiskClassification: riskPhase.statutory,
            };
          }
        }
        const computedRisk = riskPhase
          ? deriveAutomaticReportRiskAssessment(report, riskPhase.findings)
          : report.ruleDetails.some(
                (rule) =>
                  "riskBasis" in rule.decision && rule.decision.riskBasis,
              )
            ? deriveAutomaticReportRiskAssessment(report, [])
            : null;
        const withRisk = {
          ...report,
          riskAssessment: computedRisk ?? UNASSESSED_REPORT_RISK_SNAPSHOT,
        };
        report =
          report.schemaVersion === ASSESSMENT_FINAL_REPORT_V4_SCHEMA_VERSION
            ? assessmentFinalReportV4Schema.parse(withRisk)
            : assessmentFinalReportV3Schema.parse(withRisk);

        const content = canonicalJson(report);
        const hash = sha256Hex(content);
        const { manifest, sizeBytes } = buildChunkedManifest(
          artifactId,
          content,
        );

        return {
          artifactId,
          caseRevision: snapshot.caseRevision,
          content,
          evaluatedRulesCount: report.ruleDetails.length,
          totalRulesCount,
          needsReviewCount,
          hash,
          manifest,
          repositoryCommit: snapshot.pins.repositoryCommit,
          repositorySnapshotId: snapshot.pins.repositorySnapshotId,
          requestDigest,
          ruleSetVersionId: snapshot.pins.ruleSetVersionId,
          schemaVersion: report.schemaVersion,
          sizeBytes,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  /**
   * Business purpose: Persist or refresh the single ACTIVE FINAL_REPORT metadata row while ensuring `caseRevision` did not drift during assembly.
   *
   * Business rules:
   * - PostgreSQL `lcsp_assessment_artifact_guard` requires every newly inserted artifact row to start in `BUILDING` before transitioning to `ACTIVE`, and forbids mutating payload fields on published/invalidated rows in place.
   * - Replace any existing `FINAL_REPORT` row inside the same transaction under the `AssessmentCase` row lock so regenerating partial or invalidated reports preserves `(assessmentId, kind)` uniqueness without altering unfinished assessment lifecycles.
   *
   * Execution flow:
   * 1. Lock the `AssessmentCase` row and verify owner identity plus unchanged `caseRevision`.
   * 2. Remove any prior `FINAL_REPORT` metadata row for the assessment, insert the new row as `BUILDING`, and activate it to `ACTIVE` with `activatedAt` set.
   * 3. Append canonical `ARTIFACT_CHANGED` events (`ACTIVE -> SUPERSEDED` or `BUILDING -> INVALID` for any replaced non-terminal artifact, followed by `null -> BUILDING` and `BUILDING -> ACTIVE` for the new artifact) when `AssessmentRuntime` is initialized.
   *
   * Failure cases:
   * - Returns null if `caseRevision` changed concurrently so the caller retries cleanly; throws 404 if ownership disappears.
   *
   * Side effects:
   * - Replaces/creates one `AssessmentArtifact` row and appends an assessment event when runtime exists.
   */
  private async commitArtifactIfRevisionCurrent(
    command: GenerateAssessmentFinalReportCommand,
    prepared: Awaited<
      ReturnType<GenerateAssessmentFinalReportHandler["assembleInReadTx"]>
    >,
  ): Promise<GenerateAssessmentFinalReportResult | null> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM "AssessmentCase" WHERE "assessmentId" = ${command.assessmentId} FOR UPDATE`,
      );
      const currentCase = await tx.assessmentCase.findUnique({
        where: { assessmentId: command.assessmentId },
        select: {
          caseRevision: true,
          repositorySetDigest: true,
          assessment: { select: { ownerId: true } },
        },
      });
      if (
        !currentCase ||
        currentCase.assessment.ownerId !== command.actorUserId
      ) {
        throw problemException(
          ASSESSMENT_ERROR_CODES.notFound,
          command.correlationId,
          { status: HttpStatus.NOT_FOUND },
        );
      }
      if (currentCase.caseRevision !== prepared.caseRevision) {
        return null;
      }

      const existing = await tx.assessmentArtifact.findUnique({
        where: {
          assessmentId_kind: {
            assessmentId: command.assessmentId,
            kind: AssessmentArtifactKind.FINAL_REPORT,
          },
        },
        select: { artifactId: true, lifecycleState: true },
      });

      const now = new Date();
      // Why: `lcsp_assessment_artifact_guard` rejects direct INSERTs with lifecycleState=ACTIVE (`artifacts start BUILDING`)
      //   and blocks mutating content fields on existing non-BUILDING rows (`a published artifact is immutable`), while `(assessmentId, kind)` is unique.
      // How: Under the `AssessmentCase` row lock, delete any prior row, insert the new row as `BUILDING`, then transition it to `ACTIVE` in the same atomic transaction.
      // Invariant: Readers never observe a missing or `BUILDING` artifact mid-refresh because all mutations commit or roll back together.
      if (existing) {
        await tx.assessmentArtifact.delete({
          where: { artifactId: existing.artifactId },
        });
      }
      await tx.assessmentArtifact.create({
        data: {
          artifactId: prepared.artifactId,
          assessmentId: command.assessmentId,
          kind: AssessmentArtifactKind.FINAL_REPORT,
          lifecycleState: ArtifactLifecycleState.BUILDING,
          activatedAt: null,
          ruleSetVersionId: prepared.ruleSetVersionId,
          repositorySnapshotId: prepared.repositorySnapshotId,
          repositoryCommit: prepared.repositoryCommit,
          repositorySetDigest: currentCase.repositorySetDigest ?? null,
          caseRevision: prepared.caseRevision,
          schemaVersion: prepared.schemaVersion,
          reportRequestDigest: prepared.requestDigest,
          contentSha256: `sha256:${prepared.hash}`,
          sizeBytes: prepared.sizeBytes,
          storageRef: JSON.stringify(prepared.manifest),
        },
      });
      await tx.assessmentArtifact.update({
        where: { artifactId: prepared.artifactId },
        data: {
          lifecycleState: ArtifactLifecycleState.ACTIVE,
          activatedAt: now,
        },
      });

      const runtime = await tx.assessmentRuntime.findUnique({
        where: { assessmentId: command.assessmentId },
        select: { currentExecutionId: true },
      });
      if (runtime) {
        const baseEvent = {
          assessmentId: command.assessmentId,
          correlationId: command.correlationId,
          eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.ARTIFACT_CHANGED,
          actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
          ...(runtime.currentExecutionId
            ? { executionId: runtime.currentExecutionId }
            : {}),
          auditActor: {
            id: command.actorUserId,
            type: AUDIT_ACTOR_TYPES.user,
          },
        };
        // Why: `assessmentEventSchema` validates `ARTIFACT_CHANGED` against `ARTIFACT_LIFECYCLE_TRANSITIONS`,
        //   rejecting `null -> ACTIVE`, `ACTIVE -> ACTIVE`, or `INVALID -> ACTIVE` as `Illegal artifact transition` (ZodError).
        // How: Emit one legal transition per state change: retire an active/building prior row if present, then emit `null -> BUILDING` and `BUILDING -> ACTIVE` for the new artifact.
        // Invariant: Every persisted `ARTIFACT_CHANGED` timeline entry satisfies the canonical artifact state machine.
        if (existing?.lifecycleState === ArtifactLifecycleState.ACTIVE) {
          await this.events.appendInTx(tx, {
            ...baseEvent,
            payload: {
              artifactId: existing.artifactId,
              fromState: ArtifactLifecycleState.ACTIVE,
              toState: ArtifactLifecycleState.SUPERSEDED,
            },
          });
        } else if (
          existing?.lifecycleState === ArtifactLifecycleState.BUILDING
        ) {
          await this.events.appendInTx(tx, {
            ...baseEvent,
            payload: {
              artifactId: existing.artifactId,
              fromState: ArtifactLifecycleState.BUILDING,
              toState: ArtifactLifecycleState.INVALID,
            },
          });
        }
        await this.events.appendInTx(tx, {
          ...baseEvent,
          payload: {
            artifactId: prepared.artifactId,
            fromState: null,
            toState: ArtifactLifecycleState.BUILDING,
          },
        });
        await this.events.appendInTx(tx, {
          ...baseEvent,
          payload: {
            artifactId: prepared.artifactId,
            fromState: ArtifactLifecycleState.BUILDING,
            toState: ArtifactLifecycleState.ACTIVE,
          },
        });
      }

      return generateAssessmentFinalReportResultSchema.parse({
        artifactId: prepared.artifactId,
        contentSha256: prepared.hash,
        sizeBytes: prepared.sizeBytes,
        schemaVersion: prepared.schemaVersion,
        evaluatedRulesCount: prepared.evaluatedRulesCount,
        totalRulesCount: prepared.totalRulesCount,
        needsReviewCount: prepared.needsReviewCount,
        isPartial: prepared.evaluatedRulesCount < prepared.totalRulesCount,
      });
    });
  }
}
