import { describe, expect, it, jest } from "@jest/globals";
import { Prisma } from "@prisma/client";
import {
  ACTIVATION_TRANSACTION_TIMEOUT_MS,
  ActivatePreparedRulesHandler,
} from "./activate-prepared-rules.handler.js";
import { ActivatePreparedRulesCommand } from "./activate-prepared-rules.command.js";

describe("ActivatePreparedRulesHandler transaction boundary", () => {
  it("publishes a full catalog inside one long, bounded ReadCommitted transaction instead of Prisma's 5-second default", async () => {
    const transaction = jest
      .fn<(callback: unknown, options?: unknown) => Promise<unknown>>()
      .mockRejectedValue(new Error("stop after capturing options"));
    const handler = new ActivatePreparedRulesHandler(
      { $transaction: transaction } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      handler.execute(
        new ActivatePreparedRulesCommand(
          "00000000-0000-4000-8000-000000000001",
          {
            expectedRevision: 1,
            idempotencyKey: "00000000-0000-4000-8000-000000000002",
            results: [],
          },
          "admin-1",
          "cid",
        ),
      ),
    ).rejects.toThrow("stop after capturing options");
    expect(transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      timeout: ACTIVATION_TRANSACTION_TIMEOUT_MS,
      maxWait: 10_000,
    });
    expect(ACTIVATION_TRANSACTION_TIMEOUT_MS).toBeGreaterThanOrEqual(60_000);
  });
});
