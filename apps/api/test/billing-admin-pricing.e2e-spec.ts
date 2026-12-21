// Load the matching tariff route before Nest builds its allowlist.
import "./support/billing-model-routes.js";
import { jest } from "@jest/globals";
import { AuditWriterService } from "../src/platform/audit/audit-writer.service.js";
import { BillingUsageKernel } from "../src/modules/billing/application/shared/billing-usage.kernel.js";
import type { BillingTransactionPort } from "../src/modules/billing/domain/repositories/billing-transaction.port.js";
import type { CreateModelTariffSnapshotResponse } from "@lcsp/contracts/billing";
import { createModelTariffSnapshotResponseSchema } from "@lcsp/contracts/billing";
// The tariff, worker fixture and request must use the same configured provider alias.
import * as assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import {
  BILLING_ERROR_CODES,
  MODEL_PRICING_SCOPES,
  MODEL_PRICING_AUDIT_EVENT_TYPES,
  PRICING_ASSIGNMENT_STATUSES,
  MODEL_USAGE_DEBIT_MODES,
  TOKEN_BUCKET_POLICIES,
  calculateMicrocreditCharge,
  type ModelTariffSnapshotView,
  type PreviewModelPricingResponse,
} from "@lcsp/contracts/billing";

import { AppModule } from "../src/app.module.js";
import type { SignInSuccess } from "../src/modules/auth/application/contracts/auth/sign-in.contract.js";
import { ModelPricingInvalidIntervalError } from "../src/modules/billing/domain/billing.errors.js";
import { mapPrismaModelPricingPersistenceError } from "../src/modules/billing/infrastructure/persistence/prisma-model-pricing-error.js";
import {
  TEST_DATABASE_URL,
  ensureMigratedSchema,
  resetAuthWorkspaceDatabase,
  seedAuthWorkspaceFixture,
} from "./support/auth-workspace-test-helpers.js";
import { httpRequest, problemBody, successBody } from "./support/http.js";

const testDir = dirname(fileURLToPath(import.meta.url));
const apiRoot = resolve(testDir, "..");

function ensureIdempotentMigrateDeploy(): void {
  const cacheHome = resolve(apiRoot, ".cache");
  mkdirSync(cacheHome, { recursive: true });
  const prismaBinary =
    process.platform === "win32"
      ? resolve(apiRoot, "node_modules/.bin/prisma.cmd")
      : resolve(apiRoot, "node_modules/.bin/prisma");
  execFileSync(prismaBinary, ["migrate", "deploy"], {
    cwd: apiRoot,
    env: {
      ...process.env,
      DATABASE_URL: TEST_DATABASE_URL,
      XDG_CACHE_HOME: cacheHome,
    },
    stdio: "pipe",
    shell: process.platform === "win32",
  });
}

