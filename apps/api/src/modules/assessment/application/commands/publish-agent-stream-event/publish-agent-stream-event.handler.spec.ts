// Read the physical invocation from observation identity, never a settlement storage key.
import { MODEL_USAGE_RECORD_KINDS } from "@lcsp/contracts/billing";
import { describe, expect, it, jest } from "@jest/globals";
import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_ACTIVITY_KINDS,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  ASSESSMENT_ACTIVITY_TOOL_CATEGORIES,
  ASSESSMENT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";
import { ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS } from "@lcsp/contracts/assessment-domain";
import {
  ASSESSMENT_AGENT_STREAM_EVENT_TYPES,
  REPOSITORY_DISCOVERY_STREAM_SOURCE,
} from "@lcsp/contracts/evidence";
import { AssessmentDiscoveryRunStatus, type Prisma } from "@prisma/client";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { sanitizeAgentStreamValue } from "../../../../../platform/runtime-events/agent-stream-sanitizer.js";
import { AssessmentRuntimeEventService } from "../../../../../platform/runtime-events/assessment-runtime-event.service.js";
import { AssessmentRuntimeAuthority } from "../../services/assessment-runtime-authority.service.js";
import { AssessmentEventAppender } from "../../services/assessment-event-appender.service.js";
import { AssessmentLifecycleCoordinator } from "../../services/assessment-lifecycle-coordinator.service.js";
import { PublishAgentStreamEventCommand } from "./publish-agent-stream-event.command.js";
import { PublishAgentStreamEventHandler } from "./publish-agent-stream-event.handler.js";

const payload = {
  assessment_id: "assessment-a",
  run_id: "execution-a",
  event_type: ASSESSMENT_AGENT_STREAM_EVENT_TYPES.modelCallCompleted,
  data: { runtimeRunId: "native-transport-run" },
};

function fixture(overrides: Record<string, unknown> = {}) {
  const query = jest.fn<() => Promise<unknown[]>>().mockResolvedValue([
    {
      lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
      lifecycleRevision: 1,
      blockerReason: null,
      blockerReference: null,
      threadId: "thread-a",
      currentExecutionId: payload.run_id,
      executionState: AGENT_EXECUTION_STATES.RUNNING,
      leaseToken: "lease-a",
      leaseExpiresAt: new Date(Date.now() + 60_000),
      ...overrides,
    },
  ]);
  const tx = { $queryRaw: query } as unknown as Prisma.TransactionClient;
  const prisma = {
    $transaction: async (
      work: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) => work(tx),
  } as PrismaService;
  const authority = new AssessmentRuntimeAuthority(
    prisma,
    {} as AssessmentEventAppender,
    {} as AssessmentLifecycleCoordinator,
    { bindInTx: () => Promise.resolve(undefined) } as never,
  );
  const publish = jest
    .fn<AssessmentRuntimeEventService["publishAgentStreamEvent"]>()
    .mockResolvedValue(null);
  const append = jest
    .fn<AssessmentEventAppender["appendInTx"]>()
    .mockResolvedValue({
      eventId: "canonical",
      sequence: 1,
      threadId: "thread-a",
    });
  const findUsage = jest
    .fn<(args: unknown) => Promise<unknown>>()
    .mockResolvedValue({ inputTokens: 5n, outputTokens: 2n, totalTokens: 7n });
  Object.assign(tx, { modelUsageReceipt: { findFirst: findUsage } });
  const handler = new PublishAgentStreamEventHandler(
    {
      publishAgentStreamEvent: publish,
    } as unknown as AssessmentRuntimeEventService,
    prisma,
    authority,
    { appendInTx: append } as unknown as AssessmentEventAppender,
  );
  return { handler, publish, tx, append, findUsage };
}

