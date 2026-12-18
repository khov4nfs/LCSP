import { RULE_SET_PREPARATION_SYSTEM_ACTOR } from "@lcsp/contracts/compliance-rule-set";
import { describe, expect, it, jest } from "@jest/globals";
import { AUTH_ACCOUNT_STATUSES, AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  ADMISSION_FUNDING_PRINCIPALS,
  ADMISSION_STATES,
  BILLING_ACTIONS,
  BILLING_ERROR_CODES,
  BILLING_ROLLOUT_MODES,
  MODEL_PRICING_SCOPES,
  MODEL_USAGE_DEBIT_MODES,
  PROVIDER_COMPLETION_STATES,
  RECONCILIATION_CASE_STATES,
  RECONCILIATION_DECISION_ACTIONS,
  TOKEN_BUCKET_POLICIES,
  type BillableInvocationAdmissionRequest,
} from "@lcsp/contracts/billing";
// Capability hashing and signing run only in the Node billing path.
import { deriveAdmissionCapabilityDigest } from "@lcsp/contracts/billing/server";
import type { ConfigService } from "@nestjs/config";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import {
  ModelPricingIncompleteRatesError,
  ModelPricingNoCoverageError,
} from "../../domain/billing.errors.js";
import type { ModelPricingRepositoryPort } from "../../domain/repositories/model-pricing.port.js";
import type { BillingRolloutAuthorityService } from "../shared/billing-rollout-authority.service.js";
import type { ModelPricingCalculatorService } from "../shared/model-pricing-calculator.service.js";
import { DecideBillingReconciliationCaseCommand } from "./decide-billing-reconciliation-case/decide-billing-reconciliation-case.command.js";
import { DecideBillingReconciliationCaseHandler } from "./decide-billing-reconciliation-case/decide-billing-reconciliation-case.handler.js";
import { RequestBillableInvocationAdmissionCommand } from "./request-billable-invocation-admission/request-billable-invocation-admission.command.js";
import { RequestBillableInvocationAdmissionHandler } from "./request-billable-invocation-admission/request-billable-invocation-admission.handler.js";
import { SettleBillableInvocationUsageCommand } from "./settle-billable-invocation-usage/settle-billable-invocation-usage.command.js";
import { SettleBillableInvocationUsageHandler } from "./settle-billable-invocation-usage/settle-billable-invocation-usage.handler.js";

const activeAuthority = {
  getActiveRolloutAuthority: () => ({
    rolloutMode: BILLING_ROLLOUT_MODES.DEBIT_ENABLED,
    debitMode: MODEL_USAGE_DEBIT_MODES.ON,
  }),
} as unknown as BillingRolloutAuthorityService;
const now = new Date("2026-12-01T00:00:00Z");
const capability = "test-capability-token-for-admin-metering";
const rates = {
  input: 3_000_000n,
  output: 15_000_000n,
  cachedInputPolicy: TOKEN_BUCKET_POLICIES.unsupported,
  reasoningPolicy: TOKEN_BUCKET_POLICIES.unsupported,
  cacheWritePolicy: TOKEN_BUCKET_POLICIES.unsupported,
};

function resolved<T>(value: T) {
  return jest.fn<(...args: unknown[]) => Promise<T>>().mockResolvedValue(value);
}

