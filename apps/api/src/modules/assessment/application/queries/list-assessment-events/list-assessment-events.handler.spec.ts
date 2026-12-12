import { describe, expect, it } from "@jest/globals";
import { randomUUID } from "node:crypto";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_EVENT_ACTOR_TYPES,
  ASSESSMENT_ACTIVITY_KINDS,
} from "@lcsp/contracts/assessment";
import type { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { ListAssessmentEventsHandler } from "./list-assessment-events.handler.js";
import { ListAssessmentEventsQuery } from "./list-assessment-events.query.js";

describe("public event privacy projection", () => {
  it("redacts authored event text while retaining immutable sequence and stored payload", async () => {
    const assessmentId = randomUUID();
    const row = {
      eventId: randomUUID(),
      assessmentId,
      threadId: randomUUID(),
      sequence: 1,
      timestamp: new Date(),
      eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED,
      actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
      executionId: null,
      parentExecutionId: null,
      taskId: null,
      toolCallId: null,
      technicalDetailsRef: null,
      tokenUsage: null,
      payload: {
        kind: ASSESSMENT_ACTIVITY_KINDS.TOOL,
        labelKey: "assessment.activity.read",
        summary: "Contact reviewer@example.com at +1-202-555-0147",
      },
    };
    const handler = new ListAssessmentEventsHandler({
      assessment: { findFirst: async () => ({ id: assessmentId }) },
      assessmentEvent: { findMany: async () => [row] },
    } as unknown as PrismaService);
    const result = await handler.execute(
      new ListAssessmentEventsQuery(
        assessmentId,
        "owner",
        AUTH_USER_ROLES.customer,
        { afterSequence: 0, limit: 10 },
        "privacy-event",
      ),
    );
    expect(JSON.stringify(result)).not.toContain("reviewer@example.com");
    expect(JSON.stringify(result)).not.toContain("+1-202-555-0147");
    expect(result.events[0]?.sequence).toBe(1);
    expect(row.payload.summary).toContain("reviewer@example.com");
  });
});
