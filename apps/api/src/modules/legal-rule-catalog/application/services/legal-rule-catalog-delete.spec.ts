import { describe, expect, it, jest } from "@jest/globals";
import { LegalEffectStatus } from "@prisma/client";
import {
  LEGAL_RULE_CATALOG_ERRORS,
  LEGAL_RULE_CATALOG_EVENTS,
} from "@lcsp/contracts/legal-rule-catalog";
import {
  LegalRuleCatalogService,
  isEligibleLegalChunkStatus,
} from "./legal-rule-catalog.service.js";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import type { LegalDocumentGraphService } from "../../../legal-source/application/services/legal-document-graph.service.js";

describe("LegalRuleCatalogService.deleteCatalog", () => {
  const catalogId = "11111111-1111-4111-8111-111111111111";
  const actor = "test-admin";
  const cid = "test-cid";

  function createService(overrides: {
    catalog?: { id: string; version: string } | null;
    activeRuns?: { id: string } | null;
    resultHistory?: { id: string } | null;
    selectionHistory?: { id: string } | null;
  }) {
    const catalogFindUnique =
      jest.fn<
        (args: unknown) => Promise<{ id: string; version: string } | null>
      >();
    catalogFindUnique.mockResolvedValue(
      overrides.catalog !== undefined
        ? overrides.catalog
        : { id: catalogId, version: "v1-catalog" },
    );
    const catalogDelete = jest.fn<(args: unknown) => Promise<{ id: string }>>();
    catalogDelete.mockResolvedValue({ id: catalogId });
    const catalogUpdate = jest.fn<(args: unknown) => Promise<{ id: string }>>();
    catalogUpdate.mockResolvedValue({ id: catalogId });

    // First lookup (filtered by run state) detects in-flight work; the second detects history.
    const preparationResultFindFirst = jest.fn(
      (args: { where: { preparationRun?: unknown } }) =>
        Promise.resolve(
          args.where.preparationRun
            ? (overrides.activeRuns ?? null)
            : (overrides.resultHistory ?? null),
        ),
    );
    const preparationSelectionFindFirst = jest.fn((_args: unknown) => {
      void _args;
      return Promise.resolve(overrides.selectionHistory ?? null);
    });
    const preparationRuleDeleteMany =
      jest.fn<(args: unknown) => Promise<{ count: number }>>();
    preparationRuleDeleteMany.mockResolvedValue({ count: 2 });
    const legalRuleDeleteMany =
      jest.fn<(args: unknown) => Promise<{ count: number }>>();
    legalRuleDeleteMany.mockResolvedValue({ count: 5 });

    const mockTx = {
      // Why: Deletion now takes the same catalog row lock as selected-rule submission.
      // How: Mirror the locked row's presence in the transaction fixture.
      // Invariant: Missing catalogs still return 404 before any descendant deletion.
      $queryRaw: jest
        .fn<() => Promise<Array<{ id: string }>>>()
        .mockResolvedValue(
          overrides.catalog === null ? [] : [{ id: catalogId }],
        ),
      legalRuleCatalogVersion: {
        findUnique: catalogFindUnique,
        delete: catalogDelete,
        update: catalogUpdate,
      },
      preparationRuleResult: { findFirst: preparationResultFindFirst },
      preparationRule: { deleteMany: preparationRuleDeleteMany },
      preparationRuleSelection: { findFirst: preparationSelectionFindFirst },
      legalRule: { deleteMany: legalRuleDeleteMany },
    };

    const mockPrisma = {
      $transaction: jest.fn(
        (callback: (tx: typeof mockTx) => Promise<unknown>) => callback(mockTx),
      ),
    } as unknown as PrismaService;

    const writeInTx =
      jest.fn<(event: unknown, tx?: unknown) => Promise<void>>();
    writeInTx.mockResolvedValue(undefined);
    const mockAudit = { writeInTx } as unknown as AuditWriterService;

    // Catalog deletion does not read the graph.
    const service = new LegalRuleCatalogService(
      mockPrisma,
      mockAudit,
      {} as LegalDocumentGraphService,
    );
    return {
      service,
      mockTx,
      writeInTx,
      catalogDelete,
      catalogUpdate,
      catalogFindUnique,
      preparationRuleDeleteMany,
      legalRuleDeleteMany,
    };
  }

  it("throws 404 when catalog is not found or already archived", async () => {
    const { service, catalogFindUnique } = createService({ catalog: null });
    await expect(
      service.deleteCatalog(catalogId, actor, cid),
    ).rejects.toMatchObject({
      response: {
        ok: false,
        problem: expect.objectContaining({
          code: LEGAL_RULE_CATALOG_ERRORS.NOT_FOUND,
          status: 404,
        }),
      },
    });
    // The row lock finds nothing, so the missing catalog is rejected before the archived-state lookup.
    expect(catalogFindUnique).not.toHaveBeenCalled();
  });

  it("throws 409 conflict when active or queued preparation runs exist", async () => {
    const { service, catalogDelete, catalogUpdate } = createService({
      activeRuns: { id: "result-1" },
    });
    await expect(
      service.deleteCatalog(catalogId, actor, cid),
    ).rejects.toMatchObject({
      response: {
        ok: false,
        problem: expect.objectContaining({
          code: LEGAL_RULE_CATALOG_ERRORS.CONFLICT,
          status: 409,
        }),
      },
    });
    expect(catalogDelete).not.toHaveBeenCalled();
    expect(catalogUpdate).not.toHaveBeenCalled();
  });

  it("hard-deletes an idle catalog without history and writes audit trail", async () => {
    const {
      service,
      mockTx,
      writeInTx,
      catalogDelete,
      catalogUpdate,
      preparationRuleDeleteMany,
      legalRuleDeleteMany,
    } = createService({});
    const result = await service.deleteCatalog(catalogId, actor, cid);

    expect(result).toEqual({ id: catalogId, deleted: true });
    expect(preparationRuleDeleteMany).toHaveBeenCalledWith({
      where: { legalRule: { catalogVersionId: catalogId } },
    });
    expect(legalRuleDeleteMany).toHaveBeenCalledWith({
      where: { catalogVersionId: catalogId },
    });
    expect(catalogDelete).toHaveBeenCalledWith({ where: { id: catalogId } });
    expect(catalogUpdate).not.toHaveBeenCalled();
    expect(writeInTx).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: LEGAL_RULE_CATALOG_EVENTS.DELETED,
        resourceId: catalogId,
        actorId: actor,
      }),
      mockTx,
    );
  });

  it.each([
    ["a failed or settled preparation result", { resultHistory: { id: "r" } }],
    ["a confirmed selection snapshot", { selectionHistory: { id: "s" } }],
  ])(
    "archives instead of deleting when the catalog owns %s",
    async (_label, history) => {
      const {
        service,
        catalogDelete,
        catalogUpdate,
        preparationRuleDeleteMany,
        legalRuleDeleteMany,
        writeInTx,
      } = createService(history);
      const result = await service.deleteCatalog(catalogId, actor, cid);

      expect(result).toEqual({ id: catalogId, deleted: true });
      // Immutable history (DB triggers) must never be touched; the name is released via deletedAt.
      expect(catalogUpdate).toHaveBeenCalledWith({
        where: { id: catalogId },
        data: { deletedAt: expect.any(Date), updatedBy: actor },
      });
      expect(catalogDelete).not.toHaveBeenCalled();
      expect(preparationRuleDeleteMany).not.toHaveBeenCalled();
      expect(legalRuleDeleteMany).not.toHaveBeenCalled();
      expect(writeInTx).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: LEGAL_RULE_CATALOG_EVENTS.DELETED,
          resourceId: catalogId,
        }),
        expect.anything(),
      );
    },
  );
});

describe("isEligibleLegalChunkStatus", () => {
  it("allows EFFECTIVE chunks", () => {
    expect(isEligibleLegalChunkStatus(LegalEffectStatus.EFFECTIVE)).toBe(true);
  });

  it("allows UNKNOWN unreviewed chunks", () => {
    expect(isEligibleLegalChunkStatus(LegalEffectStatus.UNKNOWN)).toBe(true);
  });

  it("rejects REPEALED chunks", () => {
    expect(isEligibleLegalChunkStatus(LegalEffectStatus.REPEALED)).toBe(false);
  });

  it("rejects FUTURE chunks", () => {
    expect(isEligibleLegalChunkStatus(LegalEffectStatus.FUTURE)).toBe(false);
  });
});
