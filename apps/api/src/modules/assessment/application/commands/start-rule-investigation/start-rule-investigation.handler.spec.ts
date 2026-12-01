import { describe, expect, it, jest } from "@jest/globals";
import { randomUUID } from "node:crypto";
import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_ACTIVITY_KINDS,
  DECISION_RESOLUTION_STATES,
} from "@lcsp/contracts/assessment";
import { ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS } from "@lcsp/contracts/assessment-domain";
import { AssessmentCaseSupport } from "../../../infrastructure/persistence/assessment-case-support.service.js";
import { AssessmentEventAppender } from "../../services/assessment-event-appender.service.js";
import { AssessmentRuntimeAuthority } from "../../services/assessment-runtime-authority.service.js";
import { StartRuleInvestigationCommand } from "./start-rule-investigation.command.js";
import { StartRuleInvestigationHandler } from "./start-rule-investigation.handler.js";

describe("StartRuleInvestigationHandler", () => {
  const assessmentId = randomUUID();
  const executionId = randomUUID();

  function setup(resolutionState: string) {
    const tx = {
      assessmentDecisionCoverage: {
        update: jest
          .fn<(...args: unknown[]) => Promise<unknown>>()
          .mockResolvedValue({}),
      },
    };
    const prisma = {
      $transaction: async (work: (client: typeof tx) => Promise<unknown>) =>
        work(tx),
    };
    const authority = {
      authorizeInTx: jest
        .fn<(...args: unknown[]) => Promise<unknown>>()
        .mockResolvedValue({ assessmentId, executionId }),
      requireSelectedRuleMembershipInTx: jest
        .fn<(...args: unknown[]) => Promise<void>>()
        .mockResolvedValue(),
    };
    const support = {
      requireCoverage: jest
        .fn<(...args: unknown[]) => Promise<unknown>>()
        .mockResolvedValue({ resolutionState }),
    };
    const events = {
      appendInTx: jest
        .fn<(...args: unknown[]) => Promise<unknown>>()
        .mockResolvedValue({ eventId: "ev-1" }),
    };
    const handler = new StartRuleInvestigationHandler(
      prisma as never,
      authority as unknown as AssessmentRuntimeAuthority,
      support as unknown as AssessmentCaseSupport,
      events as unknown as AssessmentEventAppender,
    );
    return { handler, tx, events };
  }

  const command = () =>
    new StartRuleInvestigationCommand(
      assessmentId,
      "lease-token",
      { assessmentRuleId: "ER-RET" },
      "corr-rule-1",
    );

  it("records which rule the investigation started for", async () => {
    const { handler, events } = setup(DECISION_RESOLUTION_STATES.PENDING);

    await expect(handler.execute(command())).resolves.toEqual({
      resolutionState: DECISION_RESOLUTION_STATES.INVESTIGATING,
    });

    expect(events.appendInTx).toHaveBeenCalledTimes(1);
    expect(events.appendInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED,
        executionId,
        payload: {
          kind: ASSESSMENT_ACTIVITY_KINDS.DOMAIN,
          labelKey:
            ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS.RULE_INVESTIGATION_STARTED,
          assessmentRuleId: "ER-RET",
        },
      }),
    );
  });

  it("records nothing when the rule is already being investigated", async () => {
    const { handler, events, tx } = setup(
      DECISION_RESOLUTION_STATES.INVESTIGATING,
    );

    await handler.execute(command());

    expect(events.appendInTx).not.toHaveBeenCalled();
    expect(tx.assessmentDecisionCoverage.update).not.toHaveBeenCalled();
  });
});