describe("Admin model pricing governance (Postgres e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let customerToken: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    // The pricing overview fixture expects the admission-only configuration.
    process.env.MODEL_USAGE_DEBIT = MODEL_USAGE_DEBIT_MODES.OFF;
    await ensureMigratedSchema();
    ensureIdempotentMigrateDeploy();

    prisma = new PrismaClient({ adapter: new PrismaPg(TEST_DATABASE_URL) });
    await prisma.$connect();

    const [overlapConstraints, snapshotTriggers] = await Promise.all([
      prisma.$queryRaw<Array<{ conname: string }>>`
        SELECT conname
        FROM pg_constraint
        WHERE conname = 'CustomerModelTariffAssignment_no_overlap'
      `,
      prisma.$queryRaw<Array<{ tgname: string }>>`
        SELECT tgname
        FROM pg_trigger
        WHERE tgname = 'CustomerModelTariffSnapshot_immutable'
      `,
    ]);

    assert.equal(
      overlapConstraints.length,
      1,
      "CustomerModelTariffAssignment_no_overlap GiST exclusion constraint must exist in migrated schema",
    );
    assert.equal(
      snapshotTriggers.length,
      1,
      "CustomerModelTariffSnapshot_immutable trigger must exist in migrated schema",
    );

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
  });

  beforeEach(async () => {
    // Why: PostgreSQL requires every referencing table in a TRUNCATE statement, and
    // recovery artifacts also reference admissions; tool-call IDs now live on the admission itself. Enumerating the exact WP8 tables
    // keeps this test reset bounded; CASCADE could silently clear unrelated fixtures.
    // TRUNCATE preserves the immutable snapshot UPDATE/DELETE trigger invariant.
    await prisma.$executeRawUnsafe(`
      TRUNCATE TABLE
        "WorkerRecoveryArtifact",
        "ModelUsageReceipt",
        "BillableInvocationAdmission",
        "CustomerModelTariffAssignment",
        "CustomerModelTariffSnapshot"
    `);
    // Dedicated-test DB guard already ran; clear immutable replay fixtures without weakening their UPDATE/DELETE trigger.
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "AuditEvent" CASCADE');
    await resetAuthWorkspaceDatabase(prisma);
    await seedAuthWorkspaceFixture(prisma);

    const adminSignIn = await httpRequest(app).post("/auth/sign-in").send({
      email: "nomembership@acme.test",
      password: "NoMembership123!",
    });
    adminToken = successBody<SignInSuccess>(adminSignIn).session_token ?? "";

    const customerSignIn = await httpRequest(app).post("/auth/sign-in").send({
      email: "manager@acme.test",
      password: "CorrectHorseBatteryStaple!",
    });
    customerToken =
      successBody<SignInSuccess>(customerSignIn).session_token ?? "";
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("S4A creates immutable pricing directly without a draft, with replay and atomic overlap rejection", async () => {
    const path = "/admin/billing/model-pricing/snapshots";
    const body = {
      scope: MODEL_PRICING_SCOPES.globalDefault,
      inputMicrocreditsPerMillion: "3000000",
      outputMicrocreditsPerMillion: "15000000",
      reasoningPolicy: TOKEN_BUCKET_POLICIES.includedInOutput,
      idempotencyKey: "direct-price-1",
      auditReason: "Direct pricing test",
      effectiveFrom: new Date(Date.now() + 60_000).toISOString(),
    };
    assert.equal((await httpRequest(app).post(path).send(body)).status, 401);
    assert.equal(
      (
        await httpRequest(app)
          .post(path)
          .set("Authorization", `Bearer ${customerToken}`)
          .send(body)
      ).status,
      403,
    );
    // Authentication may emit its own audit; only publication events belong to this pricing transaction.
    const before = await Promise.all([
      prisma.billingWallet.count(),
      prisma.creditLedgerEntry.count(),
    ]);
    const create = (payload: Record<string, unknown>) =>
      httpRequest(app)
        .post(path)
        .set("Authorization", `Bearer ${adminToken}`)
        .send(payload);
    // Simulate a lost response retry arriving concurrently: only one price may be inserted.
    const [response, concurrentReplay] = await Promise.all([
      create(body),
      create(body),
    ]);
    assert.equal(concurrentReplay.status, 201);
    assert.equal(response.status, 201, JSON.stringify(response.body));
    createModelTariffSnapshotResponseSchema.parse(successBody(response));
    const first = successBody<{
      snapshot: ModelTariffSnapshotView;
      assignment: { id: string };
    }>(response);
    assert.equal(
      successBody<{ snapshot: { id: string } }>(concurrentReplay).snapshot.id,
      first.snapshot.id,
    );
    assert.equal(first.snapshot.sourceDraftId, null);
    assert.equal(first.snapshot.inputMicrocreditsPerMillion, "3000000");
    // The dropped table cannot receive new candidates.
    const [retired] = await prisma.$queryRaw<
      Array<{ name: string | null }>
    >`SELECT to_regclass('public."CustomerModelTariffDraft"')::text AS name`;
    assert.equal(retired.name, null);
    // The shared strict Zod pipe uses HTTP 400 for malformed transport payloads.
    const forgedActor = await create({ ...body, actorId: "forged-admin" });
    assert.equal(forgedActor.status, 400);
    assert.equal(
      problemBody(forgedActor).code,
      BILLING_ERROR_CODES.validationFailed,
    );
    assert.equal(
      (await create({ ...body, effectiveFrom: "invalid-date" })).status,
      400,
    );
    const replay = await create(
      Object.fromEntries(Object.entries(body).reverse()),
    );
    assert.equal(replay.status, 201);
    assert.equal(
      successBody<{ snapshot: { id: string } }>(replay).snapshot.id,
      first.snapshot.id,
    );
    assert.equal(
      (await create({ ...body, outputMicrocreditsPerMillion: "16000000" }))
        .status,
      409,
    );
    assert.equal(
      (await create({ ...body, idempotencyKey: "overlap-new-price" })).status,
      409,
    );
    assert.equal(await prisma.customerModelTariffSnapshot.count(), 1);
    assert.equal(await prisma.customerModelTariffAssignment.count(), 1);
    assert.deepEqual(
      await Promise.all([
        prisma.billingWallet.count(),
        prisma.creditLedgerEntry.count(),
      ]),
      before,
    );
    await assert.rejects(
      prisma.customerModelTariffSnapshot.update({
        where: { id: first.snapshot.id },
        data: { inputMicrocreditsPerMillion: 1n },
      }),
    );
  });

  it("rejects a new backdated price without creating prices or a publication audit", async () => {
    const before = await Promise.all([
      prisma.customerModelTariffSnapshot.count(),
      prisma.customerModelTariffAssignment.count(),
      prisma.auditEvent.count({
        where: { eventType: MODEL_PRICING_AUDIT_EVENT_TYPES.published },
      }),
    ]);
    const response = await httpRequest(app)
      .post("/admin/billing/model-pricing/snapshots")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        scope: MODEL_PRICING_SCOPES.globalDefault,
        inputMicrocreditsPerMillion: "1000000",
        outputMicrocreditsPerMillion: "1000000",
        reasoningPolicy: TOKEN_BUCKET_POLICIES.includedInOutput,
        effectiveFrom: new Date(Date.now() - 60000).toISOString(),
        idempotencyKey: "past-new-price",
        auditReason: "Must reject historical import",
      });
    assert.equal(response.status, 422);
    assert.equal(
      problemBody(response).code,
      BILLING_ERROR_CODES.modelPricingInvalidInterval,
    );
    assert.deepEqual(
      await Promise.all([
        prisma.customerModelTariffSnapshot.count(),
        prisma.customerModelTariffAssignment.count(),
        prisma.auditEvent.count({
          where: { eventType: MODEL_PRICING_AUDIT_EVENT_TYPES.published },
        }),
      ]),
      before,
    );
  });

  it("S4B replaces active pricing atomically without drafts or retroactive history changes", async () => {
    const create = (body: Record<string, unknown>) =>
      httpRequest(app)
        .post("/admin/billing/model-pricing/snapshots")
        .set("Authorization", `Bearer ${adminToken}`)
        .send(body);
    const base = {
      scope: MODEL_PRICING_SCOPES.globalDefault,
      inputMicrocreditsPerMillion: "1000000",
      outputMicrocreditsPerMillion: "2000000",
      reasoningPolicy: TOKEN_BUCKET_POLICIES.includedInOutput,
      auditReason: "Change price",
      applyImmediately: true,
      effectiveFrom: new Date(0).toISOString(),
      idempotencyKey: "old-direct-price",
    };
    const initial = await create(base);
    assert.equal(initial.status, 201);
    const old = successBody<{
      snapshot: { id: string };
      assignment: { id: string };
    }>(initial);
    const changed = {
      ...base,
      applyImmediately: false,
      inputMicrocreditsPerMillion: "3000000",
      effectiveFrom: new Date(Date.now() + 60000).toISOString(),
      idempotencyKey: "replacement-direct-price",
      replacesAssignmentId: old.assignment.id,
    };
    const invalid = await create({
      ...changed,
      effectiveFrom: new Date(Date.now() - 1800000).toISOString(),
    });
    assert.equal(invalid.status, 422);
    const response = await create(changed);
    assert.equal(response.status, 201, JSON.stringify(response.body));
    const next = successBody<{
      snapshot: { id: string };
      assignment: { id: string };
    }>(response);
    const previous =
      await prisma.customerModelTariffAssignment.findUniqueOrThrow({
        where: { id: old.assignment.id },
      });
    assert.equal(previous.effectiveTo?.toISOString(), changed.effectiveFrom);
    assert.equal(previous.supersededByAssignmentId, next.assignment.id);
    assert.equal(
      (
        await prisma.customerModelTariffSnapshot.findUniqueOrThrow({
          where: { id: old.snapshot.id },
        })
      ).inputMicrocreditsPerMillion,
      1000000n,
    );
    const replay = await create(changed);
    assert.equal(replay.status, 201);
    assert.equal(
      successBody<{ snapshot: { id: string } }>(replay).snapshot.id,
      next.snapshot.id,
    );
    assert.equal(await prisma.customerModelTariffSnapshot.count(), 2);
  });

  const directTestPrice = (overrides: Record<string, unknown> = {}) =>
    httpRequest(app)
      .post("/admin/billing/model-pricing/snapshots")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        scope: MODEL_PRICING_SCOPES.globalDefault,
        inputMicrocreditsPerMillion: "1000000",
        outputMicrocreditsPerMillion: "5000000",
        reasoningPolicy: TOKEN_BUCKET_POLICIES.includedInOutput,
        idempotencyKey: "base-direct",
        auditReason: "Snapshot-only test",
        // Default fixtures become active through the same database-clock path as the UI.
        applyImmediately: overrides.effectiveFrom === undefined,
        effectiveFrom: new Date(0).toISOString(),
        ...overrides,
      });

  // Cancel the future replacement, then resolve pricing after its former start to catch coverage holes.
  it("cancels a scheduled replacement, restores the prior price and replays cancellation without writes", async () => {
    const current = successBody<CreateModelTariffSnapshotResponse>(
      await directTestPrice(),
    );
    const start = new Date(Date.now() + 60000).toISOString();
    const scheduled = successBody<CreateModelTariffSnapshotResponse>(
      await directTestPrice({
        idempotencyKey: "future-to-cancel",
        effectiveFrom: start,
        replacesAssignmentId: current.assignment.id,
        inputMicrocreditsPerMillion: "9000000",
      }),
    );
    const cancel = () =>
      httpRequest(app)
        .post(
          `/admin/billing/model-pricing/assignments/${scheduled.assignment.id}/cancel`,
        )
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ expectedVersion: scheduled.assignment.version });
    const [first, replay] = await Promise.all([cancel(), cancel()]);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(replay.status, 200);
    const row = await prisma.customerModelTariffAssignment.findUniqueOrThrow({
      where: { id: scheduled.assignment.id },
    });
    assert.ok(row.cancelledAt);
    assert.equal(row.version, scheduled.assignment.version + 1);
    assert.equal(
      await prisma.auditEvent.count({
        where: {
          eventType: MODEL_PRICING_AUDIT_EVENT_TYPES.assignmentCancelled,
          resourceId: row.id,
        },
      }),
      1,
    );
    const previous =
      await prisma.customerModelTariffAssignment.findUniqueOrThrow({
        where: { id: current.assignment.id },
      });
    assert.equal(previous.effectiveTo, null);
    assert.equal(previous.supersededByAssignmentId, null);
    const preview = await httpRequest(app)
      .post("/admin/billing/model-pricing/preview")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        provider: "anthropic",
        resolvedModel: "claude-sonnet-4-6",
        effectiveAt: new Date(Date.now() + 120000).toISOString(),
        usage: { inputTokens: "1000", outputTokens: "1000" },
      });
    assert.equal(preview.status, 200);
    assert.equal(
      successBody<PreviewModelPricingResponse>(preview).snapshotId,
      current.snapshot.id,
    );
    assert.equal(await prisma.customerModelTariffSnapshot.count(), 2);
    const activeCancel = await httpRequest(app)
      .post(
        `/admin/billing/model-pricing/assignments/${current.assignment.id}/cancel`,
      )
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ expectedVersion: previous.version });
    assert.equal(activeCancel.status, 409);
    assert.equal(
      problemBody(activeCancel).code,
      BILLING_ERROR_CODES.modelPricingInvalidState,
    );
  });

  it("cancels only the selected future period and preserves the next scheduled price", async () => {
    const current = successBody<CreateModelTariffSnapshotResponse>(
      await directTestPrice(),
    );
    const from = Date.now() + 60000;
    const first = successBody<CreateModelTariffSnapshotResponse>(
      await directTestPrice({
        idempotencyKey: "chain-first",
        effectiveFrom: new Date(from).toISOString(),
        replacesAssignmentId: current.assignment.id,
      }),
    );
    const next = successBody<CreateModelTariffSnapshotResponse>(
      await directTestPrice({
        idempotencyKey: "chain-next",
        effectiveFrom: new Date(from + 60000).toISOString(),
        replacesAssignmentId: first.assignment.id,
        inputMicrocreditsPerMillion: "3000000",
      }),
    );
    const target = await prisma.customerModelTariffAssignment.findUniqueOrThrow(
      { where: { id: first.assignment.id } },
    );
    const cancel = (version: number) =>
      httpRequest(app)
        .post(`/admin/billing/model-pricing/assignments/${target.id}/cancel`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ expectedVersion: version });
    assert.equal(
      (await cancel(first.assignment.version)).status,
      409,
      "Outdated version must not cancel a changed period",
    );
    const result = await cancel(target.version);
    assert.equal(result.status, 200);
    assert.equal(
      successBody<{ assignment: { status: string } }>(result).assignment.status,
      PRICING_ASSIGNMENT_STATUSES.cancelled,
    );
    const prior = await prisma.customerModelTariffAssignment.findUniqueOrThrow({
      where: { id: current.assignment.id },
    });
    assert.equal(
      prior.effectiveTo?.toISOString(),
      next.assignment.effectiveFrom,
    );
    assert.equal(prior.supersededByAssignmentId, next.assignment.id);
    const unchanged =
      await prisma.customerModelTariffAssignment.findUniqueOrThrow({
        where: { id: next.assignment.id },
      });
    assert.equal(unchanged.cancelledAt, null);
    assert.equal(unchanged.version, next.assignment.version);
    assert.equal(
      await prisma.auditEvent.count({
        where: {
          eventType: MODEL_PRICING_AUDIT_EVENT_TYPES.assignmentCancelled,
          resourceId: target.id,
        },
      }),
      1,
    );
    assert.equal(await prisma.customerModelTariffSnapshot.count(), 3);
  });

  it("cancels a first future price without fabricating prior coverage and enforces Admin/strict input guards", async () => {
    const future = successBody<CreateModelTariffSnapshotResponse>(
      await directTestPrice({
        effectiveFrom: new Date(Date.now() + 60000).toISOString(),
      }),
    );
    const endpoint = `/admin/billing/model-pricing/assignments/${future.assignment.id}/cancel`;
    const body = { expectedVersion: future.assignment.version };
    assert.equal(
      (
        await httpRequest(app)
          .post(endpoint)
          .set("Authorization", `Bearer ${customerToken}`)
          .send(body)
      ).status,
      403,
    );
    assert.equal(
      (
        await httpRequest(app)
          .post(endpoint)
          .set("Authorization", `Bearer ${adminToken}`)
          .send({ ...body, actorId: "forged-admin" })
      ).status,
      400,
    );
    const result = await httpRequest(app)
      .post(endpoint)
      .set("Authorization", `Bearer ${adminToken}`)
      .send(body);
    assert.equal(result.status, 200);
    assert.equal(await prisma.customerModelTariffAssignment.count(), 1);
    assert.equal(await prisma.customerModelTariffSnapshot.count(), 1);
    const active = await prisma.customerModelTariffAssignment.count({
      where: { cancelledAt: null },
    });
    assert.equal(active, 0);
  });

  it("rolls back cancellation and predecessor restoration when their transaction fails", async () => {
    const current = successBody<CreateModelTariffSnapshotResponse>(
      await directTestPrice(),
    );
    const future = successBody<CreateModelTariffSnapshotResponse>(
      await directTestPrice({
        idempotencyKey: "rollback-future",
        effectiveFrom: new Date(Date.now() + 60000).toISOString(),
        replacesAssignmentId: current.assignment.id,
      }),
    );
    const before = await prisma.customerModelTariffAssignment.findMany({
      orderBy: { id: "asc" },
    });
    const writer = app.get<AuditWriterService>(AuditWriterService);
    // This workspace disables strictBindCallApply; retain the original method signature across bind.
    const original = writer.writeInTxReturningId.bind(
      writer,
    ) as AuditWriterService["writeInTxReturningId"];
    // Fail only this transaction's final audit, after both period writes; authentication audits remain operational.
    const failure = jest
      .spyOn(writer, "writeInTxReturningId")
      .mockImplementation((input, tx) =>
        input.eventType === MODEL_PRICING_AUDIT_EVENT_TYPES.assignmentCancelled
          ? Promise.reject(
              new Error("simulated cancellation transaction failure"),
            )
          : original(input, tx),
      );
    try {
      const result = await httpRequest(app)
        .post(
          `/admin/billing/model-pricing/assignments/${future.assignment.id}/cancel`,
        )
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ expectedVersion: future.assignment.version });
      assert.equal(result.status, 500);
      assert.deepEqual(
        await prisma.customerModelTariffAssignment.findMany({
          orderBy: { id: "asc" },
        }),
        before,
      );
    } finally {
      failure.mockRestore();
    }
  });

  it("changes the current price within its remaining period without losing a scheduled successor", async () => {
    const current = successBody<CreateModelTariffSnapshotResponse>(
      await directTestPrice(),
    );
    const start = new Date(Date.now() + 120000).toISOString();
    const future = successBody<CreateModelTariffSnapshotResponse>(
      await directTestPrice({
        idempotencyKey: "preserved-future",
        effectiveFrom: start,
        replacesAssignmentId: current.assignment.id,
        inputMicrocreditsPerMillion: "9000000",
      }),
    );
    const changedResponse = await directTestPrice({
      idempotencyKey: "edit-current-before-future",
      replacesAssignmentId: current.assignment.id,
      inputMicrocreditsPerMillion: "2000000",
    });
    assert.equal(
      changedResponse.status,
      201,
      JSON.stringify(changedResponse.body),
    );
    const changed =
      successBody<CreateModelTariffSnapshotResponse>(changedResponse);
    assert.equal(changed.assignment.effectiveTo, start);
    assert.equal(changed.assignment.status, PRICING_ASSIGNMENT_STATUSES.active);
    assert.equal(
      changed.assignment.supersededByAssignmentId,
      future.assignment.id,
    );
    const preview = (at: string) =>
      httpRequest(app)
        .post("/admin/billing/model-pricing/preview")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          provider: "anthropic",
          resolvedModel: "claude-sonnet-4-6",
          effectiveAt: at,
          usage: { inputTokens: "1000", outputTokens: "1000" },
        });
    assert.equal(
      successBody<PreviewModelPricingResponse>(
        await preview(changed.assignment.effectiveFrom),
      ).snapshotId,
      changed.snapshot.id,
    );
    assert.equal(
      successBody<PreviewModelPricingResponse>(await preview(start)).snapshotId,
      future.snapshot.id,
    );
    const cancelled = await httpRequest(app)
      .post(
        `/admin/billing/model-pricing/assignments/${future.assignment.id}/cancel`,
      )
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ expectedVersion: future.assignment.version });
    assert.equal(cancelled.status, 200);
    const restored =
      await prisma.customerModelTariffAssignment.findUniqueOrThrow({
        where: { id: changed.assignment.id },
      });
    assert.equal(restored.effectiveTo, null);
    assert.equal(restored.supersededByAssignmentId, null);
  });

  it("persists cache-write TTL rates and prices split provider usage without counting the aggregate twice", async () => {
    const response = await directTestPrice({
      cacheWritePolicy: TOKEN_BUCKET_POLICIES.separateRate,
      cacheWriteMicrocreditsPerMillion: "9000000",
      cacheWrite5mMicrocreditsPerMillion: "7000000",
      cacheWrite1hMicrocreditsPerMillion: "8000000",
    });
    assert.equal(response.status, 201);
    const saved = successBody<CreateModelTariffSnapshotResponse>(response);
    assert.equal(saved.snapshot.cacheWrite5mMicrocreditsPerMillion, "7000000");
    assert.equal(saved.snapshot.cacheWrite1hMicrocreditsPerMillion, "8000000");
    const preview = await httpRequest(app)
      .post("/admin/billing/model-pricing/preview")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        provider: "anthropic",
        resolvedModel: "claude-sonnet-4-6",
        usage: {
          inputTokens: "0",
          outputTokens: "0",
          cacheWriteTokens: "1000000",
          cacheWrite5mTokens: "400000",
          cacheWrite1hTokens: "600000",
        },
      });
    assert.equal(preview.status, 200);
    assert.equal(
      successBody<PreviewModelPricingResponse>(preview).chargeMicrocredits,
      "7600000",
    );
  });

  it("enforces Admin RBAC across every remaining pricing endpoint", async () => {
    const routes: Array<{
      method: "get" | "post" | "patch";
      path: string;
      body?: Record<string, unknown>;
    }> = [
      { method: "get", path: "/admin/billing/model-pricing" },
      { method: "get", path: "/admin/billing/model-pricing/drafts/draft-1" },
      {
        method: "get",
        path: "/admin/billing/model-pricing/snapshots/snap-1",
      },
      {
        method: "post",
        path: "/admin/billing/model-pricing/drafts",
        body: {},
      },
      {
        method: "patch",
        path: "/admin/billing/model-pricing/drafts/draft-1",
        body: {},
      },
      {
        method: "post",
        path: "/admin/billing/model-pricing/preview",
        body: {},
      },
      {
        method: "post",
        path: "/admin/billing/model-pricing/drafts/draft-1/publish",
        body: {},
      },
      {
        method: "post",
        path: "/admin/billing/model-pricing/assignments/assign-1/supersede",
        body: {},
      },
    ];

    const retiredRoutes = routes.filter((route) =>
      route.path.includes("/drafts"),
    );
    for (const route of retiredRoutes) {
      const response = await httpRequest(app)
        [route.method](route.path)
        .set("Authorization", `Bearer ${adminToken}`)
        .send(route.body ?? {});
      assert.equal(response.status, 404);
    }
    // Only the four draft endpoints were retired; retain authorization assertions for every live route.
    routes.splice(
      0,
      routes.length,
      ...routes.filter((route) => !route.path.includes("/drafts")),
      {
        method: "post",
        path: "/admin/billing/model-pricing/snapshots",
        body: {},
      },
    );
    for (const route of routes) {
      const unauthReq = httpRequest(app)[route.method](route.path);
      const unauthRes = route.body
        ? await unauthReq.send(route.body)
        : await unauthReq;
      assert.equal(
        unauthRes.status,
        401,
        `Expected 401 for unauthenticated ${route.method.toUpperCase()} ${route.path}`,
      );
      const unauthProblem = problemBody(unauthRes);
      assert.equal(unauthProblem.status, 401);

      const customerReq = httpRequest(app)
        [route.method](route.path)
        .set("Authorization", `Bearer ${customerToken}`);
      const customerRes = route.body
        ? await customerReq.send(route.body)
        : await customerReq;
      assert.equal(
        customerRes.status,
        403,
        `Expected 403 for customer ${route.method.toUpperCase()} ${route.path}`,
      );
      const customerProblem = problemBody(customerRes);
      assert.equal(customerProblem.status, 403);
    }
  });

  it("creates immutable prices directly with atomic audit, idempotent replay, conflict detection, and kernel/preview parity", async () => {
    // Mutable draft CAS is superseded; verify immutable versions, audit, replay, payload conflict and canonical preview instead.
    const rates = {
      scope: MODEL_PRICING_SCOPES.exactModel,
      provider: "anthropic",
      resolvedModel: "claude-sonnet-4-6",
      inputMicrocreditsPerMillion: "3200000",
      outputMicrocreditsPerMillion: "15000000",
      reasoningPolicy: TOKEN_BUCKET_POLICIES.includedInOutput,
      cachedInputPolicy: TOKEN_BUCKET_POLICIES.separateRate,
      cachedInputMicrocreditsPerMillion: "300000",
    };
    const body = {
      ...rates,
      idempotencyKey: "direct-parity",
      auditReason: "Direct exact tariff",
      applyImmediately: true,
      effectiveFrom: new Date(0).toISOString(),
    };
    const send = (payload: Record<string, unknown>) =>
      httpRequest(app)
        .post("/admin/billing/model-pricing/snapshots")
        .set("Authorization", `Bearer ${adminToken}`)
        .send(payload);
    const res = await send(body);
    assert.equal(res.status, 201);
    const created = successBody<CreateModelTariffSnapshotResponse>(res);
    assert.equal(created.snapshot.version, 1);
    assert.equal(created.snapshot.sourceDraftId, null);
    assert.ok(
      await prisma.auditEvent.findUnique({
        where: { id: created.auditEventId },
      }),
    );
    const replay = await send(body);
    assert.equal(replay.status, 201);
    assert.equal(
      successBody<CreateModelTariffSnapshotResponse>(replay).snapshot.id,
      created.snapshot.id,
    );
    assert.equal(
      (await send({ ...body, inputMicrocreditsPerMillion: "3300000" })).status,
      409,
    );
    const preview = await httpRequest(app)
      .post("/admin/billing/model-pricing/preview")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        provider: rates.provider,
        resolvedModel: rates.resolvedModel,
        usage: {
          inputTokens: "1234",
          outputTokens: "567",
          cachedInputTokens: "89",
        },
      });
    assert.equal(preview.status, 200);
    const result = successBody<PreviewModelPricingResponse>(preview);
    assert.equal(result.snapshotId, created.snapshot.id);
    assert.equal(
      result.chargeMicrocredits,
      calculateMicrocreditCharge({
        usage: {
          inputTokens: 1234n,
          outputTokens: 567n,
          cachedInputTokens: 89n,
        },
        ratesMicrocreditsPerMillion: {
          input: 3200000n,
          output: 15000000n,
          reasoningPolicy: TOKEN_BUCKET_POLICIES.includedInOutput,
          cachedInputPolicy: TOKEN_BUCKET_POLICIES.separateRate,
          cachedInput: 300000n,
          cacheWritePolicy: TOKEN_BUCKET_POLICIES.unsupported,
        },
      }).toString(),
    );
    // Preserve the former preview-versus-admission parity assertion after switching away from draft fixtures.
    const kernelRates = {
      input: 3200000n,
      output: 15000000n,
      reasoningPolicy: TOKEN_BUCKET_POLICIES.includedInOutput,
      cachedInputPolicy: TOKEN_BUCKET_POLICIES.separateRate,
      cachedInput: 300000n,
      cacheWritePolicy: TOKEN_BUCKET_POLICIES.unsupported,
    };
    const kernelAdmission = new BillingUsageKernel(
      {} as unknown as BillingTransactionPort,
    ).issueModelUsageAdmission({
      invocationId: "inv-e2e-parity",
      walletId: "wallet-1",
      spendableMicrocredits: 100000000n,
      inFlightCount: 0,
      resolvedModel: rates.resolvedModel,
      provider: rates.provider,
      allowlistedModels: [rates.resolvedModel],
      availableScopes: [MODEL_PRICING_SCOPES.exactModel],
      pricingSnapshotId: created.snapshot.id,
      maxInputTokens: 1234n,
      maxOutputTokens: 567n,
      maxCachedInputTokens: 89n,
      ratesMicrocreditsPerMillion: kernelRates,
    });
    assert.equal(
      result.chargeMicrocredits,
      kernelAdmission.maximumExposureMicrocredits.toString(),
    );
    const unlisted = await send({
      ...body,
      resolvedModel: "not-allowlisted",
      idempotencyKey: "invalid-model",
    });
    assert.equal(unlisted.status, 422);
    assert.equal(
      problemBody(unlisted).code,
      BILLING_ERROR_CODES.modelPricingUnlistedModel,
    );
  });

  it("blocks overlapping [effectiveFrom, effectiveTo) intervals at Postgres 23P01 and allows adjacent intervals", async () => {
    const t1 = "2027-01-01T00:00:00.000Z",
      t2 = "2027-02-01T00:00:00.000Z",
      overlap = "2027-01-15T00:00:00.000Z";
    const first = await directTestPrice({
      idempotencyKey: "window-a",
      effectiveFrom: t1,
      effectiveTo: t2,
    });
    assert.equal(first.status, 201);
    const conflict = await directTestPrice({
      idempotencyKey: "window-b",
      effectiveFrom: overlap,
    });
    assert.equal(conflict.status, 409);
    assert.equal(
      problemBody(conflict).code,
      BILLING_ERROR_CODES.modelPricingOverlapConflict,
    );
    assert.equal(await prisma.customerModelTariffSnapshot.count(), 1);
    const adjacent = await directTestPrice({
      idempotencyKey: "adjacent",
      effectiveFrom: t2,
    });
    assert.equal(adjacent.status, 201);
    assert.equal(await prisma.customerModelTariffAssignment.count(), 2);
  });

  it("supersedes active assignment without mutating historical snapshots and enforces CustomerModelTariffSnapshot_immutable trigger", async () => {
    const change = new Date(Date.now() + 60000).toISOString();
    const init = await directTestPrice();
    assert.equal(init.status, 201);
    const first = successBody<CreateModelTariffSnapshotResponse>(init);
    const before = await prisma.customerModelTariffSnapshot.findUniqueOrThrow({
      where: { id: first.snapshot.id },
    });
    await assert.rejects(
      prisma.customerModelTariffSnapshot.update({
        where: { id: first.snapshot.id },
        data: { auditReason: "tamper" },
      }),
      /append-only/i,
    );
    await assert.rejects(
      prisma.customerModelTariffSnapshot.delete({
        where: { id: first.snapshot.id },
      }),
      /append-only/i,
    );
    const payload = {
      idempotencyKey: "replace-v2",
      effectiveFrom: change,
      replacesAssignmentId: first.assignment.id,
      inputMicrocreditsPerMillion: "2000000",
    };
    const res = await directTestPrice(payload);
    assert.equal(res.status, 201);
    const next = successBody<CreateModelTariffSnapshotResponse>(res);
    assert.equal(next.snapshot.version, 2);
    const previous =
      await prisma.customerModelTariffAssignment.findUniqueOrThrow({
        where: { id: first.assignment.id },
      });
    assert.equal(previous.effectiveTo?.toISOString(), change);
    assert.equal(previous.supersededByAssignmentId, next.assignment.id);
    assert.deepEqual(
      await prisma.customerModelTariffSnapshot.findUniqueOrThrow({
        where: { id: first.snapshot.id },
      }),
      before,
    );
    const replay = await directTestPrice(payload);
    assert.equal(replay.status, 201);
    assert.equal(
      successBody<CreateModelTariffSnapshotResponse>(replay).idempotentReplay,
      true,
    );
  });

  it("rejects retroactive replacement while preserving the established price", async () => {
    const mid = new Date(Date.now() - 1800000).toISOString();
    const res = await directTestPrice();
    assert.equal(res.status, 201);
    const first = successBody<CreateModelTariffSnapshotResponse>(res);
    const rejected = await directTestPrice({
      idempotencyKey: "retro",
      replacesAssignmentId: first.assignment.id,
      effectiveFrom: mid,
      inputMicrocreditsPerMillion: "9000000",
    });
    assert.equal(rejected.status, 422);
    assert.equal(
      problemBody(rejected).code,
      BILLING_ERROR_CODES.modelPricingInvalidInterval,
    );
    const preview = await httpRequest(app)
      .post("/admin/billing/model-pricing/preview")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        provider: "anthropic",
        resolvedModel: "claude-sonnet-4-6",
        effectiveAt: first.assignment.effectiveFrom,
        usage: { inputTokens: "1000", outputTokens: "1000" },
      });
    assert.equal(preview.status, 200);
    const result = successBody<PreviewModelPricingResponse>(preview);
    assert.equal(result.snapshotId, first.snapshot.id);
    assert.equal(result.effectiveRates.inputMicrocreditsPerMillion, "1000000");
    const assignment =
      await prisma.customerModelTariffAssignment.findUniqueOrThrow({
        where: { id: first.assignment.id },
      });
    assert.equal(assignment.supersededByAssignmentId, null);
    assert.equal(assignment.effectiveTo, null);
  });

  it("handles concurrent publish race cleanly with one 201 and one 409 conflict", async () => {
    const effectiveFrom = new Date(Date.now() + 60000).toISOString();
    const results = await Promise.all([
      directTestPrice({ idempotencyKey: "race-a", effectiveFrom }),
      directTestPrice({ idempotencyKey: "race-b", effectiveFrom }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    assert.equal(
      problemBody(results.find((r) => r.status === 409)!).code,
      BILLING_ERROR_CODES.modelPricingOverlapConflict,
    );
    assert.equal(await prisma.customerModelTariffSnapshot.count(), 1);
    assert.equal(await prisma.customerModelTariffAssignment.count(), 1);
  });

  it("enforces 23514 invalid interval constraint, fail-closed missing coverage (zero 1.8x), and scheduled assignment cancellation on supersede", async () => {
    const missing = await httpRequest(app)
      .post("/admin/billing/model-pricing/preview")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        provider: "anthropic",
        resolvedModel: "claude-sonnet-4-6",
        usage: { inputTokens: "1000", outputTokens: "500" },
      });
    assert.equal(missing.status, 422);
    assert.equal(
      problemBody(missing).code,
      BILLING_ERROR_CODES.modelPricingNoCoverage,
    );
    const later = new Date(Date.now() + 600000).toISOString(),
      earlier = new Date(Date.now() + 300000).toISOString();
    const initial = await directTestPrice({ effectiveFrom: later });
    assert.equal(initial.status, 201);
    const first = successBody<CreateModelTariffSnapshotResponse>(initial);
    await assert.rejects(async () => {
      try {
        await prisma.$executeRaw`INSERT INTO "CustomerModelTariffAssignment" (id,"tariffSnapshotId",scope,"normalizedScopeKey","effectiveFrom","effectiveTo","createdBy") VALUES ('invalid-interval',${first.snapshot.id},'GLOBAL_DEFAULT','GLOBAL_DEFAULT',${new Date(later)},${new Date(earlier)},'test')`;
      } catch (error) {
        mapPrismaModelPricingPersistenceError(error);
      }
    }, ModelPricingInvalidIntervalError);
    const replacement = await directTestPrice({
      idempotencyKey: "cancel-scheduled",
      replacesAssignmentId: first.assignment.id,
      effectiveFrom: earlier,
    });
    assert.equal(replacement.status, 201);
    assert.ok(
      (
        await prisma.customerModelTariffAssignment.findUniqueOrThrow({
          where: { id: first.assignment.id },
        })
      ).cancelledAt,
    );
    assert.equal(await prisma.customerModelTariffSnapshot.count(), 2);
  });
});
