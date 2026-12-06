import { describe, expect, it, jest } from "@jest/globals";
import { ImportAssessmentRulesHandler } from "./import-assessment-rules.handler.js";
import { ImportAssessmentRulesCommand } from "./import-assessment-rules.command.js";

describe("ImportAssessmentRulesHandler source status", () => {
  it("looks up catalog rules with draft sources allowed, as Preparation does", async () => {
    // Why: A catalog built on a DRAFT Legal Source Version must accept a prepared-result import.
    // How: Run an empty dry run through the handler with a catalog service that records its lookup options.
    // Invariant: The entry lookup is the only source-status gate on this path, so it must carry the draft allowance.
    const entries = jest
      .fn<(...args: unknown[]) => Promise<unknown>>()
      .mockResolvedValue({
        catalog: { id: "catalog", legalSourceVersionId: "source" },
        items: [],
      });
    const catalogs = { lock: jest.fn(async () => undefined), entries };
    const prisma = {
      $transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({}),
    };
    const handler = new ImportAssessmentRulesHandler(
      prisma as never,
      catalogs as never,
    );
    await handler.execute(
      new ImportAssessmentRulesCommand(
        "catalog",
        {
          schemaVersion: 1,
          dryRun: true,
          items: [],
          excludedItems: [],
        } as never,
        "admin",
        "cid-1",
      ),
    );
    expect(entries).toHaveBeenCalledWith(
      expect.anything(),
      "catalog",
      "cid-1",
      { allowDraftSource: true },
    );
  });
});
