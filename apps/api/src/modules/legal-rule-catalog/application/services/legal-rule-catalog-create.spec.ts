import { describe, expect, it, jest } from "@jest/globals";
import { Prisma } from "@prisma/client";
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
    const tx = {
      legalSourceVersion: {
        findUnique: jest.fn(() => Promise.resolve({ id: "s" })),
      },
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

  it("creates a catalog when no live catalog uses the version name", async () => {
    const { service, findFirst } = createService({});
    await expect(service.create(input, "admin", "cid")).resolves.toEqual({
      id: "catalog-1",
      revision: 1,
    });
    // Archived catalogs must not reserve the name.
    expect(findFirst).toHaveBeenCalledWith({
      where: { version: "v1", deletedAt: null },
      select: { id: true },
    });
  });

  it("rejects a live duplicate version with 409 instead of a 500", async () => {
    const { service, create } = createService({ liveDuplicate: true });
    await expect(service.create(input, "admin", "cid")).rejects.toMatchObject(
      versionExists,
    );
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
