import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { ModelUsageRecordKind } from "@prisma/client";
import type { AuthUserRole } from "@lcsp/contracts/auth";
import { HUMAN_RESOLUTION_REQUEST_STATUSES } from "@lcsp/contracts/assessment";
import {
  sanitizeAgentStreamIdentifier,
  sanitizeAgentStreamText,
  sanitizeAgentStreamValue,
} from "../../../../platform/runtime-events/agent-stream-sanitizer.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AssessmentProvenanceLoader } from "./assessment-provenance.loader.js";
import {
  summarizeSessionDurations,
  summarizeSessionTokenUsage,
  summarizeSessionTools,
} from "./assessment-session-metrics.js";

export const AGENT_LOG_EXPORT_SCHEMA_VERSION = "assessment.agent-log.v1";

/**
 * Business purpose: Safely convert optional Prisma BigInt/number token counters into JSON-serializable numbers.
 * Business rules: Missing or non-safe values remain null rather than throwing BigInt JSON serialization errors or fabricating zero.
 * Execution flow: Check for null/undefined, convert via Number, verify finite safe integer, return number or null.
 * Failure cases: Unsafe integers outside IEEE-754 safe bounds return null.
 * Side effects: None; pure numeric helper.
 */
function toSafeNumberOrNull(
  value: bigint | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) ? numeric : null;
}

/**
 * Business purpose: Produce a deterministic SHA-256 checksum for exported agent activity log JSON content.
 * Business rules: Integrity digest excludes the checksum field itself so verifiers can reproduce the hash independently.
 * Execution flow: Serialize payload cleanly with canonical spacing, hash UTF-8 bytes with SHA-256, return hex digest.
 * Failure cases: Unserializable structures fail loudly before emitting a truncated export.
 * Side effects: None; pure cryptographic digest helper.
 */
function computeExportSha256(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(value, null, 2), "utf8")
    .digest("hex");
}

/**
 * Business purpose: Aggregate an assessment's end-to-end agent runtime trace, token usage, timing, inputs/outputs, and Q&A into a single customer export.
 * Business rules:
 * - Access must first pass AssessmentProvenanceLoader BOLA ownership and customer-role checks.
 * - Exported runtime inputs, outputs, answers, and errors must be redacted via agent-stream sanitizers.
 * - Unknown metrics (durations, token sums, model call totals) remain null rather than synthesized.
 */
