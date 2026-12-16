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
      { allowDraftSource: true, includeReferenceContext: false },
    );
  });

  it("reuses checkToken when selfAttestation is added after a clean dry run without falling back to full validation", async () => {
    const entries = jest
      .fn<(...args: unknown[]) => Promise<unknown>>()
      .mockResolvedValue({
        catalog: { id: "catalog", revision: 1, legalSourceVersionId: "source" },
        items: [],
      });
    const catalogs = { lock: jest.fn(async () => undefined), entries };
    const prisma = {
      $transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          legalRuleCatalogVersion: {
            findUnique: jest.fn(async () => ({
              id: "catalog",
              revision: 1,
              legalSourceVersionId: "source",
            })),
          },
        }),
    };
    const handler = new ImportAssessmentRulesHandler(
      prisma as never,
      catalogs as never,
    );

    const dryRunResult = await handler.execute(
      new ImportAssessmentRulesCommand(
        "catalog",
        {
          schemaVersion: 1,
          dryRun: true,
          items: [],
          excludedItems: [],
        } as never,
        "admin",
        "cid-dry-no-attest",
      ),
    );
    expect(entries).toHaveBeenCalledTimes(1);

    const importResult = await handler.execute(
      new ImportAssessmentRulesCommand(
        "catalog",
        {
          schemaVersion: 1,
          dryRun: false,
          checkToken: (dryRunResult as { checkToken?: string }).checkToken,
          selfAttestation: {
            confirmsSelfAttestation: true,
            reason: "Admin ticked confirm after dry-run passed",
          },
          items: [],
          excludedItems: [],
        } as never,
        "admin",
        "cid-write-with-attest",
      ),
    );
    expect(importResult.dryRun).toBe(false);
    expect(entries).toHaveBeenCalledTimes(1);
  });

  it("does not reuse checkToken when selfAttestation was used in dryRun and later omitted", async () => {
    const entries = jest
      .fn<(...args: unknown[]) => Promise<unknown>>()
      .mockResolvedValue({
        catalog: { id: "catalog", revision: 1, legalSourceVersionId: "source" },
        items: [],
      });
    const catalogs = { lock: jest.fn(async () => undefined), entries };
    const prisma = {
      $transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          legalRuleCatalogVersion: {
            findUnique: jest.fn(async () => ({
              id: "catalog",
              revision: 1,
              legalSourceVersionId: "source",
            })),
          },
        }),
    };
    const handler = new ImportAssessmentRulesHandler(
      prisma as never,
      catalogs as never,
    );

    const dryRunResult = await handler.execute(
      new ImportAssessmentRulesCommand(
        "catalog",
        {
          schemaVersion: 1,
          dryRun: true,
          selfAttestation: {
            confirmsSelfAttestation: true,
            reason: "Checked with self-attestation",
          },
          items: [],
          excludedItems: [],
        } as never,
        "admin",
        "cid-dry-with-attest",
      ),
    );
    expect(entries).toHaveBeenCalledTimes(1);

    await handler.execute(
      new ImportAssessmentRulesCommand(
        "catalog",
        {
          schemaVersion: 1,
          dryRun: false,
          checkToken: (dryRunResult as { checkToken?: string }).checkToken,
          items: [],
          excludedItems: [],
        } as never,
        "admin",
        "cid-write-without-attest",
      ),
    );
    expect(entries).toHaveBeenCalledTimes(2);
  });

  it("issues a signed checkToken on dryRun and skips redundant catalog.entries re-checks on confirmed import", async () => {
    const entries = jest
      .fn<(...args: unknown[]) => Promise<unknown>>()
      .mockResolvedValue({
        catalog: { id: "catalog", revision: 1, legalSourceVersionId: "source" },
        items: [],
      });
    const catalogs = { lock: jest.fn(async () => undefined), entries };
    const prisma = {
      $transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          legalRuleCatalogVersion: {
            findUnique: jest.fn(async () => ({
              id: "catalog",
              revision: 1,
              legalSourceVersionId: "source",
            })),
          },
        }),
    };
    const handler = new ImportAssessmentRulesHandler(
      prisma as never,
      catalogs as never,
    );

    const dryRunResult = await handler.execute(
      new ImportAssessmentRulesCommand(
        "catalog",
        {
          schemaVersion: 1,
          dryRun: true,
          items: [],
          excludedItems: [],
        } as never,
        "admin",
        "cid-dry",
      ),
    );
    expect(entries).toHaveBeenCalledTimes(1);
    expect(typeof (dryRunResult as { checkToken?: string }).checkToken).toBe(
      "string",
    );

    const importResult = await handler.execute(
      new ImportAssessmentRulesCommand(
        "catalog",
        {
          schemaVersion: 1,
          dryRun: false,
          checkToken: (dryRunResult as { checkToken?: string }).checkToken,
          items: [],
          excludedItems: [],
        } as never,
        "admin",
        "cid-write",
      ),
    );
    expect(importResult.dryRun).toBe(false);
    // Dry-run already checked catalog entries; confirmed import reuses the verified snapshot without re-checking entries.
    expect(entries).toHaveBeenCalledTimes(1);

    // Different actor must not reuse another actor's checkToken; falls back to full validation.
    await handler.execute(
      new ImportAssessmentRulesCommand(
        "catalog",
        {
          schemaVersion: 1,
          dryRun: false,
          checkToken: (dryRunResult as { checkToken?: string }).checkToken,
          items: [],
          excludedItems: [],
        } as never,
        "other-admin",
        "cid-other",
      ),
    );
    expect(entries).toHaveBeenCalledTimes(2);
  });
});
