import { describe, expect, it, jest } from "@jest/globals";
import {
  MODEL_PRICING_SCOPES,
  TOKEN_BUCKET_POLICIES,
} from "@lcsp/contracts/billing";
import {
  Prisma,
  type CustomerModelTariffSnapshot,
  type CustomerModelTariffAssignment,
} from "@prisma/client";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import type { RuntimeModelAllowlistService } from "../../application/shared/runtime-model-allowlist.service.js";
import type { ModelPricingCalculatorService } from "../../application/shared/model-pricing-calculator.service.js";
import type { CreateModelTariffSnapshotRepoInput } from "../../domain/repositories/model-pricing.port.js";
import { ModelPricingInvalidIntervalError } from "../../domain/billing.errors.js";
import { PrismaModelPricingRepository } from "./prisma-model-pricing.repository.js";

// Freeze only the database clock: application wall-clock skew must not decide financial effective dates.
function harness() {
  let now = new Date("2026-12-05T00:00:00Z");
  let snapshot: CustomerModelTariffSnapshot | null = null;
  let assignment: CustomerModelTariffAssignment | null = null;
  const tx = {
    $executeRaw: jest.fn(() => Promise.resolve(1)),
    $queryRaw: jest.fn(() => Promise.resolve([{ dbUtcNow: now }])),
    customerModelTariffSnapshot: {
      findUnique: jest.fn(() => Promise.resolve(snapshot)),
      aggregate: jest.fn(() => Promise.resolve({ _max: { version: null } })),
      create: jest.fn(
        ({
          data,
        }: {
          data: Prisma.CustomerModelTariffSnapshotUncheckedCreateInput;
        }) => {
          snapshot = {
            ...data,
            id: "snapshot-test",
            sourceDraftId: null,
            createdAt: now,
          } as CustomerModelTariffSnapshot;
          return Promise.resolve(snapshot);
        },
      ),
    },
    customerModelTariffAssignment: {
      findFirstOrThrow: jest.fn(() => Promise.resolve(assignment!)),
      create: jest.fn(
        ({
          data,
        }: {
          data: Prisma.CustomerModelTariffAssignmentUncheckedCreateInput;
        }) => {
          assignment = {
            ...data,
            version: 1,
            createdAt: now,
            cancelledAt: null,
            supersededAt: null,
            supersededBy: null,
            supersededByAssignmentId: null,
          } as CustomerModelTariffAssignment;
          return Promise.resolve(assignment);
        },
      ),
    },
  };
  const audit = {
    writeInTxReturningId: jest.fn(() => Promise.resolve("audit-test")),
  };
  const prisma = {
    $transaction: <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
  };
  const repo = new PrismaModelPricingRepository(
    prisma as unknown as PrismaService,
    audit as unknown as AuditWriterService,
    {} as RuntimeModelAllowlistService,
    {} as ModelPricingCalculatorService,
  );
  const input: CreateModelTariffSnapshotRepoInput = {
    scope: MODEL_PRICING_SCOPES.exactModel,
    provider: "anthropic",
    resolvedModel: "test-model",
    normalizedScopeKey: "EXACT_MODEL:anthropic:test-model",
    inputMicrocreditsPerMillion: 1000000n,
    outputMicrocreditsPerMillion: 1000000n,
    reasoningPolicy: TOKEN_BUCKET_POLICIES.includedInOutput,
    reasoningMicrocreditsPerMillion: null,
    cachedInputPolicy: TOKEN_BUCKET_POLICIES.unsupported,
    cachedInputMicrocreditsPerMillion: null,
    cacheWritePolicy: TOKEN_BUCKET_POLICIES.unsupported,
    cacheWriteMicrocreditsPerMillion: null,
    cacheWrite5mMicrocreditsPerMillion: null,
    cacheWrite1hMicrocreditsPerMillion: null,
    actorId: "admin-test",
    correlationId: "correlation-test",
    idempotencyKey: "price-test",
    auditReason: "Set future pricing",
    effectiveFrom: new Date("2026-12-06T00:00:00Z"),
    effectiveTo: null,
  };
  return {
    repo,
    tx,
    audit,
    input,
    setNow: (value: string) => {
      now = new Date(value);
    },
  };
}

describe("direct model pricing effective dates", () => {
  it("rejects a new past interval even without a price being replaced, before any insert or audit", async () => {
    const h = harness();
    await expect(
      h.repo.createSnapshot({
        ...h.input,
        effectiveFrom: new Date("2026-12-04T23:59:59.999Z"),
      }),
    ).rejects.toBeInstanceOf(ModelPricingInvalidIntervalError);
    expect(h.tx.customerModelTariffSnapshot.create).not.toHaveBeenCalled();
    expect(h.tx.customerModelTariffAssignment.create).not.toHaveBeenCalled();
    expect(h.audit.writeInTxReturningId).not.toHaveBeenCalled();
  });
  it("accepts a future start and preserves its open end", async () => {
    const h = harness();
    const result = await h.repo.createSnapshot(h.input);
    expect(result.assignment.effectiveFrom).toEqual(h.input.effectiveFrom);
    expect(result.assignment.effectiveTo).toBeNull();
  });
  it("uses transaction database time for apply-immediately instead of the supplied placeholder", async () => {
    const h = harness();
    const result = await h.repo.createSnapshot({
      ...h.input,
      applyImmediately: true,
      effectiveFrom: new Date(0),
    });
    expect(result.assignment.effectiveFrom).toEqual(
      new Date("2026-12-05T00:00:00Z"),
    );
  });
  it("replays a successful scheduled write after its start has passed without a second write", async () => {
    const h = harness();
    const first = await h.repo.createSnapshot(h.input);
    h.setNow("2026-12-07T00:00:00Z");
    const replay = await h.repo.createSnapshot(h.input);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.assignment.id).toBe(first.assignment.id);
    expect(h.tx.customerModelTariffSnapshot.create).toHaveBeenCalledTimes(1);
    expect(h.audit.writeInTxReturningId).toHaveBeenCalledTimes(1);
  });
  it("rejects a scheduled start that passes while waiting for the scope lock", async () => {
    const h = harness();
    let locks = 0;
    h.tx.$executeRaw.mockImplementation(() => {
      if (++locks === 2) h.setNow("2026-12-07T00:00:00Z");
      return Promise.resolve(1);
    });
    await expect(h.repo.createSnapshot(h.input)).rejects.toBeInstanceOf(
      ModelPricingInvalidIntervalError,
    );
    expect(h.tx.customerModelTariffSnapshot.create).not.toHaveBeenCalled();
  });
  it("pins immediate start to the clock after scope-lock wait", async () => {
    const h = harness();
    let locks = 0;
    h.tx.$executeRaw.mockImplementation(() => {
      if (++locks === 2) h.setNow("2026-12-07T00:00:00Z");
      return Promise.resolve(1);
    });
    const result = await h.repo.createSnapshot({
      ...h.input,
      applyImmediately: true,
      effectiveFrom: new Date(0),
    });
    expect(result.assignment.effectiveFrom).toEqual(
      new Date("2026-12-07T00:00:00Z"),
    );
  });
});
