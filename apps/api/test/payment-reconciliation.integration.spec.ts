import { ConfigService } from "@nestjs/config";
import { OutboxRepository } from "../src/platform/outbox/outbox.repository.js";
import { SePayWebhookIngressService } from "../src/modules/billing/infrastructure/security/sepay-webhook-ingress.js";
import { MODEL_USAGE_RECORD_KINDS } from "@lcsp/contracts/billing";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import {
  beforeAll,
  beforeEach,
  afterAll,
  describe,
  expect,
  it,
} from "@jest/globals";
import { createHmac, randomUUID } from "node:crypto";
import { AUDIT_ACTOR_TYPES } from "@lcsp/contracts/audit";
import {
  BILLING_AUDIT_EVENT_TYPES,
  BILLING_ORDER_STATUSES,
  BILLING_TRANSFER_DIRECTIONS,
  PAYMENT_RECONCILIATION_REASONS,
  PAYMENT_RECONCILIATION_STATUSES,
  type BillingOrderStatus,
} from "@lcsp/contracts/billing";
import { BillingAccountingKernel } from "../src/modules/billing/application/shared/billing-accounting.kernel.js";
import { BillingPaymentKernel } from "../src/modules/billing/application/shared/billing-payment.kernel.js";
import { ResolveBillingPaymentHandler } from "../src/modules/billing/application/commands/resolve-billing-payment/resolve-billing-payment.handler.js";
import { ResolveBillingPaymentCommand } from "../src/modules/billing/application/commands/resolve-billing-payment/resolve-billing-payment.command.js";
import { PrismaBillingTransaction } from "../src/modules/billing/infrastructure/persistence/prisma-billing-transaction.js";
import { PrismaService } from "../src/infrastructure/prisma/prisma.service.js";
import {
  TEST_DATABASE_URL,
  ensureMigratedSchema,
} from "./support/auth-workspace-test-helpers.js";