describe("Root stream execution authorization", () => {
  it("publishes Discovery text with its own live lease and rejects an unmatched lease", async () => {
    const { handler, publish, tx, append } = fixture();
    const identity = {
      assessmentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      runId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    };
    const lease = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const updateMany = jest
      .fn<(query: unknown) => Promise<unknown>>()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    Object.assign(tx, { assessmentDiscoveryRun: { updateMany } });
    const input = {
      assessment_id: identity.assessmentId,
      run_id: identity.runId,
      source: REPOSITORY_DISCOVERY_STREAM_SOURCE,
      event_type: ASSESSMENT_AGENT_STREAM_EVENT_TYPES.customProgress,
      text: "I found two AI features.",
    };
    await handler.execute(
      new PublishAgentStreamEventCommand(input, "corr", lease),
    );
    // Reporting progress renews the lease, so a long scan keeps it.
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        ...identity,
        leaseToken: lease,
        status: AssessmentDiscoveryRunStatus.RUNNING,
        leaseExpiresAt: { gt: expect.any(Date) },
      },
      data: { leaseExpiresAt: expect.any(Date) },
    });
    expect(publish.mock.calls[0]?.[0]).not.toHaveProperty("leaseToken");
    expect(publish.mock.calls[0]?.[0]).toMatchObject({
      ...identity,
      text: input.text,
    });
    expect(publish.mock.calls[0]?.[1]).toBe(tx);
    await expect(
      handler.execute(
        new PublishAgentStreamEventCommand(
          input,
          "corr",
          "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        ),
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(append).not.toHaveBeenCalled();
  });

  it("projects persisted usage only and uses a stable canonical identity on callback replay", async () => {
    const { handler, publish, append, findUsage } = fixture();
    publish.mockResolvedValue({
      assessmentId: payload.assessment_id,
      runId: payload.run_id,
      eventId: "transport-event",
      eventType: payload.event_type,
      data: {
        invocation_id: "invocation-a",
        usage: { input_tokens: 999999 },
        content: "private source",
      },
    } as never);
    const command = new PublishAgentStreamEventCommand(
      payload,
      "correlation",
      "lease-a",
    );
    await handler.execute(command);
    await handler.execute(command);
    expect(findUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          assessmentId: payload.assessment_id,
          runId: payload.run_id,
          observedInvocationId: "invocation-a",
          recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY,
        },
      }),
    );
    expect(append.mock.calls[0]?.[1]).toMatchObject({
      tokenUsage: {
        invocationId: "invocation-a",
        promptTokens: 5,
        completionTokens: 2,
        totalTokens: 7,
      },
    });
    expect(append.mock.calls[0]?.[1].eventId).toBe(
      append.mock.calls[1]?.[1].eventId,
    );
    expect(JSON.stringify(append.mock.calls[0]?.[1])).not.toContain(
      "private source",
    );
  });

  it("records a bounded detail block for a repository tool result without the tool name or paths", async () => {
    const { handler, publish, append } = fixture();
    publish.mockResolvedValue({
      assessmentId: payload.assessment_id,
      runId: payload.run_id,
      eventId: "transport-event",
      eventType: ASSESSMENT_AGENT_STREAM_EVENT_TYPES.toolResult,
      toolName: "read_file",
      toolCallId: "call-a",
      status: ASSESSMENT_ACTIVITY_OUTCOMES.FAILED,
      data: { duration_ms: 1250, result_count: 0, path: "/private/secret.ts" },
    } as never);
    await handler.execute(
      new PublishAgentStreamEventCommand(payload, "correlation", "lease-a"),
    );
    expect(append.mock.calls[0]?.[1].payload).toEqual({
      kind: ASSESSMENT_ACTIVITY_KINDS.TOOL,
      labelKey: ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS.REPOSITORY_INSPECTED,
      detail: {
        toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
        outcome: ASSESSMENT_ACTIVITY_OUTCOMES.FAILED,
        durationMs: 1250,
      },
    });
    expect(JSON.stringify(append.mock.calls[0]?.[1])).not.toMatch(
      /read_file|private/,
    );
  });

  // Use the real stream sanitizer so the regression covers both the published data and canonical activity.
  it.each([
    ["Bearer samplecredential123", undefined],
    ["token=samplecredential123", undefined],
    ["Bearer [REDACTED]", undefined],
    [" src/retention/policy.ts ", "src/retention/policy.ts"],
  ])("projects only the approved tool target %p", async (target, expected) => {
    const { handler, publish, append } = fixture();
    // Keep the publisher's Promise contract while applying the sanitizer synchronously.
    publish.mockImplementation((input) =>
      Promise.resolve({
        ...input,
        eventId: "transport-event",
        data: sanitizeAgentStreamValue(input.data),
      } as never),
    );

    await handler.execute(
      new PublishAgentStreamEventCommand(
        {
          ...payload,
          event_type: ASSESSMENT_AGENT_STREAM_EVENT_TYPES.toolResult,
          tool_name: "read_file",
          data: { target, duration_ms: 30, result_count: 4 },
        },
        "correlation",
        "lease-a",
      ),
    );

    const approvedTarget = expected === undefined ? {} : { target: expected };
    expect(append.mock.calls[0]?.[1].payload).toEqual({
      kind: ASSESSMENT_ACTIVITY_KINDS.TOOL,
      labelKey: ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS.REPOSITORY_INSPECTED,
      detail: {
        toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
        outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
        durationMs: 30,
        resultCount: 4,
        ...approvedTarget,
      },
    });
    expect(publish.mock.calls[0]?.[0].data).toEqual({
      duration_ms: 30,
      result_count: 4,
      runtimeRunId: payload.run_id,
      ...approvedTarget,
    });
  });

  it("does not invent usage for an unknown invocation or incomplete provider metrics", async () => {
    const { handler, publish, append, findUsage } = fixture();
    publish.mockResolvedValue({
      assessmentId: payload.assessment_id,
      eventId: "transport-event",
      eventType: payload.event_type,
      data: { invocation_id: "foreign-invocation" },
    } as never);
    for (const usage of [
      null,
      { inputTokens: 5n, outputTokens: null, totalTokens: null },
    ]) {
      findUsage.mockResolvedValue(usage);
      await handler.execute(
        new PublishAgentStreamEventCommand(payload, "correlation", "lease-a"),
      );
    }
    expect(
      append.mock.calls.every(([, input]) => input.tokenUsage === undefined),
    ).toBe(true);
  });

  it("publishes only after checking the canonical lease and replaces transport metadata", async () => {
    const { handler, publish, tx } = fixture();
    await handler.execute(
      new PublishAgentStreamEventCommand(payload, "correlation", "lease-a"),
    );
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        assessmentId: payload.assessment_id,
        runId: payload.run_id,
        data: { runtimeRunId: payload.run_id },
      }),
      expect.anything(),
    );
    expect(publish.mock.calls[0]?.[1] === tx).toBe(true);
  });

  it.each([
    { leaseToken: "other-tenant-lease" },
    { leaseExpiresAt: new Date(0) },
    { executionState: AGENT_EXECUTION_STATES.PAUSED },
    { executionState: AGENT_EXECUTION_STATES.FAILED },
    { currentExecutionId: "replacement-execution" },
  ])(
    "refuses stale, stopped, expired and unrelated executions before publishing: %p",
    async (row) => {
      const { handler, publish } = fixture(row);
      await expect(
        handler.execute(
          new PublishAgentStreamEventCommand(payload, "correlation", "lease-a"),
        ),
      ).rejects.toThrow();
      expect(publish).not.toHaveBeenCalled();
    },
  );

  it("refuses a missing lease before publishing", async () => {
    const { handler, publish } = fixture();
    await expect(
      handler.execute(
        new PublishAgentStreamEventCommand(payload, "correlation"),
      ),
    ).rejects.toThrow();
    expect(publish).not.toHaveBeenCalled();
  });
});
