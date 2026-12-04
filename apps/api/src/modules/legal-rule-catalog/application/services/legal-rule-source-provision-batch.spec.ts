import { describe, expect, it, jest } from "@jest/globals";
import {
  LegalEffectStatus,
  LegalSourceDocumentIngestionState,
  LegalSourceLifecycleStatus,
} from "@prisma/client";
import {
  LEGAL_RULE_CATALOG_ERRORS,
  legalRuleSourceProvisionBatchImportResultSchema,
  legalRuleSourceProvisionIdentityListSchema,
  legalRuleSourceProvisionPageSchema,
} from "@lcsp/contracts/legal-rule-catalog";
import { LegalRuleCatalogService } from "./legal-rule-catalog.service.js";

const sourceVersionId = "00000000-0000-4000-8000-000000000001";
const catalogId = "00000000-0000-4000-8000-0000000000c1";
const documentId = "134-2025-QH15";

function chunk(locator: string, content: string) {
  return {
    id: locator,
    documentId,
    locator,
    content,
    contentSha256: `hash-${locator}`,
    hierarchy: { articleNumber: 1, clauseNumber: 1 },
    legalEffectStatus: LegalEffectStatus.EFFECTIVE,
  };
}

// Two independent clauses of Article 1 so each becomes its own importable leaf.
const chunks = [
  chunk("art-1::cl-1", "1. Luật này quy định về nghiên cứu."),
  chunk("art-1::cl-2", "2. Hoạt động phục vụ quốc phòng không thuộc phạm vi."),
];

function createService(
  existingRuleIds: string[] = [],
  status: LegalSourceLifecycleStatus = LegalSourceLifecycleStatus.ACTIVE,
  ingestionState: LegalSourceDocumentIngestionState = LegalSourceDocumentIngestionState.READY,
) {
  // Mirror Prisma's `legalRuleId in [...]` filter against the rules already in the catalog.
  const legalRuleFindMany = jest.fn(
    (args: { where: { legalRuleId: { in: string[] } } }) =>
      Promise.resolve(
        existingRuleIds
          .filter((id) => args.where.legalRuleId.in.includes(id))
          .map((legalRuleId) => ({ legalRuleId })),
      ),
  );
  const chunkFindMany = jest.fn((_args: unknown) => {
    void _args;
    return Promise.resolve(chunks);
  });
  const createMany = jest.fn((_args: unknown) => {
    void _args;
    return Promise.resolve({ count: 2 });
  });
  const catalogUpdate = jest.fn((_args: unknown) => {
    void _args;
    return Promise.resolve({ revision: 8 });
  });
  const source = {
    id: sourceVersionId,
    status,
    retrievalIndexes: status === LegalSourceLifecycleStatus.DRAFT ? [] : [{}],
  };
  const tx = {
    $queryRaw: jest.fn(() => Promise.resolve([{ revision: 7 }])),
    legalRuleCatalogVersion: {
      findUniqueOrThrow: jest.fn(() =>
        Promise.resolve({
          id: catalogId,
          legalSourceVersionId: sourceVersionId,
        }),
      ),
      update: catalogUpdate,
    },
    legalSourceVersion: {
      findUniqueOrThrow: jest.fn(() => Promise.resolve(source)),
    },
    legalDocumentChunk: {
      findMany: jest.fn(() => Promise.resolve(chunks)),
    },
    legalRule: {
      findMany: jest.fn(() => Promise.resolve([])),
      count: jest.fn(() => Promise.resolve(0)),
      createMany,
      update: jest.fn(),
    },
  };
  const transaction = jest.fn((cb: (t: typeof tx) => Promise<unknown>) =>
    cb(tx),
  );
  const prisma = {
    $transaction: transaction,
    legalRuleCatalogVersion: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: catalogId,
          legalSourceVersionId: sourceVersionId,
        }),
      ),
    },
    legalSourceVersion: { findUnique: jest.fn(() => Promise.resolve(source)) },
    legalSourceDocument: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: "doc-row",
          documentId,
          title: "Luật AI",
          ingestionState,
        }),
      ),
    },
    legalDocumentChunk: { findMany: chunkFindMany },
    // Rules already saved in the catalog being extended.
    legalRule: {
      findMany: legalRuleFindMany,
    },
  };
  const audit = { writeInTx: jest.fn(() => Promise.resolve(undefined)) };
  const service = Reflect.construct(LegalRuleCatalogService, [
    prisma,
    audit,
    { referenceEvidence: jest.fn(() => Promise.resolve(null)) },
  ]) as LegalRuleCatalogService;
  return {
    service,
    legalRuleFindMany,
    transaction,
    chunkFindMany,
    createMany,
    catalogUpdate,
    audit,
  };
}

