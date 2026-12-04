import { describe, expect, it, jest } from "@jest/globals";
import {
  LegalEffectStatus,
  LegalSourceDocumentIngestionState,
  LegalSourceLifecycleStatus,
  Prisma,
} from "@prisma/client";
import { LEGAL_RULE_CATALOG_ERRORS } from "@lcsp/contracts/legal-rule-catalog";
import { LegalRuleCatalogService } from "./legal-rule-catalog.service.js";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import type { LegalDocumentGraphService } from "../../../legal-source/application/services/legal-document-graph.service.js";

describe("LegalRuleCatalogService.create", () => {
  const input = { version: "v1", legalSourceVersionId: "source-1" };

  function createService(options: {
    liveDuplicate?: boolean;
    createError?: Error;
    sourceStatus?: LegalSourceLifecycleStatus;
    noEligibleRules?: boolean;
    unfinished?: boolean;
  }) {
    const create = jest.fn((_args: unknown) => {
      void _args;
      if (options.createError) return Promise.reject(options.createError);
      return Promise.resolve({ id: "catalog-1", revision: 1 });
    });
    const findFirst = jest.fn((_args: unknown) => {
      void _args;
      return Promise.resolve(options.liveDuplicate ? { id: "existing" } : null);
    });
    const createMany = jest.fn((_args: unknown) =>
      Promise.resolve({ count: 2 }),
    );
    const documents = ["law-a", "law-b"].map((documentId) => ({
      documentId,
      title: documentId,
      ingestionState: options.unfinished
        ? LegalSourceDocumentIngestionState.PROCESSING
        : LegalSourceDocumentIngestionState.READY,
    }));
    const tx = {
      $queryRaw: jest.fn(() =>
        Promise.resolve([{ id: input.legalSourceVersionId }]),
      ),
      legalSourceVersion: {
        findUnique: jest.fn(
          (query: Prisma.LegalSourceVersionFindUniqueArgs) => {
            // Exercise the persistence filter against an existing retired version.
            const status = query.where.status;
            const excluded =
              typeof status === "object" && status.not === options.sourceStatus;
            return Promise.resolve(
              excluded
                ? null
                : {
                    id: input.legalSourceVersionId,
                    status:
                      options.sourceStatus ?? LegalSourceLifecycleStatus.DRAFT,
                    retrievalIndexes: [],
                  },
            );
          },
        ),
      },
      legalSourceDocument: {
        findMany: jest.fn(() => Promise.resolve(documents)),
      },
      legalDocumentChunk: {
        findMany: jest.fn((query: Prisma.LegalDocumentChunkFindManyArgs) =>
          Promise.resolve([
            {
              id: "article",
              documentId: query.where?.documentId,
              locator: "art-2",
              content: "The operator must retain a software event log.",
              hierarchy: {},
              legalEffectStatus: options.noEligibleRules
                ? LegalEffectStatus.UNKNOWN
                : LegalEffectStatus.EFFECTIVE,
            },
            {
              id: "unknown",
              documentId: query.where?.documentId,
              locator: "art-3",
              content: "A provision whose effect is unknown.",
              hierarchy: {},
              legalEffectStatus: LegalEffectStatus.UNKNOWN,
            },
          ]),
        ),
      },
      legalRule: { createMany },
      legalRuleCatalogVersion: { findFirst, create },
    };
    const prisma = {
      $transaction: jest.fn((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
    } as unknown as PrismaService;
    const audit = {
      writeInTx: jest.fn(() => Promise.resolve(undefined)),
    } as unknown as AuditWriterService;
    return {
      service: new LegalRuleCatalogService(
        prisma,
        audit,
        {} as LegalDocumentGraphService,
      ),
      create,
      createMany,
      findFirst,
    };
  }

  const versionExists = {
    response: {
      ok: false,
      problem: expect.objectContaining({
        code: LEGAL_RULE_CATALOG_ERRORS.VERSION_EXISTS,
        status: 409,
      }),
    },
  };

  it("creates a catalog with every eligible rule from the pinned source", async () => {
    const { service, findFirst, createMany } = createService({});
    await expect(service.create(input, "admin", "cid")).resolves.toEqual({
      id: "catalog-1",
      revision: 1,
    });
    // Archived catalogs must not reserve the name.
    expect(findFirst).toHaveBeenCalledWith({
      where: { version: "v1", deletedAt: null },
      select: { id: true },
    });
    // Both documents contribute their effective leaf and omit their unknown leaf.
    expect(createMany).toHaveBeenCalledWith({
      data: ["law-a", "law-b"].map((documentId) =>
        expect.objectContaining({
          catalogVersionId: "catalog-1",
          authoredBy: "admin",
          citationLocatorRefs: [{ documentId, locator: "art-2" }],
        }),
      ),
    });
  });

  it.each([{ noEligibleRules: true }, { unfinished: true }])(
    "rejects a source that cannot populate a complete catalog: %j",
    async (options) => {
      const { service, create, createMany } = createService(options);
      await expect(service.create(input, "admin", "cid")).rejects.toMatchObject(
        {
          response: { problem: { code: LEGAL_RULE_CATALOG_ERRORS.INELIGIBLE } },
        },
      );
      expect(create).not.toHaveBeenCalled();
      expect(createMany).not.toHaveBeenCalled();
    },
  );

  it("rejects a live duplicate version with 409 instead of a 500", async () => {
    const { service, create } = createService({ liveDuplicate: true });
    await expect(service.create(input, "admin", "cid")).rejects.toMatchObject(
      versionExists,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects an invalid version without reintroducing a source parent lookup", async () => {
    // Legacy archival retired every version as INVALID. The version is the remaining authority.
    const { service, create } = createService({
      sourceStatus: LegalSourceLifecycleStatus.INVALID,
    });
    await expect(service.create(input, "admin", "cid")).rejects.toMatchObject({
      response: { problem: { code: LEGAL_RULE_CATALOG_ERRORS.INELIGIBLE } },
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("maps a concurrent unique-index loss to the same 409", async () => {
    const race = new Prisma.PrismaClientKnownRequestError("dup", {
      code: "P2002",
      clientVersion: "test",
    });
    const { service } = createService({ createError: race });
    await expect(service.create(input, "admin", "cid")).rejects.toMatchObject(
      versionExists,
    );
  });
});
