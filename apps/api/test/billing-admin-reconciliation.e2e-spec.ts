import { MODEL_USAGE_RECORD_KINDS } from "@lcsp/contracts/billing";
import * as assert from "node:assert/strict";

import type { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import {
  BILLING_ADMIN_GATEWAYS,
  BILLING_ADMIN_PAYMENT_FILTERS,
  BILLING_ADMIN_PERIODS,
  BILLING_ORDER_STATUSES,
  PAYMENT_RECONCILIATION_REASONS,
  PAYMENT_RECONCILIATION_STATUSES,
} from "@lcsp/contracts/billing";

import { AppModule } from "../src/app.module.js";
import { GetBillingAdminDashboardHandler } from "../src/modules/billing/application/queries/get-admin-billing-dashboard/get-admin-billing-dashboard.handler.js";
import { GetBillingAdminDashboardQuery } from "../src/modules/billing/application/queries/get-admin-billing-dashboard/get-admin-billing-dashboard.query.js";
import type { PrismaService } from "../src/infrastructure/prisma/prisma.service.js";
import type { SignInSuccess } from "../src/modules/auth/application/contracts/auth/sign-in.contract.js";
import {
  TEST_DATABASE_URL,
  ensureMigratedSchema,
  resetAuthWorkspaceDatabase,
  seedAuthWorkspaceFixture,
} from "./support/auth-workspace-test-helpers.js";
import { httpRequest, successBody } from "./support/http.js";

describe("Admin billing reconciliation (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let customerToken: string;
  let orderId: string;
  let paymentId: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    await ensureMigratedSchema();
    prisma = new PrismaClient({ adapter: new PrismaPg(TEST_DATABASE_URL) });
    await prisma.$connect();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
  });

  beforeEach(async () => {
    await prisma.paymentTransaction.deleteMany();
    await prisma.creditLedgerEntry.deleteMany();
    await prisma.modelUsageReceipt.deleteMany({
      where: { recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY },
    });
    await prisma.billingOrder.deleteMany();
    await prisma.billingWallet.deleteMany();
    await prisma.auditEvent.deleteMany();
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

    const order = await prisma.billingOrder.create({
      data: {
        userId: "user-1",
        paymentCode: "LCSP-ADMIN-ORDER",
        idempotencyKey: "admin-order-1",
        amountMinorUnits: 100000n,
        creditUnits: 500n,
        status: BILLING_ORDER_STATUSES.PENDING_RECONCILIATION,
      },
    });
    orderId = order.id;
    const payment = await prisma.paymentTransaction.create({
      data: {
        provider: "SEPAY",
        providerTransactionId: "TX-ADMIN-E2E",
        amountMinorUnits: 100000n,
        reconciliationStatus: PAYMENT_RECONCILIATION_STATUSES.UNMATCHED,
        reconciliationReason:
          PAYMENT_RECONCILIATION_REASONS.UNMATCHED_PAYMENT_CODE,
        // A completed decision and its verified callback metadata share one row.
        webhookEventId: "admin-e2e-webhook",
        securityAcceptedAt: new Date(),
        sanitizedPayload: {
          providerTransactionId: "TX-ADMIN-E2E",
          paymentCode: "UNKNOWN-ADMIN",
          amountMinorUnits: "100000",
          transferDirection: "IN",
        },
      },
    });
    paymentId = payment.id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("previews an exact payment code without crediting and resolves the reviewed target", async () => {
    const denied = await httpRequest(app)
      .post(`/admin/billing/reconciliation/${paymentId}/preview`)
      .set("Authorization", `Bearer ${customerToken}`)
      .send({ paymentCode: "LCSP-ADMIN-ORDER", expectedVersion: 0 });
    assert.equal(denied.status, 403);
    const preview = await httpRequest(app)
      .post(`/admin/billing/reconciliation/${paymentId}/preview`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ paymentCode: "LCSP-ADMIN-ORDER", expectedVersion: 0 });
    assert.equal(preview.status, 200);
    const data = successBody<{ order: { id: string }; amountVnd: string }>(
      preview,
    );
    assert.equal(data.order.id, orderId);
    assert.equal(data.amountVnd, "100000");
    assert.equal(await prisma.creditLedgerEntry.count(), 0);
    const confirmed = await httpRequest(app)
      .patch(`/admin/billing/reconciliation/${paymentId}/resolve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        paymentCode: "LCSP-ADMIN-ORDER",
        expectedVersion: 0,
        rationale: "Bank receipt and customer verified",
      });
    assert.equal(confirmed.status, 200);
    assert.equal(await prisma.creditLedgerEntry.count(), 1);
  });

  it("records an external refund once without wallet writes and blocks later credit", async () => {
    const refunded = await httpRequest(app)
      .patch(`/admin/billing/reconciliation/${paymentId}/reject`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        expectedStatus: PAYMENT_RECONCILIATION_STATUSES.UNMATCHED,
        expectedVersion: 0,
        rationale: "Verified full bank refund",
        refundReference: "BANK-REFUND-001",
      });
    assert.equal(refunded.status, 200);
    assert.equal(await prisma.creditLedgerEntry.count(), 0);
    assert.equal(
      (
        await prisma.paymentTransaction.findUniqueOrThrow({
          where: { id: paymentId },
        })
      ).reconciliationReason,
      PAYMENT_RECONCILIATION_REASONS.UNMATCHED_PAYMENT_CODE,
    );
    const detail = await httpRequest(app)
      .get(`/admin/billing/reconciliation/${paymentId}`)
      .set("Authorization", `Bearer ${adminToken}`);
    assert.equal(
      successBody<{ decision: { refundReference: string } }>(detail).decision
        .refundReference,
      "BANK-REFUND-001",
    );
    const credit = await httpRequest(app)
      .patch(`/admin/billing/reconciliation/${paymentId}/resolve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        billingOrderId: orderId,
        expectedVersion: 1,
        rationale: "Must not credit a refunded payment",
      });
    assert.equal(credit.status, 409);
    assert.equal(await prisma.creditLedgerEntry.count(), 0);
  });

  it("rejects mismatched, wrong-owner, outgoing and unfinished evidence without crediting", async () => {
    const endpoint = `/admin/billing/reconciliation/${paymentId}`;
    const preview = () =>
      httpRequest(app)
        .post(`${endpoint}/preview`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ paymentCode: "LCSP-ADMIN-ORDER", expectedVersion: 0 });
    await prisma.paymentTransaction.update({
      where: { id: paymentId },
      data: { amountMinorUnits: 50000n },
    });
    assert.equal((await preview()).status, 422);
    await prisma.paymentTransaction.update({
      where: { id: paymentId },
      data: { amountMinorUnits: 100000n, userId: "user-3" },
    });
    assert.equal((await preview()).status, 409);
    await prisma.paymentTransaction.update({
      where: { id: paymentId },
      data: {
        userId: null,
        reconciliationReason: PAYMENT_RECONCILIATION_REASONS.INBOUND_REQUIRED,
      },
    });
    assert.equal((await preview()).status, 409);
    const outgoing = await httpRequest(app)
      .patch(`${endpoint}/resolve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        billingOrderId: orderId,
        expectedVersion: 0,
        rationale: "Outgoing must not credit",
      });
    assert.equal(outgoing.status, 409);
    await prisma.paymentTransaction.update({
      where: { id: paymentId },
      data: { processingComplete: false },
    });
    assert.equal((await preview()).status, 404);
    assert.equal(await prisma.creditLedgerEntry.count(), 0);
  });

  it("allows expired exact orders after review but never credits a duplicate transfer", async () => {
    await prisma.billingOrder.update({
      where: { id: orderId },
      data: { status: BILLING_ORDER_STATUSES.EXPIRED },
    });
    const preview = await httpRequest(app)
      .post(`/admin/billing/reconciliation/${paymentId}/preview`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ paymentCode: "LCSP-ADMIN-ORDER", expectedVersion: 0 });
    assert.equal(preview.status, 200);
    await prisma.paymentTransaction.update({
      where: { id: paymentId },
      data: { reconciliationStatus: PAYMENT_RECONCILIATION_STATUSES.DUPLICATE },
    });
    const settle = await httpRequest(app)
      .patch(`/admin/billing/reconciliation/${paymentId}/resolve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        billingOrderId: orderId,
        expectedVersion: 0,
        rationale: "Duplicate transfer must not credit again",
      });
    assert.equal(settle.status, 409);
    const refund = await httpRequest(app)
      .patch(`/admin/billing/reconciliation/${paymentId}/reject`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        expectedStatus: PAYMENT_RECONCILIATION_STATUSES.DUPLICATE,
        expectedVersion: 0,
        rationale: "Second distinct bank transfer returned",
        refundReference: "BANK-RETURN-SECOND-TRANSFER",
      });
    assert.equal(refund.status, 200);
    assert.equal(await prisma.creditLedgerEntry.count(), 0);
    const replay = await httpRequest(app)
      .patch(`/admin/billing/reconciliation/${paymentId}/reject`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        expectedStatus: PAYMENT_RECONCILIATION_STATUSES.REJECTED,
        expectedVersion: 1,
        rationale: "Cannot record again",
        refundReference: "BANK-RETURN-SECOND-TRANSFER",
      });
    assert.equal(replay.status, 409);
  });

  it("serializes concurrent refund and credit decisions with only one winner", async () => {
    const replies = await Promise.all([
      httpRequest(app)
        .patch(`/admin/billing/reconciliation/${paymentId}/resolve`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          billingOrderId: orderId,
          expectedVersion: 0,
          rationale: "Verified order credit",
        }),
      httpRequest(app)
        .patch(`/admin/billing/reconciliation/${paymentId}/reject`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          expectedStatus: PAYMENT_RECONCILIATION_STATUSES.UNMATCHED,
          expectedVersion: 0,
          rationale: "Verified full refund",
          refundReference: "CONCURRENT-REFUND",
        }),
    ]);
    assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 409]);
    const payment = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: paymentId },
    });
    assert.equal(
      await prisma.creditLedgerEntry.count(),
      payment.reconciliationStatus === PAYMENT_RECONCILIATION_STATUSES.MATCHED
        ? 1
        : 0,
    );
  });

  it("allows Admin queue/detail and owner-safe resolve, while denying customers", async () => {
    const list = await httpRequest(app)
      .get("/admin/billing/reconciliation")
      .set("Authorization", `Bearer ${adminToken}`);
    assert.equal(list.status, 200);
    assert.equal(
      successBody<{ items: Array<{ id: string }> }>(list).items[0]?.id,
      paymentId,
    );

    const detail = await httpRequest(app)
      .get(`/admin/billing/reconciliation/${paymentId}`)
      .set("Authorization", `Bearer ${adminToken}`);
    assert.equal(detail.status, 200);
    assert.equal(
      successBody<{ reconciliationVersion: number }>(detail)
        .reconciliationVersion,
      0,
    );

    const denied = await httpRequest(app)
      .patch(`/admin/billing/reconciliation/${paymentId}/resolve`)
      .set("Authorization", `Bearer ${customerToken}`)
      .send({
        billingOrderId: orderId,
        expectedVersion: 0,
        rationale: "not allowed",
      });
    assert.equal(denied.status, 403);

    const resolved = await httpRequest(app)
      .patch(`/admin/billing/reconciliation/${paymentId}/resolve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        billingOrderId: orderId,
        expectedVersion: 0,
        rationale: "Verified bank statement and order owner",
      });
    assert.equal(resolved.status, 200);
    assert.equal(
      successBody<{ status: string }>(resolved).status,
      PAYMENT_RECONCILIATION_STATUSES.MATCHED,
    );

    const [payment, order, ledger, audit] = await Promise.all([
      prisma.paymentTransaction.findUniqueOrThrow({ where: { id: paymentId } }),
      prisma.billingOrder.findUniqueOrThrow({ where: { id: orderId } }),
      prisma.creditLedgerEntry.findMany({ where: { billingOrderId: orderId } }),
      prisma.auditEvent.findMany({
        where: {
          eventType: "billing.reconciliation.settled",
          resourceId: paymentId,
        },
      }),
    ]);
    assert.equal(payment.userId, "user-1");
    assert.equal(payment.billingOrderId, orderId);
    assert.equal(order.status, BILLING_ORDER_STATUSES.CREDITED);
    assert.equal(ledger.length, 1);
    assert.equal(audit.length, 1);
    assert.equal(audit[0]?.actorId, "user-3");
  });

  it("fails one of two concurrent Admin decisions with a stale version", async () => {
    const requests = await Promise.all([
      httpRequest(app)
        .patch(`/admin/billing/reconciliation/${paymentId}/resolve`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          billingOrderId: orderId,
          expectedVersion: 0,
          rationale: "Concurrent decision A",
        }),
      httpRequest(app)
        .patch(`/admin/billing/reconciliation/${paymentId}/resolve`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          billingOrderId: orderId,
          expectedVersion: 0,
          rationale: "Concurrent decision B",
        }),
    ]);
    assert.deepEqual(
      requests.map((response) => response.status).sort((a, b) => a - b),
      [200, 409],
    );
    assert.equal(
      await prisma.creditLedgerEntry.count({
        where: { billingOrderId: orderId },
      }),
      1,
    );
  });

  it("exposes bounded Admin reporting endpoints with explicit redaction", async () => {
    const from = new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString();
    const to = new Date(Date.now() + 24 * 60 * 60 * 1_000).toISOString();
    const summary = await httpRequest(app)
      .get("/admin/billing/revenue-summary")
      .query({
        from,
        to,
      })
      .set("Authorization", `Bearer ${adminToken}`);
    assert.equal(summary.status, 200);
    const summaryBody = successBody<{
      settledTopUps: { amountMinorUnits: string };
      pendingReconciliation: { count: number };
      duplicateBlocked: { count: number; scope: string };
    }>(summary);
    assert.equal(summaryBody.settledTopUps.amountMinorUnits, "0");
    assert.equal(summaryBody.pendingReconciliation.count, 1);
    assert.equal(
      summaryBody.duplicateBlocked.scope,
      "DURABLE_PAYMENT_TRANSACTIONS",
    );

    for (const path of [
      "/admin/billing/revenue-summary",
      "/admin/billing/transactions",
      "/admin/billing/reconciliation",
    ]) {
      const invalidPeriod = await httpRequest(app)
        .get(path)
        .query({
          from: "2026-09-20T00:00:00",
          to: "2026-09-21T00:00:00",
        })
        .set("Authorization", `Bearer ${adminToken}`);
      assert.equal(invalidPeriod.status, 400);
    }

    const transactions = await httpRequest(app)
      .get("/admin/billing/transactions")
      .query({ status: "UNMATCHED", pageSize: 10 })
      .set("Authorization", `Bearer ${adminToken}`);
    assert.equal(transactions.status, 200);
    const transactionBody = successBody<{
      items: Array<Record<string, unknown>>;
    }>(transactions);
    assert.equal(transactionBody.items.length, 1);
    const transaction = transactionBody.items[0];
    assert.ok(transaction);
    assert.equal("webhookEvent" in transaction, false);
    assert.equal("sanitizedPayload" in transaction, false);

    const denied = await httpRequest(app)
      .get("/admin/billing/revenue-summary")
      .set("Authorization", `Bearer ${customerToken}`);
    assert.equal(denied.status, 403);
  });

  it("reconciles persisted top-ups, usage debits, liabilities, and durable duplicate facts", async () => {
    await prisma.paymentTransaction.deleteMany();
    await prisma.creditLedgerEntry.deleteMany();
    await prisma.modelUsageReceipt.deleteMany({
      where: { recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY },
    });
    await prisma.billingOrder.deleteMany();
    await prisma.billingWallet.deleteMany();

    const from = new Date("2026-09-01T00:00:00.000Z");
    const to = new Date("2026-10-01T00:00:00.000Z");
    const reconciledAt = new Date("2026-09-15T12:00:00.000Z");
    const receivedAt = new Date("2026-09-15T11:00:00.000Z");

    await Promise.all([
      prisma.billingWallet.create({
        data: {
          userId: "user-1",
          availableCredits: 700n,
          reservedCredits: 20n,
        },
      }),
      prisma.billingWallet.create({
        data: {
          userId: "user-2",
          availableCredits: 0n,
          reservedCredits: 30n,
        },
      }),
    ]);

    const createOrder = (suffix: string, userId: string, amount: bigint) =>
      prisma.billingOrder.create({
        data: {
          userId,
          paymentCode: `LCSP-REPORT-${suffix}`,
          idempotencyKey: `report-order-${suffix}`,
          amountMinorUnits: amount,
          creditUnits: amount,
          status: BILLING_ORDER_STATUSES.PENDING_RECONCILIATION,
        },
      });
    const [orderA, orderB, orderC, orderD, orderE, orderF] = await Promise.all([
      createOrder("A", "user-1", 500n),
      createOrder("B", "user-2", 300n),
      createOrder("C", "user-1", 700n),
      createOrder("D", "user-1", 200n),
      createOrder("E", "user-1", 500n),
      createOrder("F", "user-1", 900n),
    ]);

    await prisma.paymentTransaction.createMany({
      data: [
        {
          provider: "SEPAY",
          providerTransactionId: "REPORT-TX-A",
          amountMinorUnits: 500n,
          reconciliationStatus: PAYMENT_RECONCILIATION_STATUSES.MATCHED,
          userId: "user-1",
          billingOrderId: orderA.id,
          receivedAt,
          reconciledAt,
        },
        {
          provider: "SEPAY",
          providerTransactionId: "REPORT-TX-B",
          amountMinorUnits: 300n,
          reconciliationStatus: PAYMENT_RECONCILIATION_STATUSES.MATCHED,
          userId: "user-2",
          billingOrderId: orderB.id,
          receivedAt,
          reconciledAt,
        },
        {
          provider: "SEPAY",
          providerTransactionId: "REPORT-TX-C",
          amountMinorUnits: 700n,
          reconciliationStatus: PAYMENT_RECONCILIATION_STATUSES.UNMATCHED,
          reconciliationReason:
            PAYMENT_RECONCILIATION_REASONS.UNMATCHED_PAYMENT_CODE,
          userId: "user-1",
          billingOrderId: orderC.id,
          receivedAt,
        },
        {
          provider: "SEPAY",
          providerTransactionId: "REPORT-TX-D",
          amountMinorUnits: 200n,
          reconciliationStatus: PAYMENT_RECONCILIATION_STATUSES.AMOUNT_MISMATCH,
          reconciliationReason: PAYMENT_RECONCILIATION_REASONS.UNDERPAYMENT,
          userId: "user-1",
          billingOrderId: orderD.id,
          receivedAt,
        },
        {
          provider: "SEPAY",
          providerTransactionId: "REPORT-TX-E",
          amountMinorUnits: 500n,
          reconciliationStatus: PAYMENT_RECONCILIATION_STATUSES.DUPLICATE,
          reconciliationReason:
            PAYMENT_RECONCILIATION_REASONS.DUPLICATE_PROVIDER_TRANSACTION,
          userId: "user-1",
          billingOrderId: orderE.id,
          receivedAt,
        },
        {
          provider: "SEPAY",
          providerTransactionId: "REPORT-TX-F",
          amountMinorUnits: 900n,
          reconciliationStatus: PAYMENT_RECONCILIATION_STATUSES.REJECTED,
          reconciliationReason:
            PAYMENT_RECONCILIATION_REASONS.RECOVERABLE_EXCEPTION,
          userId: "user-1",
          billingOrderId: orderF.id,
          receivedAt,
        },
      ],
    });

    const response = await httpRequest(app)
      .get("/admin/billing/revenue-summary")
      .query({ from: from.toISOString(), to: to.toISOString() })
      .set("Authorization", `Bearer ${adminToken}`);
    assert.equal(response.status, 200);
    const body = successBody<{
      settledTopUps: { amountMinorUnits: string; count: number };
      outstandingCredits: { credits: string };
      pendingReconciliation: { count: number };
      duplicateBlocked: { count: number; scope: string };
    }>(response);
    assert.deepEqual(body.settledTopUps, {
      amountMinorUnits: "800",
      count: 2,
    });
    assert.equal("usageRevenue" in body, false);
    assert.equal(body.outstandingCredits.credits, "750");
    assert.equal(body.pendingReconciliation.count, 2);
    assert.deepEqual(body.duplicateBlocked, {
      count: 1,
      scope: "DURABLE_PAYMENT_TRANSACTIONS",
    });

    const boundary = await httpRequest(app)
      .get("/admin/billing/revenue-summary")
      .query({
        from: new Date(reconciledAt.getTime() - 1).toISOString(),
        to: reconciledAt.toISOString(),
      })
      .set("Authorization", `Bearer ${adminToken}`);
    assert.equal(boundary.status, 200, JSON.stringify(boundary.body));
    const boundaryBody = successBody<{
      settledTopUps: { amountMinorUnits: string };
      outstandingCredits: { credits: string };
    }>(boundary);
    assert.equal(boundaryBody.settledTopUps.amountMinorUnits, "0");
    assert.equal(boundaryBody.outstandingCredits.credits, "750");

    const filterRequests = [
      { status: "MATCHED", expected: 2 },
      { provider: "SEPAY", expected: 6 },
      { userId: "user-1", expected: 5 },
      { email: "manager@acme.test", expected: 5 },
      { paymentCode: "LCSP-REPORT-A", expected: 1 },
      { orderId: orderA.id, expected: 1 },
    ];
    for (const filter of filterRequests) {
      const filtered = await httpRequest(app)
        .get("/admin/billing/transactions")
        .query({
          ...filter,
          from: from.toISOString(),
          to: to.toISOString(),
          pageSize: 100,
        })
        .set("Authorization", `Bearer ${adminToken}`);
      assert.equal(filtered.status, 200);
      const filteredBody = successBody<{ items: unknown[] }>(filtered);
      assert.equal(filteredBody.items.length, filter.expected);
    }
    const firstPage = await httpRequest(app)
      .get("/admin/billing/transactions")
      .query({ from: from.toISOString(), to: to.toISOString(), pageSize: 2 })
      .set("Authorization", `Bearer ${adminToken}`);
    assert.equal(firstPage.status, 200);
    const firstPageBody = successBody<{
      items: Array<{ paymentId: string }>;
      nextCursor: string | null;
      hasNext: boolean;
    }>(firstPage);
    assert.equal(firstPageBody.items.length, 2);
    assert.equal(firstPageBody.hasNext, true);
    assert.ok(firstPageBody.nextCursor);

    const cursorOrder = await prisma.billingOrder.create({
      data: {
        userId: "user-1",
        paymentCode: "LCSP-REPORT-G",
        idempotencyKey: "report-order-G",
        amountMinorUnits: 100n,
        creditUnits: 100n,
        status: BILLING_ORDER_STATUSES.PENDING_RECONCILIATION,
      },
    });
    await prisma.paymentTransaction.create({
      data: {
        provider: "SEPAY",
        providerTransactionId: "REPORT-TX-G",
        amountMinorUnits: 100n,
        reconciliationStatus: PAYMENT_RECONCILIATION_STATUSES.UNMATCHED,
        reconciliationReason:
          PAYMENT_RECONCILIATION_REASONS.UNMATCHED_PAYMENT_CODE,
        userId: "user-1",
        billingOrderId: cursorOrder.id,
        receivedAt: new Date("2026-09-15T11:30:00.000Z"),
      },
    });
    const secondPage = await httpRequest(app)
      .get("/admin/billing/transactions")
      .query({
        from: from.toISOString(),
        to: to.toISOString(),
        pageSize: 2,
        cursor: firstPageBody.nextCursor,
      })
      .set("Authorization", `Bearer ${adminToken}`);
    assert.equal(secondPage.status, 200);
    const secondPageBody = successBody<{
      items: Array<{ paymentId: string }>;
    }>(secondPage);
    assert.equal(secondPageBody.items.length, 2);
    assert.equal(
      new Set([
        ...firstPageBody.items.map((item) => item.paymentId),
        ...secondPageBody.items.map((item) => item.paymentId),
      ]).size,
      4,
    );
    const malformedCursor = await httpRequest(app)
      .get("/admin/billing/transactions")
      .query({
        from: from.toISOString(),
        to: to.toISOString(),
        pageSize: 2,
        cursor: "not-a-cursor",
      })
      .set("Authorization", `Bearer ${adminToken}`);
    assert.equal(malformedCursor.status, 400);
  });

  it("serves domain-backed revenue metrics and account rows only to admins", async () => {
    const creditedAt = new Date();
    await prisma.billingOrder.update({
      where: { id: orderId },
      data: { status: BILLING_ORDER_STATUSES.CREDITED, creditedAt },
    });
    for (const providerTransactionId of [
      "TX-ADMIN-DUPLICATE-A",
      "TX-ADMIN-DUPLICATE-B",
    ]) {
      await prisma.paymentTransaction.create({
        data: {
          provider: "SEPAY",
          providerTransactionId,
          amountMinorUnits: 1000n,
          userId: "user-1",
          billingOrderId: orderId,
          reconciliationStatus: PAYMENT_RECONCILIATION_STATUSES.DUPLICATE,
          reconciliationReason:
            PAYMENT_RECONCILIATION_REASONS.DUPLICATE_PROVIDER_TRANSACTION,
        },
      });
    }

    const response = await httpRequest(app)
      .get(
        "/admin/billing?period=MTD&status=DUPLICATE&gateway=SEPAY&page=1&pageSize=1",
      )
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    const dashboard = successBody<{
      summary: {
        settledTopUpVnd: string;
        pendingReconciliationCount: number;
        duplicatePaymentCount: number;
        settledTopUpTrend: Array<{ day: string; amountVnd: string }>;
      };
      items: Array<{
        account: { userId: string; email: string } | null;
        order: { paymentCode: string; creditUnits: string } | null;
      }>;
      page: number;
      pageSize: number;
      totalCount: number;
    }>(response);
    const { settledTopUpTrend, ...summary } = dashboard.summary;
    assert.deepEqual(summary, {
      settledTopUpVnd: "100000",
      pendingReconciliationCount: 1,
      duplicatePaymentCount: 2,
      pendingReconciliationAmountVnd: "100000",
      successfulPaymentCount: 0,
      processedPaymentCount: 1,
    });
    // MTD now contains every UTC date since month start, rather than a fixed seven-day chart.
    assert.equal(settledTopUpTrend.length, new Date().getUTCDate());
    assert.equal(
      settledTopUpTrend.reduce((sum, day) => sum + BigInt(day.amountVnd), 0n),
      100000n,
    );
    assert.equal(dashboard.items.length, 1);
    assert.equal(dashboard.items[0]?.account?.userId, "user-1");
    assert.equal(dashboard.items[0]?.account?.email, "manager@acme.test");
    assert.equal(dashboard.items[0]?.order?.paymentCode, "LCSP-ADMIN-ORDER");
    assert.equal(dashboard.items[0]?.order?.creditUnits, "500");
    assert.equal(dashboard.page, 1);
    assert.equal(dashboard.pageSize, 1);
    assert.equal(dashboard.totalCount, 2);
    assert.doesNotMatch(
      JSON.stringify(response.body),
      /rawBody|signature|webhookSecret|sanitizedPayload|bankAccountNumber/i,
    );

    await httpRequest(app)
      .get("/admin/billing")
      .set("Authorization", `Bearer ${customerToken}`)
      .expect(403);
  });

  it("keeps credited revenue on the correct UTC day across database session timezones", async () => {
    const cases = [
      {
        databaseTimezone: "Asia/Ho_Chi_Minh",
        creditedAt: new Date("2026-10-24T17:30:00.000Z"),
        now: new Date("2026-10-24T17:45:00.000Z"),
        utcDate: "2026-10-24",
      },
      {
        databaseTimezone: "America/Los_Angeles",
        creditedAt: new Date("2026-10-25T00:30:00.000Z"),
        now: new Date("2026-10-25T00:45:00.000Z"),
        utcDate: "2026-10-25",
      },
      {
        databaseTimezone: "UTC",
        creditedAt: new Date("2026-10-25T00:30:00.000Z"),
        now: new Date("2026-10-25T00:45:00.000Z"),
        utcDate: "2026-10-25",
      },
    ] as const;

    for (const scenario of cases) {
      await prisma.$transaction(async (tx) => {
        // SET LOCAL affects only this transaction's database connection.
        // No timezone setting escapes to other tests or application requests.
        await tx.$queryRaw`SELECT set_config('TimeZone', ${scenario.databaseTimezone}, true)`;
        await tx.billingOrder.update({
          where: { id: orderId },
          data: {
            status: BILLING_ORDER_STATUSES.CREDITED,
            creditedAt: scenario.creditedAt,
          },
        });

        const handler = new GetBillingAdminDashboardHandler(
          tx as unknown as PrismaService,
        );
        const dashboard = await handler.execute(
          new GetBillingAdminDashboardQuery(
            {
              period: BILLING_ADMIN_PERIODS.d7,
              status: BILLING_ADMIN_PAYMENT_FILTERS.all,
              gateway: BILLING_ADMIN_GATEWAYS.all,
              page: 1,
              pageSize: 10,
            },
            scenario.now,
          ),
        );

        assert.equal(
          dashboard.summary.settledTopUpVnd,
          "100000",
          `Aggregate failed in ${scenario.databaseTimezone}`,
        );
        assert.equal(dashboard.summary.settledTopUpTrend.length, 7);
        assert.deepEqual(
          dashboard.summary.settledTopUpTrend.filter(
            (day) => day.amountVnd !== "0",
          ),
          [{ day: scenario.utcDate, amountVnd: "100000" }],
          `UTC daily trend must not follow ${scenario.databaseTimezone} calendar dates`,
        );
      });
    }
  });

  it("exports rows in stable receivedAt and id order and denies customers", async () => {
    const receivedAt = new Date(Date.now() - 1000);
    const exports = await Promise.all(
      ["TX-ADMIN-EXPORT-A", "TX-ADMIN-EXPORT-B"].map((providerTransactionId) =>
        prisma.paymentTransaction.create({
          data: {
            provider: BILLING_ADMIN_GATEWAYS.sepay,
            providerTransactionId,
            amountMinorUnits: 1000n,
            receivedAt,
          },
        }),
      ),
    );
    const expectedIds = exports
      .map((payment) => payment.id)
      .sort((left, right) => (left > right ? -1 : left < right ? 1 : 0));

    const response = await httpRequest(app)
      .get(
        `/admin/billing/export?period=${BILLING_ADMIN_PERIODS.mtd}&status=${BILLING_ADMIN_PAYMENT_FILTERS.all}&gateway=${BILLING_ADMIN_GATEWAYS.all}`,
      )
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    const report = successBody<{
      items: Array<{ id: string; receivedAt: string }>;
    }>(response);
    assert.deepEqual(
      report.items
        .map((item) => item.id)
        .filter((id) => expectedIds.includes(id)),
      expectedIds,
    );

    await httpRequest(app)
      .get("/admin/billing/export")
      .set("Authorization", `Bearer ${customerToken}`)
      .expect(403);
  });
  it("attention drilldown and export include all three unresolved statuses without mutating payments", async () => {
    await prisma.paymentTransaction.deleteMany();
    const statuses = [
      PAYMENT_RECONCILIATION_STATUSES.UNMATCHED,
      PAYMENT_RECONCILIATION_STATUSES.AMOUNT_MISMATCH,
      PAYMENT_RECONCILIATION_STATUSES.NEEDS_REVIEW,
      PAYMENT_RECONCILIATION_STATUSES.MATCHED,
    ];
    await prisma.paymentTransaction.createMany({
      data: statuses.map((status, index) => ({
        provider: BILLING_ADMIN_GATEWAYS.sepay,
        providerTransactionId: `attention-test-${index}`,
        amountMinorUnits: 100n,
        reconciliationStatus: status,
        receivedAt: new Date(),
      })),
    });
    const query = `period=${BILLING_ADMIN_PERIODS.mtd}&status=${BILLING_ADMIN_PAYMENT_FILTERS.needsAttention}&gateway=${BILLING_ADMIN_GATEWAYS.all}`;
    const before = await prisma.paymentTransaction.count();
    const dashboard = successBody<{
      totalCount: number;
      summary: { pendingReconciliationCount: number };
      items: Array<{ reconciliationStatus: string }>;
    }>(
      await httpRequest(app)
        .get(`/admin/billing?${query}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200),
    );
    assert.equal(dashboard.totalCount, 3);
    assert.equal(dashboard.summary.pendingReconciliationCount, 3);
    assert.deepEqual(
      new Set(dashboard.items.map((row) => row.reconciliationStatus)),
      new Set(statuses.slice(0, 3)),
    );
    const exported = successBody<{ items: unknown[] }>(
      await httpRequest(app)
        .get(`/admin/billing/export?${query}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200),
    );
    assert.equal(exported.items.length, 3);
    assert.equal(await prisma.paymentTransaction.count(), before);
  });
  it("searches beyond the first payment page and exports the same code or owner-email scope", async () => {
    await prisma.paymentTransaction.deleteMany();
    const order = await prisma.billingOrder.create({
      data: {
        userId: "user-1",
        paymentCode: "LCSP-OUTSIDE-SEARCH",
        idempotencyKey: "outside-search-order",
        amountMinorUnits: 100n,
        creditUnits: 100n,
      },
    });
    const now = new Date();
    await prisma.paymentTransaction.createMany({
      data: Array.from({ length: 24 }, (_, index) => ({
        provider: BILLING_ADMIN_GATEWAYS.sepay,
        providerTransactionId: `nonmatch-${index}`,
        amountMinorUnits: 100n,
        reconciliationStatus: PAYMENT_RECONCILIATION_STATUSES.MATCHED,
        receivedAt: now,
      })),
    });
    const target = await prisma.paymentTransaction.create({
      data: {
        provider: BILLING_ADMIN_GATEWAYS.sepay,
        providerTransactionId: "search-target",
        amountMinorUnits: 100n,
        billingOrderId: order.id,
        receivedAt: new Date(now.getTime() - 3600000),
      },
    });
    const prefix = `period=${BILLING_ADMIN_PERIODS.d90}&status=${BILLING_ADMIN_PAYMENT_FILTERS.all}&gateway=${BILLING_ADMIN_GATEWAYS.all}`;
    const ledgerBefore = await prisma.creditLedgerEntry.count();
    const first = successBody<{
      items: Array<{ id: string }>;
      totalCount: number;
    }>(
      await httpRequest(app)
        .get(`/admin/billing?${prefix}&pageSize=20`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200),
    );
    assert.equal(first.items.length, 20);
    assert.equal(first.totalCount, 25);
    assert.equal(
      first.items.some((row) => row.id === target.id),
      false,
    );
    for (const search of ["outside-search", "manager@acme.test"]) {
      const query = `${prefix}&search=${encodeURIComponent(search)}`;
      const report = successBody<{
        items: Array<{ id: string }>;
        totalCount: number;
      }>(
        await httpRequest(app)
          .get(`/admin/billing?${query}`)
          .set("Authorization", `Bearer ${adminToken}`)
          .expect(200),
      );
      assert.equal(report.totalCount, 1);
      assert.equal(report.items[0]?.id, target.id);
      const exported = successBody<{ items: Array<{ id: string }> }>(
        await httpRequest(app)
          .get(`/admin/billing/export?${query}`)
          .set("Authorization", `Bearer ${adminToken}`)
          .expect(200),
      );
      assert.equal(exported.items.length, 1);
      assert.equal(exported.items[0]?.id, target.id);
    }
    await httpRequest(app)
      .get(`/admin/billing?${prefix}&search=${"x".repeat(201)}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(400);
    assert.equal(await prisma.creditLedgerEntry.count(), ledgerBefore);
    assert.equal(await prisma.paymentTransaction.count(), 25);
  });
  it("measures success only for credited matched payments, excluding duplicates and unfinished processing", async () => {
    await prisma.paymentTransaction.deleteMany();
    const credited = await prisma.billingOrder.create({
      data: {
        userId: "user-1",
        paymentCode: "COHORT-CREDITED",
        idempotencyKey: "cohort-order",
        amountMinorUnits: 100000n,
        creditUnits: 100000n,
        status: BILLING_ORDER_STATUSES.CREDITED,
        creditedAt: new Date(),
      },
    });
    const records = [
      {
        status: PAYMENT_RECONCILIATION_STATUSES.MATCHED,
        order: credited.id,
        amount: 100000n,
        complete: true,
      },
      {
        status: PAYMENT_RECONCILIATION_STATUSES.MATCHED,
        order: orderId,
        amount: 100000n,
        complete: true,
      },
      {
        status: PAYMENT_RECONCILIATION_STATUSES.DUPLICATE,
        order: credited.id,
        amount: 100000n,
        complete: true,
      },
      {
        status: PAYMENT_RECONCILIATION_STATUSES.UNMATCHED,
        order: null,
        amount: 100000n,
        complete: true,
      },
      {
        status: PAYMENT_RECONCILIATION_STATUSES.AMOUNT_MISMATCH,
        order: orderId,
        amount: 200000n,
        complete: true,
      },
      {
        status: PAYMENT_RECONCILIATION_STATUSES.REJECTED,
        order: null,
        amount: 100000n,
        complete: true,
      },
      {
        status: PAYMENT_RECONCILIATION_STATUSES.MATCHED,
        order: credited.id,
        amount: 100000n,
        complete: false,
      },
    ];
    await prisma.paymentTransaction.createMany({
      data: records.map((row, index) => ({
        provider: BILLING_ADMIN_GATEWAYS.sepay,
        providerTransactionId: `health-${index}`,
        reconciliationStatus: row.status,
        billingOrderId: row.order,
        amountMinorUnits: row.amount,
        processingComplete: row.complete,
        receivedAt: new Date(),
      })),
    });
    const query = `period=${BILLING_ADMIN_PERIODS.mtd}&status=${BILLING_ADMIN_PAYMENT_FILTERS.unmatched}&gateway=${BILLING_ADMIN_GATEWAYS.all}`;
    const summary = successBody<{ summary: Record<string, unknown> }>(
      await httpRequest(app)
        .get(`/admin/billing?${query}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200),
    ).summary;
    assert.equal(summary.successfulPaymentCount, 1);
    assert.equal(summary.processedPaymentCount, 5);
    assert.equal(summary.duplicatePaymentCount, 1);
    assert.equal(summary.pendingReconciliationCount, 2);
    assert.equal(summary.pendingReconciliationAmountVnd, "300000");
    await prisma.paymentTransaction.deleteMany();
    const empty = successBody<{ summary: Record<string, unknown> }>(
      await httpRequest(app)
        .get(`/admin/billing?${query}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .expect(200),
    ).summary;
    assert.equal(empty.successfulPaymentCount, 0);
    assert.equal(empty.processedPaymentCount, 0);
    assert.equal(empty.pendingReconciliationAmountVnd, "0");
  });
});