describe("payment reconciliation", () => {
  let prisma: PrismaClient;
  let prismaService: PrismaService;
  let payments: BillingPaymentKernel;
  let accounting: BillingAccountingKernel;
  let admin: ResolveBillingPaymentHandler;
  const user = (name: string) => ({
    id: `payment-${name}-${randomUUID()}`,
    email: `payment-${name}-${randomUUID()}@test.invalid`,
    passwordHash: "test",
    emailVerified: true,
    failedLoginCount: 0,
  });

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    // Exercise deployed migrations, including retirement guards, without resetting schema.
    await ensureMigratedSchema();
    prisma = new PrismaClient({ adapter: new PrismaPg(TEST_DATABASE_URL) });
    await prisma.$connect();
    // Share and close the test-owned service pool instead of leaving hidden connections alive.
    prismaService = new PrismaService();
    const transaction = new PrismaBillingTransaction(prismaService);
    accounting = new BillingAccountingKernel(transaction);
    payments = new BillingPaymentKernel(transaction, accounting);
    admin = new ResolveBillingPaymentHandler(transaction, accounting);
  });
  beforeEach(async () => {
    await prisma.modelUsageReceipt.deleteMany({
      where: { recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY },
    });
    await prisma.creditLedgerEntry.deleteMany();
    await prisma.paymentTransaction.deleteMany();
    await prisma.billingOrder.deleteMany();
    await prisma.billingWallet.deleteMany();
    await prisma.user.deleteMany({
      where: { email: { endsWith: "@test.invalid" } },
    });
  });
  afterAll(async () => {
    await prismaService?.$disconnect();
    await prisma?.$disconnect();
  });

  async function setupOrder(
    status: BillingOrderStatus = BILLING_ORDER_STATUSES.PENDING_PAYMENT,
    expiresAt?: Date,
  ) {
    const a = user("owner");
    await prisma.user.create({ data: a });
    const wallet = await accounting.getOrCreateWallet(a.id);
    const order = await payments.createOrder({
      userId: a.id,
      paymentCode: `PAY-${randomUUID()}`,
      idempotencyKey: randomUUID(),
      amountMinorUnits: 100000n,
      creditUnits: 500n,
      expiresAt,
    });
    if (status !== BILLING_ORDER_STATUSES.PENDING_PAYMENT)
      await prisma.billingOrder.update({
        where: { id: order.id },
        data: { status },
      });
    return { a, wallet, order };
  }

  it("promotes one signed concurrent callback receipt and credits exactly once on worker replay", async () => {
    const { a, order } = await setupOrder();
    const secret = "s5-callback-test-secret";
    const service = new PrismaService();
    try {
      const ingress = new SePayWebhookIngressService(
        service,
        new OutboxRepository(service),
        {
          get: (key: string, fallback?: unknown) =>
            key === "sepay.webhookSecret" ? secret : fallback,
        } as ConfigService,
      );
      const providerTransactionId = `TX-S5-${randomUUID()}`;
      const timestamp = String(Math.floor(Date.now() / 1000));
      const rawBody = Buffer.from(
        JSON.stringify({
          id: providerTransactionId,
          transferAmount: "100000",
          transferType: "in",
          code: order.paymentCode,
        }),
      );
      const signature = `sha256=${createHmac("sha256", secret)
        .update(`${timestamp}.${rawBody.toString("utf8")}`)
        .digest("hex")}`;
      const input = {
        rawBody,
        timestamp,
        signature,
        now: new Date(Number(timestamp) * 1000),
      };
      // Real database locking must serialize two deliveries into one receipt and one outbox intent.
      const outboxBefore = await prisma.outboxMessage.count();
      const deliveries = await Promise.all([
        ingress.accept(input),
        ingress.accept(input),
      ]);
      expect(deliveries.filter((result) => !result.duplicate)).toHaveLength(1);
      const receipt = await prisma.paymentTransaction.findUniqueOrThrow({
        where: {
          provider_providerTransactionId: {
            provider: "SEPAY",
            providerTransactionId,
          },
        },
      });
      expect(receipt.processingComplete).toBe(false);
      expect(receipt.webhookEventId).toBe(receipt.id);
      expect(receipt.securityAcceptedAt).not.toBeNull();
      expect(await prisma.outboxMessage.count()).toBe(outboxBefore + 1);
      expect(
        await prisma.creditLedgerEntry.count({
          where: { billingOrderId: order.id },
        }),
      ).toBe(0);
      const first = await payments.reconcileAcceptedWebhook(receipt.id);
      const replay = await payments.reconcileAcceptedWebhook(receipt.id);
      expect(first?.id).toBe(receipt.id);
      expect(replay?.id).toBe(receipt.id);
      expect(
        await prisma.paymentTransaction.count({
          where: { providerTransactionId },
        }),
      ).toBe(1);
      const completed = await prisma.paymentTransaction.findUniqueOrThrow({
        where: { id: receipt.id },
      });
      expect(completed.processingComplete).toBe(true);
      expect(completed.integrityHash).toBe(receipt.integrityHash);
      expect(completed.processedAt).not.toBeNull();
      expect(
        await prisma.creditLedgerEntry.count({
          where: { billingOrderId: order.id },
        }),
      ).toBe(1);
      expect(
        (
          await prisma.billingWallet.findUniqueOrThrow({
            where: { userId: a.id },
          })
        ).availableCredits,
      ).toBe(500n);
    } finally {
      await service.$disconnect();
    }
  });

  it("credits a matched payment exactly once", async () => {
    const { a, order } = await setupOrder();
    const result = await payments.reconcilePayment({
      provider: "SEPAY",
      providerTransactionId: "TX-MATCH",
      paymentCode: order.paymentCode,
      amountMinorUnits: 100000n,
    });
    expect(result.reconciliationStatus).toBe("MATCHED");
    expect(result.reconciledAt).not.toBeNull();
    const audit = await prisma.auditEvent.findFirstOrThrow({
      where: {
        eventType: BILLING_AUDIT_EVENT_TYPES.reconciliationSettled,
        resourceId: result.id,
      },
    });
    expect(audit).toMatchObject({
      actorId: null,
      correlationId: "billing-reconcile:SEPAY:TX-MATCH",
    });
    expect(audit.payload).toMatchObject({
      actor: { id: null, type: AUDIT_ACTOR_TYPES.system },
      providerTransactionId: "TX-MATCH",
      billingOrderId: order.id,
      userId: a.id,
      afterPaymentStatus: "MATCHED",
      afterOrderStatus: "CREDITED",
    });
    expect(JSON.stringify(audit.payload)).not.toMatch(
      /rawBody|signature|webhookSecret|sanitizedPayload|bankAccountNumber/i,
    );
    expect(
      await prisma.creditLedgerEntry.count({
        where: { billingOrderId: order.id },
      }),
    ).toBe(1);
    expect(
      (
        await prisma.billingWallet.findUniqueOrThrow({
          where: { userId: a.id },
        })
      ).availableCredits,
    ).toBe(500n);
  });

  it("derives order idempotency from immutable request fields", async () => {
    const a = user("idempotency");
    await prisma.user.create({ data: a });
    const base = {
      userId: a.id,
      paymentCode: "PAY-IDEMPOTENT",
      idempotencyKey: "KEY-IDEMPOTENT",
      amountMinorUnits: 100000n,
      creditUnits: 500n,
    };
    const first = await payments.createOrder(base);
    expect((await payments.createOrder(base)).id).toBe(first.id);
    await expect(
      payments.createOrder({ ...base, amountMinorUnits: 200000n }),
    ).rejects.toThrow();
    await expect(
      payments.createOrder({ ...base, creditUnits: 1000n }),
    ).rejects.toThrow();
    await expect(
      payments.createOrder({ ...base, paymentCode: "PAY-IDEMPOTENT-2" }),
    ).rejects.toThrow();
    const other = user("idempotency-other");
    await prisma.user.create({ data: other });
    await expect(
      payments.createOrder({
        ...base,
        userId: other.id,
        paymentCode: "PAY-IDEMPOTENT-OTHER",
      }),
    ).resolves.toMatchObject({ userId: other.id });
  });

  it("serializes duplicate deliveries of one provider transaction", async () => {
    const { a, order } = await setupOrder();
    await Promise.allSettled(
      [1, 2].map(() =>
        payments.reconcilePayment({
          provider: "SEPAY",
          providerTransactionId: "TX-SAME",
          paymentCode: order.paymentCode,
          amountMinorUnits: 100000n,
        }),
      ),
    );
    expect(
      await prisma.paymentTransaction.count({
        where: { provider: "SEPAY", providerTransactionId: "TX-SAME" },
      }),
    ).toBe(1);
    expect(
      await prisma.paymentTransaction.count({
        where: { provider: "SEPAY", providerTransactionId: "TX-SAME" },
      }),
    ).toBe(1);
    expect(
      await prisma.creditLedgerEntry.count({
        where: { billingOrderId: order.id },
      }),
    ).toBe(1);
    expect(
      (
        await prisma.billingWallet.findUniqueOrThrow({
          where: { userId: a.id },
        })
      ).availableCredits,
    ).toBe(500n);
  });

  it("keeps a second real payment durable without double crediting", async () => {
    const { order } = await setupOrder();
    await Promise.allSettled(
      ["TX-A", "TX-B"].map((providerTransactionId) =>
        payments.reconcilePayment({
          provider: "SEPAY",
          providerTransactionId,
          paymentCode: order.paymentCode,
          amountMinorUnits: 100000n,
        }),
      ),
    );
    const rows = await prisma.paymentTransaction.findMany({
      where: { billingOrderId: order.id },
    });
    expect(rows).toHaveLength(2);
    expect(
      rows.filter((x) => x.reconciliationStatus === "MATCHED"),
    ).toHaveLength(1);
    expect(
      rows.filter((x) => x.reconciliationStatus === "DUPLICATE"),
    ).toHaveLength(1);
    expect(
      await prisma.creditLedgerEntry.count({
        where: { billingOrderId: order.id },
      }),
    ).toBe(1);
  });

  it("prevents a match-vs-mismatch race from creating orphan credit", async () => {
    const { a, order } = await setupOrder();
    await Promise.allSettled([
      payments.reconcilePayment({
        provider: "SEPAY",
        providerTransactionId: "TX-MATCH-RACE",
        paymentCode: order.paymentCode,
        amountMinorUnits: 100000n,
      }),
      payments.reconcilePayment({
        provider: "SEPAY",
        providerTransactionId: "TX-MISMATCH-RACE",
        paymentCode: order.paymentCode,
        amountMinorUnits: 90000n,
      }),
    ]);
    const persisted = await prisma.billingOrder.findUniqueOrThrow({
      where: { id: order.id },
    });
    const credits = await prisma.creditLedgerEntry.count({
      where: { billingOrderId: order.id },
    });
    expect(credits === 0 || credits === 1).toBe(true);
    if (persisted.status === "CREDITED") expect(credits).toBe(1);
    else expect(credits).toBe(0);
    if (persisted.status === "CREDITED")
      expect(
        (
          await prisma.billingWallet.findUniqueOrThrow({
            where: { userId: a.id },
          })
        ).availableCredits,
      ).toBe(500n);
  });

  it("does not credit late payments for expired or cancelled orders", async () => {
    for (const status of ["EXPIRED", "CANCELLED"] as const) {
      const { order } = await setupOrder(status);
      const result = await payments.reconcilePayment({
        provider: "SEPAY",
        providerTransactionId: `TX-${status}`,
        paymentCode: order.paymentCode,
        amountMinorUnits: 100000n,
      });
      expect(result.reconciliationStatus).toBe("NEEDS_REVIEW");
      expect(
        await prisma.creditLedgerEntry.count({
          where: { billingOrderId: order.id },
        }),
      ).toBe(0);
    }
  });

  it("keeps underpayment and overpayment pending reconciliation without credit", async () => {
    const cases = [
      {
        reason: PAYMENT_RECONCILIATION_REASONS.UNDERPAYMENT,
        amountMinorUnits: 90000n,
      },
      {
        reason: PAYMENT_RECONCILIATION_REASONS.OVERPAYMENT,
        amountMinorUnits: 110000n,
      },
    ] as const;
    for (const scenario of cases) {
      const { order } = await setupOrder();
      const result = await payments.reconcilePayment({
        provider: "SEPAY",
        providerTransactionId: `TX-${scenario.reason}`,
        paymentCode: order.paymentCode,
        amountMinorUnits: scenario.amountMinorUnits,
      });
      expect(result.reconciliationStatus).toBe(
        PAYMENT_RECONCILIATION_STATUSES.AMOUNT_MISMATCH,
      );
      expect(result.reconciliationReason).toBe(scenario.reason);
      expect(
        (
          await prisma.billingOrder.findUniqueOrThrow({
            where: { id: order.id },
          })
        ).status,
      ).toBe(BILLING_ORDER_STATUSES.PENDING_RECONCILIATION);
      expect(
        await prisma.creditLedgerEntry.count({
          where: { billingOrderId: order.id },
        }),
      ).toBe(0);
    }
  });

  it("keeps unmatched inbound payments pending review without assigning an owner", async () => {
    const result = await payments.reconcilePayment({
      provider: "SEPAY",
      providerTransactionId: "TX-UNMATCHED-OWNER",
      paymentCode: "UNKNOWN-ACCOUNT-CODE",
      amountMinorUnits: 100000n,
      transferDirection: BILLING_TRANSFER_DIRECTIONS.inbound,
    });
    expect(result.reconciliationStatus).toBe(
      PAYMENT_RECONCILIATION_STATUSES.UNMATCHED,
    );
    expect(result.userId).toBeNull();
    expect(result.billingOrderId).toBeNull();
    expect(await prisma.creditLedgerEntry.count()).toBe(0);
  });

  it("does not reconcile outgoing transfers into prepaid credit", async () => {
    const { order } = await setupOrder();
    const result = await payments.reconcilePayment({
      provider: "SEPAY",
      providerTransactionId: "TX-OUTGOING-TRANSFER",
      paymentCode: order.paymentCode,
      amountMinorUnits: 100000n,
      transferDirection: BILLING_TRANSFER_DIRECTIONS.outbound,
    });
    expect(result.reconciliationStatus).toBe(
      PAYMENT_RECONCILIATION_STATUSES.NEEDS_REVIEW,
    );
    expect(result.reconciliationReason).toBe(
      PAYMENT_RECONCILIATION_REASONS.INBOUND_REQUIRED,
    );
    expect(
      await prisma.creditLedgerEntry.count({
        where: { billingOrderId: order.id },
      }),
    ).toBe(0);
  });

  it("expires an unread pending order at the settlement boundary", async () => {
    const { order } = await setupOrder(
      "PENDING_PAYMENT",
      new Date(Date.now() - 1_000),
    );
    const result = await payments.reconcilePayment({
      provider: "SEPAY",
      providerTransactionId: "TX-EXPIRED-UNREAD",
      paymentCode: order.paymentCode,
      amountMinorUnits: 100000n,
      correlationId: "corr-expired-settlement",
    });
    expect(result.reconciliationStatus).toBe("NEEDS_REVIEW");
    expect(
      (await prisma.billingOrder.findUniqueOrThrow({ where: { id: order.id } }))
        .status,
    ).toBe("EXPIRED");
    expect(
      await prisma.creditLedgerEntry.count({
        where: { billingOrderId: order.id },
      }),
    ).toBe(0);
    expect(
      await prisma.auditEvent.findMany({
        where: {
          eventType: BILLING_AUDIT_EVENT_TYPES.orderExpired,
          resourceId: order.id,
        },
        select: { actorId: true, correlationId: true },
      }),
    ).toEqual([{ actorId: null, correlationId: "corr-expired-settlement" }]);
  });

  it("rebuilds the ledger projection independently for each user account", async () => {
    const ownerA = await setupOrder();
    const ownerB = await setupOrder();
    await accounting.appendLedger({
      userId: ownerA.a.id,
      walletId: ownerA.wallet.id,
      deltaCredits: 100n,
      idempotencyKey: "projection-user-a-credit",
      source: "TEST",
    });
    await accounting.appendLedger({
      userId: ownerB.a.id,
      walletId: ownerB.wallet.id,
      deltaCredits: 200n,
      idempotencyKey: "projection-user-b-credit",
      source: "TEST",
    });
    // Each shared wallet projects its own ledger with no per-assessment holds.
    const [projectionA, projectionB] = await Promise.all([
      accounting.rebuildProjection(ownerA.a.id),
      accounting.rebuildProjection(ownerB.a.id),
    ]);
    expect(projectionA).toEqual({
      ledgerBalance: 100n,
      availableBalance: 100n,
      reservedBalance: 0n,
    });
    expect(projectionB).toEqual({
      ledgerBalance: 200n,
      availableBalance: 200n,
      reservedBalance: 0n,
    });
    expect(
      await prisma.creditLedgerEntry.count({ where: { userId: ownerA.a.id } }),
    ).toBe(1);
    expect(
      await prisma.creditLedgerEntry.count({ where: { userId: ownerB.a.id } }),
    ).toBe(1);
  });

  it("allows an Admin to resolve an unmatched exact payment into the selected order owner", async () => {
    const { a, order } = await setupOrder();
    const payment = await payments.reconcilePayment({
      provider: "SEPAY",
      providerTransactionId: "TX-MANUAL-EXACT",
      paymentCode: "UNKNOWN-MANUAL",
      amountMinorUnits: 100000n,
      transferDirection: "IN",
    });

    const resolved = await admin.execute(
      new ResolveBillingPaymentCommand({
        paymentId: payment.id,
        billingOrderId: order.id,
        expectedVersion: 0,
        rationale: "Verified bank statement and customer order ownership",
        actorId: "admin-1",
        correlationId: "corr-manual-exact",
      }),
    );

    expect(resolved.status).toBe("MATCHED");
    expect(
      await prisma.creditLedgerEntry.count({
        where: { billingOrderId: order.id },
      }),
    ).toBe(1);
    expect(
      (
        await prisma.billingWallet.findUniqueOrThrow({
          where: { userId: a.id },
        })
      ).availableCredits,
    ).toBe(500n);
  });

  it("replays an accepted reconciliation work item without a second financial effect", async () => {
    const { order } = await setupOrder();
    // Seed the durable pending ingress row before exercising the real worker reconciliation.
    const eventId = randomUUID();
    const event = await prisma.paymentTransaction.create({
      data: {
        id: eventId,
        webhookEventId: eventId,
        amountMinorUnits: 100000n,
        processingComplete: false,
        provider: "SEPAY",
        providerTransactionId: "TX-ACCEPTED-REPLAY",
        securityAcceptedAt: new Date(),
        sanitizedPayload: {
          providerTransactionId: "TX-ACCEPTED-REPLAY",
          paymentCode: order.paymentCode,
          amountMinorUnits: "100000",
          transferDirection: "IN",
        },
      },
    });

    const first = await payments.reconcileAcceptedWebhook(event.id);
    const second = await payments.reconcileAcceptedWebhook(event.id);

    expect(first?.reconciliationStatus).toBe("MATCHED");
    expect(second?.reconciliationStatus).toBe("MATCHED");
    expect(
      await prisma.creditLedgerEntry.count({
        where: { billingOrderId: order.id },
      }),
    ).toBe(1);
    expect(
      (
        await prisma.paymentTransaction.findUniqueOrThrow({
          where: { id: event.id },
        })
      ).processedAt,
    ).not.toBeNull();
  });

  it("rejects a stale concurrent Admin decision and never double credits", async () => {
    const { order } = await setupOrder();
    const payment = await payments.reconcilePayment({
      provider: "SEPAY",
      providerTransactionId: "TX-MANUAL-RACE",
      paymentCode: "UNKNOWN-MANUAL-RACE",
      amountMinorUnits: 100000n,
      transferDirection: "IN",
    });
    const results = await Promise.allSettled(
      ["admin-a", "admin-b"].map((actorId) =>
        admin.execute(
          new ResolveBillingPaymentCommand({
            paymentId: payment.id,
            billingOrderId: order.id,
            expectedVersion: 0,
            rationale: "Verified ownership before manual resolution",
            actorId,
            correlationId: `corr-${actorId}`,
          }),
        ),
      ),
    );

    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    expect(
      await prisma.creditLedgerEntry.count({
        where: { billingOrderId: order.id },
      }),
    ).toBe(1);
  });

  it("cannot resolve a payment into another user's order", async () => {
    const { order } = await setupOrder();
    const other = await setupOrder();
    const payment = await payments.reconcilePayment({
      provider: "SEPAY",
      providerTransactionId: "TX-MANUAL-CROSS-ACCOUNT",
      paymentCode: order.paymentCode,
      amountMinorUnits: 90000n,
      transferDirection: "IN",
    });

    await expect(
      admin.execute(
        new ResolveBillingPaymentCommand({
          paymentId: payment.id,
          billingOrderId: other.order.id,
          expectedVersion: 0,
          rationale: "Attempted cross-account reassignment",
          actorId: "admin-unsafe",
          correlationId: "corr-cross-account",
        }),
      ),
    ).rejects.toThrow("BILLING_RECONCILIATION_OWNERSHIP_CONFLICT");
    expect(
      await prisma.creditLedgerEntry.count({
        where: { billingOrderId: order.id },
      }),
    ).toBe(0);
    expect(
      await prisma.creditLedgerEntry.count({
        where: { billingOrderId: other.order.id },
      }),
    ).toBe(0);
  });
});