@Injectable()
export class AssessmentAgentLogExportLoader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly provenance: AssessmentProvenanceLoader,
  ) {}

  /**
   * Business purpose: Load and structure sanitized agent activity logs, inputs, outputs, timing, token receipts, and human Q&A for an assessment.
   * Business rules:
   * - Owner-scoped CUSTOMER BOLA enforcement runs via AssessmentProvenanceLoader before reading any secondary telemetry tables.
   * - Only TELEMETRY model usage receipts represent per-invocation model telemetry without duplicating settlement accounting rows.
   * - Runtime inputs, outputs, error summaries, and human answers pass through redaction before export.
   * Execution flow:
   * 1. Load authorized provenance projection (enforcing customer role, owner isolation, and provenance integrity).
   * 2. Fetch assessment metadata, repository snapshot, runtime turns, runtime step events, and telemetry token receipts scoped to assessmentId.
   * 3. Compute canonical timing, token summaries, model invocation rollups, tool breakdowns, human Q&A summaries, and redacted activity timelines.
   * 4. Compute SHA-256 content integrity checksum and return the structured assessment.agent-log.v1 export document.
   * Failure cases: Missing, inaccessible, non-customer, or integrity-mismatched assessments reject inside AssessmentProvenanceLoader.
   * Side effects: Read-only Prisma queries; does not alter assessment state or billing records.
   */
  async load(input: {
    assessmentId: string;
    sessionUserId: string;
    subjectRole: AuthUserRole;
    correlationId: string;
  }) {
    // Why: Delegate authorization, customer-only guard, owner BOLA check, and provenance integrity validation to the canonical provenance loader.
    // How: Load provenance first so secondary runtime/token queries never execute for unauthorized callers.
    // Invariant: Unauthorized or cross-owner callers receive the same masked provenance error before any telemetry read.
    const provenanceData = await this.provenance.load(input);

    const [
      assessmentRow,
      snapshotRow,
      runtimeTurns,
      runtimeEvents,
      telemetryReceipts,
    ] = await Promise.all([
      this.prisma.assessment.findUnique({
        where: { id: input.assessmentId },
        select: {
          id: true,
          name: true,
          lifecycleState: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.repositorySnapshot.findFirst({
        where: { assessmentId: input.assessmentId },
        orderBy: { createdAt: "desc" },
        select: {
          repositoryFullName: true,
          branch: true,
          ref: true,
          commitSha: true,
          sourcePathPrefix: true,
          providerMetadata: true,
          status: true,
          createdAt: true,
        },
      }),
      this.prisma.assessmentRuntimeTurn.findMany({
        where: { assessmentId: input.assessmentId },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          logicalRunId: true,
          threadId: true,
          boundary: true,
          state: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.assessmentRuntimeEvent.findMany({
        where: { assessmentId: input.assessmentId },
        orderBy: [{ createdAt: "asc" }, { sequence: "asc" }],
        select: {
          id: true,
          runId: true,
          sequence: true,
          attempt: true,
          correlationId: true,
          toolName: true,
          summary: true,
          inputSummaryJson: true,
          outputSummaryJson: true,
          errorSummary: true,
          waitingReason: true,
          startedAt: true,
          completedAt: true,
          durationMs: true,
          createdAt: true,
        },
      }),
      this.prisma.modelUsageReceipt.findMany({
        where: {
          assessmentId: input.assessmentId,
          // Why: Telemetry rows record each physical model invocation step cleanly without billing settlement adjustments.
          // How: Filter at Prisma boundary using Prisma enum ModelUsageRecordKind.TELEMETRY.
          recordKind: ModelUsageRecordKind.TELEMETRY,
        },
        orderBy: [{ occurredAt: "asc" }, { modelStep: "asc" }],
        select: {
          invocationId: true,
          runId: true,
          agentRole: true,
          provider: true,
          model: true,
          operationType: true,
          status: true,
          attemptStatus: true,
          finishReason: true,
          providerCompletionState: true,
          failureClass: true,
          modelStep: true,
          attemptOrdinal: true,
          durationMs: true,
          toolCallIds: true,
          inputTokens: true,
          cachedInputTokens: true,
          outputTokens: true,
          reasoningTokens: true,
          totalTokens: true,
          occurredAt: true,
        },
      }),
    ]);

    const durations = summarizeSessionDurations(
      runtimeTurns,
      provenanceData.events,
      {
        runtime: { startedAt: provenanceData.runtime?.startedAt ?? null },
        lifecycleState: assessmentRow?.lifecycleState ?? null,
        updatedAt: assessmentRow?.updatedAt ?? null,
      },
    );

    const tokenSummary = summarizeSessionTokenUsage(telemetryReceipts);
    const toolSummary = summarizeSessionTools(runtimeEvents);

    // Aggregate unique model configurations used across the session so reviewers immediately see which LLMs operated.
    const modelMap = new Map<
      string,
      {
        provider: string | null;
        model: string | null;
        agentRoles: Set<string>;
        operationTypes: Set<string>;
        invocationsCount: number;
        totalDurationMs: number;
        totalTokens: number;
      }
    >();

    const modelInvocations = telemetryReceipts.map((row) => {
      const key = `${row.provider ?? "unknown"}::${row.model ?? "unknown"}`;
      const existing = modelMap.get(key) ?? {
        provider: sanitizeAgentStreamIdentifier(row.provider),
        model: sanitizeAgentStreamIdentifier(row.model),
        agentRoles: new Set<string>(),
        operationTypes: new Set<string>(),
        invocationsCount: 0,
        totalDurationMs: 0,
        totalTokens: 0,
      };
      if (row.agentRole) existing.agentRoles.add(row.agentRole);
      if (row.operationType) existing.operationTypes.add(row.operationType);
      existing.invocationsCount += 1;
      if (
        typeof row.durationMs === "number" &&
        Number.isFinite(row.durationMs)
      ) {
        existing.totalDurationMs += row.durationMs;
      }
      const totalTokens = toSafeNumberOrNull(row.totalTokens);
      if (totalTokens !== null) existing.totalTokens += totalTokens;
      modelMap.set(key, existing);

      return {
        invocationId: sanitizeAgentStreamIdentifier(row.invocationId),
        runId: sanitizeAgentStreamIdentifier(row.runId),
        agentRole: sanitizeAgentStreamIdentifier(row.agentRole),
        provider: sanitizeAgentStreamIdentifier(row.provider),
        model: sanitizeAgentStreamIdentifier(row.model),
        operationType: sanitizeAgentStreamIdentifier(row.operationType),
        status: row.status ?? null,
        attemptStatus: row.attemptStatus ?? null,
        finishReason: sanitizeAgentStreamIdentifier(row.finishReason),
        completionState: row.providerCompletionState ?? null,
        failureClass: sanitizeAgentStreamIdentifier(row.failureClass),
        modelStep: row.modelStep ?? null,
        attemptOrdinal: row.attemptOrdinal ?? null,
        occurredAt: row.occurredAt.toISOString(),
        durationMs: row.durationMs ?? null,
        tokens: {
          inputTokens: toSafeNumberOrNull(row.inputTokens),
          cachedInputTokens: toSafeNumberOrNull(row.cachedInputTokens),
          outputTokens: toSafeNumberOrNull(row.outputTokens),
          reasoningTokens: toSafeNumberOrNull(row.reasoningTokens),
          totalTokens,
        },
        toolCallIds: (row.toolCallIds ?? []).map((id) =>
          sanitizeAgentStreamIdentifier(id),
        ),
      };
    });

    const modelsUsed = Array.from(modelMap.values()).map((entry) => ({
      provider: entry.provider,
      model: entry.model,
      agentRoles: Array.from(entry.agentRoles).sort(),
      operationTypes: Array.from(entry.operationTypes).sort(),
      invocationsCount: entry.invocationsCount,
      observedDurationMs: entry.totalDurationMs,
      observedTotalTokens: entry.totalTokens,
    }));

    // Build human Q&A summary and sanitized question/answer pairs.
    const humanQuestions = provenanceData.humanResolutions.map((item) => ({
      requestId: item.requestId,
      assessmentRuleId: item.assessmentRuleId,
      criterionIds: item.criterionIds,
      status: item.status,
      question: sanitizeAgentStreamText(item.question),
      unresolvedFact: sanitizeAgentStreamText(item.unresolvedFact),
      decisionImpact: sanitizeAgentStreamText(item.decisionImpact),
      controlType: item.controlType,
      choices: sanitizeAgentStreamValue(item.choices),
      dependencies: sanitizeAgentStreamValue(item.dependencies),
      answers: item.answers.map((answer) => ({
        requestRevision:
          "requestRevision" in answer ? answer.requestRevision : null,
        answeredAt: answer.answeredAt,
        doesNotKnow: answer.doesNotKnow,
        answer: sanitizeAgentStreamText(answer.answer),
        selectedChoice: sanitizeAgentStreamValue(answer.selectedChoice),
        proposalStatus: answer.proposalStatus ?? null,
        guardFailure:
          "guardFailure" in answer
            ? sanitizeAgentStreamValue(answer.guardFailure)
            : null,
      })),
    }));

    const resolvedQuestionsCount = humanQuestions.filter(
      (q) => q.status === HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED,
    ).length;

    // Sanitize runtime execution steps (tool calls, agent inputs/outputs, waiting reasons, errors).
    const toolBreakdownMap = new Map<
      string,
      {
        toolName: string;
        count: number;
        errorCount: number;
        totalDurationMs: number;
      }
    >();

    const runtimeSteps = runtimeEvents.map((step) => {
      const normalizedTool =
        sanitizeAgentStreamIdentifier(step.toolName) ?? "runtime_event";
      const sanitizedError = sanitizeAgentStreamText(step.errorSummary);
      const current = toolBreakdownMap.get(normalizedTool) ?? {
        toolName: normalizedTool,
        count: 0,
        errorCount: 0,
        totalDurationMs: 0,
      };
      current.count += 1;
      if (sanitizedError) current.errorCount += 1;
      if (
        typeof step.durationMs === "number" &&
        Number.isFinite(step.durationMs)
      ) {
        current.totalDurationMs += step.durationMs;
      }
      toolBreakdownMap.set(normalizedTool, current);

      return {
        runId: sanitizeAgentStreamIdentifier(step.runId),
        sequence: step.sequence,
        attempt: step.attempt,
        correlationId: sanitizeAgentStreamIdentifier(step.correlationId),
        toolName: sanitizeAgentStreamIdentifier(step.toolName),
        summary: sanitizeAgentStreamText(step.summary),
        input: sanitizeAgentStreamValue(step.inputSummaryJson),
        output: sanitizeAgentStreamValue(step.outputSummaryJson),
        error: sanitizedError,
        waitingReason: sanitizeAgentStreamText(step.waitingReason),
        startedAt: step.startedAt ? step.startedAt.toISOString() : null,
        completedAt: step.completedAt ? step.completedAt.toISOString() : null,
        durationMs: step.durationMs ?? null,
        createdAt: step.createdAt.toISOString(),
      };
    });

    const domainTimeline = provenanceData.events.map((event) => ({
      sequence: event.sequence,
      timestamp: event.timestamp,
      eventType: event.eventType,
      actorType: event.actorType,
      executionId: sanitizeAgentStreamIdentifier(event.executionId),
      parentExecutionId: sanitizeAgentStreamIdentifier(event.parentExecutionId),
      taskId: sanitizeAgentStreamIdentifier(event.taskId),
      toolCallId: sanitizeAgentStreamIdentifier(event.toolCallId),
      payload: sanitizeAgentStreamValue(event.payload),
      tokenUsage: sanitizeAgentStreamValue(event.tokenUsage),
    }));

    const errors = runtimeSteps
      .filter((step) => Boolean(step.error))
      .map((step) => ({
        runId: step.runId,
        sequence: step.sequence,
        toolName: step.toolName,
        error: step.error,
        occurredAt: step.completedAt ?? step.createdAt,
      }));

    const bodyWithoutIntegrity = {
      schemaVersion: AGENT_LOG_EXPORT_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      assessment: {
        assessmentId: provenanceData.assessmentId,
        name: provenanceData.name,
        lifecycleState:
          assessmentRow?.lifecycleState ??
          provenanceData.lifecycle?.state ??
          null,
        auditScope: provenanceData.auditScope,
        createdAt: assessmentRow?.createdAt?.toISOString() ?? null,
        updatedAt: assessmentRow?.updatedAt?.toISOString() ?? null,
        pins: provenanceData.pins,
        repository: snapshotRow
          ? {
              fullName: sanitizeAgentStreamText(snapshotRow.repositoryFullName),
              branch: sanitizeAgentStreamText(snapshotRow.branch),
              ref: sanitizeAgentStreamText(snapshotRow.ref),
              commitSha: sanitizeAgentStreamIdentifier(snapshotRow.commitSha),
              sourcePathPrefix: sanitizeAgentStreamText(
                snapshotRow.sourcePathPrefix,
              ),
              status: snapshotRow.status,
              snapshotCreatedAt: snapshotRow.createdAt.toISOString(),
            }
          : null,
      },
      timing: {
        startedAt: durations.startedAt,
        completedAt: durations.completedAt,
        wallDurationMs: durations.wallDurationMs,
        observedRunningDurationMs: durations.observedRunningDurationMs,
        durationMeasurement: durations.durationMeasurement,
        durationCoverage: durations.durationCoverage,
        executionTurns: durations.executionSegments.map((segment) => ({
          id: segment.id,
          logicalRunId: segment.logicalRunId,
          threadId: sanitizeAgentStreamIdentifier(segment.threadId),
          state: segment.state,
          startedAt:
            segment.startedAt instanceof Date
              ? segment.startedAt.toISOString()
              : segment.startedAt,
          completedAt:
            segment.completedAt instanceof Date
              ? segment.completedAt.toISOString()
              : segment.completedAt,
          durationMs: segment.durationMs,
        })),
      },
      tokensAndModels: {
        summary: tokenSummary,
        modelsUsed,
        invocations: modelInvocations,
      },
      humanQuestionsAndAnswers: {
        summary: {
          totalQuestions: humanQuestions.length,
          resolvedCount: resolvedQuestionsCount,
          openCount: humanQuestions.length - resolvedQuestionsCount,
        },
        items: humanQuestions,
      },
      agentActivityLogs: {
        summary: {
          totalRuntimeSteps: runtimeSteps.length,
          totalDomainEvents: domainTimeline.length,
          identifiedToolCalls: toolSummary.toolCalls,
          observedModelEvents:
            toolSummary.modelCallCoverage.observedModelEvents,
          errorCount: errors.length,
          toolBreakdown: Array.from(toolBreakdownMap.values()).sort(
            (a, b) => b.count - a.count,
          ),
          toolCallCoverage: toolSummary.toolCallCoverage,
        },
        runtimeSteps,
        domainTimeline,
        errors,
      },
      inputsAndOutputsSummary: {
        inputs: {
          coverage: provenanceData.coverage,
          acceptedFacts: sanitizeAgentStreamValue(provenanceData.acceptedFacts),
          acceptedEvidence: sanitizeAgentStreamValue(
            provenanceData.acceptedEvidence,
          ),
        },
        outputs: {
          totalDecisions: provenanceData.decisions.length,
          decisions: sanitizeAgentStreamValue(provenanceData.decisions),
          artifacts: sanitizeAgentStreamValue(provenanceData.artifacts),
        },
      },
    };

    const contentSha256 = computeExportSha256(bodyWithoutIntegrity);

    return {
      ...bodyWithoutIntegrity,
      integrity: {
        provenanceSha256: provenanceData.contentFingerprintSha256,
        contentSha256,
      },
    };
  }
}
