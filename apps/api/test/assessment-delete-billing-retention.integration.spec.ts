import { MODEL_USAGE_RECORD_KINDS } from "@lcsp/contracts/billing";
// Seed observations through the same adapter used by production.
import { createTelemetryFixture } from "./support/usage-telemetry-fixture.js";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  AdmissionFundingPrincipal,
  AdmissionState,
  PrismaClient,
} from "@prisma/client";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "@jest/globals";
import { randomUUID } from "node:crypto";

import { BillingAccountingKernel } from "../src/modules/billing/application/shared/billing-accounting.kernel.js";
import { PrismaBillingTransaction } from "../src/modules/billing/infrastructure/persistence/prisma-billing-transaction.js";
import { PrismaService } from "../src/infrastructure/prisma/prisma.service.js";
import { PrismaAssessmentBillingRetention } from "../src/modules/assessment/infrastructure/billing/prisma-assessment-billing-retention.js";
import {
  TEST_DATABASE_URL,
  ensureMigratedSchema,
} from "./support/auth-workspace-test-helpers.js";

describe("assessment delete billing retention", () => {
  let prisma: PrismaClient;
  let billingPrisma: PrismaService;
  let accounting: BillingAccountingKernel;
  let retention: PrismaAssessmentBillingRetention;
  const id = () => randomUUID();

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    // Exercise deployed migrations, including retirement guards, without resetting schema.
    await ensureMigratedSchema();
    prisma = new PrismaClient({ adapter: new PrismaPg(TEST_DATABASE_URL) });
    await prisma.$connect();
    billingPrisma = new PrismaService();
    accounting = new BillingAccountingKernel(
      new PrismaBillingTransaction(billingPrisma),
    );
    retention = new PrismaAssessmentBillingRetention();
  }, 30_000);

  beforeEach(async () => {
    await prisma.modelUsageReceipt.deleteMany({
      where: { recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY },
    });
    await prisma.creditLedgerEntry.deleteMany();
    await prisma.assessment.deleteMany();
    await prisma.billingWallet.deleteMany();
    await prisma.user.deleteMany({
      where: { email: { endsWith: "@retention.test" } },
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
    await billingPrisma?.$disconnect();
  });

  async function fixture() {
    const user = {
      id: `retention-${id()}`,
      email: `${id()}@retention.test`,
      passwordHash: "test",
      emailVerified: true,
      failedLoginCount: 0,
    };
    await prisma.user.create({ data: user });
    const wallet = await accounting.getOrCreateWallet(user.id);
    await accounting.appendLedger({
      userId: user.id,
      walletId: wallet.id,
      deltaCredits: 500n,
      idempotencyKey: `retention-seed-${id()}`,
      source: "TEST",
    });
    const assessmentId = `assessment-${id()}`;
    await prisma.assessment.create({
      data: { id: assessmentId, ownerId: user.id, name: "Deletable" },
    });
    // Shared-wallet usage is retained without an assessment allocation or refund.
    const usage = await createTelemetryFixture(prisma, {
      data: {
        userId: user.id,
        assessmentId,
        provider: "test",
        model: "fixture",
        invocationId: id(),
        inputTokens: 10n,
      },
    });
    return { user, wallet, assessmentId, usage };
  }

  it("deletes without refunding or duplicating shared-wallet credit", async () => {
    const f = await fixture();
    await billingPrisma.$transaction(async (tx) => {
      await retention.detachAssessment(f.assessmentId, tx);
      await tx.assessment.delete({ where: { id: f.assessmentId } });
    });
    expect(
      await prisma.billingWallet.findUniqueOrThrow({
        where: { id: f.wallet.id },
      }),
    ).toMatchObject({ availableCredits: 500n, reservedCredits: 0n });
    expect(
      await prisma.creditLedgerEntry.count({
        where: { walletId: f.wallet.id },
      }),
    ).toBe(1);
  });

  it("keeps usage history and lets the assessment be deleted", async () => {
    const f = await fixture();
    await billingPrisma.$transaction(async (tx) => {
      await retention.detachAssessment(f.assessmentId, tx);
      await tx.assessment.delete({ where: { id: f.assessmentId } });
    });
    expect(
      await prisma.assessment.findUnique({ where: { id: f.assessmentId } }),
    ).toBeNull();
    expect(
      await prisma.modelUsageReceipt.findFirstOrThrow({
        where: {
          recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY,
          telemetryEventId: f.usage.id,
        },
      }),
    ).toMatchObject({
      assessmentId: null,
      inputTokens: 10n,
      userId: f.user.id,
    });
  });

  it("refuses to delete the assessment while a billing record still points at it", async () => {
    const f = await fixture();

    await expect(
      prisma.assessment.delete({ where: { id: f.assessmentId } }),
    ).rejects.toThrow();

    expect(
      await prisma.assessment.findUnique({ where: { id: f.assessmentId } }),
    ).not.toBeNull();
  });

  // Deleting an assessment must detach admissions while preserving financial history.
  it("detaches assessment admissions and closes only unused provider authority", async () => {
    const f = await fixture();
    const admissionIds = [id(), id()];
    try {
      await prisma.billableInvocationAdmission.createMany({
        data: admissionIds.map((admissionId, index) => ({
          id: admissionId,
          invocationId: admissionId,
          admissionRequestId: admissionId,
          requestFingerprint: admissionId,
          logicalOperationId: admissionId,
          fundingPrincipal: AdmissionFundingPrincipal.CUSTOMER_WALLET,
          userId: f.user.id,
          walletId: f.wallet.id,
          assessmentId: f.assessmentId,
          runId: id(),
          executionLeaseToken: id(),
          agentRole: "assessment-root",
          operationType: "ASSESSMENT",
          requestedModel: "fixture",
          resolvedProvider: "test",
          resolvedModel: "fixture",
          runtimePolicyVersion: "fixture",
          appliedMaxOutputTokens: 50,
          maximumExposureMicrocredits: 50n,
          initialExposureMicrocredits: 50n,
          capabilityDigest: admissionId,
          expiresAt: new Date(Date.now() + 60_000),
          correlationId: id(),
          state: index === 0 ? AdmissionState.ADMITTED : AdmissionState.SETTLED,
          chargedMicrocredits: index === 0 ? null : 5n,
        })),
      });
      await billingPrisma.$transaction(async (tx) => {
        await retention.detachAssessment(f.assessmentId, tx);
        await tx.assessment.delete({ where: { id: f.assessmentId } });
      });
      const admissions = await prisma.billableInvocationAdmission.findMany({
        where: { id: { in: admissionIds } },
      });
      expect(admissions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: admissionIds[0],
            assessmentId: null,
            state: AdmissionState.CONFIRMED_NO_USAGE,
            maximumExposureMicrocredits: 0n,
          }),
          expect.objectContaining({
            id: admissionIds[1],
            assessmentId: null,
            state: AdmissionState.SETTLED,
            chargedMicrocredits: 5n,
          }),
        ]),
      );
      expect(
        await prisma.billingWallet.findUniqueOrThrow({
          where: { id: f.wallet.id },
        }),
      ).toMatchObject({ availableCredits: 500n, reservedCredits: 0n });
    } finally {
      await prisma.billableInvocationAdmission.deleteMany({
        where: { id: { in: admissionIds } },
      });
    }
  });

  it("blocks owner transfer while a durable deletion fence exists", async () => {
    const f = await fixture();
    const replacementOwner = await prisma.user.create({
      data: {
        id: `retention-${id()}`,
        email: `${id()}@retention.test`,
        passwordHash: "test",
        emailVerified: true,
        failedLoginCount: 0,
      },
    });
    await prisma.assessmentDeletionFence.create({
      data: {
        assessmentId: f.assessmentId,
        ownerId: f.user.id,
        token: id(),
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });

    // The composite FK is the durable security boundary used while external
    // cleanup runs without a long-lived database transaction.
    await expect(
      prisma.assessment.update({
        where: { id: f.assessmentId },
        data: { ownerId: replacementOwner.id },
      }),
    ).rejects.toMatchObject({ code: "P2003" });

    // Once the cleanup claim is explicitly removed, ordinary ownership update
    // semantics resume; the fence itself is what enforces immutability.
    await prisma.assessmentDeletionFence.delete({
      where: { assessmentId: f.assessmentId },
    });
    await expect(
      prisma.assessment.update({
        where: { id: f.assessmentId },
        data: { ownerId: replacementOwner.id },
      }),
    ).resolves.toMatchObject({ ownerId: replacementOwner.id });
  });
});
