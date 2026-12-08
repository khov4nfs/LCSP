import { jest } from "@jest/globals";
import { ASSESSMENT_EVENT_ACTOR_TYPES } from "@lcsp/contracts/assessment";

import { RecordRootActivityHandler } from "./record-root-activity.handler.js";

const ROOT = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";
const LEAF = "33333333-3333-4333-8333-333333333333";
const FOREIGN = "44444444-4444-4444-8444-444444444444";

function handlerWith(recorded: Record<string, string>) {
  const appendInTx = jest.fn(
    async (_tx: unknown, _event: { parentExecutionId: string }) => ({
      eventId: "e",
      sequence: 1,
    }),
  );
  const tx = {
    assessmentEvent: {
      findFirst: jest.fn(({ where }: { where: { executionId: string } }) =>
        Promise.resolve(
          recorded[where.executionId]
            ? { parentExecutionId: recorded[where.executionId] }
            : null,
        ),
      ),
    },
  };
  const handler = new RecordRootActivityHandler(
    { $transaction: (work: (client: unknown) => unknown) => work(tx) } as never,
    {
      authorizeInTx: jest.fn(async () => ({ executionId: ROOT })),
    } as never,
    {} as never,
    { appendInTx } as never,
  );
  const report = (parentExecutionId: string) =>
    handler.execute({
      assessmentId: "a",
      correlationId: "c",
      request: {
        actorType: ASSESSMENT_EVENT_ACTOR_TYPES.SUBAGENT,
        executionId: LEAF,
        parentExecutionId,
        taskId: "t",
        kind: "TASK",
        labelKey: "assessment.activity.taskStarted",
      },
    } as never);
  return { report, appendInTx };
}

describe("RecordRootActivityHandler researcher lineage", () => {
  it("accepts a child of the leased Root and of its recorded researcher", async () => {
    const { report, appendInTx } = handlerWith({ [LEAD]: ROOT });

    await report(ROOT);
    await report(LEAD);

    expect(appendInTx).toHaveBeenCalledTimes(2);
    expect(appendInTx.mock.calls[1]?.[1].parentExecutionId).toBe(LEAD);
  });

  it.each([
    ["unknown parent", {}],
    ["chain ending in another Root", { [LEAD]: FOREIGN }],
    ["looping chain", { [LEAD]: LEAD }],
  ])("rejects an %s", async (_name, recorded) => {
    const { report, appendInTx } = handlerWith(recorded);

    await expect(report(LEAD)).rejects.toBeDefined();
    expect(appendInTx).not.toHaveBeenCalled();
  });
});