function admissionFixture() {
  const payload: BillableInvocationAdmissionRequest = {
    admissionRequestId: "request",
    logicalOperationId: "operation",
    attemptOrdinal: 1,
    preparationRunId: "preparation",
    runId: "preparation",
    agentRole: "rule-set-preparation",
    operationType: "PREPARATION",
    requestedProvider: "anthropic",
    requestedModel: "claude-sonnet-4-6",
    inputTokensUpperBound: 100,
    outputTokensUpperBound: 100,
  };
  const create = jest
    .fn<
      (args: {
        data: Record<string, unknown>;
      }) => Promise<Record<string, unknown>>
    >()
    .mockImplementation(({ data }) =>
      Promise.resolve({ id: "admission", ...data }),
    );
  const tx = {
    $executeRaw: resolved(1),
    $queryRaw: resolved([
      {
        id: "wallet",
        availableCredits: 100n,
        balanceMicrocredits: 100_000_000n,
        accountingUnitVersion: 2,
      },
    ]),
    ruleSetPreparationRun: {
      findUnique: resolved({ requestedBy: "owner" }),
    },
    assessment: { findUnique: resolved({ ownerId: "owner" }) },
    assessmentRuntime: {
      findUnique: resolved({
        leaseToken: "lease",
        leaseExpiresAt: new Date(now.getTime() + 60_000),
        currentExecutionId: "assessment-run",
      }),
    },
    user: {
      findUnique: resolved<{ role: string; accessStatus: string }>({
        role: AUTH_USER_ROLES.admin,
        accessStatus: AUTH_ACCOUNT_STATUSES.active,
      }),
    },
    billableInvocationAdmission: {
      findMany: resolved<
        { id: string; attemptOrdinal: number; state: string }[]
      >([]),
      updateMany: resolved({ count: 0 }),
      count: resolved(0),
      create,
    },
  };
  const findUnique = resolved<Record<string, unknown> | null>(null);
  const prisma = {
    billableInvocationAdmission: { findUnique },
    $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
  };
  const resolveEffectiveTariff = jest.fn().mockReturnValue({
    snapshotId: "tariff",
    assignmentId: "assignment",
    scope: MODEL_PRICING_SCOPES.exactModel,
    ratesMicrocreditsPerMillion: rates,
  });
  const calculator = {
    resolveEffectiveTariff,
    calculateMaximumExposure: jest.fn().mockReturnValue(1800n),
  };
  const handler = new RequestBillableInvocationAdmissionHandler(
    prisma as unknown as PrismaService,
    {
      get: () => "test-only-dedicated-admission-master-key",
    } as unknown as ConfigService,
    {
      getDbUtcNow: resolved(now),
      listActiveAssignmentsAt: resolved([]),
    } as unknown as ModelPricingRepositoryPort,
    calculator as unknown as ModelPricingCalculatorService,
    activeAuthority,
  );
  return { payload, tx, findUnique, calculator, handler };
}

describe("Platform sponsorship without a separate policy table", () => {
  it("pins the shared published tariff for a server-owned run without allocating a customer wallet", async () => {
    const { handler, payload, tx } = admissionFixture();
    tx.ruleSetPreparationRun.findUnique.mockResolvedValue({
      requestedBy: RULE_SET_PREPARATION_SYSTEM_ACTOR,
    });
    // The old separate lookup returns no policy; the run and published tariff are sufficient in the simplified flow.
    const legacyLookup = resolved(null);
    Object.assign(tx, {
      platformSponsorshipPolicySnapshot: { findFirst: legacyLookup },
    });
    const result = await handler.execute(
      new RequestBillableInvocationAdmissionCommand(payload),
    );
    expect(result.data).toMatchObject({
      fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED,
      tariffSnapshotId: "tariff",
      sponsorshipPolicySnapshotId: null,
    });
    expect(tx.billableInvocationAdmission.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        walletId: null,
        userId: null,
        tariffSnapshotId: "tariff",
        maximumExposureMicrocredits: 1800n,
      }),
    });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(legacyLookup).not.toHaveBeenCalled();
  });
});

