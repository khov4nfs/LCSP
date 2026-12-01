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

it("advances a full page, resets the cursor, and does not publish for terminal cancellation results", async () => {
  const rows = Array.from({ length: 25 }, (_, index) => ({
    id: String(index).padStart(2, "0"),
    correlationId: "correlation",
  }));
  const findMany = jest
    .fn<(query: unknown) => Promise<unknown>>()
    .mockResolvedValueOnce(rows)
    .mockResolvedValue([]);
  const execute = jest
    .fn<(command: unknown) => Promise<unknown>>()
    .mockResolvedValue({ executionState: AgentExecutionState.SUCCEEDED });
  const service = new SelectedPreparationDeadlineService(
    { ruleSetPreparationRun: { findMany } } as unknown as PrismaService,
    { execute } as unknown as CommandBus,
  );
  await service.poll();
  await service.poll();
  await service.poll();
  expect(execute).toHaveBeenCalledTimes(25);
  expect(findMany.mock.calls[1]?.[0]).toMatchObject({
    where: { id: { gt: "24" } },
    take: 25,
  });
  expect(findMany.mock.calls[2]?.[0]).not.toHaveProperty("where.id");
  expect(
    execute.mock.calls.every(
      ([command]) => command instanceof CancelRuleSetPreparationCommand,
    ),
  ).toBe(true);
});

it("recovers after a failed sweep and prevents concurrent polls", async () => {
  let finishPending!: (error?: Error) => void;
  const pending = new Promise<unknown>((resolve, reject) => {
    finishPending = (error) => (error ? reject(error) : resolve([]));
  });
  const findMany = jest
    .fn<(query: unknown) => Promise<unknown>>()
    .mockReturnValueOnce(pending)
    .mockResolvedValue([]);
  const execute = jest.fn();
  const service = new SelectedPreparationDeadlineService(
    { ruleSetPreparationRun: { findMany } } as unknown as PrismaService,
    { execute } as unknown as CommandBus,
  );
  const first = service.poll();
  await service.poll();
  expect(findMany).toHaveBeenCalledTimes(1);
  finishPending(new Error("database unavailable"));
  await first;
  await service.poll();
  expect(findMany).toHaveBeenCalledTimes(2);
  expect(execute).not.toHaveBeenCalled();
});

it.each([
  ["0", 900],
  ["86401", 900],
  ["not-a-number", 900],
  ["60", 60],
] as const)(
  "uses a safe deadline for configuration %s",
  async (raw, seconds) => {
    const previous = process.env.LCSP_SELECTED_RULE_RUN_TIMEOUT_SECONDS;
    const findMany = jest
      .fn<(query: unknown) => Promise<unknown>>()
      .mockResolvedValue([]);
    const service = new SelectedPreparationDeadlineService(
      { ruleSetPreparationRun: { findMany } } as unknown as PrismaService,
      {} as CommandBus,
    );
    const now = jest.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    process.env.LCSP_SELECTED_RULE_RUN_TIMEOUT_SECONDS = raw;
    try {
      await service.poll();
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            startedAt: { lte: new Date(1_800_000_000_000 - seconds * 1000) },
          }),
        }),
      );
    } finally {
      now.mockRestore();
      if (previous === undefined) {
        delete process.env.LCSP_SELECTED_RULE_RUN_TIMEOUT_SECONDS;
      } else {
        process.env.LCSP_SELECTED_RULE_RUN_TIMEOUT_SECONDS = previous;
      }
    }
  },
);

it("starts immediate and periodic sweeps and clears the timer on shutdown", () => {
  jest.useFakeTimers();
  const service = new SelectedPreparationDeadlineService(
    {} as PrismaService,
    {} as CommandBus,
  );
  const poll = jest.spyOn(service, "poll").mockResolvedValue(undefined);
  try {
    service.onModuleDestroy();
    service.onApplicationBootstrap();
    expect(poll).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(30_000);
    expect(poll).toHaveBeenCalledTimes(2);
    service.onModuleDestroy();
    jest.advanceTimersByTime(60_000);
    expect(poll).toHaveBeenCalledTimes(2);
  } finally {
    service.onModuleDestroy();
    jest.useRealTimers();
  }
});
