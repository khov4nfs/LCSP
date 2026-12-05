import { reconciliationFixtures } from "./support/reconciliation-fixture.js";
/**
 * WP8 Phase C Acceptance Tests: Shadow Settlement, Token Accounting & Reconciliation Boundaries
 *
 * Rationale ("Why"): Validates Phase C shadow settlement (MODEL_USAGE_DEBIT = SHADOW)
 * where token usage is accurately measured and priced, ModelUsageReceipt is persisted with
 * strict field isolation, and wallet balances are strictly preserved (0 debited microcredits).
 *
 * Invariants & Constraints:
 * 1. Schema & Field Isolation: ModelUsageReceipt separates calculatedMicrocredits, debitedMicrocredits,
 *    shadowMicrocredits, and chargedMicrocredits so trial calculations can never be confused with actual debits.
 * 2. Confirmed Usage Settlement: Valid provider tokens transition IN_FLIGHT -> SETTLED, release concurrency slot,
 *    and leave wallet spendableMicrocredits 100% untouched.
 * 3. ADR-028 Line 155 & Line 94 Invariant: An invocation in IN_FLIGHT cannot be closed as CONFIRMED_NO_USAGE
 *    based on worker self-attestation or worker-signed HMAC. It must transition to DISPATCH_UNKNOWN and keep
 *    the concurrency slot blocked until independent provider reconciliation or server-trusted egress verification.
 * 4. Atomic Pre-Consume Cancellation: An unconsumed ADMITTED invocation can safely transition to CONFIRMED_NO_USAGE
 *    (or REVOKED) before consume. If consume wins the race, cancellation fails and the slot remains held.
 * 5. Provider Reconciliation (Test 3C): Provider log verification must link to the exact invocation, prove provider
 *    correlation ID tracking capability, and cover the entire time window before resolving to CONFIRMED_NO_USAGE.
 */

// The tariff, worker fixture and request must use the same configured provider alias.
import * as assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import {
  ADMISSION_STATES,
  BILLING_AUDIT_EVENT_TYPES,
  BILLING_ERROR_CODES,
  BILLING_INTEGRITY_REASONS,
  MODEL_PRICING_SCOPES,
  MODEL_USAGE_DEBIT_MODES,
  PROVIDER_COMPLETION_STATES,
  PROVIDER_REJECTION_REASONS,
  RECONCILIATION_CASE_STATES,
  TOKEN_BUCKET_POLICIES,
  type BillableInvocationAdmissionRequest,
  type BillableInvocationAdmissionResponse,
  type BillableInvocationAdmissionConsume,
  type BillableInvocationSettlementRequest,
  type BillableInvocationSettlementResponse,
  type BillableInvocationCancelRequest,
} from "@lcsp/contracts/billing";
// Capability hashing and signing run only in the Node billing path.
import { computeWorkerPreSocketRejectionHmac } from "@lcsp/contracts/billing/server";

import { AppModule } from "../src/app.module.js";
import type { SignInSuccess } from "../src/modules/auth/application/contracts/auth/sign-in.contract.js";
import {
  TEST_DATABASE_URL,
  ensureMigratedSchema,
  resetAuthWorkspaceDatabase,
  seedAuthWorkspaceFixture,
} from "./support/auth-workspace-test-helpers.js";
import { httpRequest, problemBody, successBody } from "./support/http.js";

const testDir = dirname(fileURLToPath(import.meta.url));
const apiRoot = resolve(testDir, "..");
const WORKER_TEST_API_KEY = "test-worker-internal-api-key";
const defaultLeaseToken = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const defaultRunId = "dddddddd-dddd-dddd-dddd-dddddddddddd";
const defaultMasterKey = "server-dedicated-admission-master-key-secret-32b";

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