describe("Admin admission authority", () => {
  it.each([true, false])(
    "meters an active preparation owner without a wallet, priced=%s",
    async (priced) => {
      const { handler, payload, tx, calculator, findUnique } =
        admissionFixture();
      if (!priced) {
        calculator.resolveEffectiveTariff.mockImplementation(() => {
          throw new ModelPricingNoCoverageError("no applicable tariff");
        });
      }
      const command = new RequestBillableInvocationAdmissionCommand(payload);
      const first = await handler.execute(command);
      expect(first.data).toMatchObject({
        fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.ADMIN_METERED,
        debitMode: MODEL_USAGE_DEBIT_MODES.OFF,
        tariffSnapshotId: priced ? "tariff" : null,
        maximumExposureMicrocredits: priced ? "1800" : "0",
      });
      expect(tx.billableInvocationAdmission.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: "owner",
          walletId: null,
          fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.ADMIN_METERED,
        }),
      });
      expect(tx.$queryRaw).not.toHaveBeenCalled();
      expect(tx.billableInvocationAdmission.count).not.toHaveBeenCalled();

      const persisted = tx.billableInvocationAdmission.create.mock.calls[0][0];
      findUnique.mockResolvedValue({ id: "admission", ...persisted.data });
      const replay = await handler.execute(command);
      expect(replay.isReplay).toBe(true);
      expect(replay.data).toEqual(first.data);
      expect(tx.billableInvocationAdmission.create).toHaveBeenCalledTimes(1);
    },
  );

  it("derives admin exemption from the persisted assessment owner and valid lease", async () => {
    const { handler, payload, tx } = admissionFixture();
    const result = await handler.execute(
      new RequestBillableInvocationAdmissionCommand({
        ...payload,
        preparationRunId: undefined,
        assessmentId: "assessment",
        runId: "assessment-run",
        executionLeaseToken: "lease",
      }),
    );
    expect(result.data.fundingPrincipal).toBe(
      ADMISSION_FUNDING_PRINCIPALS.ADMIN_METERED,
    );
    expect(tx.user.findUnique).toHaveBeenCalledWith({
      where: { id: "owner" },
      select: { role: true, accessStatus: true },
    });
    expect(tx.ruleSetPreparationRun.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    [AUTH_USER_ROLES.customer, AUTH_ACCOUNT_STATUSES.active],
    [AUTH_USER_ROLES.admin, AUTH_ACCOUNT_STATUSES.suspended],
  ])("does not exempt role=%s status=%s", async (role, accessStatus) => {
    const { handler, payload, tx, calculator } = admissionFixture();
    tx.user.findUnique.mockResolvedValue({ role, accessStatus });
    calculator.resolveEffectiveTariff.mockImplementation(() => {
      throw new ModelPricingNoCoverageError("no applicable tariff");
    });
    await expect(
      handler.execute(new RequestBillableInvocationAdmissionCommand(payload)),
    ).rejects.toMatchObject({
      status: 422,
      response: {
        problem: { code: BILLING_ERROR_CODES.modelPricingNoCoverage },
      },
    });
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.billableInvocationAdmission.create).not.toHaveBeenCalled();
  });

  it.each([
    [
      ADMISSION_STATES.CONFIRMED_NO_USAGE,
      1,
      BILLING_ERROR_CODES.idempotencyConflict,
    ],
    [ADMISSION_STATES.IN_FLIGHT, 2, BILLING_ERROR_CODES.concurrencyConflict],
    [ADMISSION_STATES.SETTLED, 2, BILLING_ERROR_CODES.admissionAlreadySettled],
  ] as const)(
    "rejects redispatch after %s with ordinal %s",
    async (state, attemptOrdinal, code) => {
      const { handler, payload, tx } = admissionFixture();
      const previous = process.env.LCSP_DEV_ALLOW_RESAMPLE_AFTER_SETTLE;
      delete process.env.LCSP_DEV_ALLOW_RESAMPLE_AFTER_SETTLE;
      try {
        tx.billableInvocationAdmission.findMany.mockResolvedValue([
          { id: "prior", attemptOrdinal: 1, state },
        ]);
        await expect(
          handler.execute(
            new RequestBillableInvocationAdmissionCommand({
              ...payload,
              attemptOrdinal,
            }),
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: { problem: { code } },
        });
        expect(tx.billableInvocationAdmission.create).not.toHaveBeenCalled();
      } finally {
        if (previous === undefined) {
          delete process.env.LCSP_DEV_ALLOW_RESAMPLE_AFTER_SETTLE;
        } else {
          process.env.LCSP_DEV_ALLOW_RESAMPLE_AFTER_SETTLE = previous;
        }
      }
    },
  );

  it("propagates unexpected pricing errors without issuing a capability", async () => {
    const { handler, payload, tx, calculator } = admissionFixture();
    calculator.resolveEffectiveTariff.mockImplementation(() => {
      throw new Error("pricing store unavailable");
    });
    await expect(
      handler.execute(new RequestBillableInvocationAdmissionCommand(payload)),
    ).rejects.toThrow("pricing store unavailable");
    expect(tx.billableInvocationAdmission.create).not.toHaveBeenCalled();
  });
});

