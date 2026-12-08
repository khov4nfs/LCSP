import { describe, expect, it, jest } from "@jest/globals";
import { Prisma } from "@prisma/client";

import { LegalSourceManagementService } from "./legal-source-management.service.js";

/** An empty library: no open draft, no version to use as a base. */
function emptyLibraryTransaction(
  create: jest.Mock<() => Promise<{ id: string; version: string }>>,
) {
  return {
    $executeRaw: jest.fn<() => Promise<number>>().mockResolvedValue(1),
    legalSourceVersion: {
      findFirst: jest.fn<() => Promise<null>>().mockResolvedValue(null),
      findMany: jest.fn<() => Promise<never[]>>().mockResolvedValue([]),
      findUnique: jest.fn<() => Promise<null>>().mockResolvedValue(null),
      create,
    },
  };
}

describe("Legal Source Admin audit authority", () => {
  it("does not persist a new draft version when its creation audit fails", async () => {
    // Why: A failed audit must not leave an Admin-created draft that a retry cannot explain.
    // How: Model a transaction's pending row separately from the committed row.
    // Invariant: Draft and audit are one durable decision.
    let committed: object | null = null;
    let pending: object | null = null;
    const create = jest
      .fn<() => Promise<{ id: string; version: string }>>()
      .mockImplementation(() => {
        pending = { id: "version-1" };
        return Promise.resolve({
          id: "version-1",
          version: "legal-library.v1",
        });
      });
    const tx = emptyLibraryTransaction(create);
    const prisma = {
      legalSourceVersion: {
        findFirst: jest.fn<() => Promise<null>>().mockResolvedValue(null),
      },
      $transaction: async (work: (client: typeof tx) => Promise<unknown>) => {
        const value = await work(tx);
        committed = pending;
        return value;
      },
    };
    const audit = {
      writeInTx: jest
        .fn<() => Promise<void>>()
        .mockRejectedValue(new Error("audit unavailable")),
    };
    const service = new LegalSourceManagementService(
      prisma as never,
      audit as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.createNextVersion({
        actorId: "admin-1",
        correlationId: "red-test",
        request: {},
      }),
    ).rejects.toThrow("audit unavailable");
    expect(create).toHaveBeenCalledTimes(1);
    expect(audit.writeInTx).toHaveBeenCalledTimes(1);
    expect(committed).toBeNull();
  });

  it("does not treat an audit uniqueness error as a lost draft race", async () => {
    // Why: A broad P2002 catch could hide an audit failure behind a re-read of the open draft.
    // How: Raise an AuditEvent uniqueness error as a concurrent draft becomes visible.
    // Invariant: An audit conflict must propagate even if a draft could be re-read.
    const auditError = new Prisma.PrismaClientKnownRequestError(
      "Audit unique conflict",
      {
        code: "P2002",
        clientVersion: "7.10.1",
        meta: { modelName: "AuditEvent", target: ["id"] },
      },
    );
    const create = jest
      .fn<() => Promise<{ id: string; version: string }>>()
      .mockResolvedValue({ id: "version-1", version: "legal-library.v1" });
    const tx = emptyLibraryTransaction(create);
    const reread = jest
      .fn<() => Promise<{ id: string }>>()
      .mockResolvedValue({ id: "other-draft" });
    const prisma = {
      legalSourceVersion: { findFirst: reread },
      $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    };
    const audit = {
      writeInTx: jest.fn<() => Promise<void>>().mockRejectedValue(auditError),
    };
    const service = new LegalSourceManagementService(
      prisma as never,
      audit as never,
      {} as never,
      {} as never,
    );
    const otherDraft = { id: "other-draft" } as Awaited<
      ReturnType<typeof service.getVersion>
    >;
    jest.spyOn(service, "getVersion").mockResolvedValue(otherDraft);

    await expect(
      service.createNextVersion({
        actorId: "admin-1",
        correlationId: "red-test",
        request: {},
      }),
    ).rejects.toBe(auditError);
    expect(create).toHaveBeenCalledTimes(1);
    expect(reread).not.toHaveBeenCalled();
  });

  it.each([
    { target: ["version"] },
    {
      driverAdapterError: {
        cause: {
          kind: "UniqueConstraintViolation",
          constraint: { index: "LegalSourceVersion_single_draft_key" },
        },
      },
    },
  ])(
    "re-reads the open draft for a library version uniqueness conflict",
    async (meta) => {
      // The explicit version index is present today and the draft index is added by the migration.
      // Both identify writes to the library version, so committed winner lookup can safely recover.
      const uniqueError = new Prisma.PrismaClientKnownRequestError(
        "Version unique conflict",
        {
          code: "P2002",
          clientVersion: "7.10.1",
          meta: { modelName: "LegalSourceVersion", ...meta },
        },
      );
      const reread = jest
        .fn<() => Promise<{ id: string }>>()
        .mockResolvedValue({ id: "winner" });
      const service = new LegalSourceManagementService(
        {
          legalSourceVersion: { findFirst: reread },
          $transaction: jest
            .fn<() => Promise<never>>()
            .mockRejectedValue(uniqueError),
        } as never,
        {} as never,
        {} as never,
        {} as never,
      );
      const detail = { id: "winner" } as Awaited<
        ReturnType<typeof service.getVersion>
      >;
      const getVersion = jest
        .spyOn(service, "getVersion")
        .mockResolvedValue(detail);

      await expect(
        service.createNextVersion({
          actorId: "admin-1",
          correlationId: "race",
          request: {},
        }),
      ).resolves.toEqual(detail);
      expect(reread).toHaveBeenCalledTimes(1);
      expect(getVersion).toHaveBeenCalledWith(detail.id, "race");
    },
  );
});
