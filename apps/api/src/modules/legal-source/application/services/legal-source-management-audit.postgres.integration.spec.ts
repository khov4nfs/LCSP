import { randomUUID } from "node:crypto";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "@jest/globals";
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_DECISIONS,
  AUDIT_EVENT_SCHEMA_VERSION,
  AUDIT_EVENT_TYPES,
  AUDIT_REDACTION_STATUSES,
} from "@lcsp/contracts/audit";

import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { LegalSourceManagementService } from "./legal-source-management.service.js";

const rawUrl = process.env.DATABASE_URL ?? "";
const url = rawUrl ? new URL(rawUrl) : null;
const dedicated =
  url?.hostname === "127.0.0.1" &&
  url.port === "55446" &&
  url.pathname === "/lcsp_legal_source_race_test";
const database = dedicated ? describe : describe.skip;

// Assert the same published identifier consumed by historical audit exports.
const VERSION_CREATED = AUDIT_EVENT_TYPES.legalSourceVersionCreated;

database("Legal library draft audit PostgreSQL transaction", () => {
  let prisma: PrismaClient;
  let service: LegalSourceManagementService;

  beforeAll(async () => {
    prisma = new PrismaClient({ adapter: new PrismaPg(rawUrl) });
    await prisma.$connect();
    service = new LegalSourceManagementService(
      prisma as never,
      new AuditWriterService(prisma as never),
      {} as never,
      {} as never,
    );
  });

  beforeEach(async () => {
    // The library is the whole version table: each scenario starts empty, with no open draft or base.
    // Reset the sole draft slot via the version table and its owned rows.
    await prisma.$executeRawUnsafe(
      'TRUNCATE "LegalSourceVersion", "LegalSourceDocumentBlob", "OutboxMessage" CASCADE',
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it("rolls back draft creation when audit persistence fails", async () => {
    // Why: A draft without Admin audit evidence must never survive a failed write.
    // How: Force the audit writer to reject inside a real PostgreSQL transaction.
    // Invariant: The draft insert is rolled back with the audit failure.
    const failing = new LegalSourceManagementService(
      prisma as never,
      {
        writeInTx: () => Promise.reject(new Error("audit unavailable")),
      } as never,
      {} as never,
      {} as never,
    );
    await expect(
      failing.createNextVersion({
        actorId: randomUUID(),
        correlationId: randomUUID(),
        request: {},
      }),
    ).rejects.toThrow("audit unavailable");
    expect(await prisma.legalSourceVersion.count()).toBe(0);
  });

  it("commits a draft with its actor-attributed creation audit", async () => {
    // Why: Starting a library version changes what Admins can curate next and must be attributable.
    // How: Create the first draft and read its audit event back from PostgreSQL.
    // Invariant: The audit names the actor, correlation, label and base, and no parent legal source.
    const actorId = randomUUID();
    const correlationId = randomUUID();
    const draft = await service.createNextVersion({
      actorId,
      correlationId,
      request: {},
    });
    const event = await prisma.auditEvent.findFirst({
      where: {
        eventType: VERSION_CREATED,
        resourceId: draft.id,
        correlationId,
      },
    });
    expect(event).toMatchObject({ actorId, resourceId: draft.id });
    // The writer adds the canonical envelope while persisting the version-specific payload.
    expect(event?.payload).toEqual({
      version: draft.version,
      basedOnVersionId: null,
      actor: { id: actorId, type: AUDIT_ACTOR_TYPES.user },
      redactionStatus: AUDIT_REDACTION_STATUSES.none,
      result: AUDIT_DECISIONS.allow,
      schemaVersion: AUDIT_EVENT_SCHEMA_VERSION,
    });
  });

  it("returns the open draft to a second request without a second creation audit", async () => {
    // Why: Repeated clicks or retries must not start a second draft or record a creation twice.
    // How: Request the next version twice against the same empty library.
    // Invariant: One draft and one creation audit exist.
    const actorId = randomUUID();
    const first = await service.createNextVersion({
      actorId,
      correlationId: randomUUID(),
      request: {},
    });
    const second = await service.createNextVersion({
      actorId,
      correlationId: randomUUID(),
      request: {},
    });
    expect(second.id).toBe(first.id);
    expect(await prisma.legalSourceVersion.count()).toBe(1);
    expect(
      await prisma.auditEvent.count({
        where: { eventType: VERSION_CREATED, resourceId: first.id },
      }),
    ).toBe(1);
  });
});