function settlementFixture(priced: boolean) {
  const admission = {
    id: "admission",
    invocationId: "invocation",
    logicalOperationId: "operation",
    attemptOrdinal: 3,
    userId: "owner",
    walletId: null,
    capabilityDigest: deriveAdmissionCapabilityDigest(capability),
    fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.ADMIN_METERED,
    state: ADMISSION_STATES.IN_FLIGHT as string,
    debitMode: MODEL_USAGE_DEBIT_MODES.OFF,
    rolloutMode: BILLING_ROLLOUT_MODES.DEBIT_ENABLED,
    resolvedProvider: "anthropic",
    operationType: "PREPARATION",
    runtimePolicyVersion: "WP8_PILOT_V1",
    tariffSnapshotId: priced ? "tariff" : null,
    sponsorshipPolicySnapshotId: null,
    maximumExposureMicrocredits: 1800n,
  };
  const tx = {
    $executeRaw: resolved(1),
    $queryRaw: resolved<
      Array<{ id: string; state: string; reconciliationState?: string }>
    >([{ id: admission.id, state: admission.state }]),
    customerModelTariffSnapshot: {
      findUnique: resolved({
        inputMicrocreditsPerMillion: rates.input,
        outputMicrocreditsPerMillion: rates.output,
        reasoningPolicy: rates.reasoningPolicy,
        cachedInputPolicy: rates.cachedInputPolicy,
        cacheWritePolicy: rates.cacheWritePolicy,
      }),
    },
    modelUsageReceipt: {
      create: resolved({}),
      findUnique: resolved<Record<string, unknown> | null>(null),
    },
    billableInvocationAdmission: {
      update: resolved({}),
      findMany: resolved([]),
      findUniqueOrThrow: resolved(admission),
    },
    auditEvent: { create: resolved({}) },
    billingWallet: { update: resolved({}) },
    creditLedgerEntry: { create: resolved({}) },
    outboxMessage: { create: resolved({}) },
  };
  const prisma = {
    billableInvocationAdmission: { findUnique: resolved(admission) },
    $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
  };
  const calculator = {
    calculateCharge: jest.fn().mockReturnValue({ chargeMicrocredits: 900n }),
  };
  const handler = new SettleBillableInvocationUsageHandler(
    prisma as unknown as PrismaService,
    calculator as unknown as ModelPricingCalculatorService,
    activeAuthority,
  );
  const payload = {
    admissionId: admission.id,
    invocationId: admission.invocationId,
    capabilityToken: capability,
    attemptOrdinal: 1,
    providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
    inputTokens: 100,
    outputTokens: 40,
    totalTokens: 140,
  };
  return { admission, tx, calculator, handler, payload };
}

