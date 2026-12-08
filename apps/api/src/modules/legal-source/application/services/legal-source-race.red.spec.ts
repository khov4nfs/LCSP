import { describe, expect, it, jest } from "@jest/globals";

import { LegalSourceDocumentService } from "./legal-source-document.service.js";
import { LegalSourceService } from "./legal-source.service.js";

describe("RED: Legal Source lifecycle lock boundaries", () => {
  it("does not activate a draft after its validated document was removed", async () => {
    // Why: A draft can change between validation and the activation transaction.
    // How: Remove its document immediately before the mocked transaction starts.
    // Invariant: ACTIVE must describe the corpus and index rechecked under the activation lock.
    let active = false;
    let documents = [{ chunks: [{ id: "chunk-1" }] }];
    const prisma = {
      legalSourceActivationRecord: {
        findUnique: jest.fn<() => Promise<null>>().mockResolvedValue(null),
      },
      legalSourceVersion: {
        findUnique: jest.fn<() => Promise<object>>().mockImplementation(() =>
          Promise.resolve({
            id: "version-1",
            version: "v1",
            status: "DRAFT",
            documents,
            retrievalIndexes: [
              {
                validationManifestRef: "manifest:index-1",
                status: "VALID",
                validatedAt: new Date(),
              },
            ],
          }),
        ),
      },
      $transaction: async (work: (client: object) => Promise<unknown>) => {
        documents = [];
        return work({
          $queryRaw: jest
            .fn<() => Promise<Array<{ acquired: boolean }>>>()
            .mockResolvedValue([{ acquired: true }]),
          legalSourceVersion: {
            findUnique: jest
              .fn<() => Promise<object>>()
              .mockImplementation(() =>
                Promise.resolve({
                  id: "version-1",
                  status: "DRAFT",
                  documents,
                  retrievalIndexes: [
                    {
                      validationManifestRef: "manifest:index-1",
                      status: "VALID",
                      validatedAt: new Date(),
                    },
                  ],
                }),
              ),
            findFirst: jest.fn<() => Promise<null>>().mockResolvedValue(null),
            updateMany: jest
              .fn<() => Promise<{ count: number }>>()
              .mockImplementation(() => {
                active = true;
                return Promise.resolve({ count: 1 });
              }),
          },
          legalSourceActivationRecord: {
            create: jest
              .fn<() => Promise<{ id: string }>>()
              .mockResolvedValue({ id: "activation-1" }),
            update: jest.fn<() => Promise<object>>().mockResolvedValue({}),
          },
        });
      },
    };
    const service = new LegalSourceService(
      prisma as never,
      {
        enqueue: jest.fn<() => Promise<string>>().mockResolvedValue("outbox-1"),
      } as never,
      {
        writeInTx: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
      } as never,
    );

    await expect(
      service.activateValidatedLegalSourceVersion({
        legalSourceVersionId: "version-1",
        integrityManifestRef: "integrity:manifest-1",
        retrievalValidationRef: "manifest:index-1",
        idempotencyKey: "activation-1",
        scopeDescription: "test",
        comments: null,
        correlationId: "red-test",
      }),
    ).rejects.toMatchObject({ response: { problem: { status: 409 } } });
    expect(active).toBe(false);
  });

  it("does not mark a newer ingestion attempt PROCESSING using a stale pre-lock row", async () => {
    // Why: A retry may increment ingestionAttempt while the worker waits for the version lock.
    // How: Return attempt 1 before locking and advance the persisted row to attempt 2 at lock time.
    // Invariant: A stale worker cannot claim or return the original for the newer attempt.
    let persistedAttempt = 1;
    const update = jest.fn<() => Promise<object>>().mockResolvedValue({});
    const document = {
      id: "document-1",
      legalSourceVersionId: "version-1",
      mediaType: "text/plain",
      ingestionAttempt: 1,
      ingestionState: "PENDING",
      structureProfile: "AUTO",
      blob: { bytes: Buffer.from("legal text"), sha256: "sha256:test" },
    };
    const tx = {
      legalSourceDocument: {
        findUnique: jest.fn<() => Promise<object>>().mockImplementation(() =>
          Promise.resolve({
            ...document,
            ingestionAttempt: persistedAttempt,
          }),
        ),
        update,
      },
      $queryRaw: jest
        .fn<
          () => Promise<Array<{ id: string; status: string; version: string }>>
        >()
        .mockImplementation(() => {
          persistedAttempt = 2;
          return Promise.resolve([
            { id: "version-1", status: "DRAFT", version: "v1" },
          ]);
        }),
    };
    const service = new LegalSourceDocumentService(
      {
        $transaction: (work: (client: typeof tx) => Promise<unknown>) =>
          work(tx),
      } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.beginIngestion({
        documentRowId: "document-1",
        attempt: 1,
        correlationId: "red-test",
      }),
    ).rejects.toMatchObject({ response: { problem: { status: 409 } } });
    expect(update).not.toHaveBeenCalled();
  });

  it("bounds blob transfer to post-lock reads and uses long transaction timeout in beginIngestion", async () => {
    // Why: Fetching multi-MB blob.bytes twice and using Prisma's 5 s default timeout expires beginIngestion (P2028) under DB contention or large PDFs.
    // How: Spy on $transaction options and findUnique query args for pre-lock vs post-lock reads during beginIngestion.
    // Invariant: Pre-lock lookup skips blob.bytes, $transaction uses extended timeout (>= 60 s), and post-lock reload returns original bytes once.
    const findUniqueArgs: Array<{
      select?: Record<string, unknown>;
      include?: Record<string, unknown>;
    }> = [];
    let persistedState = "PENDING";
    const tx = {
      legalSourceDocument: {
        findUnique: jest
          .fn<
            (args: {
              select?: Record<string, unknown>;
              include?: Record<string, unknown>;
            }) => Promise<object>
          >()
          .mockImplementation((args) => {
            findUniqueArgs.push(args);
            return Promise.resolve({
              id: "document-1",
              legalSourceVersionId: "version-1",
              mediaType: "application/pdf",
              ingestionAttempt: 3,
              ingestionState: persistedState,
              structureProfile: "AUTO",
              blob: {
                sha256: "sha256:pdf",
                bytes: Buffer.from("%PDF-1.7"),
              },
            });
          }),
        update: jest.fn<() => Promise<object>>().mockImplementation(() => {
          persistedState = "PROCESSING";
          return Promise.resolve({});
        }),
      },
      $queryRaw: jest
        .fn<
          () => Promise<Array<{ id: string; status: string; version: string }>>
        >()
        .mockResolvedValue([
          { id: "version-1", status: "DRAFT", version: "v1" },
        ]),
    };
    const transactionSpy = jest.fn<
      (
        work: (client: typeof tx) => Promise<unknown>,
        options?: { maxWait?: number; timeout?: number },
      ) => Promise<unknown>
    >((work) => work(tx));
    const service = new LegalSourceDocumentService(
      {
        $transaction: transactionSpy,
      } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const started = await service.beginIngestion({
      documentRowId: "document-1",
      attempt: 3,
      correlationId: "tx-timeout-repro",
    });

    expect(started.bytes).toEqual(Buffer.from("%PDF-1.7"));
    expect(persistedState).toBe("PROCESSING");
    // Must pass explicit interactive transaction timeout > 5000 ms default.
    expect(transactionSpy).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        maxWait: 10000,
        timeout: 120000,
      }),
    );
    // Pre-lock lookup must not transfer full blob.bytes before lockVersion is acquired.
    expect(findUniqueArgs).toHaveLength(2);
    expect(findUniqueArgs[0]?.include).toBeUndefined();
    expect(findUniqueArgs[0]?.select).toEqual({
      legalSourceVersionId: true,
      mediaType: true,
      blob: { select: { sha256: true } },
    });
  });
});