describe("WP8 Phase C: Shadow Settlement, Token Accounting & Reconciliation Boundaries (Postgres e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let customerUserId: string;
  let customerWalletId: string;
  let assessmentId: string;
  let publishedSnapshotId: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.WORKER_API_KEY = WORKER_TEST_API_KEY;
    process.env.BILLING_ADMISSION_MASTER_KEY = defaultMasterKey;
    process.env.MODEL_USAGE_DEBIT = "SHADOW";
    // Reconciliation starts closed for this fixture regardless of local dotenv.
    process.env.PROVIDER_RECONCILIATION_AUTOMATED_RELEASE = "OFF";

    await ensureMigratedSchema();
    ensureIdempotentMigrateDeploy();

    prisma = new PrismaClient({ adapter: new PrismaPg(TEST_DATABASE_URL) });
    await prisma.$connect();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    delete process.env.MODEL_USAGE_DEBIT;
    if (app) await app.close();
    if (prisma) await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(`
      TRUNCATE TABLE
        "ModelUsageReceipt",
        "BillableInvocationAdmission",
        "CustomerModelTariffAssignment",
        "CustomerModelTariffSnapshot",
        "CreditLedgerEntry",
        "BillingWallet"
      CASCADE;
    `);
    // Dedicated-test DB guard already ran; clear immutable replay fixtures without weakening their UPDATE/DELETE trigger.
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "AuditEvent" CASCADE');
    await resetAuthWorkspaceDatabase(prisma);
    const fixture = await seedAuthWorkspaceFixture(prisma);
    customerUserId = fixture.approvedUser.id;
    const adminSignIn = await httpRequest(app).post("/auth/sign-in").send({
      email: "nomembership@acme.test",
      password: "NoMembership123!",
    });
    adminToken = successBody<SignInSuccess>(adminSignIn).session_token ?? "";

    // Customer wallet initialized with 100,000,000 microcredits (100 credits)
    const wallet = await prisma.billingWallet.create({
      data: {
        userId: customerUserId,
        availableCredits: 100n,
        balanceMicrocredits: 100_000_000n,
        accountingUnitVersion: 1,
      },
    });
    customerWalletId = wallet.id;

    // Create an assessment owned by customer
    const assessment = await prisma.assessment.create({
      data: {
        id: `asm-settle-${Date.now()}`,
        name: "Settlement E2E Assessment",
        ownerId: customerUserId,
      },
    });
    assessmentId = assessment.id;

    // Active AssessmentRuntime
    await prisma.assessmentRuntime.create({
      data: {
        assessmentId,
        threadId: "00000000-0000-0000-0000-000000000099",
        rootAgentVersion: "1.0.0",
        checkpointNamespace: "test",
        leaseToken: defaultLeaseToken,
        leaseExpiresAt: new Date(Date.now() + 3600_000),
        currentExecutionId: defaultRunId,
        executionState: "RUNNING",
      },
    });

    // Pinned Tariff Snapshot: 3 microcredits/input token (3,000,000/M), 15 microcredits/output token (15,000,000/M)
    // Reasoning: 15 microcredits/token (15,000,000/M, separateRate)
    // Cached Input: 0.6 microcredits/token (600,000/M, separateRate)
    // Cache Write: 0.6 microcredits/token (600,000/M, separateRate)
    const snapshot = await prisma.customerModelTariffSnapshot.create({
      data: {
        scope: MODEL_PRICING_SCOPES.exactModel,
        provider: "anthropic",
        resolvedModel: "nghi/claude-sonnet-4.6",
        normalizedScopeKey: "EXACT_MODEL:anthropic:nghi/claude-sonnet-4.6",
        version: 1,
        accountingUnitVersion: 1,
        inputMicrocreditsPerMillion: 3_000_000n,
        outputMicrocreditsPerMillion: 15_000_000n,
        reasoningPolicy: TOKEN_BUCKET_POLICIES.separateRate,
        reasoningMicrocreditsPerMillion: 15_000_000n,
        cachedInputPolicy: TOKEN_BUCKET_POLICIES.separateRate,
        cachedInputMicrocreditsPerMillion: 600_000n,
        cacheWritePolicy: TOKEN_BUCKET_POLICIES.separateRate,
        cacheWriteMicrocreditsPerMillion: 600_000n,
        idempotencyKey: `publish-settlement-${Date.now()}`,
        requestFingerprint: "e".repeat(64),
        publishedBy: "system-test",
        auditReason: "E2E Settlement seed tariff",
      },
    });
    publishedSnapshotId = snapshot.id;

    await prisma.customerModelTariffAssignment.create({
      data: {
        tariffSnapshotId: snapshot.id,
        scope: MODEL_PRICING_SCOPES.exactModel,
        normalizedScopeKey: "EXACT_MODEL:anthropic:nghi/claude-sonnet-4.6",
        effectiveFrom: new Date(Date.now() - 3600_000),
        effectiveTo: null,
        createdBy: "system-test",
      },
    });
  });

  // Helper to obtain ADMITTED invocation
  async function requestAdmissionHelper(
    requestId: string,
    overrides?: Partial<BillableInvocationAdmissionRequest>,
  ): Promise<BillableInvocationAdmissionResponse> {
    const payload: BillableInvocationAdmissionRequest = {
      admissionRequestId: requestId,
      logicalOperationId: `op-${requestId}`,
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 50_000,
      outputTokensUpperBound: 4096,
      ...overrides,
    };

    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(payload);

    assert.equal(
      res.status,
      201,
      `Failed to request admission: ${JSON.stringify(res.body)}`,
    );
    return successBody<BillableInvocationAdmissionResponse>(res);
  }

  // Hold the other physical slots so these tests prove unknown outcomes still count against the three-call limit.
  async function occupyOtherWalletSlots(): Promise<void> {
    await requestAdmissionHelper(`other-slot-${crypto.randomUUID()}`);
    await requestAdmissionHelper(`other-slot-${crypto.randomUUID()}`);
  }

  // Helper to consume ADMITTED invocation to IN_FLIGHT
  async function consumeAdmissionHelper(
    admission: BillableInvocationAdmissionResponse,
  ): Promise<void> {
    const consumePayload: BillableInvocationAdmissionConsume = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
    };

    const res = await httpRequest(app)
      .post("/internal/billing/admission/consume")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(consumePayload);

    assert.equal(
      res.status,
      200,
      `Failed to consume admission: ${JSON.stringify(res.body)}`,
    );
  }

  // -------------------------------------------------------------------------
  // RED Test 1: Schema & Field Isolation on ModelUsageReceipt
  // -------------------------------------------------------------------------
  it("RED Test 1: enforces ModelUsageReceipt financial field isolation (calculated, debited=0, shadow, charged=0)", async () => {
    const admission = await requestAdmissionHelper(
      "req-settle-field-isolation",
    );
    await consumeAdmissionHelper(admission);

    // 10,000 input tokens * 3 = 30,000 microcredits
    // 1,000 output tokens * 15 = 15,000 microcredits
    // Total calculated = 45,000 microcredits
    const settlePayload: BillableInvocationSettlementRequest = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
      inputTokens: 10_000,
      outputTokens: 1_000,
      totalTokens: 11_000,
      durationMs: 1250,
      providerResponseId: "resp-prov-isolation-1",
    };

    const res = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(settlePayload);

    assert.equal(
      res.status,
      200,
      `Expected 200 from settlement, got ${res.status}`,
    );
    const body = successBody<BillableInvocationSettlementResponse>(res);

    assert.equal(body.settled, true);
    assert.equal(body.debitMode, MODEL_USAGE_DEBIT_MODES.SHADOW);
    // Why: Shadow settlement is only a simulation and cannot require a payment for a debit it never made.
    // How: Check the server-owned payment decision on the terminal SHADOW response.
    // Invariant: Only a live ON wallet debit may produce paymentRequired=true.
    assert.equal(body.paymentRequired, false);
    assert.equal(body.calculatedMicrocredits, "45000");
    assert.equal(body.debitedMicrocredits, "0");
    assert.equal(body.shadowMicrocredits, "45000");
    assert.equal(body.chargedMicrocredits, "0");

    // Inspect database persistence of ModelUsageReceipt directly
    const receipt = await prisma.modelUsageReceipt.findUnique({
      where: { invocationId: admission.invocationId },
    });
    assert.ok(receipt, "ModelUsageReceipt record must exist in DB");
    assert.equal(receipt.calculatedMicrocredits, 45_000n);
    assert.equal(receipt.debitedMicrocredits, 0n);
    assert.equal(receipt.shadowMicrocredits, 45_000n);
    assert.equal(receipt.chargedMicrocredits, 0n);

    // Verify zero financial transaction in CreditLedgerEntry
    const ledgerDebits = await prisma.creditLedgerEntry.count({
      where: {
        walletId: customerWalletId,
        admissionId: admission.admissionId,
      },
    });
    assert.equal(
      ledgerDebits,
      0,
      "No financial debit ledger entries must be created in SHADOW mode",
    );

    // Verify customer wallet balance is 100% untouched
    const wallet = await prisma.billingWallet.findUnique({
      where: { id: customerWalletId },
    });
    assert.equal(wallet?.balanceMicrocredits, 100_000_000n);
  });

  // -------------------------------------------------------------------------
  // RED Test 2: Confirmed Usage Settlement in SHADOW Mode Releases Slot & Emits Audit
  // -------------------------------------------------------------------------
  it("RED Test 2: settles CONFIRMED_USAGE to SETTLED, releases concurrency slot, and emits audit event", async () => {
    const admission = await requestAdmissionHelper("req-settle-release-slot");
    await consumeAdmissionHelper(admission);

    const settlePayload: BillableInvocationSettlementRequest = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
      inputTokens: 5_000,
      outputTokens: 500,
      totalTokens: 5_500,
    };

    const settleRes = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(settlePayload);

    assert.equal(settleRes.status, 200);
    const settleData =
      successBody<BillableInvocationSettlementResponse>(settleRes);
    assert.equal(settleData.state, ADMISSION_STATES.SETTLED);
    assert.equal(settleData.slotReleased, true);

    // Provider completion does not invent a downstream acceptance verdict or require another table write.
    const evaluatedAdmission =
      await prisma.billableInvocationAdmission.findUniqueOrThrow({
        where: { id: admission.admissionId },
      });
    assert.equal(evaluatedAdmission.outputEvaluation, null);

    // Assert audit event persisted in database
    const audit = await prisma.auditEvent.findFirst({
      where: {
        resourceId: admission.admissionId,
        eventType: BILLING_AUDIT_EVENT_TYPES.usageSettled,
      },
    });
    assert.ok(
      audit,
      "AuditEvent for usage settlement must be persisted in database",
    );
    assert.equal(audit.eventType, BILLING_AUDIT_EVENT_TYPES.usageSettled);
    // Why: Audit payloads are JSON; check their shape before reading the priced amount.
    assert.ok(
      audit.payload &&
        typeof audit.payload === "object" &&
        !Array.isArray(audit.payload),
    );
    assert.equal(
      (audit.payload as Record<string, unknown>).calculatedMicrocredits,
      "22500",
    );

    // Concurrency slot must now be FREE: next request on same wallet must succeed
    const nextAdmission = await requestAdmissionHelper(
      "req-settle-next-slot-available",
    );
    assert.equal(nextAdmission.state, ADMISSION_STATES.ADMITTED);
  });

  it("RED Test 2I: pins exact tool-call IDs in immutable receipt and rejects changed replay", async () => {
    // Why: A later evaluator cannot prove a domain rejection belongs to this paid output without a pinned call ID.
    // How: Settle with two IDs, inspect the receipt, then replay with one changed ID.
    // Invariant: The second request must not rewrite the receipt or evaluation state.
    const admission = await requestAdmissionHelper("req-settle-tool-causation");
    await consumeAdmissionHelper(admission);
    const payload: BillableInvocationSettlementRequest = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
      inputTokens: 1,
      outputTokens: 1,
      totalTokens: 2,
      toolCallIds: ["call-a", "call-b"],
    };
    const first = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(payload);
    assert.equal(first.status, 200);
    const receipt = await prisma.modelUsageReceipt.findUnique({
      where: { invocationId: admission.invocationId },
    });
    assert.deepEqual(receipt?.toolCallIds, ["call-a", "call-b"]);

    const replay = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({ ...payload, toolCallIds: ["call-a", "call-c"] });
    assert.equal(replay.status, 409);
    const unchanged = await prisma.modelUsageReceipt.findUnique({
      where: { invocationId: admission.invocationId },
    });
    assert.deepEqual(unchanged?.toolCallIds, ["call-a", "call-b"]);
  });

  it("preserves two legitimate settlements when a provider reuses a tool-call ID within one run", async () => {
    // Why: Provider IDs are opaque and can be reused across separate physical calls.
    // How: Settle two sequential admissions in one run with the same tool-call ID.
    // Invariant: Output causation ambiguity must not discard a provider receipt or hold the wallet slot.
    const first = await requestAdmissionHelper(
      "req-settle-reused-tool-id-first",
    );
    await consumeAdmissionHelper(first);
    const firstResult = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionId: first.admissionId,
        invocationId: first.invocationId,
        capabilityToken: first.capabilityToken,
        attemptOrdinal: 1,
        providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
        inputTokens: 1,
        outputTokens: 1,
        totalTokens: 2,
        toolCallIds: ["reused-call"],
      });
    assert.equal(firstResult.status, 200);

    const second = await requestAdmissionHelper(
      "req-settle-reused-tool-id-second",
    );
    await consumeAdmissionHelper(second);
    const secondResult = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionId: second.admissionId,
        invocationId: second.invocationId,
        capabilityToken: second.capabilityToken,
        attemptOrdinal: 1,
        providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
        inputTokens: 1,
        outputTokens: 1,
        totalTokens: 2,
        toolCallIds: ["reused-call"],
      });
    assert.equal(secondResult.status, 200);

    const receipts = await prisma.modelUsageReceipt.findMany({
      where: { admissionId: { in: [first.admissionId, second.admissionId] } },
      select: { admissionId: true, invocationId: true, toolCallIds: true },
    });
    assert.equal(receipts.length, 2);
    assert.deepEqual(
      new Set(receipts.map((receipt) => receipt.invocationId)),
      new Set([first.invocationId, second.invocationId]),
    );
    assert.ok(
      receipts.every((receipt) => receipt.toolCallIds.includes("reused-call")),
    );
  });

  it("rejects noncanonical tool-call arrays at the database boundary", async () => {
    // Why: A direct DB writer could bypass the HTTP schema and pin forged or ambiguous causation.
    // How: Insert a receipt with each invalid array and require the database CHECK to reject it.
    // Invariant: Stored tool IDs remain bounded, unique, sorted and printable ASCII.
    const admission = await requestAdmissionHelper(
      "req-db-tool-call-constraint",
    );
    for (const ids of [
      ["call-b", "call-a"],
      ["call-a", "call-a"],
      [""],
      ["call-😀"],
      ["a".repeat(201)],
      Array.from(
        { length: 65 },
        (_, index) => `call-${String(index).padStart(2, "0")}`,
      ),
    ]) {
      let accepted = false;
      try {
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`
            INSERT INTO "ModelUsageReceipt"
              ("id", "admissionId", "invocationId", "providerCompletionState", "operationType", "runtimePolicyVersion", "toolCallIds")
            VALUES
              (${crypto.randomUUID()}, ${admission.admissionId}, ${admission.invocationId}, 'COMPLETED'::"ProviderCompletionState", 'SYNTHESIS', 'pilot', ${ids}::text[])
          `;
          accepted = true;
          // Why: An unexpected acceptance must never leave bad fixture data behind for migrations or later tests.
          // How: Force this probe transaction to roll back before asserting the failed invariant.
          // Invariant: Only the final canonical insert may persist in the disposable test DB.
          throw new Error("rollback invalid tool-call probe");
        });
      } catch (error) {
        assert.equal(
          accepted,
          false,
          `Database accepted noncanonical toolCallIds: ${JSON.stringify(ids)}`,
        );
        assert.match(String(error), /23514|check constraint/i);
      }
    }
    await prisma.$executeRaw`
      INSERT INTO "ModelUsageReceipt"
        ("id", "admissionId", "invocationId", "providerCompletionState", "operationType", "runtimePolicyVersion", "toolCallIds")
      VALUES
        (${crypto.randomUUID()}, ${admission.admissionId}, ${admission.invocationId}, 'COMPLETED'::"ProviderCompletionState", 'SYNTHESIS', 'pilot', ${["call-a", "call-b"]}::text[])
    `;
  });

  // -------------------------------------------------------------------------
  // RED Test 2B: Missing Token Usage Evidence Rejection
  // -------------------------------------------------------------------------
  it("RED Test 2B: COMPLETED with missing token evidence releases completed missing usage without charging", async () => {
    const admission = await requestAdmissionHelper("req-settle-missing-tokens");
    await consumeAdmissionHelper(admission);

    // Worker claims COMPLETED but does not provide token usage evidence
    const settlePayload: BillableInvocationSettlementRequest = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
      // inputTokens and outputTokens omitted
    };

    const settleRes = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(settlePayload);

    assert.equal(settleRes.status, 200);
    const body = successBody<BillableInvocationSettlementResponse>(settleRes);
    assert.equal(body.settled, false);
    assert.equal(body.state, ADMISSION_STATES.USAGE_PENDING);
    assert.equal(body.slotReleased, true);

    // Completed missing usage stays open for evidence without inventing a billable receipt.
    const reconCase = await reconciliationFixtures(prisma).cases.findUnique({
      where: { invocationId: admission.invocationId },
    });
    assert.ok(reconCase, "BillingReconciliationCase must be created");
    assert.equal(reconCase.state, RECONCILIATION_CASE_STATES.EVIDENCE_PENDING);

    // A new logical operation may proceed because physical completion released its slot.
    const blockedRes = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionRequestId: "req-blocked-by-missing-token-outcome-unknown",
        logicalOperationId: "op-blocked-missing-tokens",
        attemptOrdinal: 1,
        runId: defaultRunId,
        assessmentId,
        executionLeaseToken: defaultLeaseToken,
        agentRole: "assessment-root",
        operationType: "SYNTHESIS",
        requestedProvider: "anthropic",
        requestedModel: "nghi/claude-sonnet-4.6",
        inputTokensUpperBound: 1000,
        outputTokensUpperBound: 1000,
      });

    assert.equal(blockedRes.status, 201);
    assert.equal(body.calculatedMicrocredits, null);
    assert.equal(body.debitedMicrocredits, "0");
    assert.equal(
      await prisma.modelUsageReceipt.count({
        where: { invocationId: admission.invocationId },
      }),
      0,
    );
    const replay = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(settlePayload);
    assert.deepEqual(successBody(replay), body);
    // Completed work is never redispatched, even when its usage and financial settlement remain pending.
    const sameOperation = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionRequestId: "req-missing-tokens-retry",
        logicalOperationId: "op-req-settle-missing-tokens",
        attemptOrdinal: 2,
        runId: defaultRunId,
        assessmentId,
        executionLeaseToken: defaultLeaseToken,
        agentRole: "assessment-root",
        operationType: "SYNTHESIS",
        requestedProvider: "anthropic",
        requestedModel: "nghi/claude-sonnet-4.6",
        inputTokensUpperBound: 1000,
        outputTokensUpperBound: 1000,
      });
    assert.equal(sameOperation.status, 409);
    const changed = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({ ...settlePayload, inputTokens: 20, outputTokens: 10 });
    assert.equal(changed.status, 409);
  });

  // -------------------------------------------------------------------------
  // RED Test 2C: Canonical Calculator for Cache, Reasoning, and Rounding
  // -------------------------------------------------------------------------
  it("RED Test 2C: delegates pricing to canonical calculator for cached input, reasoning tokens, and integer rounding", async () => {
    // 1. Multi-bucket calculation: 10k input, 4k cached input, 2k output, 500 reasoning
    // Input: 3/token (3,000,000/M), Output: 15/token (15,000,000/M)
    // Cached: 0.6/token (600,000/M), Reasoning: 15/token (15,000,000/M)
    // Numerator = 10,000 * 3M + 2,000 * 15M + 4,000 * 0.6M + 500 * 15M
    //           = 30,000M + 30,000M + 2,400M + 7,500M = 69,900,000,000
    // Total = 69,900 microcredits
    const admission = await requestAdmissionHelper(
      "req-settle-reasoning-pricing",
    );
    await consumeAdmissionHelper(admission);

    const settlePayload: BillableInvocationSettlementRequest = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
      inputTokens: 10_000,
      cachedInputTokens: 4_000,
      outputTokens: 2_000,
      reasoningTokens: 500,
      totalTokens: 12_000,
      providerResponseId: "resp-reasoning-1",
    };

    const settleRes = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(settlePayload);

    assert.equal(settleRes.status, 200);
    const body = successBody<BillableInvocationSettlementResponse>(settleRes);
    assert.equal(body.settled, true);
    assert.equal(body.calculatedMicrocredits, "69900");

    // 2. Sub-microcredit rounding test across multiple fractional buckets:
    // Rate for cachedInput: 600,000/M (0.6 microcredit/token)
    // Rate for cacheWrite: 600,000/M (0.6 microcredit/token)
    // With 1 token of cachedInput and 1 token of cacheWrite (inputTokens: 0, outputTokens: 0):
    // Separate integer division:
    //   floor(1 * 600,000 / 1,000,000) + floor(1 * 600,000 / 1,000,000) = 0 + 0 = 0 microcredits
    // Single integer division (sum all bucket numerators first):
    //   floor((600,000 + 600,000) / 1,000,000) = floor(1,200,000 / 1,000,000) = 1 microcredit!
    // This strictly discriminates against separate bucket division.
    const roundingAdmission = await requestAdmissionHelper(
      "req-settle-rounding-pricing",
    );
    await consumeAdmissionHelper(roundingAdmission);

    const roundingSettleRes = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionId: roundingAdmission.admissionId,
        invocationId: roundingAdmission.invocationId,
        capabilityToken: roundingAdmission.capabilityToken,
        attemptOrdinal: 1,
        providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
        inputTokens: 0,
        cachedInputTokens: 1,
        cacheWriteTokens: 1,
        outputTokens: 0,
        totalTokens: 2,
      });

    assert.equal(roundingSettleRes.status, 200);
    const roundingBody =
      successBody<BillableInvocationSettlementResponse>(roundingSettleRes);
    assert.equal(roundingBody.settled, true);
    assert.equal(roundingBody.calculatedMicrocredits, "1");
    // Why: Zero is a measured count, while null means the provider did not report that bucket.
    // How: Inspect the durable receipt after a successful zero-token settlement.
    // Invariant: Financial audit must distinguish explicit zero from missing provider evidence.
    const roundingReceipt = await prisma.modelUsageReceipt.findUniqueOrThrow({
      where: { invocationId: roundingAdmission.invocationId },
    });
    assert.equal(roundingReceipt.inputTokens, 0n);
    assert.equal(roundingReceipt.outputTokens, 0n);
  });

  it("RED Test 2G: customer unsupported priced bucket creates integrity review without settling or releasing exposure", async () => {
    // Why: A valid customer tariff can mark cache reads unsupported, yet a provider can still report them.
    // How: Admit under that published tariff and settle a completed response containing cached input.
    // Invariant: Missing pricing authority must retain evidence, slot, and exposure without a receipt or debit.
    await prisma.customerModelTariffAssignment.deleteMany({
      where: { tariffSnapshotId: publishedSnapshotId },
    });
    const unsupportedSnapshot = await prisma.customerModelTariffSnapshot.create(
      {
        data: {
          scope: MODEL_PRICING_SCOPES.exactModel,
          provider: "anthropic",
          resolvedModel: "nghi/claude-sonnet-4.6",
          normalizedScopeKey: "EXACT_MODEL:anthropic:nghi/claude-sonnet-4.6",
          version: 2,
          accountingUnitVersion: 1,
          inputMicrocreditsPerMillion: 3_000_000n,
          outputMicrocreditsPerMillion: 15_000_000n,
          reasoningPolicy: TOKEN_BUCKET_POLICIES.unsupported,
          cachedInputPolicy: TOKEN_BUCKET_POLICIES.unsupported,
          cacheWritePolicy: TOKEN_BUCKET_POLICIES.unsupported,
          idempotencyKey: `publish-unsupported-${Date.now()}`,
          requestFingerprint: "a".repeat(64),
          publishedBy: "system-test",
          auditReason: "Reproduce unsupported customer cache usage",
        },
      },
    );
    await prisma.customerModelTariffAssignment.create({
      data: {
        tariffSnapshotId: unsupportedSnapshot.id,
        scope: MODEL_PRICING_SCOPES.exactModel,
        normalizedScopeKey: "EXACT_MODEL:anthropic:nghi/claude-sonnet-4.6",
        effectiveFrom: new Date(Date.now() - 3_600_000),
        createdBy: "system-test",
      },
    });
    const admission = await requestAdmissionHelper(
      "req-customer-unsupported-bucket",
    );
    await consumeAdmissionHelper(admission);
    const response = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionId: admission.admissionId,
        invocationId: admission.invocationId,
        capabilityToken: admission.capabilityToken,
        attemptOrdinal: 1,
        providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
        inputTokens: 100,
        cachedInputTokens: 1,
        outputTokens: 20,
        totalTokens: 121,
        providerResponseId: "resp-customer-unsupported-cache",
      });
    assert.equal(response.status, 200);
    const result = successBody<BillableInvocationSettlementResponse>(response);
    assert.equal(result.settled, false);
    assert.equal(result.slotReleased, true);
    const retained = await prisma.billableInvocationAdmission.findUniqueOrThrow(
      {
        where: { id: admission.admissionId },
      },
    );
    assert.equal(retained.state, ADMISSION_STATES.PRICING_PENDING);
    assert.ok(retained.maximumExposureMicrocredits > 0n);
    assert.equal(
      await prisma.modelUsageReceipt.findUnique({
        where: { invocationId: admission.invocationId },
      }),
      null,
    );
    const reconCase = await reconciliationFixtures(
      prisma,
    ).cases.findUniqueOrThrow({
      where: { invocationId: admission.invocationId },
    });
    assert.equal(reconCase.state, RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW);
    assert.equal(
      (reconCase.conflictingPayload as { reason?: string } | null)?.reason,
      BILLING_INTEGRITY_REASONS.unsupportedPricedBucket,
    );
  });

  it("retains split cache-write usage with missing TTL price and releases only physical concurrency", async () => {
    // Legacy price snapshots can have the aggregate write price without the TTL bucket reported by the provider.
    const admission = await requestAdmissionHelper("req-incomplete-ttl-price");
    await consumeAdmissionHelper(admission);
    const incomplete = await prisma.customerModelTariffSnapshot.create({
      data: {
        scope: MODEL_PRICING_SCOPES.exactModel,
        provider: "anthropic",
        resolvedModel: "nghi/claude-sonnet-4.6",
        normalizedScopeKey: "EXACT_MODEL:anthropic:nghi/claude-sonnet-4.6",
        version: 99,
        accountingUnitVersion: 1,
        inputMicrocreditsPerMillion: 3000000n,
        outputMicrocreditsPerMillion: 15000000n,
        reasoningPolicy: TOKEN_BUCKET_POLICIES.unsupported,
        cachedInputPolicy: TOKEN_BUCKET_POLICIES.unsupported,
        cacheWritePolicy: TOKEN_BUCKET_POLICIES.separateRate,
        cacheWriteMicrocreditsPerMillion: 3000000n,
        idempotencyKey: "legacy-incomplete-ttl",
        requestFingerprint: "legacy-incomplete-ttl",
        publishedBy: "system-test",
        auditReason: "Legacy incomplete TTL rate fixture",
      },
    });
    await prisma.billableInvocationAdmission.update({
      where: { id: admission.admissionId },
      data: { tariffSnapshotId: incomplete.id },
    });
    const payload = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
      inputTokens: 10,
      outputTokens: 2,
      cacheWriteTokens: 5,
      cacheWrite1hTokens: 5,
      cacheWrite5mTokens: 0,
      totalTokens: 17,
    };
    const res = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(payload);
    assert.equal(res.status, 200);
    const result = successBody<BillableInvocationSettlementResponse>(res);
    assert.equal(result.slotReleased, true);
    assert.equal(result.state, ADMISSION_STATES.PRICING_PENDING);
    assert.equal(result.calculatedMicrocredits, null);
    const record = await prisma.billableInvocationAdmission.findUniqueOrThrow({
      where: { id: admission.admissionId },
    });
    const metadata = record.reconciliationData as {
      conflictingPayload: {
        reason: string;
        cacheWrite1hTokens: number;
        cacheWrite5mTokens: number;
      };
    };
    assert.equal(
      metadata.conflictingPayload.reason,
      BILLING_ERROR_CODES.modelPricingIncompleteRates,
    );
    assert.equal(metadata.conflictingPayload.cacheWrite1hTokens, 5);
    assert.equal(metadata.conflictingPayload.cacheWrite5mTokens, 0);
    assert.equal(
      await prisma.modelUsageReceipt.count({
        where: { admissionId: admission.admissionId },
      }),
      0,
    );
    assert.equal(
      await prisma.creditLedgerEntry.count({
        where: { admissionId: admission.admissionId },
      }),
      0,
    );
    await requestAdmissionHelper("next-after-incomplete-ttl");
  });

  it("RED Test 2H: split cache-write rates survive settlement and immutable receipt", async () => {
    // Why: A published tariff can charge 5-minute and 1-hour cache writes differently.
    // How: Send both buckets through worker HTTP settlement and inspect exact integer charge and receipt.
    // Invariant: Aggregate cache-write tokens cannot replace the split buckets when their rates differ.
    await prisma.customerModelTariffAssignment.deleteMany({
      where: { tariffSnapshotId: publishedSnapshotId },
    });
    const splitSnapshot = await prisma.customerModelTariffSnapshot.create({
      data: {
        scope: MODEL_PRICING_SCOPES.exactModel,
        provider: "anthropic",
        resolvedModel: "nghi/claude-sonnet-4.6",
        normalizedScopeKey: "EXACT_MODEL:anthropic:nghi/claude-sonnet-4.6",
        version: 2,
        accountingUnitVersion: 1,
        inputMicrocreditsPerMillion: 3_000_000n,
        outputMicrocreditsPerMillion: 15_000_000n,
        reasoningPolicy: TOKEN_BUCKET_POLICIES.unsupported,
        cachedInputPolicy: TOKEN_BUCKET_POLICIES.unsupported,
        cacheWritePolicy: TOKEN_BUCKET_POLICIES.separateRate,
        cacheWrite5mMicrocreditsPerMillion: 600_000n,
        cacheWrite1hMicrocreditsPerMillion: 3_000_000n,
        idempotencyKey: `publish-split-${Date.now()}`,
        requestFingerprint: "b".repeat(64),
        publishedBy: "system-test",
        auditReason: "Reproduce split cache-write settlement",
      },
    });
    await prisma.customerModelTariffAssignment.create({
      data: {
        tariffSnapshotId: splitSnapshot.id,
        scope: MODEL_PRICING_SCOPES.exactModel,
        normalizedScopeKey: "EXACT_MODEL:anthropic:nghi/claude-sonnet-4.6",
        effectiveFrom: new Date(Date.now() - 3_600_000),
        createdBy: "system-test",
      },
    });
    const admission = await requestAdmissionHelper("req-split-cache-write");
    await consumeAdmissionHelper(admission);
    const response = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionId: admission.admissionId,
        invocationId: admission.invocationId,
        capabilityToken: admission.capabilityToken,
        attemptOrdinal: 1,
        providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 2,
        cacheWriteTokens: 2,
        cacheWrite5mTokens: 1,
        cacheWrite1hTokens: 1,
        providerResponseId: "resp-split-cache-write",
      });
    assert.equal(response.status, 200);
    const result = successBody<BillableInvocationSettlementResponse>(response);
    assert.equal(result.calculatedMicrocredits, "3");
    const receipt = await prisma.modelUsageReceipt.findUniqueOrThrow({
      where: { invocationId: admission.invocationId },
    });
    assert.equal(receipt.cacheWrite5mTokens, 1n);
    assert.equal(receipt.cacheWrite1hTokens, 1n);
  });

  // -------------------------------------------------------------------------
  // RED Test 2E: Missing Pinned Tariff Snapshot Routes to INTEGRITY_REVIEW
  // -------------------------------------------------------------------------
  it("RED Test 2E: missing pinned tariff snapshot preserves usage in PRICING_PENDING review and releases the physical slot", async () => {
    const admission = await requestAdmissionHelper(
      "req-settle-missing-tariff-snapshot",
    );
    await consumeAdmissionHelper(admission);

    // Corrupt or remove pinned snapshot reference in DB to simulate unresolvable tariff authority
    await prisma.billableInvocationAdmission.update({
      where: { id: admission.admissionId },
      data: { tariffSnapshotId: null },
    });

    const settlePayload: BillableInvocationSettlementRequest = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
      inputTokens: 10_000,
      outputTokens: 1_000,
      totalTokens: 11_000,
    };

    const settleRes = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(settlePayload);

    assert.equal(settleRes.status, 200);
    const body = successBody<BillableInvocationSettlementResponse>(settleRes);
    assert.equal(body.settled, false);
    assert.equal(body.state, ADMISSION_STATES.PRICING_PENDING);
    assert.equal(body.slotReleased, true);

    // Verify reconciliation case opened in INTEGRITY_REVIEW
    const reconCase = await reconciliationFixtures(prisma).cases.findUnique({
      where: { invocationId: admission.invocationId },
    });
    assert.ok(reconCase, "BillingReconciliationCase must be created");
    assert.equal(reconCase.state, RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW);
    assert.ok(
      reconCase.conflictingPayload &&
        typeof reconCase.conflictingPayload === "object" &&
        !Array.isArray(reconCase.conflictingPayload),
    );
    assert.equal(
      (reconCase.conflictingPayload as Record<string, unknown>).reason,
      "MISSING_PINNED_TARIFF_SNAPSHOT",
    );

    // Pricing remains open; a different logical operation may use the freed physical slot.
    const blockedRes = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionRequestId: "req-blocked-by-missing-tariff-integrity-review",
        logicalOperationId: "op-blocked-missing-tariff",
        attemptOrdinal: 1,
        runId: defaultRunId,
        assessmentId,
        executionLeaseToken: defaultLeaseToken,
        agentRole: "assessment-root",
        operationType: "SYNTHESIS",
        requestedProvider: "anthropic",
        requestedModel: "nghi/claude-sonnet-4.6",
        inputTokensUpperBound: 1000,
        outputTokensUpperBound: 1000,
      });

    assert.equal(blockedRes.status, 201);

    // Verify zero ModelUsageReceipt persisted in SETTLED state
    const receipt = await prisma.modelUsageReceipt.findUnique({
      where: { invocationId: admission.invocationId },
    });
    assert.equal(
      receipt,
      null,
      "Must not persist ModelUsageReceipt when tariff snapshot is missing",
    );
  });

  // -------------------------------------------------------------------------
  // RED Test 2F: Usage Exceeding Admitted Maximum Exposure Routes to INTEGRITY_REVIEW
  // -------------------------------------------------------------------------
  it("RED Test 2F: usage exceeding admitted maximum exposure routes to INTEGRITY_REVIEW, retains exposure, and keeps slot blocked (ADR-028 Line 138)", async () => {
    // Small token bounds keep the later usage above the admitted exposure. The
    // server now includes the most expensive cache bucket when sizing that bound.
    const admission = await requestAdmissionHelper(
      "req-settle-excessive-usage",
      {
        inputTokensUpperBound: 100,
        outputTokensUpperBound: 100,
      },
    );
    await consumeAdmissionHelper(admission);

    const initialAdm = await prisma.billableInvocationAdmission.findUnique({
      where: { id: admission.admissionId },
    });
    assert.ok(initialAdm);
    const admittedExposure = initialAdm.maximumExposureMicrocredits;
    assert.ok(admittedExposure > 0n && admittedExposure < 30_000n);

    // Settle with 30,000 microcredits of usage, above the server-issued bound.
    const settlePayload: BillableInvocationSettlementRequest = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
      inputTokens: 5_000,
      outputTokens: 1_000,
      totalTokens: 6_000,
      providerResponseId: "resp-excessive-1",
    };

    const settleRes = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(settlePayload);

    assert.equal(settleRes.status, 200);
    const body = successBody<BillableInvocationSettlementResponse>(settleRes);
    assert.equal(body.settled, false);
    assert.equal(body.state, ADMISSION_STATES.OUTCOME_UNKNOWN);
    assert.equal(body.slotReleased, false);

    // Verify reconciliation case routed to INTEGRITY_REVIEW with recorded anomaly
    const reconCase = await reconciliationFixtures(prisma).cases.findUnique({
      where: { invocationId: admission.invocationId },
    });
    assert.ok(reconCase, "BillingReconciliationCase must be created");
    assert.equal(reconCase.state, RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW);
    assert.ok(
      reconCase.conflictingPayload &&
        typeof reconCase.conflictingPayload === "object" &&
        !Array.isArray(reconCase.conflictingPayload),
    );
    const anomaly = reconCase.conflictingPayload as Record<string, unknown>;
    assert.equal(anomaly.reason, "EXCESSIVE_USAGE_BEYOND_ADMITTED_EXPOSURE");
    assert.equal(anomaly.calculatedMicrocredits, "30000");
    assert.equal(
      anomaly.maximumExposureMicrocredits,
      admittedExposure.toString(),
    );

    // Concurrency slot must remain BLOCKED: next request fails with 429/409
    await occupyOtherWalletSlots();
    const blockedRes = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionRequestId: "req-blocked-by-excessive-usage-integrity-review",
        logicalOperationId: "op-blocked-excessive-usage",
        attemptOrdinal: 1,
        runId: defaultRunId,
        assessmentId,
        executionLeaseToken: defaultLeaseToken,
        agentRole: "assessment-root",
        operationType: "SYNTHESIS",
        requestedProvider: "anthropic",
        requestedModel: "nghi/claude-sonnet-4.6",
        inputTokensUpperBound: 1000,
        outputTokensUpperBound: 1000,
      });

    assert.ok(
      blockedRes.status === 429 || blockedRes.status === 409,
      `Expected 429 or 409 due to retained exposure holding concurrency slot, got ${blockedRes.status}`,
    );

    // Verify admission exposure was NOT expanded beyond admitted ceiling
    const dbAdm = await prisma.billableInvocationAdmission.findUnique({
      where: { id: admission.admissionId },
    });
    assert.equal(dbAdm?.maximumExposureMicrocredits, admittedExposure);

    // Verify zero ModelUsageReceipt persisted in SETTLED state
    const receipt = await prisma.modelUsageReceipt.findUnique({
      where: { invocationId: admission.invocationId },
    });
    assert.equal(
      receipt,
      null,
      "Must not persist ModelUsageReceipt when usage exceeds admitted exposure",
    );
  });

  // -------------------------------------------------------------------------
  // RED Test 2D: Settlement Replay Idempotency vs Conflicting Payload (ADR-028 Line 138)
  // -------------------------------------------------------------------------
  it("RED Test 2D: handles settlement replay idempotently for identical payload, rejects conflicting payload with 409", async () => {
    const admission = await requestAdmissionHelper("req-settle-idempotency");
    await consumeAdmissionHelper(admission);

    const originalPayload: BillableInvocationSettlementRequest = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
      inputTokens: 8_000,
      outputTokens: 1_200,
      totalTokens: 9_200,
      durationMs: 950,
      providerResponseId: "resp-idempotent-original",
    };

    // First settlement
    const firstRes = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(originalPayload);

    assert.equal(firstRes.status, 200);
    const firstBody =
      successBody<BillableInvocationSettlementResponse>(firstRes);
    assert.equal(firstBody.settled, true);
    assert.equal(firstBody.calculatedMicrocredits, "42000"); // 8000*3 + 1200*15 = 24000 + 18000 = 42000

    // Lost-response retry with exact same settlement payload (ADR-028 Line 138)
    const retryRes = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(originalPayload);

    assert.equal(
      retryRes.status,
      200,
      "Lost-response retry must return HTTP 200 idempotently",
    );
    const retryBody =
      successBody<BillableInvocationSettlementResponse>(retryRes);
    assert.equal(retryBody.settled, true);
    assert.equal(retryBody.calculatedMicrocredits, "42000");
    assert.equal(retryBody.slotReleased, true);

    // Verify only 1 ModelUsageReceipt row exists in DB
    const receiptCount = await prisma.modelUsageReceipt.count({
      where: { invocationId: admission.invocationId },
    });
    assert.equal(
      receiptCount,
      1,
      "Idempotent retry must not duplicate ModelUsageReceipt",
    );

    // Conflicting replay with different token count on already settled invocation
    const conflictingPayload: BillableInvocationSettlementRequest = {
      ...originalPayload,
      inputTokens: 99_999,
    };

    const conflictRes = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(conflictingPayload);

    assert.equal(
      conflictRes.status,
      409,
      "Conflicting payload on settled invocation must be rejected with 409",
    );
    const problem = problemBody(conflictRes);
    assert.equal(problem.code, BILLING_ERROR_CODES.admissionAlreadySettled);
  });

  // -------------------------------------------------------------------------
  // RED Test 3A: Worker reports abort without durable proof -> DISPATCH_UNKNOWN
  // -------------------------------------------------------------------------
  it("closes explicit quota rejection without debit, replays safely and allows another admission", async () => {
    const admission = await requestAdmissionHelper("quota-rejected");
    await consumeAdmissionHelper(admission);
    const before = await prisma.billingWallet.findUniqueOrThrow({
      where: { id: customerWalletId },
    });
    const payload = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.FAILED,
      responseStatus: "402",
      finishReason: PROVIDER_REJECTION_REASONS.quotaExceeded,
    };
    const settle = (body = payload) =>
      httpRequest(app)
        .post("/internal/billing/usage/settle")
        .set("x-worker-api-key", WORKER_TEST_API_KEY)
        .send(body);
    // Both callbacks enter before closure to exercise the under-lock replay path.
    const [response, concurrent] = await Promise.all([settle(), settle()]);
    assert.equal(concurrent.status, 200);
    assert.deepEqual(successBody(concurrent), successBody(response));
    assert.equal(response.status, 200);
    const result = successBody<BillableInvocationSettlementResponse>(response);
    assert.equal(result.state, ADMISSION_STATES.CONFIRMED_NO_USAGE);
    assert.equal(result.slotReleased, true);
    assert.equal(result.debitedMicrocredits, "0");
    const replay = await settle();
    assert.equal(replay.status, 200);
    assert.deepEqual(successBody(replay), result);
    const after = await prisma.billingWallet.findUniqueOrThrow({
      where: { id: customerWalletId },
    });
    assert.equal(after.balanceMicrocredits, before.balanceMicrocredits);
    assert.equal(
      await prisma.modelUsageReceipt.count({
        where: { admissionId: admission.admissionId },
      }),
      0,
    );
    assert.equal(
      await prisma.creditLedgerEntry.count({
        where: { admissionId: admission.admissionId },
      }),
      0,
    );
    const persisted =
      await prisma.billableInvocationAdmission.findUniqueOrThrow({
        where: { id: admission.admissionId },
      });
    assert.equal(persisted.maximumExposureMicrocredits, 0n);
    assert.equal(
      persisted.initialExposureMicrocredits?.toString(),
      admission.maximumExposureMicrocredits,
    );
    await requestAdmissionHelper("after-quota-rejected");
  });

  it.each([
    { responseStatus: "402", finishReason: "OTHER_ERROR" },
    {
      responseStatus: "500",
      finishReason: PROVIDER_REJECTION_REASONS.quotaExceeded,
    },
    {
      responseStatus: "402",
      finishReason: PROVIDER_REJECTION_REASONS.quotaExceeded,
      inputTokens: 1,
    },
    {
      responseStatus: "402",
      finishReason: PROVIDER_REJECTION_REASONS.quotaExceeded,
      workerClaimedPreSocketError: true,
    },
  ])("keeps ambiguous provider failures blocked: %j", async (failure) => {
    const admission = await requestAdmissionHelper("ambiguous-quota");
    await consumeAdmissionHelper(admission);
    const response = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionId: admission.admissionId,
        invocationId: admission.invocationId,
        capabilityToken: admission.capabilityToken,
        attemptOrdinal: 1,
        providerCompletionState: PROVIDER_COMPLETION_STATES.FAILED,
        ...failure,
      });
    assert.equal(response.status, 200);
    assert.equal(
      successBody<BillableInvocationSettlementResponse>(response).slotReleased,
      false,
    );
    const persisted =
      await prisma.billableInvocationAdmission.findUniqueOrThrow({
        where: { id: admission.admissionId },
      });
    assert.equal(persisted.state, ADMISSION_STATES.DISPATCH_UNKNOWN);
    assert.equal(
      persisted.maximumExposureMicrocredits.toString(),
      admission.maximumExposureMicrocredits,
    );
    // A later quota-shaped callback cannot rewrite an already ambiguous dispatch into no usage.
    const late = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionId: admission.admissionId,
        invocationId: admission.invocationId,
        capabilityToken: admission.capabilityToken,
        attemptOrdinal: 1,
        providerCompletionState: PROVIDER_COMPLETION_STATES.FAILED,
        responseStatus: "402",
        finishReason: PROVIDER_REJECTION_REASONS.quotaExceeded,
      });
    assert.equal(late.status, 200);
    assert.equal(
      successBody<BillableInvocationSettlementResponse>(late).slotReleased,
      false,
    );
  });

  it("RED Test 3A: transitions unverified abort to DISPATCH_UNKNOWN, retains exposure, and keeps slot blocked", async () => {
    const admission = await requestAdmissionHelper(
      "req-settle-unverified-abort",
    );
    await consumeAdmissionHelper(admission);

    // Worker reports failure / abort without independent proof
    const settlePayload: BillableInvocationSettlementRequest = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.FAILED,
      finishReason: "aborted_by_client_network_disconnect",
    };

    const res = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(settlePayload);

    // Server must reject closing usage: returns 202 or 200 with state DISPATCH_UNKNOWN and slotBlocked
    assert.ok(res.status === 200 || res.status === 202);
    const body = successBody<BillableInvocationSettlementResponse>(res);
    assert.equal(body.settled, false);
    assert.equal(body.state, ADMISSION_STATES.DISPATCH_UNKNOWN);
    assert.equal(body.slotReleased, false);

    // Concurrency slot must remain BLOCKED: next request fails with 429/409
    const blockedPayload: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-should-be-blocked-by-dispatch-unknown",
      logicalOperationId: "op-blocked",
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 1000,
    };

    await occupyOtherWalletSlots();
    const blockedRes = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(blockedPayload);

    assert.ok(blockedRes.status === 429 || blockedRes.status === 409);
    assert.equal(
      problemBody(blockedRes).code,
      BILLING_ERROR_CODES.walletConcurrencyLimitExceeded,
    );
  });

  // -------------------------------------------------------------------------
  // RED Test 3B: Worker-Signed HMAC is INSUFFICIENT for IN_FLIGHT -> DISPATCH_UNKNOWN
  // -------------------------------------------------------------------------
  it("RED Test 3B: refuses to close IN_FLIGHT on worker-signed HMAC claim, forces DISPATCH_UNKNOWN, and blocks slot", async () => {
    const admission = await requestAdmissionHelper(
      "req-settle-worker-hmac-insufficient",
    );
    await consumeAdmissionHelper(admission);

    // Worker attempts to claim LOCAL_PRE_SOCKET_REJECTION with mathematically valid HMAC
    const failureCategory = "LOCAL_PRE_SOCKET_REJECTION";
    const clientTimestamp = new Date().toISOString();
    const validHmac = computeWorkerPreSocketRejectionHmac(
      admission.capabilityToken,
      admission.admissionId,
      admission.invocationId,
      failureCategory,
      clientTimestamp,
    );

    const settlePayload: BillableInvocationSettlementRequest = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.FAILED,
      workerClaimedPreSocketError: true,
      workerClaimFailureCategory: failureCategory,
      workerClaimTimestamp: clientTimestamp,
      workerClaimSignature: validHmac,
    };

    const res = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(settlePayload);

    // Invariant (ADR-028 Line 94): Server MUST NOT trust worker HMAC to transition to CONFIRMED_NO_USAGE
    assert.ok(res.status === 200 || res.status === 202);
    const body = successBody<BillableInvocationSettlementResponse>(res);
    assert.notEqual(body.state, ADMISSION_STATES.CONFIRMED_NO_USAGE);
    assert.equal(body.state, ADMISSION_STATES.DISPATCH_UNKNOWN);
    assert.equal(body.slotReleased, false);

    // Verify slot remains strictly held
    const dbAdm = await prisma.billableInvocationAdmission.findUnique({
      where: { invocationId: admission.invocationId },
    });
    assert.equal(dbAdm?.state, ADMISSION_STATES.DISPATCH_UNKNOWN);
    assert.ok(dbAdm && dbAdm.maximumExposureMicrocredits > 0n);

    // Verify wallet concurrency slot is STILL BLOCKED
    await occupyOtherWalletSlots();
    const blockedRes = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionRequestId: "req-blocked-by-hmac-disallow",
        logicalOperationId: "op-blocked-hmac",
        attemptOrdinal: 1,
        runId: defaultRunId,
        assessmentId,
        executionLeaseToken: defaultLeaseToken,
        agentRole: "assessment-root",
        operationType: "SYNTHESIS",
        requestedProvider: "anthropic",
        requestedModel: "nghi/claude-sonnet-4.6",
        inputTokensUpperBound: 1000,
        outputTokensUpperBound: 1000,
      });

    assert.ok(blockedRes.status === 429 || blockedRes.status === 409);
    assert.equal(
      problemBody(blockedRes).code,
      BILLING_ERROR_CODES.walletConcurrencyLimitExceeded,
    );
  });

  // -------------------------------------------------------------------------
  // RED Test 3C: Audited Provider Reconciliation for DISPATCH_UNKNOWN
  // -------------------------------------------------------------------------
  it("S7 keeps the retired signed-provider resolution route unavailable to workers and Admins", async () => {
    // Manual Admin decisions now use cases/:id/decide; no flag can re-enable an artifact-based release path.
    for (const enabled of ["OFF", "ON"]) {
      process.env.PROVIDER_RECONCILIATION_AUTOMATED_RELEASE = enabled;
      const response = await httpRequest(app)
        .post("/admin/billing/reconciliation/resolve-no-usage")
        .set("Authorization", `Bearer ${adminToken}`)
        .send({});
      assert.equal(response.status, 404);
    }
    process.env.PROVIDER_RECONCILIATION_AUTOMATED_RELEASE = "OFF";
  });

  // -------------------------------------------------------------------------
  // RED Test 3D: Pre-Consume Atomic Cancellation & Race Condition
  // -------------------------------------------------------------------------
  it("RED Test 3D: allows atomic pre-consume cancel, fails closed if already IN_FLIGHT, and serializes concurrent race", async () => {
    // Subcase 3D.1: Cancel before consume succeeds
    const admissionA = await requestAdmissionHelper(
      "req-cancel-pre-consume-success",
    );
    const cancelPayloadA: BillableInvocationCancelRequest = {
      admissionId: admissionA.admissionId,
      invocationId: admissionA.invocationId,
      capabilityToken: admissionA.capabilityToken,
      cancellationReason: "aborted_before_model_call",
    };

    const cancelResA = await httpRequest(app)
      .post("/internal/billing/admission/cancel")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(cancelPayloadA);

    assert.equal(cancelResA.status, 200);

    const dbAdmA = await prisma.billableInvocationAdmission.findUnique({
      where: { invocationId: admissionA.invocationId },
    });
    assert.equal(dbAdmA?.state, ADMISSION_STATES.CONFIRMED_NO_USAGE);
    assert.equal(dbAdmA?.maximumExposureMicrocredits, 0n);

    // Why: A worker can lose the first HTTP response after the cancellation committed.
    // How: Replay the same capability and verify the terminal receipt without another state write.
    // Invariant: Recovery may clear its encrypted envelope, while an IN_FLIGHT race still returns 409 below.
    const replayCancelA = await httpRequest(app)
      .post("/internal/billing/admission/cancel")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(cancelPayloadA);
    assert.equal(replayCancelA.status, 200);
    assert.equal(
      successBody<{ slotReleased: boolean }>(replayCancelA).slotReleased,
      true,
    );
    const dbAdmAAfterReplay =
      await prisma.billableInvocationAdmission.findUnique({
        where: { invocationId: admissionA.invocationId },
      });
    assert.equal(dbAdmAAfterReplay?.version, dbAdmA?.version);

    // Slot is immediately free
    const nextAdmA = await requestAdmissionHelper("req-cancel-freed-slot");
    assert.equal(nextAdmA.state, ADMISSION_STATES.ADMITTED);

    // Subcase 3D.2: Sequential cancel attempt after consume must fail closed with 409 Conflict
    await consumeAdmissionHelper(nextAdmA); // now IN_FLIGHT

    const cancelResB = await httpRequest(app)
      .post("/internal/billing/admission/cancel")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionId: nextAdmA.admissionId,
        invocationId: nextAdmA.invocationId,
        capabilityToken: nextAdmA.capabilityToken,
        cancellationReason: "late_abort_after_consume",
      });

    assert.equal(
      cancelResB.status,
      409,
      "Cancel must be rejected with 409 when admission is already IN_FLIGHT",
    );
    assert.equal(
      problemBody(cancelResB).code,
      BILLING_ERROR_CODES.admissionAlreadyInFlight,
    );

    // Concurrency slot must remain held
    const dbAdmB = await prisma.billableInvocationAdmission.findUnique({
      where: { invocationId: nextAdmA.invocationId },
    });
    assert.equal(dbAdmB?.state, ADMISSION_STATES.IN_FLIGHT);

    // Subcase 3D.3: Simultaneous race condition (cancel vs consume)
    // Settle nextAdmA first to free slot for race test
    await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionId: nextAdmA.admissionId,
        invocationId: nextAdmA.invocationId,
        capabilityToken: nextAdmA.capabilityToken,
        attemptOrdinal: 1,
        providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
        inputTokens: 100,
        outputTokens: 10,
        totalTokens: 110,
      });

    const admissionRace = await requestAdmissionHelper(
      "req-cancel-consume-race",
    );
    const [cancelRaceRes, consumeRaceRes] = await Promise.all([
      httpRequest(app)
        .post("/internal/billing/admission/cancel")
        .set("x-worker-api-key", WORKER_TEST_API_KEY)
        .send({
          admissionId: admissionRace.admissionId,
          invocationId: admissionRace.invocationId,
          capabilityToken: admissionRace.capabilityToken,
          cancellationReason: "simultaneous_cancel_race",
        }),
      httpRequest(app)
        .post("/internal/billing/admission/consume")
        .set("x-worker-api-key", WORKER_TEST_API_KEY)
        .send({
          admissionId: admissionRace.admissionId,
          invocationId: admissionRace.invocationId,
          capabilityToken: admissionRace.capabilityToken,
        }),
    ]);

    // Exactly one operation must succeed (200), the other must fail (409 Conflict)
    const statuses = [cancelRaceRes.status, consumeRaceRes.status].sort();
    assert.deepEqual(
      statuses,
      [200, 409],
      "Exactly one of cancel or consume must win with 200, and loser gets 409",
    );

    const dbAdmRace = await prisma.billableInvocationAdmission.findUnique({
      where: { invocationId: admissionRace.invocationId },
    });

    if (consumeRaceRes.status === 200) {
      // Consume won: state must be IN_FLIGHT and concurrency slot remains held
      assert.equal(dbAdmRace?.state, ADMISSION_STATES.IN_FLIGHT);
      await occupyOtherWalletSlots();
      const blockedRaceAttempt = await httpRequest(app)
        .post("/internal/billing/admission/request")
        .set("x-worker-api-key", WORKER_TEST_API_KEY)
        .send({
          admissionRequestId: "req-blocked-by-consume-race-win",
          logicalOperationId: "op-blocked-race",
          attemptOrdinal: 1,
          runId: defaultRunId,
          assessmentId,
          executionLeaseToken: defaultLeaseToken,
          agentRole: "assessment-root",
          operationType: "SYNTHESIS",
          requestedProvider: "anthropic",
          requestedModel: "nghi/claude-sonnet-4.6",
          inputTokensUpperBound: 1000,
          outputTokensUpperBound: 1000,
        });
      assert.ok(
        blockedRaceAttempt.status === 429 || blockedRaceAttempt.status === 409,
      );
    } else {
      // Cancel won: state must be CONFIRMED_NO_USAGE and concurrency slot is freed
      assert.equal(dbAdmRace?.state, ADMISSION_STATES.CONFIRMED_NO_USAGE);
      const freeRaceAttempt = await requestAdmissionHelper(
        "req-freed-by-cancel-race-win",
      );
      assert.equal(freeRaceAttempt.state, ADMISSION_STATES.ADMITTED);
    }
  });

  // -------------------------------------------------------------------------
  // RED Test 4: Provider Timeout / Stream Disconnect -> OUTCOME_UNKNOWN
  // -------------------------------------------------------------------------
  it("RED Test 4: marks mid-stream timeout as OUTCOME_UNKNOWN, keeps slot blocked, and retains exposure", async () => {
    const admission = await requestAdmissionHelper("req-settle-stream-timeout");
    await consumeAdmissionHelper(admission);

    const timeoutPayload: BillableInvocationSettlementRequest = {
      admissionId: admission.admissionId,
      invocationId: admission.invocationId,
      capabilityToken: admission.capabilityToken,
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.OUTCOME_UNKNOWN,
      finishReason: "read_timeout_after_300s",
    };

    const res = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(timeoutPayload);

    assert.ok(res.status === 200 || res.status === 202);
    const body = successBody<BillableInvocationSettlementResponse>(res);
    assert.equal(body.settled, false);
    assert.equal(body.state, ADMISSION_STATES.OUTCOME_UNKNOWN);
    assert.equal(body.slotReleased, false);

    // Concurrency slot must remain BLOCKED
    await occupyOtherWalletSlots();
    const blockedRes = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionRequestId: "req-blocked-by-timeout-unknown",
        logicalOperationId: "op-blocked-timeout",
        attemptOrdinal: 1,
        runId: defaultRunId,
        assessmentId,
        executionLeaseToken: defaultLeaseToken,
        agentRole: "assessment-root",
        operationType: "SYNTHESIS",
        requestedProvider: "anthropic",
        requestedModel: "nghi/claude-sonnet-4.6",
        inputTokensUpperBound: 1000,
        outputTokensUpperBound: 1000,
      });

    assert.ok(blockedRes.status === 429 || blockedRes.status === 409);
    assert.equal(
      problemBody(blockedRes).code,
      BILLING_ERROR_CODES.walletConcurrencyLimitExceeded,
    );
  });
});
