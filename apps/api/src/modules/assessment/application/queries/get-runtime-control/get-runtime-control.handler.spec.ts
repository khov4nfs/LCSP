import { describe, expect, it, jest } from "@jest/globals";
import { GetRuntimeControlHandler } from "./get-runtime-control.handler.js";
import { GetRuntimeControlQuery } from "./get-runtime-control.query.js";
import { PrismaAssessmentRuntimeControlOwner } from "../../../infrastructure/persistence/prisma-assessment-runtime-control-owner.service.js";

describe("GetRuntimeControlHandler characterization", () => {
  const query = new GetRuntimeControlQuery(
    "assessment-1",
    { userId: "customer-1", role: "CUSTOMER" } as never,
    "correlation-1",
  );

  it("authorizes the owner before reading the current runtime control", async () => {
    const calls: string[] = [];
    const requireOwner = jest.fn<
      (tx: object, input: GetRuntimeControlQuery) => Promise<void>
    >(() => {
      calls.push("owner");
      return Promise.resolve();
    });
    const prisma = {
      $transaction: jest.fn((callback: (tx: object) => Promise<unknown>) =>
        callback({}),
      ),
    };
    const controls = {
      current: jest.fn<(assessmentId: string) => Promise<{ state: string }>>(
        () => {
          calls.push("current");
          return Promise.resolve({ state: "RUNNING" });
        },
      ),
    };
    const owner = new PrismaAssessmentRuntimeControlOwner(
      prisma as never,
      { requireOwner } as never,
    );
    const handler = new GetRuntimeControlHandler(controls as never, owner);

    await expect(handler.execute(query)).resolves.toEqual({ state: "RUNNING" });
    expect(requireOwner).toHaveBeenCalledWith({}, query);
    expect(controls.current).toHaveBeenCalledWith(query.assessmentId);
    expect(calls).toEqual(["owner", "current"]);
  });

  it("does not read control when owner authorization rejects", async () => {
    const denied = new Error("owner denied");
    const controls = { current: jest.fn(() => Promise.resolve(null)) };
    const owner = new PrismaAssessmentRuntimeControlOwner(
      {
        $transaction: (callback: (tx: object) => Promise<unknown>) =>
          callback({}),
      } as never,
      {
        requireOwner: jest.fn(() => Promise.reject(denied)),
      } as never,
    );
    const handler = new GetRuntimeControlHandler(controls as never, owner);

    await expect(handler.execute(query)).rejects.toBe(denied);
    expect(controls.current).not.toHaveBeenCalled();
  });
});