describe("Inline legacy sponsorship settlement", () => {
  it("settles the rates preserved on admission without a policy-table lookup or customer debit", async () => {
    const { handler, admission, tx, payload, calculator } =
      settlementFixture(false);
    Object.assign(admission, {
      fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED,
      sponsorshipPolicySnapshotId: "legacy-policy",
      sponsorshipPolicy: {
        id: "legacy-policy",
        provider: "anthropic",
        resolvedModel: "model",
        inputMicrocreditsPerMillion: "3000000",
        outputMicrocreditsPerMillion: "15000000",
      },
      resolvedModel: "model",
    });
    const legacyLookup = resolved(null);
    Object.assign(tx, {
      platformSponsorshipPolicySnapshot: { findUnique: legacyLookup },
    });
    const result = await handler.execute(
      new SettleBillableInvocationUsageCommand(payload),
    );
    expect(result).toMatchObject({
      settled: true,
      calculatedMicrocredits: "900",
      debitedMicrocredits: "0",
      chargedMicrocredits: "0",
    });
    expect(calculator.calculateCharge).toHaveBeenCalledWith(
      expect.objectContaining({
        ratesMicrocreditsPerMillion: expect.objectContaining({
          input: 3000000n,
          output: 15000000n,
        }),
      }),
    );
    expect(legacyLookup).not.toHaveBeenCalled();
    expect(tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    expect(tx.billingWallet.update).not.toHaveBeenCalled();
  });
});

describe("Admin settlement authority", () => {
  it.each(["priced", "unpriced", "unsupported-bucket", "incomplete-rates"])(
    "retains confirmed usage and zero debit: %s",
    async (mode) => {
      const { tx, handler, calculator, admission, payload } = settlementFixture(
        mode !== "unpriced",
      );
      if (mode === "incomplete-rates") {
        calculator.calculateCharge.mockImplementation(() => {
          throw new ModelPricingIncompleteRatesError("incomplete rates");
        });
      }
      const command = new SettleBillableInvocationUsageCommand({
        ...payload,
        ...(mode === "unsupported-bucket" ? { cachedInputTokens: 10 } : {}),
      });
      // An unpriced auxiliary bucket no longer discards the remaining valid cost calculation.
      const expectedCost =
        mode === "priced" || mode === "unsupported-bucket" ? 900n : null;
      const result = await handler.execute(command);
      expect(result).toMatchObject({
        settled: true,
        slotReleased: true,
        debitMode: MODEL_USAGE_DEBIT_MODES.OFF,
        calculatedMicrocredits: expectedCost?.toString() ?? null,
        debitedMicrocredits: "0",
        chargedMicrocredits: "0",
        paymentRequired: false,
      });
      expect(tx.modelUsageReceipt.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          inputTokens: 100n,
          outputTokens: 40n,
          calculatedMicrocredits: expectedCost,
          debitedMicrocredits: 0n,
        }),
      });
      // Settlement changes admission state without manufacturing an evaluation verdict.
      expect(tx.billableInvocationAdmission.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.not.objectContaining({
            outputEvaluation: expect.anything(),
          }),
        }),
      );
      expect(tx.auditEvent.create).toHaveBeenCalledTimes(1);
      expect(tx.billingWallet.update).not.toHaveBeenCalled();
      expect(tx.creditLedgerEntry.create).not.toHaveBeenCalled();
      expect(tx.outboxMessage.create).not.toHaveBeenCalled();
      expect(tx.billableInvocationAdmission.update).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            reconciliationState: expect.anything(),
          }),
        }),
      );

      const receipt = tx.modelUsageReceipt.create.mock.calls[0]?.[0] as {
        data: Record<string, unknown>;
      };
      admission.state = ADMISSION_STATES.SETTLED;
      tx.$queryRaw.mockResolvedValue([
        { id: admission.id, state: ADMISSION_STATES.SETTLED },
      ]);
      tx.modelUsageReceipt.findUnique.mockResolvedValue(receipt.data);
      expect(await handler.execute(command)).toEqual(result);
      expect(tx.modelUsageReceipt.create).toHaveBeenCalledTimes(1);
      await expect(
        handler.execute(
          new SettleBillableInvocationUsageCommand({
            ...command.payload,
            inputTokens: 101,
          }),
        ),
      ).rejects.toMatchObject({ status: 409 });
    },
  );

  it("pins the admission's server-issued attempt ordinal on the settled receipt", async () => {
    const { tx, handler, payload } = settlementFixture(true);
    await handler.execute(new SettleBillableInvocationUsageCommand(payload));
    expect(tx.modelUsageReceipt.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ attemptOrdinal: 3 }),
    });
  });

  it("releases completed admin usage pending evidence without a receipt", async () => {
    const { handler, payload, tx } = settlementFixture(false);
    const result = await handler.execute(
      new SettleBillableInvocationUsageCommand({
        ...payload,
        inputTokens: undefined,
      }),
    );
    expect(result).toMatchObject({
      settled: false,
      slotReleased: true,
      state: ADMISSION_STATES.USAGE_PENDING,
    });
    expect(tx.modelUsageReceipt.create).not.toHaveBeenCalled();
    expect(tx.billableInvocationAdmission.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reconciliationState: RECONCILIATION_CASE_STATES.EVIDENCE_PENDING,
        }),
      }),
    );
  });

  it("does not disguise a real pricing failure as an unpriced admin receipt", async () => {
    const { handler, payload, calculator, tx } = settlementFixture(true);
    calculator.calculateCharge.mockImplementation(() => {
      throw new Error("unexpected pricing failure");
    });
    await expect(
      handler.execute(new SettleBillableInvocationUsageCommand(payload)),
    ).rejects.toThrow("unexpected pricing failure");
    expect(tx.modelUsageReceipt.create).not.toHaveBeenCalled();
  });
});

it("locks the same wallet-free operation before reading an admin reconciliation admission", async () => {
  const tx = {
    $executeRaw: resolved(1),
    $queryRaw: resolved([]),
  };
  const prisma = {
    auditEvent: { findUnique: resolved(null) },
    billableInvocationAdmission: {
      findUnique: resolved({
        id: "admission",
        invocationId: "invocation",
        logicalOperationId: "operation",
        state: ADMISSION_STATES.OUTCOME_UNKNOWN,
        fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.ADMIN_METERED,
        walletId: null,
        reconciliationCaseId: "case",
        reconciliationState: RECONCILIATION_CASE_STATES.OPEN,
        reconciliationUpdatedAt: now,
        reconciliationData: {
          id: "case",
          caseId: "case",
          invocationId: "invocation",
          admissionId: "admission",
          state: RECONCILIATION_CASE_STATES.OPEN,
          provider: "anthropic",
          providerCorrelationId: "correlation",
          providerLogArtifactId: null,
          providerLogArchiveSha256: null,
          coverageStart: null,
          coverageEnd: null,
          resolvedAt: null,
          resolvedBy: null,
          auditRationale: null,
          conflictingPayload: null,
          conflictDetectedAt: null,
          version: 1,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        },
      }),
    },
    $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
  };
  const handler = new DecideBillingReconciliationCaseHandler(
    prisma as unknown as PrismaService,
  );
  await expect(
    handler.execute(
      new DecideBillingReconciliationCaseCommand(
        "case",
        {
          decision: RECONCILIATION_DECISION_ACTIONS.maintainExposure,
          auditRationale: "Retain unresolved provider exposure.",
          idempotencyKey: "decision",
        },
        {
          userId: "admin",
          sessionId: "session",
          role: AUTH_USER_ROLES.admin,
          scope: null,
          permissions: [BILLING_ACTIONS.reconciliationDecision],
        },
        "correlation",
      ),
    ),
  ).rejects.toMatchObject({
    status: 404,
    response: {
      problem: { code: BILLING_ERROR_CODES.admissionNotFound },
    },
  });
  expect(tx.$executeRaw).toHaveBeenCalledWith(
    expect.arrayContaining([
      expect.stringContaining("lcsp:platform-sponsorship"),
    ]),
    "operation",
  );
  expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
    tx.$queryRaw.mock.invocationCallOrder[0],
  );
});

