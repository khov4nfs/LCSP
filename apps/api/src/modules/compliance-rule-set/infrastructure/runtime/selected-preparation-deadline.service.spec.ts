import { expect, it, jest } from "@jest/globals";
import type { CommandBus } from "@nestjs/cqrs";
import { AgentExecutionState } from "@prisma/client";
import { RULE_SET_PREPARATION_SYSTEM_ACTOR } from "@lcsp/contracts/compliance-rule-set";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { CancelRuleSetPreparationCommand } from "../../application/commands/cancel-rule-set-preparation/cancel-rule-set-preparation.command.js";
import { PublishAgentStreamEventCommand } from "../../../assessment/application/commands/publish-agent-stream-event/publish-agent-stream-event.command.js";
import { SelectedPreparationDeadlineService } from "./selected-preparation-deadline.service.js";

it("requests an audited native stop only for overdue running selected revisions", async () => {
  const findMany = jest
    .fn<(query: unknown) => Promise<unknown>>()
    .mockResolvedValue([{ id: "selected", correlationId: "correlation" }]);
  const execute = jest
    .fn<(command: unknown) => Promise<unknown>>()
    .mockResolvedValue({
      executionState: AgentExecutionState.CANCEL_REQUESTED,
    });
  const service = new SelectedPreparationDeadlineService(
    { ruleSetPreparationRun: { findMany } } as unknown as PrismaService,
    { execute } as unknown as CommandBus,
  );
  await service.poll();
  expect(findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        executionState: AgentExecutionState.RUNNING,
        selectedRuleResult: { isNot: null },
        startedAt: { lte: expect.any(Date) },
      }),
    }),
  );
  expect(execute.mock.calls[0]?.[0]).toBeInstanceOf(
    CancelRuleSetPreparationCommand,
  );
  expect(execute.mock.calls[0]?.[0]).toMatchObject({
    preparationRunId: "selected",
    actorId: RULE_SET_PREPARATION_SYSTEM_ACTOR,
  });
  expect(execute.mock.calls[1]?.[0]).toBeInstanceOf(
    PublishAgentStreamEventCommand,
  );
});

it("does not report a stop when cancellation conflicts with a completed run", async () => {
  const findMany = jest
    .fn<(query: unknown) => Promise<unknown>>()
    .mockResolvedValue([{ id: "completed", correlationId: "correlation" }]);
  const execute = jest
    .fn<(command: unknown) => Promise<unknown>>()
    .mockRejectedValue(new Error("conflict"));
  const service = new SelectedPreparationDeadlineService(
    { ruleSetPreparationRun: { findMany } } as unknown as PrismaService,
    { execute } as unknown as CommandBus,
  );
  await service.poll();
  expect(execute).toHaveBeenCalledTimes(1);
});
