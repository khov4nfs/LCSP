import { describe, expect, it, jest } from "@jest/globals";
import {
  COMPLIANCE_MONITORING_ERROR_CODES,
  COMPLIANCE_FRESHNESS_STATUSES,
} from "@lcsp/contracts/compliance-monitoring";

import {
  fakeChangeEventPrisma,
  type FakeChangeEventSeed,
} from "../../../../../test/support/compliance-change-event-fakes.js";
import {
  EXECUTION_ACTOR_KINDS,
  EXECUTION_OUTCOMES,
} from "../services/change-event-executor.service.js";
import { FreshnessProjectorService } from "../services/freshness-projector.service.js";
import { ApproveChangeEventCommand } from "./approve-change-event/approve-change-event.command.js";
import { ApproveChangeEventHandler } from "./approve-change-event/approve-change-event.handler.js";
import { DismissChangeEventCommand } from "./dismiss-change-event/dismiss-change-event.command.js";
import { DismissChangeEventHandler } from "./dismiss-change-event/dismiss-change-event.handler.js";

const MONITOR = "11111111-1111-4111-8111-111111111111";
const EVENT = "33333333-3333-4333-8333-333333333333";
const REASSESSMENT = "55555555-5555-4555-8555-555555555555";

function approveHarness(seed: FakeChangeEventSeed = {}) {
  const fake = fakeChangeEventPrisma({
    events: [{ id: EVENT, state: "AWAITING_APPROVAL" }],
    ...seed,
  });
  const execute = jest.fn<(...args: unknown[]) => Promise<unknown>>(() =>
    Promise.resolve({
      outcome: EXECUTION_OUTCOMES.STARTED,
      reassessmentId: REASSESSMENT,
      targetAssessmentId: "target-1",
      mergedEventIds: [EVENT],
    }),
  );
  const handler = new ApproveChangeEventHandler(fake.prisma, {
    execute,
  } as never);
  const command = (ownerId = "owner-1", eventId = EVENT, body = {}) =>
    new ApproveChangeEventCommand(
      ownerId,
      MONITOR,
      eventId,
      {
        acknowledgedUnmappedRuleIds: [],
        acknowledgedReviewRuleIds: [],
        ...body,
      },
      "cid",
    );
  return { ...fake, handler, execute, command };
}

describe("ApproveChangeEventHandler", () => {
  it("runs the event through the executor as the customer with their acknowledgements", async () => {
    const h = approveHarness();

    const response = await h.handler.execute(
      h.command("owner-1", EVENT, {
        acknowledgedUnmappedRuleIds: ["u1"],
        acknowledgedReviewRuleIds: ["v1"],
      }),
    );

    expect(response).toEqual({
      eventId: EVENT,
      reassessmentId: REASSESSMENT,
      targetAssessmentId: "target-1",
      mergedEventIds: [EVENT],
    });
    expect(h.execute).toHaveBeenCalledTimes(1);
    expect(h.execute.mock.calls[0]).toEqual([
      [EVENT],
      {
        kind: EXECUTION_ACTOR_KINDS.CUSTOMER,
        ownerId: "owner-1",
        correlationId: "cid",
        acknowledgedUnmappedRuleIds: ["u1"],
        acknowledgedReviewRuleIds: ["v1"],
      },
    ]);
  });

  it("lets a notified (PLANNED) event be approved by hand", async () => {
    const h = approveHarness({ events: [{ id: EVENT, state: "PLANNED" }] });
    await expect(h.handler.execute(h.command())).resolves.toMatchObject({
      reassessmentId: REASSESSMENT,
    });
  });

  it("returns the same reassessment when the event already executes (second approval)", async () => {
    const h = approveHarness({
      events: [{ id: EVENT, state: "EXECUTING", reassessmentId: REASSESSMENT }],
    });
    await expect(h.handler.execute(h.command())).resolves.toMatchObject({
      reassessmentId: REASSESSMENT,
    });
  });

  it("treats another owner's event as not found and never reaches the executor", async () => {
    const h = approveHarness();
    await expect(h.handler.execute(h.command("owner-2"))).rejects.toMatchObject(
      {
        status: 404,
        response: {
          problem: { code: COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_FOUND },
        },
      },
    );
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("treats an unknown event as not found", async () => {
    const h = approveHarness();
    await expect(
      h.handler.execute(
        h.command("owner-1", "99999999-9999-4999-8999-999999999999"),
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("refuses events that are not awaiting approval with 409 EVENT_NOT_APPROVABLE", async () => {
    for (const state of [
      "COALESCING",
      "READY",
      "DISMISSED",
      "FAILED",
      "SUPERSEDED",
    ]) {
      const h = approveHarness({ events: [{ id: EVENT, state }] });
      await expect(h.handler.execute(h.command())).rejects.toMatchObject({
        status: 409,
        response: {
          problem: {
            code: COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_APPROVABLE,
          },
        },
      });
      expect(h.execute).not.toHaveBeenCalled();
    }
  });
});

function dismissHarness(seed: FakeChangeEventSeed = {}) {
  const fake = fakeChangeEventPrisma({
    events: [{ id: EVENT, state: "AWAITING_APPROVAL" }],
    ...seed,
  });
  const handler = new DismissChangeEventHandler(
    fake.prisma,
    new FreshnessProjectorService(),
  );
  const command = (ownerId = "owner-1") =>
    new DismissChangeEventCommand(ownerId, MONITOR, EVENT, "cid");
  return { ...fake, handler, command };
}

describe("DismissChangeEventHandler", () => {
  it("dismisses an open event, keeps the baseline untouched and refreshes freshness", async () => {
    const h = dismissHarness({
      events: [
        {
          id: EVENT,
          state: "AWAITING_APPROVAL",
          planSummary: { hasReviewOrUnmappedRules: true },
        },
      ],
    });
    const view = await h.handler.execute(h.command());
    expect(view).toMatchObject({ id: EVENT, state: "DISMISSED" });
    expect(h.event(EVENT).state).toBe("DISMISSED");
    // With the only open event closed, the review request is gone; the observed code change remains.
    expect(h.monitor.freshnessStatus).toBe(
      COMPLIANCE_FRESHNESS_STATUSES.CODE_OUTDATED,
    );
  });

  it("is idempotent for an already dismissed event", async () => {
    const h = dismissHarness({ events: [{ id: EVENT, state: "DISMISSED" }] });
    await expect(h.handler.execute(h.command())).resolves.toMatchObject({
      state: "DISMISSED",
    });
  });

  it("treats another owner's event as not found and leaves it open", async () => {
    const h = dismissHarness();
    await expect(h.handler.execute(h.command("owner-2"))).rejects.toMatchObject(
      {
        status: 404,
      },
    );
    expect(h.event(EVENT).state).toBe("AWAITING_APPROVAL");
  });

  it("refuses to dismiss an event that is executing, completed, failed or superseded", async () => {
    for (const state of ["EXECUTING", "COMPLETED", "FAILED", "SUPERSEDED"]) {
      const h = dismissHarness({ events: [{ id: EVENT, state }] });
      await expect(h.handler.execute(h.command())).rejects.toMatchObject({
        status: 409,
        response: {
          problem: {
            code: COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_APPROVABLE,
          },
        },
      });
      expect(h.event(EVENT).state).toBe(state);
    }
  });
});
