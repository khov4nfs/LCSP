import { describe, expect, it, jest } from "@jest/globals";
import {
  ASSESSMENT_LIFECYCLE_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
} from "@lcsp/contracts/assessment";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { LLM_USAGE_STATUSES } from "@lcsp/contracts/billing";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { AssessmentProvenanceLoader } from "./assessment-provenance.loader.js";
import {
  AGENT_LOG_EXPORT_SCHEMA_VERSION,
  AssessmentAgentLogExportLoader,
} from "./assessment-agent-log-export.loader.js";

describe("AssessmentAgentLogExportLoader", () => {
  it("exports timing, tokens, inputs/outputs, runtime steps, and redacted human Q&A in clear sections", async () => {
    const provenanceFixture = {
      assessmentId: "11111111-1111-4111-8111-111111111111",
      name: "Demo Compliance Assessment",
      contentFingerprintSha256: "prov-fp-123",
      checksumSha256: "prov-cs-123",
      lifecycle: { state: ASSESSMENT_LIFECYCLE_STATES.COMPLETE },
      auditScope: { selectedRuleIds: ["RULE_1"] },
      pins: { ruleSetVersion: "v1" },
      runtime: { startedAt: "2026-12-08T10:00:00.000Z" },
      acceptedFacts: [{ factKey: "uses_ai", value: true }],
      acceptedEvidence: [{ path: "src/agent.ts", lineStart: 1, lineEnd: 20 }],
      humanResolutions: [
        {
          requestId: "req-1",
          assessmentRuleId: "RULE_1",
          criterionIds: ["CRIT_1"],
          status: HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED,
          question: "Do you store API keys in environment variables?",
          unresolvedFact: "secret_storage",
          decisionImpact: "Affects security criterion",
          controlType: "TEXT",
          choices: [],
          dependencies: [],
          answers: [
            {
              requestRevision: 1,
              answeredAt: "2026-12-08T10:02:00.000Z",
              doesNotKnow: false,
              answer: "Yes, Authorization: Bearer sk-secret-value-1234",
              selectedChoice: null,
              proposalStatus: "ACCEPTED",
              guardFailure: null,
            },
          ],
        },
      ],
      decisions: [
        {
          decisionId: "dec-1",
          assessmentRuleId: "RULE_1",
          decisionRevision: 1,
          state: "COMMITTED",
        },
      ],
      coverage: { totalSelectedRules: 1, decidedRules: 1 },
      events: [
        {
          sequence: 1,
          timestamp: "2026-12-08T10:05:00.000Z",
          eventType: "ASSESSMENT_LIFECYCLE_CHANGED",
          actorType: "SYSTEM",
          executionId: "exec-1",
          parentExecutionId: null,
          taskId: null,
          toolCallId: null,
          payload: { toState: ASSESSMENT_LIFECYCLE_STATES.COMPLETE },
          tokenUsage: null,
        },
      ],
      artifacts: [{ artifactId: "art-1", artifactType: "FINAL_REPORT" }],
    };

    const mockProvenance = {
      load: jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValue(provenanceFixture),
    };

    const mockPrisma = {
      assessment: {
        findUnique: jest.fn<() => Promise<unknown>>().mockResolvedValue({
          id: "11111111-1111-4111-8111-111111111111",
          name: "Demo Compliance Assessment",
          lifecycleState: ASSESSMENT_LIFECYCLE_STATES.COMPLETE,
          auditScope: { selectedRuleIds: ["RULE_1"] },
          createdAt: new Date("2026-12-08T09:59:00.000Z"),
          updatedAt: new Date("2026-12-08T10:05:00.000Z"),
        }),
      },
      repositorySnapshot: {
        findFirst: jest.fn<() => Promise<unknown>>().mockResolvedValue({
          repositoryFullName: "acme/ai-app",
          branch: "main",
          ref: "refs/heads/main",
          commitSha: "abcdef123456",
          sourcePathPrefix: null,
          providerMetadata: {},
          status: "READY",
          createdAt: new Date("2026-12-08T09:59:30.000Z"),
        }),
      },
      assessmentRuntimeTurn: {
        findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([
          {
            id: "turn-1",
            logicalRunId: "run-1",
            threadId: "thread-1",
            boundary: "ROOT",
            state: "COMPLETED",
            createdAt: new Date("2026-12-08T10:00:00.000Z"),
            updatedAt: new Date("2026-12-08T10:05:00.000Z"),
          },
        ]),
      },
      assessmentRuntimeEvent: {
        findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([
          {
            id: "ev-1",
            runId: "run-1",
            sequence: 1,
            attempt: 1,
            correlationId: "corr-1",
            toolName: "read_file",
            summary: "Read src/agent.ts",
            inputSummaryJson: { path: "src/agent.ts" },
            outputSummaryJson: { lines: 42 },
            errorSummary: null,
            waitingReason: null,
            startedAt: new Date("2026-12-08T10:00:10.000Z"),
            completedAt: new Date("2026-12-08T10:00:12.000Z"),
            durationMs: 2000,
            createdAt: new Date("2026-12-08T10:00:10.000Z"),
          },
        ]),
      },
      modelUsageReceipt: {
        findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([
          {
            invocationId: "inv-1",
            runId: "run-1",
            agentRole: "ROOT_INVESTIGATOR",
            provider: "google",
            model: "gemini-2.5-pro",
            operationType: "chat",
            status: LLM_USAGE_STATUSES.SETTLED,
            attemptStatus: "SUCCEEDED",
            finishReason: "stop",
            providerCompletionState: "COMPLETED",
            failureClass: null,
            modelStep: 1,
            attemptOrdinal: 1,
            durationMs: 1450,
            toolCallIds: ["tc-1"],
            inputTokens: 1200n,
            cachedInputTokens: 200n,
            outputTokens: 350n,
            reasoningTokens: 100n,
            totalTokens: 1550n,
            occurredAt: new Date("2026-12-08T10:00:15.000Z"),
          },
        ]),
      },
    };

    const loader = new AssessmentAgentLogExportLoader(
      mockPrisma as unknown as PrismaService,
      mockProvenance as unknown as AssessmentProvenanceLoader,
    );

    const exported = await loader.load({
      assessmentId: "11111111-1111-4111-8111-111111111111",
      sessionUserId: "user-1",
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: "corr-1",
    });

    expect(exported.schemaVersion).toBe(AGENT_LOG_EXPORT_SCHEMA_VERSION);
    expect(exported.assessment.repository?.fullName).toBe("acme/ai-app");
    expect(exported.timing.wallDurationMs).toBe(300000);
    expect(exported.tokensAndModels.summary.inputTokens).toBe(1200);
    expect(exported.tokensAndModels.summary.outputTokens).toBe(350);
    expect(exported.tokensAndModels.modelsUsed).toHaveLength(1);
    expect(exported.tokensAndModels.invocations[0]?.tokens.totalTokens).toBe(
      1550,
    );
    expect(exported.humanQuestionsAndAnswers.summary).toEqual({
      totalQuestions: 1,
      resolvedCount: 1,
      openCount: 0,
    });
    // Sensitive bearer/secret text inside answers must be redacted by sanitizeAgentStreamText.
    expect(
      JSON.stringify(exported.humanQuestionsAndAnswers.items),
    ).not.toContain("sk-secret-value-1234");
    expect(exported.agentActivityLogs.summary.totalRuntimeSteps).toBe(1);
    expect(exported.agentActivityLogs.runtimeSteps[0]?.input).toEqual({
      path: "src/agent.ts",
    });
    expect(exported.agentActivityLogs.runtimeSteps[0]?.output).toEqual({
      lines: 42,
    });
    expect(exported.inputsAndOutputsSummary.outputs.totalDecisions).toBe(1);
    expect(exported.integrity.provenanceSha256).toBe("prov-fp-123");
    expect(exported.integrity.contentSha256).toMatch(/^[a-f0-9]{64}$/);
  });
});