// An interrupted transport must retain financial evidence without consuming physical concurrency.
it.each([
  PROVIDER_COMPLETION_STATES.OUTCOME_UNKNOWN,
  PROVIDER_COMPLETION_STATES.FAILED,
])(
  "releases interrupted %s slots without receipt or debit",
  async (providerCompletionState) => {
    const { handler, payload, tx } = settlementFixture(true);
    const result = await handler.execute(
      new SettleBillableInvocationUsageCommand({
        ...payload,
        providerCompletionState,
      }),
    );
    expect(result.slotReleased).toBe(true);
    expect(result.settled).toBe(false);
    expect(tx.modelUsageReceipt.create).not.toHaveBeenCalled();
    expect(tx.creditLedgerEntry.create).not.toHaveBeenCalled();
    expect(tx.billableInvocationAdmission.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ maximumExposureMicrocredits: 0n }),
      }),
    );
  },
);

// A transport interruption must not erase an independently established integrity hold.
it("keeps prior billing-integrity review held when another timeout arrives", async () => {
  const { handler, payload, tx, admission } = settlementFixture(true);
  tx.$queryRaw.mockResolvedValue([
    {
      id: admission.id,
      state: ADMISSION_STATES.IN_FLIGHT,
      reconciliationState: RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW,
    },
  ]);
  const result = await handler.execute(
    new SettleBillableInvocationUsageCommand({
      ...payload,
      providerCompletionState: PROVIDER_COMPLETION_STATES.OUTCOME_UNKNOWN,
    }),
  );
  expect(result.slotReleased).toBe(false);
  expect(result.state).toBe(ADMISSION_STATES.BILLING_INTEGRITY_REVIEW);
});

it.each([
  { version: 1, availableAfter: 2123n, paymentRequired: false },
  { version: 2, availableAfter: 0n, paymentRequired: true },
])(
  "settles the T38-24 split-ledger balance using accounting v$version",
  async ({ version, availableAfter, paymentRequired }) => {
    const { handler, admission, tx, payload, calculator } =
      settlementFixture(true);
    Object.assign(admission, {
      fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET,
      walletId: "wallet",
      debitMode: MODEL_USAGE_DEBIT_MODES.ON,
    });
    tx.$queryRaw.mockResolvedValueOnce([
      {
        id: "wallet",
        availableCredits: 3141n,
        balanceMicrocredits: 353_207_750n,
        accountingUnitVersion: version,
        version: 12,
      } as unknown as { id: string; state: string },
    ]);
    Object.assign(tx.creditLedgerEntry, {
      aggregate: resolved({ _sum: { deltaCredits: 3141n } }),
    });
    calculator.calculateCharge.mockReturnValue({
      chargeMicrocredits: 1_018_400_670n,
    });

    const result = await handler.execute(
      new SettleBillableInvocationUsageCommand(payload),
    );

    expect(result).toMatchObject({ settled: true, paymentRequired });
    expect(tx.billingWallet.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          availableCredits: availableAfter,
          balanceMicrocredits: -665_192_920n,
        }),
      }),
    );
    expect(tx.creditLedgerEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          deltaCredits: -1018n,
          deltaMicrocredits: -1_018_400_670n,
          accountingUnitVersion: version,
        }),
      }),
    );
  },
);