describe("source provision identities and batch import", () => {
  it("lists only stable leaf identities for the whole document", async () => {
    const { service } = createService();
    const result = await service.sourceProvisionIdentities(
      { sourceVersionId, documentId },
      "cid",
    );
    expect(
      legalRuleSourceProvisionIdentityListSchema.safeParse(result).success,
    ).toBe(true);
    expect(result.total).toBe(2);
    expect(result.items.map((item) => item.locator)).toEqual([
      "art-1::cl-1",
      "art-1::cl-2",
    ]);
    expect(Object.keys(result.items[0]).sort()).toEqual([
      "legalRuleId",
      "locator",
    ]);
  });

  it("hides leaves already in the catalog from identities and counts them", async () => {
    const all = await createService().service.sourceProvisionIdentities(
      { sourceVersionId, documentId },
      "cid",
    );
    const [added, remaining] = all.items;
    const { service, legalRuleFindMany } = createService([added.legalRuleId]);

    const result = await service.sourceProvisionIdentities(
      { sourceVersionId, documentId, catalogId },
      "cid",
    );

    expect(result.items).toEqual([remaining]);
    expect(result.total).toBe(1);
    expect(result.alreadyInCatalogCount).toBe(1);
    expect(
      legalRuleSourceProvisionIdentityListSchema.safeParse(result).success,
    ).toBe(true);
    // The catalog check is one bounded query, not one per leaf.
    expect(legalRuleFindMany).toHaveBeenCalledTimes(1);
  });

  it("returns an empty page when every leaf is already in the catalog", async () => {
    const all = await createService().service.sourceProvisionIdentities(
      { sourceVersionId, documentId },
      "cid",
    );
    const { service } = createService(
      all.items.map((item) => item.legalRuleId),
    );

    const page = await service.sourceProvisions(
      { sourceVersionId, documentId, catalogId, page: 1, pageSize: 50 },
      "cid",
    );

    expect(page.items).toEqual([]);
    expect(page.total).toBe(0);
    expect(page.alreadyInCatalogCount).toBe(2);
    expect(legalRuleSourceProvisionPageSchema.safeParse(page).success).toBe(
      true,
    );
  });

  it("does not look up catalog rules when no catalog is supplied", async () => {
    const { service, legalRuleFindMany } = createService();
    const result = await service.sourceProvisionIdentities(
      { sourceVersionId, documentId },
      "cid",
    );
    expect(result.alreadyInCatalogCount).toBe(0);
    expect(legalRuleFindMany).not.toHaveBeenCalled();
  });

  it("lists, selects and imports ready draft provisions without a retrieval index", async () => {
    const { service } = createService([], LegalSourceLifecycleStatus.DRAFT);
    const page = await service.sourceProvisions(
      { sourceVersionId, documentId, catalogId, page: 1, pageSize: 1 },
      "cid",
    );
    expect(page.total).toBe(2);
    const selection = await service.sourceProvisionIdentities(
      { sourceVersionId, documentId, catalogId },
      "cid",
    );
    expect(selection.items).toHaveLength(2);
    await expect(
      service.importSourceProvisions(
        catalogId,
        {
          expectedRevision: 7,
          items: [{ documentId, locator: page.items[0].locator }],
        },
        "admin",
        "cid",
      ),
    ).resolves.toMatchObject({ catalogRevision: 8 });
  });

  it("rejects draft documents whose ingestion is still running", async () => {
    const { service, chunkFindMany } = createService(
      [],
      LegalSourceLifecycleStatus.DRAFT,
      LegalSourceDocumentIngestionState.PROCESSING,
    );
    await expect(
      service.sourceProvisionIdentities(
        { sourceVersionId, documentId, catalogId },
        "cid",
      ),
    ).rejects.toMatchObject({
      response: { problem: { code: LEGAL_RULE_CATALOG_ERRORS.INELIGIBLE } },
    });
    expect(chunkFindMany).not.toHaveBeenCalled();
  });

  it("imports many leaves with one projection, one transaction and one revision bump", async () => {
    const {
      service,
      transaction,
      chunkFindMany,
      createMany,
      catalogUpdate,
      audit,
    } = createService();
    const result = await service.importSourceProvisions(
      catalogId,
      {
        expectedRevision: 7,
        items: [
          { documentId, locator: "art-1::cl-1" },
          { documentId, locator: "art-1::cl-2" },
        ],
      },
      "admin",
      "cid",
    );
    expect(
      legalRuleSourceProvisionBatchImportResultSchema.safeParse(result).success,
    ).toBe(true);
    expect(result).toEqual({ importedCount: 2, catalogRevision: 8 });
    // The document is composed once for the whole batch, not once per rule.
    expect(chunkFindMany).toHaveBeenCalledTimes(1);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(createMany).toHaveBeenCalledTimes(1);
    const created = (createMany.mock.calls[0][0] as { data: unknown[] }).data;
    expect(created).toHaveLength(2);
    expect(catalogUpdate).toHaveBeenCalledTimes(1);
    // One audit receipt covers the whole batch.
    expect(audit.writeInTx).toHaveBeenCalledTimes(1);
  });

  it("rejects the whole batch before opening a transaction when one leaf is not eligible", async () => {
    const { service, transaction } = createService();
    await expect(
      service.importSourceProvisions(
        catalogId,
        {
          expectedRevision: 7,
          items: [
            { documentId, locator: "art-1::cl-1" },
            { documentId, locator: "art-9::cl-9" },
          ],
        },
        "admin",
        "cid",
      ),
    ).rejects.toMatchObject({
      response: {
        problem: expect.objectContaining({
          code: LEGAL_RULE_CATALOG_ERRORS.INELIGIBLE,
        }),
      },
    });
    expect(transaction).not.toHaveBeenCalled();
  });
});
