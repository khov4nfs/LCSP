import { describe, expect, it, jest } from "@jest/globals";
import { QueryBus } from "@nestjs/cqrs";
import { EMPTY, firstValueFrom, of, filter } from "rxjs";
import {
  AGENT_STREAM_BOUNDARY_TYPES,
  ASSESSMENT_AGENT_STREAM_EVENT_TYPES,
  REPOSITORY_DISCOVERY_SSE_EVENT,
  REPOSITORY_DISCOVERY_STREAM_SOURCE,
} from "@lcsp/contracts/evidence";
import type { AssessmentRuntimeEventService } from "../../../../platform/runtime-events/assessment-runtime-event.service.js";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { WorkspaceRuntimeEventsController } from "./workspace-runtime-events.controller.js";
import { GetWorkspaceRuntimeQuery } from "../../application/queries/get-workspace-runtime/get-workspace-runtime.query.js";
const req = () =>
  ({
    rbacContext: {
      userId: "owner",
      role: AUTH_USER_ROLES.customer,
      scope: null,
    },
    correlationId: "corr",
  }) as AuthenticatedRequest;
describe("canonical workspace SSE transport", () => {
  const emptyStream = {
    observeAgentStreamEvents: () => EMPTY,
  } as unknown as AssessmentRuntimeEventService;

  it("pushes Discovery text on the authenticated owner's stream", async () => {
    const message = {
      eventId: "message",
      sequence: 1,
      clientSequence: null,
      emittedAt: "2026-10-08T00:00:00.000Z",
      assessmentId: "assessment",
      boundaryType: AGENT_STREAM_BOUNDARY_TYPES.assessment,
      boundaryId: "assessment",
      preparationRunId: null,
      runId: "discovery",
      correlationId: "corr",
      eventType: ASSESSMENT_AGENT_STREAM_EVENT_TYPES.customProgress,
      source: REPOSITORY_DISCOVERY_STREAM_SOURCE,
      text: "Scanner output",
      agentName: null,
      subagentName: null,
      namespace: [],
      nodeName: null,
      messageId: null,
      toolName: null,
      toolCallId: null,
      status: null,
      data: null,
    };
    const observeAgentStreamEvents = jest.fn((_ownerId: string) =>
      of({ ...message, source: "root" }, message),
    );
    const execute = jest.fn(() => new Promise(() => undefined));
    const controller = new WorkspaceRuntimeEventsController(
      { execute } as unknown as QueryBus,
      { observeAgentStreamEvents } as unknown as AssessmentRuntimeEventService,
    );
    const event = await firstValueFrom(
      controller
        .stream(req())
        .pipe(filter((item) => item.type === REPOSITORY_DISCOVERY_SSE_EVENT)),
    );
    expect(observeAgentStreamEvents).toHaveBeenCalledWith("owner");
    expect(event).toEqual({
      type: REPOSITORY_DISCOVERY_SSE_EVENT,
      data: message,
    });
  });
  it("dispatches an owner-scoped read and publishes only canonical payload", async () => {
    const execute = jest
      .fn<(...args: unknown[]) => Promise<unknown>>()
      .mockResolvedValue({
        emittedAt: "2026-10-08T00:00:00.000Z",
        canonicalAssessments: [],
        canonicalEvents: [],
        agentStreamEvents: [],
        runs: [{ status: "COMPLETE" }],
      });
    const event = await firstValueFrom(
      new WorkspaceRuntimeEventsController(
        {
          execute,
        } as unknown as QueryBus,
        emptyStream,
      ).stream(req()),
    );
    expect(execute).toHaveBeenCalledWith(expect.any(GetWorkspaceRuntimeQuery));
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: "owner" }),
    );
    expect(event).toEqual({
      type: "workspace.runtime",
      data: {
        emitted_at: "2026-10-08T00:00:00.000Z",
        canonical_assessments: [],
        canonical_events: [],
        agent_stream_events: [],
      },
    });
  });
  it("fails closed for malformed persisted canonical rows", async () => {
    const execute = jest
      .fn<(...args: unknown[]) => Promise<unknown>>()
      .mockResolvedValue({
        emittedAt: "2026-10-08T00:00:00.000Z",
        canonicalAssessments: [{ assessmentId: "invalid" }],
        canonicalEvents: [],
      });
    const event = await firstValueFrom(
      new WorkspaceRuntimeEventsController(
        {
          execute,
        } as unknown as QueryBus,
        emptyStream,
      ).stream(req()),
    );
    expect(event.type).toBe("error");
  });
});
