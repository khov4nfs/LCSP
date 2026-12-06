import {
  WORKER_RECOVERY_OPERATIONS,
  WORKER_RECOVERY_KINDS,
} from "@lcsp/contracts/billing";
import { PrismaRunSafetyState } from "../src/modules/billing/infrastructure/persistence/prisma-run-safety-state.js";
import {
  readOutputEvaluation,
  seedOutputEvaluation,
} from "./support/output-evaluation-fixture.js";
import { MODEL_USAGE_RECORD_KINDS } from "@lcsp/contracts/billing";
// The tariff, worker fixture and request must use the same configured provider alias.
import * as assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { execFile, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);

import type { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  LegalSourceLifecycleStatus,
  PrismaClient,
  WorkerRecoveryArtifactKind,
} from "@prisma/client";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { AGENT_EXECUTION_STATES } from "@lcsp/contracts/assessment";
import {
  ADMISSION_FUNDING_PRINCIPALS,
  ADMISSION_STATES,
  BILLING_AUDIT_EVENT_TYPES,
  BILLING_ERROR_CODES,
  BILLING_ROLLOUT_MODES,
  MODEL_PRICING_SCOPES,
  MODEL_ATTEMPT_STATUSES,
  USAGE_INFERRED_FEATURES,
  MODEL_USAGE_DEBIT_MODES,
  PROVIDER_COMPLETION_STATES,
  RECONCILIATION_DECISION_ACTIONS,
  TOKEN_BUCKET_POLICIES,
  RUN_SAFETY_ERROR_CODES,
  type BillableInvocationAdmissionRequest,
  type BillableInvocationAdmissionResponse,
  type BillableInvocationSettlementResponse,
} from "@lcsp/contracts/billing";
// Capability hashing and signing run only in the Node billing path.
import {
  computeAdmissionRequestFingerprint,
  deriveAdmissionCapabilityDigest,
  deriveAdmissionCapabilitySecret,
} from "@lcsp/contracts/billing/server";
import { RULE_SET_PREPARATION_SYSTEM_ACTOR } from "@lcsp/contracts/compliance-rule-set";

import { AppModule } from "../src/app.module.js";
import { BillingRolloutAuthorityService } from "../src/modules/billing/application/shared/billing-rollout-authority.service.js";
import { UsageAnalyticsReader } from "../src/modules/billing/application/shared/usage-analytics.reader.js";
import {
  adminUsageQuerySchema,
  USAGE_ANALYTICS_DIMENSIONS,
  USAGE_METADATA_SOURCES,
} from "@lcsp/contracts/billing";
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
const defaultLeaseToken = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const defaultRunId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

function listeningPort(application: INestApplication): number {
  // Why: Nest's generic HTTP-server return is untyped, while these tests require a real bound port.
  // How: Narrow the Node server surface and validate the address before building the worker URL.
  // Invariant: A missing listener fails before a Python subprocess can call an unintended endpoint.
  const server = application.getHttpServer() as {
    address(): AddressInfo | string | null;
  };
  const address = server.address();
  assert.ok(address && typeof address !== "string" && address.port > 0);
  return address.port;
}

function pythonResult(line: string): Record<string, unknown> {
  // Why: JSON.parse returns any, which can conceal malformed subprocess output.
  // How: Require an object before its individual fields are asserted by the caller.
  // Invariant: Python stdout is never trusted as a typed success receipt without validation.
  const value: unknown = JSON.parse(line);
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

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

describe("WP8 Phase B: Server-issued Admission Control & Concurrency Slot (Postgres e2e)", () => {
  const previousDebitMode = process.env.MODEL_USAGE_DEBIT;
  let app: INestApplication;
  let prisma: PrismaClient;
  let customerUserId: string;
  let customerWalletId: string;
  let assessmentId: string;
  let publishedSnapshotId: string;
  let publishedAssignmentId: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    // Exercise admission-only authority even if a developer's local dotenv enables shadow settlement.
    process.env.MODEL_USAGE_DEBIT = MODEL_USAGE_DEBIT_MODES.OFF;
    process.env.WORKER_API_KEY = WORKER_TEST_API_KEY;
    // Why: This Phase B suite asserts admission-only authority, independent of the developer's SHADOW setting.
    // How: Pin OFF before AppModule reads configuration and restore the caller's value after the suite.
    // Invariant: Test startup cannot silently upgrade an admission to shadow settlement authority.
    process.env.MODEL_USAGE_DEBIT = "OFF";
    process.env.BILLING_ADMISSION_MASTER_KEY =
      "server-dedicated-admission-master-key-secret-32b";
    await ensureMigratedSchema();
    ensureIdempotentMigrateDeploy();

    prisma = new PrismaClient({ adapter: new PrismaPg(TEST_DATABASE_URL) });
    await prisma.$connect();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    await app.listen(0);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (prisma) await prisma.$disconnect();
    if (previousDebitMode === undefined) {
      delete process.env.MODEL_USAGE_DEBIT;
    } else {
      process.env.MODEL_USAGE_DEBIT = previousDebitMode;
    }
  });

  // Admin cases exercise live debit authority without leaking it into customer tests.
  afterEach(() =>
    app?.get(BillingRolloutAuthorityService).setTestRolloutOverride(null),
  );

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(`
      ALTER TABLE "BillableInvocationAdmission" ENABLE TRIGGER "BillableInvocationAdmission_initial_exposure_insert";
      ALTER TABLE "BillableInvocationAdmission" ENABLE TRIGGER "BillableInvocationAdmission_initial_exposure_immutable";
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

    // Ensure wallet exists for customer with 100 credits (100,000,000 microcredits)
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
        id: `asm-e2e-${Date.now()}-${randomUUID()}`,
        name: "Admission E2E Assessment",
        ownerId: customerUserId,
      },
    });
    assessmentId = assessment.id;

    // Create an active AssessmentRuntime for assessmentId with default lease and run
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

    // Publish a valid tariff snapshot & assignment for Anthropic Claude Sonnet 4.6 (canonical allowlist model)
    const snapshot = await prisma.customerModelTariffSnapshot.create({
      data: {
        scope: MODEL_PRICING_SCOPES.exactModel,
        provider: "anthropic",
        resolvedModel: "nghi/claude-sonnet-4.6",
        normalizedScopeKey: `EXACT_MODEL:anthropic:nghi/claude-sonnet-4.6`,
        version: 1,
        accountingUnitVersion: 1,
        inputMicrocreditsPerMillion: 3_000_000n,
        outputMicrocreditsPerMillion: 15_000_000n,
        reasoningPolicy: TOKEN_BUCKET_POLICIES.unsupported,
        cachedInputPolicy: TOKEN_BUCKET_POLICIES.unsupported,
        cacheWritePolicy: TOKEN_BUCKET_POLICIES.unsupported,
        idempotencyKey: `publish-admission-${Date.now()}-${randomUUID()}`,
        requestFingerprint: "a".repeat(64),
        publishedBy: "system-test",
        auditReason: "E2E Admission seed tariff",
      },
    });
    publishedSnapshotId = snapshot.id;

    const assignment = await prisma.customerModelTariffAssignment.create({
      data: {
        tariffSnapshotId: snapshot.id,
        scope: MODEL_PRICING_SCOPES.exactModel,
        normalizedScopeKey: "EXACT_MODEL:anthropic:nghi/claude-sonnet-4.6",
        effectiveFrom: new Date(Date.now() - 3600_000), // 1 hour ago
        effectiveTo: null,
        createdBy: "system-test",
      },
    });
    publishedAssignmentId = assignment.id;
  });

  it.each([MODEL_USAGE_DEBIT_MODES.OFF, MODEL_USAGE_DEBIT_MODES.ON])(
    "releases the wallet slot after completed usage awaits pricing without debit or redispatch (%s)",
    async (mode) => {
      app.get(BillingRolloutAuthorityService).setTestRolloutOverride({
        rolloutMode:
          mode === MODEL_USAGE_DEBIT_MODES.ON
            ? BILLING_ROLLOUT_MODES.DEBIT_ENABLED
            : BILLING_ROLLOUT_MODES.ADMISSION_REQUIRED,
        debitMode: mode,
      });
      await prisma.billingWallet.update({
        where: { id: customerWalletId },
        data: { accountingUnitVersion: 2 },
      });
      // A completed response with an unsupported bucket is known usage, not an active provider call.
      const request: BillableInvocationAdmissionRequest = {
        admissionRequestId: "req-pricing-pending",
        logicalOperationId: "op-pricing-pending",
        attemptOrdinal: 1,
        runId: defaultRunId,
        assessmentId,
        executionLeaseToken: defaultLeaseToken,
        agentRole: "assessment-root",
        operationType: "SYNTHESIS",
        requestedProvider: "anthropic",
        requestedModel: "nghi/claude-sonnet-4.6",
        inputTokensUpperBound: 1000,
        outputTokensUpperBound: 100,
      };
      const post = (path: string, payload: object) =>
        httpRequest(app)
          .post(path)
          .set("x-worker-api-key", WORKER_TEST_API_KEY)
          .send(payload);
      const issued = await post("/internal/billing/admission/request", request);
      assert.equal(issued.status, 201);
      const admission =
        successBody<BillableInvocationAdmissionResponse>(issued);
      const capability = {
        admissionId: admission.admissionId,
        invocationId: admission.invocationId,
        capabilityToken: admission.capabilityToken,
      };
      assert.equal(
        (await post("/internal/billing/admission/consume", capability)).status,
        200,
      );
      // Model a historical admission whose original pinned tariff was unavailable, not an intentionally free optional bucket.
      await prisma.billableInvocationAdmission.update({
        where: { id: admission.admissionId },
        data: { tariffSnapshotId: null },
      });
      const walletBefore = await prisma.billingWallet.findUniqueOrThrow({
        where: { id: customerWalletId },
      });
      const evidence = {
        ...capability,
        attemptOrdinal: 1,
        providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
        inputTokens: 10,
        outputTokens: 2,
        cachedInputTokens: 5,
        totalTokens: 17,
        providerResponseId: "response-awaiting-price",
        toolCallIds: ["tool-pending-price"],
      };
      // Competing callbacks serialize to one durable completed result.
      const [response, concurrentReplay] = await Promise.all([
        post("/internal/billing/usage/settle", evidence),
        post("/internal/billing/usage/settle", evidence),
      ]);
      assert.equal(concurrentReplay.status, 200);
      assert.deepEqual(successBody(concurrentReplay), successBody(response));
      assert.equal(response.status, 200);
      const result =
        successBody<BillableInvocationSettlementResponse>(response);
      assert.equal(result.slotReleased, true);
      assert.equal(result.settled, false);
      assert.equal(result.calculatedMicrocredits, null);
      assert.equal(result.debitedMicrocredits, "0");
      const stored = await prisma.billableInvocationAdmission.findUniqueOrThrow(
        { where: { id: admission.admissionId } },
      );
      assert.ok(stored.settlementFingerprint);
      assert.ok(stored.reconciliationCaseId);
      assert.equal(stored.state, ADMISSION_STATES.PRICING_PENDING);
      assert.equal(
        JSON.stringify(stored.reconciliationData).includes(
          admission.capabilityToken,
        ),
        false,
      );
      // An Admin cannot erase known usage by declaring that this completed invocation used no tokens.
      const signIn = await httpRequest(app).post("/auth/sign-in").send({
        email: "nomembership@acme.test",
        password: "NoMembership123!",
      });
      assert.equal(signIn.status, 200);
      const adminToken = successBody<{ session_token: string }>(
        signIn,
      ).session_token;
      const noUsage = await httpRequest(app)
        .post(
          `/admin/billing/reconciliation/cases/${stored.reconciliationCaseId}/decide`,
        )
        .set("Authorization", `Bearer ${adminToken}`)
        .send({
          decision: RECONCILIATION_DECISION_ACTIONS.confirmNoUsage,
          idempotencyKey: "cannot-erase-completed-usage",
          auditRationale:
            "Known usage must remain available for later pricing review",
        });
      assert.equal(noUsage.status, 409);

      const metadata = stored.reconciliationData as {
        conflictingPayload: {
          cachedInputTokens: number;
          providerResponseId: string;
        };
      };
      assert.equal(metadata.conflictingPayload.cachedInputTokens, 5);
      assert.equal(
        metadata.conflictingPayload.providerResponseId,
        evidence.providerResponseId,
      );
      assert.deepEqual(stored.emittedToolCallIds, evidence.toolCallIds);
      assert.equal(
        await prisma.modelUsageReceipt.count({
          where: { admissionId: stored.id },
        }),
        0,
      );
      const walletAfter = await prisma.billingWallet.findUniqueOrThrow({
        where: { id: customerWalletId },
      });
      assert.equal(
        walletAfter.balanceMicrocredits,
        walletBefore.balanceMicrocredits,
      );
      assert.equal(
        await prisma.creditLedgerEntry.count({
          where: { admissionId: stored.id },
        }),
        0,
      );
      // Exact retry is stable; changed evidence cannot replace the durable usage or debit the wallet later.
      assert.deepEqual(
        successBody(await post("/internal/billing/usage/settle", evidence)),
        result,
      );
      assert.equal(
        (
          await post("/internal/billing/usage/settle", {
            ...evidence,
            outputTokens: 3,
          })
        ).status,
        409,
      );
      assert.equal(
        (await post("/internal/billing/admission/consume", capability)).status,
        409,
      );
      assert.equal(
        (
          await post("/internal/billing/admission/request", {
            ...request,
            admissionRequestId: "repeat-pending",
            attemptOrdinal: 2,
          })
        ).status,
        409,
      );
      // Recovery can replay the completed answer while finance remains pending.
      await prisma.workerRecoveryArtifact.create({
        data: {
          admissionId: stored.id,
          invocationId: stored.invocationId,
          runId: stored.runId,
          stepId: "step-pending",
          kind: WorkerRecoveryArtifactKind.MODEL_RESPONSE,
          ciphertext: "opaque-test-ciphertext",
          expiresAt: new Date(Date.now() + 60000),
        },
      });
      assert.equal(
        (
          await post("/internal/billing/recovery/operate", {
            operation: WORKER_RECOVERY_OPERATIONS.markTerminal,
            kind: WORKER_RECOVERY_KINDS.modelResponse,
            admissionId: stored.id,
          })
        ).status,
        200,
      );
      const next = await post("/internal/billing/admission/request", {
        ...request,
        admissionRequestId: "next-after-pricing-pending",
        logicalOperationId: "next-operation",
      });
      assert.equal(next.status, 201);
      // Completed review consumes no slot; three new physical operations may proceed.
      for (let slot = 2; slot <= 3; slot += 1) {
        assert.equal(
          (
            await post("/internal/billing/admission/request", {
              ...request,
              admissionRequestId: `pending-fill-${slot}`,
              logicalOperationId: `pending-fill-op-${slot}`,
            })
          ).status,
          201,
        );
      }
      const racing = await post("/internal/billing/admission/request", {
        ...request,
        admissionRequestId: "racing-after-pending",
        logicalOperationId: "racing-operation",
      });
      assert.equal(racing.status, 409);
    },
  );

  it("M2 serializes the final run-budget slot and preserves unknown exposure across workers", async () => {
    // Why: Separate workers can request the last bounded model call at the same instant.
    // How: Exercise the worker-key route against PostgreSQL with two real financial admissions.
    // Invariant: Only one run reservation succeeds; an unknown attempt cannot free its capacity.
    const source = await prisma.legalSourceVersion.create({
      data: {
        version: `run-budget-src-${randomUUID()}`,
        // Billing exercises a pinned preparation corpus, so its independent fixtures use history.
        status: LegalSourceLifecycleStatus.SUPERSEDED,
        activatedAt: new Date(),
        sourceManifest: {},
      },
    });
    const runId = randomUUID();
    await prisma.ruleSetPreparationRun.create({
      data: {
        id: runId,
        legalSourceVersionId: source.id,
        requestedBy: RULE_SET_PREPARATION_SYSTEM_ACTOR,
        executionState: "RUNNING",
        correlationId: `corr-${runId}`,
        idempotencyKey: `run-budget-${runId}`,
      },
    });
    const policy = {
      route_id: "primary",
      route_fingerprint: "a".repeat(64),
      credential_fingerprint: "b".repeat(64),
      endpoint_fingerprint: "c".repeat(64),
      sdk_fingerprint: "d".repeat(64),
      provider: "anthropic",
      protocol: "anthropic",
      model: "claude-sonnet-4-6",
      valid_from: 1,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      input_upper_bound: 100,
      output_upper_bound: 100,
    };
    const budget = {
      schema_version: 3,
      run_id: runId,
      candidate_sha: "0".repeat(40),
      model_routes_sha256: "e".repeat(64),
      credential_salt: "f".repeat(64),
      valid_from: 1,
      expires_at: null,
      maximum_calls: 1,
      maximum_input_tokens: 100,
      maximum_output_tokens: 100,
      maximum_total_tokens: 200,
      policies: [policy],
    };
    const canonical = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(canonical)
        : value && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([key, item]) => [key, canonical(item)]),
            )
          : value;
    const budgetFingerprint = createHash("sha256")
      .update(JSON.stringify(canonical(budget)))
      .digest("hex");
    const send = (payload: Record<string, unknown>) =>
      httpRequest(app)
        .post("/internal/billing/run-safety/operate")
        .set("x-worker-api-key", WORKER_TEST_API_KEY)
        .send({ runId, budgetFingerprint, ...payload });
    const initialized = await send({ operation: "INIT", budget });
    assert.equal(initialized.status, 200);
    // Why: TypeScript-only fixtures can accidentally use a different canonical fingerprint from Python.
    // How: A separate worker process parses the same budget and replays INIT through WorkerApiClient.
    // Invariant: Restart does not create a second budget or depend on local SQLite.
    const repoRoot = resolve(apiRoot, "../..");
    const pythonBin = resolve(repoRoot, "deepagents/.venv/bin/python");
    const pythonScript = `
import json, sys
from middleware.paid_admission import TokenRunBudget, fingerprint
from tools.common.capabilities.platform.api_client import WorkerApiClient
budget = TokenRunBudget.model_validate(json.loads(sys.argv[3]))
client = WorkerApiClient(sys.argv[1], sys.argv[2])
result = client.operate_run_budget({"operation": "INIT", "runId": budget.run_id,
    "budgetFingerprint": fingerprint(budget.model_dump(mode="json")),
    "budget": budget.model_dump(mode="json")})
assert result["budgetFingerprint"] == fingerprint(budget.model_dump(mode="json"))
print("RESTART_OK")
`;
    const { stdout } = await execFileAsync(
      pythonBin,
      [
        "-c",
        pythonScript,
        `http://127.0.0.1:${listeningPort(app)}`,
        WORKER_TEST_API_KEY,
        JSON.stringify(budget),
      ],
      {
        cwd: repoRoot,
        env: { ...process.env, PYTHONPATH: resolve(repoRoot, "deepagents") },
        encoding: "utf-8",
      },
    );
    assert.equal(stdout.trim(), "RESTART_OK");
    const forbidden = await httpRequest(app)
      .post("/internal/billing/run-safety/operate")
      .send({ operation: "SNAPSHOT", runId });
    assert.notEqual(forbidden.status, 200);
    const ids = [randomUUID(), randomUUID()];
    for (const invocationId of ids) {
      await prisma.billableInvocationAdmission.create({
        data: {
          invocationId,
          admissionRequestId: randomUUID(),
          requestFingerprint: "run-budget-test",
          logicalOperationId: randomUUID(),
          fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED,
          preparationRunId: runId,
          runId,
          agentRole: "rule-set-preparation",
          operationType: "PREPARATION",
          requestedModel: policy.model,
          resolvedProvider: policy.provider,
          resolvedModel: policy.model,
          runtimePolicyVersion: "WP8_PILOT_V1",
          appliedMaxOutputTokens: 100,
          maximumExposureMicrocredits: 0n,
          initialExposureMicrocredits: 1n,
          capabilityDigest: "a".repeat(64),
          state: ADMISSION_STATES.ADMITTED,
          expiresAt: new Date(Date.now() + 300_000),
          correlationId: `corr-${runId}`,
        },
      });
    }
    const identity = {
      route_id: policy.route_id,
      route_fingerprint: policy.route_fingerprint,
      credential_fingerprint: policy.credential_fingerprint,
      endpoint_fingerprint: policy.endpoint_fingerprint,
      sdk_fingerprint: policy.sdk_fingerprint,
      provider: policy.provider,
      protocol: policy.protocol,
      model: policy.model,
      agent_role: "rule-set-preparation",
    };
    const attempts = await Promise.all(
      ids.map((attemptId) => send({ operation: "ADMIT", attemptId, identity })),
    );
    assert.deepEqual(
      attempts.map((response) => response.status).sort(),
      [200, 409],
    );
    assert.equal(
      problemBody(attempts.find((response) => response.status === 409)!).code,
      RUN_SAFETY_ERROR_CODES.callLimit,
    );
    const winningId =
      ids[attempts.findIndex((response) => response.status === 200)];
    const unknown = await send({
      operation: "TRANSITION",
      attemptId: winningId,
      state: "OUTCOME_UNKNOWN",
    });
    assert.equal(unknown.status, 200);
    const replay = await send({
      operation: "ADMIT",
      attemptId: winningId,
      identity,
    });
    assert.equal(replay.status, 200);
    const changedBudget = { ...budget, maximum_calls: 2 };
    const changedFingerprint = createHash("sha256")
      .update(JSON.stringify(canonical(changedBudget)))
      .digest("hex");
    const changed = await httpRequest(app)
      .post("/internal/billing/run-safety/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        operation: "INIT",
        runId,
        budgetFingerprint: changedFingerprint,
        budget: changedBudget,
      });
    assert.equal(changed.status, 409);
    assert.equal(
      problemBody(changed).code,
      RUN_SAFETY_ERROR_CODES.budgetChanged,
    );
    const snapshot = await send({ operation: "SNAPSHOT" });
    assert.equal(snapshot.status, 200);
    const replacementSnapshot = await httpRequest(app)
      .post("/internal/billing/run-safety/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({ operation: "SNAPSHOT", runId });
    assert.equal(replacementSnapshot.status, 200);
    assert.equal(
      successBody<{ unresolvedAttempts: number }>(snapshot).unresolvedAttempts,
      1,
    );
    const journal = new PrismaRunSafetyState(prisma, runId);
    assert.equal((await journal.attempts()).length, 1);
    // Why: Provider usage above the pinned physical bound is an integrity breach, not free capacity.
    // How: Report a late over-bound receipt and inspect both durable unknown exposure and run stop state.
    // Invariant: A replacement worker must not gain another model call after this breach.
    const breach = await send({
      operation: "SETTLE",
      attemptId: winningId,
      usage: { inputTokens: 80, cachedInputTokens: 30, outputTokens: 1 },
    });
    assert.equal(breach.status, 200);
    assert.equal(successBody<{ state: string }>(breach).state, "STOPPED");
    const retained = (await journal.attempts()).find(
      (a) => a.attemptId === winningId,
    )!;
    assert.equal(retained.state, "OUTCOME_UNKNOWN");
    assert.equal(retained.inputExposure, 100n);
    // Why: PostgreSQL JSONB may reorder keys when a lost settlement response is retried.
    // How: Replay the same measured usage with reversed object key order on a separate physical attempt.
    // Invariant: Canonically identical evidence is idempotent and cannot be rejected as a conflict.
    const replayId = randomUUID();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${runId}, 0))`;
      return new PrismaRunSafetyState(tx, runId).writeAttempt(replayId, {
        runId,
        attemptId: replayId,
        state: "IN_FLIGHT",
        identity: {},
        inputExposure: 100n,
        outputExposure: 100n,
        history: [],
      });
    });
    const firstSettle = await send({
      operation: "SETTLE",
      attemptId: replayId,
      usage: { inputTokensIncludingCache: 5, outputTokens: 1 },
    });
    assert.equal(firstSettle.status, 200);
    const persistedUsage = (await journal.attempts()).find(
      (a) => a.attemptId === replayId,
    )!.usage;
    const reversedUsage = JSON.stringify(persistedUsage).startsWith(
      '{"inputTokensIncludingCache"',
    )
      ? { outputTokens: 1, inputTokensIncludingCache: 5 }
      : { inputTokensIncludingCache: 5, outputTokens: 1 };
    const lostResponseReplay = await send({
      operation: "SETTLE",
      attemptId: replayId,
      usage: reversedUsage,
    });
    assert.equal(lostResponseReplay.status, 200);
    // Why: A pre-M2 run may have spent its local SQLite allowance before this server table existed.
    // How: Seed an older billable attempt, then try to initialize a fresh zero-count budget for that run.
    // Invariant: Legacy exposure requires reconciliation; it cannot be silently reset on worker replacement.
    const legacyRunId = randomUUID();
    await prisma.ruleSetPreparationRun.create({
      data: {
        id: legacyRunId,
        legalSourceVersionId: source.id,
        requestedBy: RULE_SET_PREPARATION_SYSTEM_ACTOR,
        executionState: "RUNNING",
        correlationId: `corr-${legacyRunId}`,
        idempotencyKey: `legacy-budget-${legacyRunId}`,
      },
    });
    await prisma.billableInvocationAdmission.create({
      data: {
        invocationId: randomUUID(),
        admissionRequestId: randomUUID(),
        requestFingerprint: "legacy-run-budget",
        logicalOperationId: randomUUID(),
        fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED,
        preparationRunId: legacyRunId,
        runId: legacyRunId,
        agentRole: "rule-set-preparation",
        operationType: "PREPARATION",
        requestedModel: policy.model,
        resolvedProvider: policy.provider,
        resolvedModel: policy.model,
        runtimePolicyVersion: "WP8_PILOT_V1",
        appliedMaxOutputTokens: 100,
        maximumExposureMicrocredits: 0n,
        initialExposureMicrocredits: 1n,
        capabilityDigest: "a".repeat(64),
        state: ADMISSION_STATES.SETTLED,
        expiresAt: new Date(Date.now() + 300_000),
        correlationId: `corr-${legacyRunId}`,
      },
    });
    const legacyBudget = { ...budget, run_id: legacyRunId };
    const legacyFingerprint = createHash("sha256")
      .update(JSON.stringify(canonical(legacyBudget)))
      .digest("hex");
    const legacyInit = await httpRequest(app)
      .post("/internal/billing/run-safety/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        operation: "INIT",
        runId: legacyRunId,
        budgetFingerprint: legacyFingerprint,
        budget: legacyBudget,
      });
    assert.equal(legacyInit.status, 409);
    assert.equal(
      problemBody(legacyInit).code,
      RUN_SAFETY_ERROR_CODES.legacyStateRequiresReconciliation,
    );
    assert.equal(
      await new PrismaRunSafetyState(prisma, legacyRunId).read(),
      null,
    );
  });

  it("persists idempotent attempt telemetry through the existing worker usage API", async () => {
    // Why: The worker's API-backed attempt path needs a durable server ACK before dispatch.
    // How: Send STARTED, lost-response replay, and COMPLETED for one physical invocation.
    // Invariant: Telemetry updates one PostgreSQL row and never creates a billing debit.
    const invocationId = randomUUID();
    const seedTelemetryAdmission = async (physicalInvocationId: string) => {
      // Why: Attempt telemetry now belongs to a server-issued physical admission.
      // How: Seed the exact immutable workflow and model identity used by this callback.
      // Invariant: A random invocation ID without admission cannot create an attributed usage row.
      await prisma.billableInvocationAdmission.create({
        data: {
          invocationId: physicalInvocationId,
          admissionRequestId: randomUUID(),
          requestFingerprint: randomUUID(),
          logicalOperationId: randomUUID(),
          fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET,
          userId: customerUserId,
          walletId: customerWalletId,
          assessmentId,
          runId: defaultRunId,
          executionLeaseToken: defaultLeaseToken,
          agentRole: "assessment-root",
          operationType: USAGE_INFERRED_FEATURES.assessment,
          requestedModel: "claude-sonnet-4-6",
          resolvedProvider: "anthropic",
          resolvedModel: "claude-sonnet-4-6",
          runtimePolicyVersion: "test",
          appliedMaxOutputTokens: 100,
          maximumExposureMicrocredits: 1n,
          initialExposureMicrocredits: 1n,
          capabilityDigest: "a".repeat(64),
          state: ADMISSION_STATES.IN_FLIGHT,
          expiresAt: new Date(Date.now() + 300_000),
          correlationId: randomUUID(),
        },
      });
    };
    await seedTelemetryAdmission(invocationId);
    const payload = {
      assessmentId,
      runId: defaultRunId,
      invocationId,
      agentRole: "assessment-root",
      operationType: USAGE_INFERRED_FEATURES.assessment,
      provider: "ANTHROPIC",
      model: "claude-sonnet-4-6",
      occurredAt: new Date().toISOString(),
      attemptStatus: MODEL_ATTEMPT_STATUSES.STARTED,
    };
    const started = await httpRequest(app)
      .post("/internal/billing/usage")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(payload);
    assert.equal(started.status, 201);
    const borrowedRun = await httpRequest(app)
      .post("/internal/billing/usage")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({ ...payload, runId: randomUUID() });
    assert.equal(borrowedRun.status, 403);
    const replay = await httpRequest(app)
      .post("/internal/billing/usage")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(payload);
    assert.equal(replay.status, 201);
    const beforeCompletion = await prisma.modelUsageReceipt.findFirstOrThrow({
      where: {
        recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY,
        observedInvocationId: invocationId,
      },
    });
    assert.equal(beforeCompletion.occurredAt.toISOString(), payload.occurredAt);
    assert.equal(beforeCompletion.agentRole, payload.agentRole);
    assert.equal(beforeCompletion.operationType, payload.operationType);
    const completed = await httpRequest(app)
      .post("/internal/billing/usage")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        ...payload,
        attemptStatus: MODEL_ATTEMPT_STATUSES.COMPLETED,
        durationMs: 1250,
        inputTokens: "12",
        outputTokens: "3",
        totalTokens: "15",
      });
    assert.equal(completed.status, 201, JSON.stringify(completed.body));
    const rows = await prisma.modelUsageReceipt.findMany({
      where: {
        recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY,
        observedInvocationId: invocationId,
      },
    });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.attemptStatus, MODEL_ATTEMPT_STATUSES.COMPLETED);
    assert.equal(rows[0]?.inputTokens, 12n);
    assert.equal(rows[0]?.operationType, payload.operationType);
    assert.equal(rows[0]?.durationMs, 1250);

    // Why: A direct HTTP assertion alone does not prove the Python production serializer uses this endpoint.
    // How: Launch a worker process against this listener, then verify its own physical attempt row.
    // Invariant: The API-backed path creates no local telemetry SQLite file.
    const workerInvocationId = randomUUID();
    await seedTelemetryAdmission(workerInvocationId);
    const repoRoot = resolve(apiRoot, "../..");
    const localJournal = resolve(
      tmpdir(),
      `usage-telemetry-forbidden-${randomUUID()}.sqlite3`,
    );
    const { stdout } = await execFileAsync(
      resolve(repoRoot, "deepagents/.venv/bin/python"),
      [
        resolve(repoRoot, "deepagents/tests/fixtures/api_recovery_handoff.py"),
        "telemetry",
        assessmentId,
        workerInvocationId,
        defaultRunId,
      ],
      {
        cwd: repoRoot,
        encoding: "utf-8",
        env: {
          ...process.env,
          PYTHONPATH: resolve(repoRoot, "deepagents"),
          LCSP_API_BASE_URL: `http://127.0.0.1:${listeningPort(app)}`,
          LCSP_WORKER_API_KEY: WORKER_TEST_API_KEY,
          USAGE_TELEMETRY_BACKEND: "API",
          USAGE_RECOVERY_STORE_PATH: localJournal,
        },
      },
    );
    assert.equal(stdout.trim(), "TELEMETRY_OK");
    assert.equal(existsSync(localJournal), false);
    assert.equal(
      await prisma.modelUsageReceipt.count({
        where: {
          recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY,
          observedInvocationId: workerInvocationId,
        },
      }),
      1,
    );
    // Verify measured dashboard aggregates from the same real Python/HTTP/Postgres observations, not UI inventory rows.
    const failedInvocationId = randomUUID();
    await seedTelemetryAdmission(failedInvocationId);
    const failed = await httpRequest(app)
      .post("/internal/billing/usage")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        ...payload,
        invocationId: failedInvocationId,
        attemptStatus: MODEL_ATTEMPT_STATUSES.FAILED,
        failureClass: "TimeoutError",
        durationMs: 250,
      });
    assert.equal(failed.status, 201, JSON.stringify(failed.body));
    const report = await app
      .get(UsageAnalyticsReader)
      .read(adminUsageQuerySchema.parse({ userId: customerUserId }));
    assert.equal(report.summary.calls, 3);
    assert.equal(report.summary.failedAttempts, 1);
    assert.equal(report.summary.tokens.totalTokens.known, "15");
    assert.equal(report.summary.averageDurationMs, 750);
    assert.equal(report.summary.inferredFeatureInvocations, 0);
    const feature = report.breakdowns.find(
      (row) =>
        row.dimension === USAGE_ANALYTICS_DIMENSIONS.FEATURE &&
        row.key === payload.operationType,
    );
    const role = report.breakdowns.find(
      (row) =>
        row.dimension === USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE &&
        row.key === payload.agentRole,
    );
    assert.equal(feature?.summary.calls, 3);
    assert.equal(role?.summary.calls, 3);
    assert.equal(
      report.items.find((item) => item.invocationId === failedInvocationId)
        ?.operationTypeSource,
      USAGE_METADATA_SOURCES.recorded,
    );
  });

  it("S8 preserves unique tool origins on admission across retries, concurrent writes and ciphertext cleanup", async () => {
    const seed = async (runId: string) => {
      const id = randomUUID();
      const invocationId = randomUUID();
      await prisma.billableInvocationAdmission.create({
        data: {
          id,
          invocationId,
          admissionRequestId: randomUUID(),
          requestFingerprint: "s8-fixture",
          logicalOperationId: randomUUID(),
          fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED,
          runId,
          agentRole: "test-worker",
          operationType: "MODEL_CALL",
          requestedModel: "nghi/claude-sonnet-4.6",
          resolvedProvider: "anthropic",
          resolvedModel: "nghi/claude-sonnet-4.6",
          runtimePolicyVersion: "test",
          appliedMaxOutputTokens: 100,
          maximumExposureMicrocredits: 0n,
          initialExposureMicrocredits: 1n,
          capabilityDigest: "a".repeat(64),
          state: ADMISSION_STATES.IN_FLIGHT,
          expiresAt: new Date(Date.now() + 300000),
          correlationId: randomUUID(),
        },
      });
      return { id, invocationId, runId };
    };
    const first = await seed(defaultRunId);
    const operation = (payload: object) =>
      httpRequest(app)
        .post("/internal/billing/recovery/operate")
        .set("x-worker-api-key", WORKER_TEST_API_KEY)
        .send(payload);
    const write = (origin: typeof first, toolCallIds: string[]) => ({
      operation: WORKER_RECOVERY_OPERATIONS.putCausation,
      kind: WORKER_RECOVERY_KINDS.toolCausation,
      admissionId: origin.id,
      invocationId: origin.invocationId,
      runId: origin.runId,
      toolCallIds,
    });
    const lookup = async (runId: string, toolCallId: string) => {
      const res = await operation({
        operation: WORKER_RECOVERY_OPERATIONS.findCausation,
        kind: WORKER_RECOVERY_KINDS.toolCausation,
        runId,
        toolCallId,
      });
      assert.equal(res.status, 200);
      return successBody<{ invocationId: string | null }>(res).invocationId;
    };
    // Appending two disjoint batches must preserve both under concurrent delivery; replay never duplicates an ID.
    const delivered = await Promise.all([
      operation(write(first, ["tool-shared", "tool-a"])),
      operation(write(first, ["tool-b"])),
    ]);
    for (const res of delivered) assert.equal(res.status, 200);
    assert.equal(
      (await operation(write(first, ["tool-shared", "tool-a"]))).status,
      200,
    );
    assert.equal((await operation(write(first, []))).status, 200);
    const stored = await prisma.billableInvocationAdmission.findUniqueOrThrow({
      where: { id: first.id },
    });
    assert.deepEqual(stored.emittedToolCallIds, [
      "tool-a",
      "tool-b",
      "tool-shared",
    ]);
    assert.equal(stored.version, 1);
    assert.equal(stored.state, ADMISSION_STATES.IN_FLIGHT);
    assert.equal(stored.maximumExposureMicrocredits, 0n);
    assert.equal(await prisma.modelUsageReceipt.count(), 0);
    assert.equal(await lookup(defaultRunId, "tool-shared"), first.invocationId);
    assert.equal(
      (
        await operation({
          ...write(first, ["forged-tool"]),
          invocationId: randomUUID(),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await operation({
          ...write(first, ["forged-tool"]),
          runId: "foreign-run",
        })
      ).status,
      403,
    );
    assert.equal(await lookup(defaultRunId, "forged-tool"), null);
    assert.equal(
      (
        await httpRequest(app)
          .post("/internal/billing/recovery/operate")
          .send(write(first, ["forged-tool"]))
      ).status,
      401,
    );
    const second = await seed(defaultRunId);
    const otherRun = await seed("another-run");
    assert.equal((await operation(write(second, ["tool-shared"]))).status, 200);
    assert.equal(
      (await operation(write(otherRun, ["tool-shared"]))).status,
      200,
    );
    assert.equal(await lookup(defaultRunId, "tool-shared"), null);
    assert.equal(
      await lookup("another-run", "tool-shared"),
      otherRun.invocationId,
    );
    // ID-only provenance outlives short-lived encrypted response artifacts and must not disappear on their TTL sweep.
    await prisma.workerRecoveryArtifact.create({
      data: {
        admissionId: first.id,
        invocationId: first.invocationId,
        runId: defaultRunId,
        kind: WORKER_RECOVERY_KINDS.modelResponse,
        stepId: "s8-step",
        ciphertext: "synthetic-ciphertext",
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    assert.equal(
      (
        await operation({
          operation: WORKER_RECOVERY_OPERATIONS.purgeExpired,
          kind: WORKER_RECOVERY_KINDS.modelResponse,
        })
      ).status,
      200,
    );
    assert.equal(
      await prisma.workerRecoveryArtifact.count({
        where: { admissionId: first.id },
      }),
      0,
    );
    assert.equal(await lookup(defaultRunId, "tool-a"), first.invocationId);
    assert.equal(await prisma.creditLedgerEntry.count(), 0);
  });

  it("stores encrypted worker recovery material through the guarded API and binds it to admission", async () => {
    // Why: Container replacement must not lose the only encrypted capability or paid answer copy.
    // How: Exercise the live NestJS route and PostgreSQL persistence with a synthetic admission.
    // Invariant: Wrong worker key and cross-invocation writes cannot access recovery material.
    const admissionId = randomUUID();
    const invocationId = randomUUID();
    await prisma.billableInvocationAdmission.create({
      data: {
        id: admissionId,
        invocationId,
        admissionRequestId: randomUUID(),
        requestFingerprint: "recovery-fixture",
        logicalOperationId: randomUUID(),
        attemptOrdinal: 1,
        fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED,
        runId: defaultRunId,
        agentRole: "test-worker",
        operationType: "MODEL_CALL",
        requestedModel: "claude-sonnet-4-6",
        resolvedProvider: "anthropic",
        resolvedModel: "claude-sonnet-4-6",
        runtimePolicyVersion: "test",
        appliedMaxOutputTokens: 100,
        maximumExposureMicrocredits: 0n,
        initialExposureMicrocredits: 1n,
        capabilityDigest: "a".repeat(64),
        state: ADMISSION_STATES.IN_FLIGHT,
        expiresAt: new Date(Date.now() + 300_000),
        correlationId: randomUUID(),
      },
    });
    const payload = {
      operation: "PUT",
      kind: "CAPABILITY",
      admissionId,
      invocationId,
      runId: defaultRunId,
      ciphertext: "encrypted-test-ciphertext",
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    };
    const unauthenticated = await httpRequest(app)
      .post("/internal/billing/recovery/operate")
      .send(payload);
    assert.equal(unauthenticated.status, 401);
    const mismatch = await httpRequest(app)
      .post("/internal/billing/recovery/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({ ...payload, invocationId: randomUUID() });
    assert.equal(mismatch.status, 403);
    const stored = await httpRequest(app)
      .post("/internal/billing/recovery/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(payload);
    assert.equal(stored.status, 200);
    assert.equal(successBody<{ stored: boolean }>(stored).stored, true);
    const loaded = await httpRequest(app)
      .post("/internal/billing/recovery/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({ operation: "GET", kind: "CAPABILITY", admissionId });
    assert.equal(loaded.status, 200);
    assert.equal(
      successBody<{ record: { ciphertext: string } }>(loaded).record.ciphertext,
      payload.ciphertext,
    );
    assert.equal(
      await prisma.workerRecoveryArtifact.count({ where: { admissionId } }),
      1,
    );
    // Why: Losing the capability before terminal settlement would strand an IN_FLIGHT slot on crash.
    // How: Reject deletion while the authoritative admission is unresolved.
    // Invariant: The server owns terminal authority; a worker callback cannot discard recovery early.
    const prematureDelete = await httpRequest(app)
      .post("/internal/billing/recovery/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({ operation: "DELETE", kind: "CAPABILITY", admissionId });
    assert.equal(prematureDelete.status, 409);
    const prematureTerminal = await httpRequest(app)
      .post("/internal/billing/recovery/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        operation: "MARK_TERMINAL",
        kind: "MODEL_RESPONSE",
        admissionId,
      });
    assert.equal(prematureTerminal.status, 409);
    const causationWrite = await httpRequest(app)
      .post("/internal/billing/recovery/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        operation: "PUT_CAUSATION",
        kind: "TOOL_CAUSATION",
        admissionId,
        invocationId,
        runId: defaultRunId,
        toolCallIds: ["tool-1"],
      });
    assert.equal(causationWrite.status, 200);
    const causationRead = await httpRequest(app)
      .post("/internal/billing/recovery/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        operation: "FIND_CAUSATION",
        kind: "TOOL_CAUSATION",
        runId: defaultRunId,
        toolCallId: "tool-1",
      });
    assert.equal(
      successBody<{ invocationId: string }>(causationRead).invocationId,
      invocationId,
    );

    // Why: A replacement process must recover the encrypted answer without copying a SQLite file.
    // How: Run three independent Python processes against this NestJS listener and PostgreSQL row.
    // Invariant: The worker-local recovery path remains nonexistent throughout the handoff.
    const repoRoot = resolve(apiRoot, "../..");
    const pythonBin = resolve(repoRoot, "deepagents/.venv/bin/python");
    const fixtureScript = resolve(
      repoRoot,
      "deepagents/tests/fixtures/api_recovery_handoff.py",
    );
    const forbiddenLocalDb = resolve(
      tmpdir(),
      `worker-recovery-forbidden-${randomUUID()}.db`,
    );
    const fixtureEnv = {
      ...process.env,
      PYTHONPATH: resolve(repoRoot, "deepagents"),
      LCSP_API_BASE_URL: `http://127.0.0.1:${listeningPort(app)}`,
      LCSP_WORKER_API_KEY: WORKER_TEST_API_KEY,
      WORKER_ENVELOPE_ENCRYPTION_KEY: "01".repeat(32),
      WORKER_RECOVERY_BACKEND: "API",
      WORKER_RECOVERY_DB_PATH: forbiddenLocalDb,
    };
    const runWorker = async (mode: string): Promise<string> => {
      // Why: NestJS serves the worker callback in this same Node process.
      // How: Await a nonblocking child process so the HTTP event loop keeps accepting requests.
      // Invariant: Every handoff still uses a fresh Python process and the same PostgreSQL rows.
      const { stdout } = await execFileAsync(
        pythonBin,
        [fixtureScript, mode, admissionId, invocationId, defaultRunId],
        { cwd: repoRoot, env: fixtureEnv, encoding: "utf-8" },
      );
      return stdout.trim();
    };
    assert.equal(await runWorker("write"), "WRITE_OK");
    assert.equal(await runWorker("read-pending"), "PENDING_OK");
    assert.equal(existsSync(forbiddenLocalDb), false);
    const recoveryRows = await prisma.workerRecoveryArtifact.findMany({
      where: { admissionId },
    });
    assert.equal(recoveryRows.length, 3);
    assert.ok(
      recoveryRows.every(
        (row) =>
          !row.ciphertext.includes("paid-answer") &&
          !row.ciphertext.includes("test-capability"),
      ),
    );
    const savedResponse = recoveryRows.find(
      (row) => row.kind === "MODEL_RESPONSE",
    );
    assert.ok(savedResponse);
    const conflictingAnswer = await httpRequest(app)
      .post("/internal/billing/recovery/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        operation: "PUT",
        kind: "MODEL_RESPONSE",
        admissionId,
        invocationId,
        runId: defaultRunId,
        stepId: "step-1",
        ciphertext: "different-paid-answer",
        expiresAt: savedResponse.expiresAt.toISOString(),
      });
    assert.equal(conflictingAnswer.status, 409);
    const correction = {
      operation: "REPLACE_PENDING",
      kind: "MODEL_RESPONSE",
      admissionId,
      invocationId,
      runId: defaultRunId,
      stepId: "step-1",
      ciphertext: savedResponse.ciphertext,
      expectedVersion: savedResponse.version,
    };
    const corrected = await httpRequest(app)
      .post("/internal/billing/recovery/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(correction);
    assert.equal(corrected.status, 200);
    const staleCorrection = await httpRequest(app)
      .post("/internal/billing/recovery/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(correction);
    assert.equal(staleCorrection.status, 409);

    await prisma.billableInvocationAdmission.update({
      where: { id: admissionId },
      data: { state: ADMISSION_STATES.SETTLED, settledAt: new Date() },
    });
    await prisma.modelUsageReceipt.create({
      data: {
        admissionId,
        invocationId,
        providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
        operationType: "MODEL_CALL",
        runtimePolicyVersion: "test",
        calculatedMicrocredits: 1n,
        debitedMicrocredits: 0n,
        chargedMicrocredits: 0n,
        settledAt: new Date(),
      },
    });
    assert.equal(await runWorker("read-terminal"), "TERMINAL_OK");
    assert.equal(existsSync(forbiddenLocalDb), false);
    const terminalOverwrite = await httpRequest(app)
      .post("/internal/billing/recovery/operate")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({ ...correction, expectedVersion: savedResponse.version + 2 });
    assert.equal(terminalOverwrite.status, 409);
  });

  // Why: The callback cannot be exposed until retention and delivery semantics are approved.
  // How: Keep this acceptance scenario as a pending contract while route registration is disabled.
  // Invariant: The current application has no worker-callable verdict writer.
  it.skip("A3 pending retention: binds rule-authoring rejection to one immutable journal row and physical receipt", async () => {
    // Why: A future DOMAIN_REJECTED verdict needs a durable evaluator event beyond a callback's self-claim.
    // How: Publish the actual CUSTOM_PROGRESS shape and inspect the persisted journal row by server event ID.
    // Invariant: Rejection evidence must remain bound to one preparation run and tool call.
    const source = await prisma.legalSourceVersion.create({
      data: {
        version: `causation-${randomUUID()}`,
        // Billing exercises a pinned preparation corpus, so its independent fixtures use history.
        status: LegalSourceLifecycleStatus.SUPERSEDED,
        activatedAt: new Date(),
        sourceManifest: {},
      },
    });
    const preparationRunId = `prep-causation-${randomUUID()}`;
    const admissionId = randomUUID();
    const invocationId = randomUUID();
    await prisma.ruleSetPreparationRun.create({
      data: {
        id: preparationRunId,
        legalSourceVersionId: source.id,
        requestedBy: RULE_SET_PREPARATION_SYSTEM_ACTOR,
        executionState: "RUNNING",
        correlationId: `corr-${preparationRunId}`,
        idempotencyKey: `idem-${preparationRunId}`,
      },
    });
    const published = await httpRequest(app)
      .post("/internal/assessment-runtime/agent-stream-events")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        preparation_run_id: preparationRunId,
        run_id: preparationRunId,
        event_type: "CUSTOM_PROGRESS",
        data: {
          activity_kind: "RULE_AUTHORING_TOOL_REJECTED",
          rejection: {
            toolCallId: "call-a",
            physicalInvocationId: invocationId,
            rejectionCode: "CLAIM_IDENTITY_CONFLICT",
            sequence: 1,
            argsFingerprint: "a".repeat(32),
          },
        },
      });
    assert.equal(published.status, 202);
    const eventId = successBody<{ recorded: boolean; eventId: string }>(
      published,
    ).eventId;
    const rows = await prisma.assessmentRuntimeEvent.findMany({
      where: { preparationRunId },
    });
    const matched = rows.find((row) => {
      const output = row.outputSummaryJson as {
        agentStreamEvent?: { eventId?: string };
      } | null;
      return output?.agentStreamEvent?.eventId === eventId;
    });
    assert.ok(matched);
    assert.equal(matched.runId, preparationRunId);
    const output = matched.outputSummaryJson as {
      agentStreamEvent: {
        data?: { rejection?: { toolCallId?: string; rejectionCode?: string } };
      };
    };
    assert.equal(output.agentStreamEvent.data?.rejection?.toolCallId, "call-a");
    assert.equal(
      output.agentStreamEvent.data?.rejection?.rejectionCode,
      "CLAIM_IDENTITY_CONFLICT",
    );
    // Why: The DB unique index covers rejection events only; ordinary progress
    // may legitimately reuse this worker event ID in the same run.
    // How: Publish that coexistence before the verdict callback.
    // Invariant: A future evaluator must scope its journal query to rejection
    // kind and boundary, otherwise a normal event can falsely make it ambiguous.
    const unrelatedProgress = await httpRequest(app)
      .post("/internal/assessment-runtime/agent-stream-events")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        preparation_run_id: preparationRunId,
        run_id: preparationRunId,
        event_type: "CUSTOM_PROGRESS",
        event_id: eventId,
        data: { activity_kind: "OTHER" },
      });
    assert.equal(unrelatedProgress.status, 202);

    // Why: A worker callback alone cannot prove a rejected tool belongs to a paid physical response.
    // How: Seed the exact settled admission/receipt/evaluation chain and reference the persisted event.
    // Invariant: Only the pinned call ID may transition the evaluation; financial receipt stays unchanged.
    await prisma.billableInvocationAdmission.create({
      data: {
        id: admissionId,
        invocationId,
        admissionRequestId: randomUUID(),
        requestFingerprint: "rejection-fixture",
        logicalOperationId: randomUUID(),
        attemptOrdinal: 1,
        fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED,
        preparationRunId,
        runId: preparationRunId,
        agentRole: "rule-preparation",
        operationType: "PREPARATION",
        requestedModel: "nghi/claude-sonnet-4.6",
        resolvedProvider: "anthropic",
        resolvedModel: "nghi/claude-sonnet-4.6",
        runtimePolicyVersion: "WP8_PILOT_V1",
        appliedMaxOutputTokens: 100,
        maximumExposureMicrocredits: 0n,
        initialExposureMicrocredits: 1n,
        capabilityDigest: "a".repeat(64),
        state: ADMISSION_STATES.SETTLED,
        expiresAt: new Date(Date.now() + 300_000),
        settledAt: new Date(),
        correlationId: `corr-${preparationRunId}`,
      },
    });
    await prisma.modelUsageReceipt.create({
      data: {
        admissionId,
        invocationId,
        providerCompletionState: "COMPLETED",
        operationType: "PREPARATION",
        runtimePolicyVersion: "WP8_PILOT_V1",
        toolCallIds: ["call-a"],
        calculatedMicrocredits: 1n,
        debitedMicrocredits: 0n,
        chargedMicrocredits: 0n,
        settledAt: new Date(),
      },
    });
    await seedOutputEvaluation(prisma, {
      data: {
        admissionId,
        invocationId,
        operationType: "PREPARATION",
        evaluationState: "NOT_EVALUATED",
        providerCompletionState: "COMPLETED",
        correlationId: `corr-${preparationRunId}`,
      },
    });
    // Why: A provider can reuse one tool-call ID in two legitimate physical responses.
    // How: Pin a second receipt to the same tool ID, then prove the journal's
    // physicalInvocationId selects only its matching admission.
    // Invariant: The shared tool ID alone never authorizes a verdict on another receipt.
    const otherAdmissionId = randomUUID();
    const otherInvocationId = randomUUID();
    await prisma.billableInvocationAdmission.create({
      data: {
        id: otherAdmissionId,
        invocationId: otherInvocationId,
        admissionRequestId: randomUUID(),
        requestFingerprint: "rejection-duplicate-tool-fixture",
        logicalOperationId: randomUUID(),
        attemptOrdinal: 1,
        fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED,
        preparationRunId,
        runId: preparationRunId,
        agentRole: "rule-preparation",
        operationType: "PREPARATION",
        requestedModel: "nghi/claude-sonnet-4.6",
        resolvedProvider: "anthropic",
        resolvedModel: "nghi/claude-sonnet-4.6",
        runtimePolicyVersion: "WP8_PILOT_V1",
        appliedMaxOutputTokens: 100,
        maximumExposureMicrocredits: 0n,
        initialExposureMicrocredits: 1n,
        capabilityDigest: "b".repeat(64),
        state: ADMISSION_STATES.SETTLED,
        expiresAt: new Date(Date.now() + 300_000),
        settledAt: new Date(),
        correlationId: `corr-${preparationRunId}`,
      },
    });
    await prisma.modelUsageReceipt.create({
      data: {
        admissionId: otherAdmissionId,
        invocationId: otherInvocationId,
        providerCompletionState: "COMPLETED",
        operationType: "PREPARATION",
        runtimePolicyVersion: "WP8_PILOT_V1",
        toolCallIds: ["call-a"],
        calculatedMicrocredits: 1n,
        debitedMicrocredits: 0n,
        chargedMicrocredits: 0n,
        settledAt: new Date(),
      },
    });
    await seedOutputEvaluation(prisma, {
      data: {
        admissionId: otherAdmissionId,
        invocationId: otherInvocationId,
        operationType: "PREPARATION",
        evaluationState: "NOT_EVALUATED",
        providerCompletionState: "COMPLETED",
        correlationId: `corr-${preparationRunId}`,
      },
    });

    const verdict = {
      admissionId,
      invocationId,
      preparationRunId,
      runId: preparationRunId,
      eventId,
      toolCallId: "call-a",
      rejectionCode: "CLAIM_IDENTITY_CONFLICT",
      evaluatorVersion: "rule-authoring-v1",
    };
    const unauthenticated = await httpRequest(app)
      .post("/internal/billing/output-evaluations/domain-rejected")
      .send(verdict);
    assert.equal(unauthenticated.status, 401);
    const forgedEvent = await httpRequest(app)
      .post("/internal/billing/output-evaluations/domain-rejected")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({ ...verdict, eventId: randomUUID() });
    assert.equal(forgedEvent.status, 403);
    const wrongPhysicalReceipt = await httpRequest(app)
      .post("/internal/billing/output-evaluations/domain-rejected")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        ...verdict,
        admissionId: otherAdmissionId,
        invocationId: otherInvocationId,
      });
    assert.equal(wrongPhysicalReceipt.status, 403);
    assert.equal(
      (
        await readOutputEvaluation(prisma, {
          where: { invocationId: otherInvocationId },
        })
      )?.evaluationState,
      "NOT_EVALUATED",
    );
    assert.equal(
      (
        await readOutputEvaluation(prisma, {
          where: { invocationId },
        })
      )?.evaluationState,
      "NOT_EVALUATED",
    );
    const decided = await httpRequest(app)
      .post("/internal/billing/output-evaluations/domain-rejected")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(verdict);
    assert.equal(decided.status, 200);
    assert.equal(
      (
        await readOutputEvaluation(prisma, {
          where: { invocationId },
        })
      )?.evaluationState,
      "DOMAIN_REJECTED",
    );
    const replay = await httpRequest(app)
      .post("/internal/billing/output-evaluations/domain-rejected")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(verdict);
    assert.equal(replay.status, 200);
    const unrelated = await httpRequest(app)
      .post("/internal/billing/output-evaluations/domain-rejected")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({ ...verdict, toolCallId: "call-not-in-receipt" });
    assert.ok(
      unrelated.status === 403 ||
        unrelated.status === 409 ||
        unrelated.status === 422,
    );
    assert.equal(
      (await prisma.modelUsageReceipt.findUnique({ where: { invocationId } }))
        ?.debitedMicrocredits,
      0n,
    );
    assert.equal(
      await prisma.auditEvent.count({
        where: {
          resourceId: admissionId,
          eventType: BILLING_AUDIT_EVENT_TYPES.outputDomainRejected,
        },
      }),
      1,
    );
    // Why: Worker event IDs are accepted metadata; a duplicate must not make DB row order authoritative.
    // How: Publish a second journal row carrying the same ID and retry the verdict callback.
    // Invariant: Ambiguous event evidence fails closed, including for a previously accepted callback.
    const duplicateEvent = await httpRequest(app)
      .post("/internal/assessment-runtime/agent-stream-events")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        preparation_run_id: preparationRunId,
        run_id: preparationRunId,
        event_type: "CUSTOM_PROGRESS",
        event_id: eventId,
        data: {
          activity_kind: "RULE_AUTHORING_TOOL_REJECTED",
          rejection: {
            toolCallId: "call-a",
            rejectionCode: "CLAIM_IDENTITY_CONFLICT",
          },
        },
      });
    assert.equal(duplicateEvent.status, 409);
    const ambiguous = await httpRequest(app)
      .post("/internal/billing/output-evaluations/domain-rejected")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(verdict);
    assert.equal(ambiguous.status, 200);

    // Why: Worker event IDs are only unique within one run, while evaluatorEventId is global.
    // How: Reuse the same worker event ID in another run and assert the server journal IDs differ.
    // Invariant: Two legitimate physical invocations in separate runs can both receive a verdict.
    const secondRunId = `prep-causation-${randomUUID()}`;
    const secondAdmissionId = randomUUID();
    const secondInvocationId = randomUUID();
    await prisma.ruleSetPreparationRun.create({
      data: {
        id: secondRunId,
        legalSourceVersionId: source.id,
        requestedBy: RULE_SET_PREPARATION_SYSTEM_ACTOR,
        executionState: "RUNNING",
        correlationId: `corr-${secondRunId}`,
        idempotencyKey: `idem-${secondRunId}`,
      },
    });
    const secondPublished = await httpRequest(app)
      .post("/internal/assessment-runtime/agent-stream-events")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        preparation_run_id: secondRunId,
        run_id: secondRunId,
        event_type: "CUSTOM_PROGRESS",
        event_id: eventId,
        data: {
          activity_kind: "RULE_AUTHORING_TOOL_REJECTED",
          rejection: {
            toolCallId: "call-a",
            physicalInvocationId: secondInvocationId,
            rejectionCode: "CLAIM_IDENTITY_CONFLICT",
          },
        },
      });
    assert.equal(secondPublished.status, 202);
    await prisma.billableInvocationAdmission.create({
      data: {
        id: secondAdmissionId,
        invocationId: secondInvocationId,
        admissionRequestId: randomUUID(),
        requestFingerprint: "rejection-cross-run-fixture",
        logicalOperationId: randomUUID(),
        attemptOrdinal: 1,
        fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED,
        preparationRunId: secondRunId,
        runId: secondRunId,
        agentRole: "rule-preparation",
        operationType: "PREPARATION",
        requestedModel: "nghi/claude-sonnet-4.6",
        resolvedProvider: "anthropic",
        resolvedModel: "nghi/claude-sonnet-4.6",
        runtimePolicyVersion: "WP8_PILOT_V1",
        appliedMaxOutputTokens: 100,
        maximumExposureMicrocredits: 0n,
        initialExposureMicrocredits: 1n,
        capabilityDigest: "c".repeat(64),
        state: ADMISSION_STATES.SETTLED,
        expiresAt: new Date(Date.now() + 300_000),
        settledAt: new Date(),
        correlationId: `corr-${secondRunId}`,
      },
    });
    await prisma.modelUsageReceipt.create({
      data: {
        admissionId: secondAdmissionId,
        invocationId: secondInvocationId,
        providerCompletionState: "COMPLETED",
        operationType: "PREPARATION",
        runtimePolicyVersion: "WP8_PILOT_V1",
        toolCallIds: ["call-a"],
        calculatedMicrocredits: 1n,
        debitedMicrocredits: 0n,
        chargedMicrocredits: 0n,
        settledAt: new Date(),
      },
    });
    await seedOutputEvaluation(prisma, {
      data: {
        admissionId: secondAdmissionId,
        invocationId: secondInvocationId,
        operationType: "PREPARATION",
        evaluationState: "NOT_EVALUATED",
        providerCompletionState: "COMPLETED",
        correlationId: `corr-${secondRunId}`,
      },
    });
    const secondVerdict = await httpRequest(app)
      .post("/internal/billing/output-evaluations/domain-rejected")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        ...verdict,
        admissionId: secondAdmissionId,
        invocationId: secondInvocationId,
        preparationRunId: secondRunId,
        runId: secondRunId,
      });
    assert.equal(secondVerdict.status, 200);
    const [firstEvaluation, secondEvaluation] = await Promise.all([
      readOutputEvaluation(prisma, { where: { invocationId } }),
      readOutputEvaluation(prisma, {
        where: { invocationId: secondInvocationId },
      }),
    ]);
    assert.equal(secondEvaluation?.evaluationState, "DOMAIN_REJECTED");
    assert.notEqual(
      firstEvaluation?.evaluatorEventId,
      secondEvaluation?.evaluatorEventId,
    );
    // Why: Old or ambiguous worker events may identify a tool call but omit its physical invocation.
    // How: Publish that weaker evidence and verify it cannot mark the other receipt as rejected.
    // Invariant: Missing physical identity always leaves NOT_EVALUATED unchanged.
    const unboundEvent = await httpRequest(app)
      .post("/internal/assessment-runtime/agent-stream-events")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        preparation_run_id: preparationRunId,
        run_id: preparationRunId,
        event_type: "CUSTOM_PROGRESS",
        data: {
          activity_kind: "RULE_AUTHORING_TOOL_REJECTED",
          rejection: {
            toolCallId: "call-a",
            rejectionCode: "CLAIM_IDENTITY_CONFLICT",
          },
        },
      });
    assert.equal(unboundEvent.status, 202);
    const unboundVerdict = await httpRequest(app)
      .post("/internal/billing/output-evaluations/domain-rejected")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        ...verdict,
        admissionId: otherAdmissionId,
        invocationId: otherInvocationId,
        eventId: successBody<{ eventId: string }>(unboundEvent).eventId,
      });
    assert.equal(unboundVerdict.status, 403);
    assert.equal(
      (
        await readOutputEvaluation(prisma, {
          where: { invocationId: otherInvocationId },
        })
      )?.evaluationState,
      "NOT_EVALUATED",
    );
  });

  it("rejects unauthenticated worker admission requests with HTTP 401", async () => {
    const payload: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-auth-test-1",
      logicalOperationId: "op-auth-test-1",
      attemptOrdinal: 1,
      runId: "run-auth-test-1",
      assessmentId,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      outputTokensUpperBound: 4096,
    };

    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .send(payload);

    assert.equal(res.status, 401, "Expected 401 without x-worker-api-key");
  });

  it("issues valid BillableInvocationAdmission for CUSTOMER_WALLET with bounded exposure", async () => {
    const payload: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-customer-valid-1",
      logicalOperationId: "op-customer-valid-1",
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
    };

    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(payload);

    assert.equal(
      res.status,
      201,
      `Expected 201 for valid admission request: ${JSON.stringify(res.body)}`,
    );
    const data = successBody<BillableInvocationAdmissionResponse>(res);
    assert.equal(
      data.fundingPrincipal,
      ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET,
    );
    assert.equal(data.state, ADMISSION_STATES.ADMITTED);
    assert.equal(data.rolloutMode, BILLING_ROLLOUT_MODES.ADMISSION_REQUIRED);
    assert.equal(data.debitMode, MODEL_USAGE_DEBIT_MODES.OFF);
    assert.equal(data.tariffSnapshotId, publishedSnapshotId);
    assert.ok(data.capabilityToken && data.capabilityToken.length >= 32);

    // Verify DB record
    const dbAdmission = await prisma.billableInvocationAdmission.findUnique({
      where: { admissionRequestId: payload.admissionRequestId },
    });
    assert.ok(dbAdmission);
    assert.equal(dbAdmission.state, ADMISSION_STATES.ADMITTED);
    assert.equal(dbAdmission.walletId, customerWalletId);
    assert.equal(
      dbAdmission.capabilityDigest,
      deriveAdmissionCapabilityDigest(data.capabilityToken),
    );
    // Explicitly assert persistence decouples rolloutMode from debitMode OFF
    assert.equal(
      (dbAdmission as Record<string, unknown>).rolloutMode,
      BILLING_ROLLOUT_MODES.ADMISSION_REQUIRED,
      "Persistence rolloutMode must be stored as BILLING_ROLLOUT_MODES.ADMISSION_REQUIRED, not debit mode OFF",
    );
    assert.equal(
      (dbAdmission as Record<string, unknown>).debitMode,
      MODEL_USAGE_DEBIT_MODES.OFF,
      "Persistence debitMode must be stored as MODEL_USAGE_DEBIT_MODES.OFF",
    );
  });

  it.each([true, false])(
    "meters admin preparation without a wallet (tariff available: %s)",
    async (hasTariff) => {
      // Exercise the same worker routes used by selected-rule preparation, including receipt replay.
      app.get(BillingRolloutAuthorityService).setTestRolloutOverride({
        rolloutMode: BILLING_ROLLOUT_MODES.DEBIT_ENABLED,
        debitMode: MODEL_USAGE_DEBIT_MODES.ON,
      });
      const admin = await prisma.user.create({
        data: {
          id: randomUUID(),
          email: `${randomUUID()}@example.test`,
          role: AUTH_USER_ROLES.admin,
          passwordHash: "unused",
          emailVerified: true,
          failedLoginCount: 0,
        },
      });
      if (!hasTariff) {
        await prisma.customerModelTariffAssignment.delete({
          where: { id: publishedAssignmentId },
        });
      }
      const source = await prisma.legalSourceVersion.create({
        data: {
          version: randomUUID(),
          // Billing exercises a pinned preparation corpus, so its independent fixtures use history.
          status: LegalSourceLifecycleStatus.SUPERSEDED,
          activatedAt: new Date(),
          sourceManifest: {},
        },
      });
      const run = await prisma.ruleSetPreparationRun.create({
        data: {
          legalSourceVersionId: source.id,
          requestedBy: admin.id,
          executionState: AGENT_EXECUTION_STATES.RUNNING,
          correlationId: randomUUID(),
          idempotencyKey: randomUUID(),
        },
      });
      const request: BillableInvocationAdmissionRequest = {
        admissionRequestId: randomUUID(),
        logicalOperationId: randomUUID(),
        attemptOrdinal: 1,
        runId: run.id,
        preparationRunId: run.id,
        agentRole: "rule-preparation",
        operationType: "PREPARATION",
        requestedProvider: "anthropic",
        requestedModel: "nghi/claude-sonnet-4.6",
        inputTokensUpperBound: 1000,
        outputTokensUpperBound: 1000,
      };
      const first = await httpRequest(app)
        .post("/internal/billing/admission/request")
        .set("x-worker-api-key", WORKER_TEST_API_KEY)
        .send(request);
      assert.equal(first.status, 201);
      const data = successBody<BillableInvocationAdmissionResponse>(first);
      assert.equal(
        data.fundingPrincipal,
        ADMISSION_FUNDING_PRINCIPALS.ADMIN_METERED,
      );
      assert.equal(data.debitMode, MODEL_USAGE_DEBIT_MODES.OFF);
      const second = await httpRequest(app)
        .post("/internal/billing/admission/request")
        .set("x-worker-api-key", WORKER_TEST_API_KEY)
        .send({
          ...request,
          admissionRequestId: randomUUID(),
          logicalOperationId: randomUUID(),
        });
      assert.equal(second.status, 201);

      const capability = {
        admissionId: data.admissionId,
        invocationId: data.invocationId,
        capabilityToken: data.capabilityToken,
      };
      const consumed = await httpRequest(app)
        .post("/internal/billing/admission/consume")
        .set("x-worker-api-key", WORKER_TEST_API_KEY)
        .send(capability);
      assert.equal(consumed.status, 200);
      const settlement = {
        ...capability,
        attemptOrdinal: 1,
        providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
        inputTokens: 100,
        outputTokens: 40,
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        const settled = await httpRequest(app)
          .post("/internal/billing/usage/settle")
          .set("x-worker-api-key", WORKER_TEST_API_KEY)
          .send(settlement);
        assert.equal(settled.status, 200);
        const usage =
          successBody<BillableInvocationSettlementResponse>(settled);
        assert.equal(usage.settled, true);
        assert.equal(usage.debitMode, MODEL_USAGE_DEBIT_MODES.OFF);
        if (!hasTariff) assert.equal(usage.calculatedMicrocredits, null);
      }
      const receipt = await prisma.modelUsageReceipt.findUniqueOrThrow({
        where: { invocationId: data.invocationId },
        include: { admission: true },
      });
      assert.equal(receipt.admission!.userId, admin.id);
      assert.equal(receipt.admission!.walletId, null);
      assert.equal(receipt.inputTokens, 100n);
      assert.equal(receipt.outputTokens, 40n);
      if (hasTariff) {
        assert.ok(
          receipt.calculatedMicrocredits && receipt.calculatedMicrocredits > 0n,
        );
      } else {
        assert.equal(receipt.calculatedMicrocredits, null);
      }
      assert.equal(receipt.debitedMicrocredits, 0n);
      assert.equal(receipt.paymentRequired, false);
      assert.equal(
        await prisma.billingWallet.count({ where: { userId: admin.id } }),
        0,
      );
    },
  );

  it("rejects customer admission when an allowlisted model has no active tariff", async () => {
    // Why: Worker tests simulate a missing-price response; this verifies the real server makes the same decision.
    // How: Remove the dedicated test assignment, then request admission for its otherwise valid model and lease.
    // Invariant: No capability or billable invocation may be issued without a published effective tariff.
    await prisma.customerModelTariffAssignment.delete({
      where: { id: publishedAssignmentId },
    });
    const payload: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-customer-no-active-tariff",
      logicalOperationId: "op-customer-no-active-tariff",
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

    const response = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(payload);

    assert.equal(response.status, 422);
    assert.equal(
      problemBody(response).code,
      BILLING_ERROR_CODES.modelPricingNoCoverage,
    );
    assert.equal(
      await prisma.billableInvocationAdmission.count({
        where: { admissionRequestId: payload.admissionRequestId },
      }),
      0,
    );
  });

  it.each([
    {
      name: "cutover v2 wallet",
      accountingUnitVersion: 2,
      expectedStatus: 201,
    },
    { name: "legacy v1 wallet", accountingUnitVersion: 1, expectedStatus: 402 },
  ])(
    "uses the authoritative unit for $name with fractional positive balance",
    async ({ accountingUnitVersion, expectedStatus }) => {
      // Why: A cutover wallet can own half a credit while its legacy whole-credit projection is zero.
      // How: Pin the wallet version and compare admission against the relevant authoritative balance.
      // Invariant: A version-1 wallet cannot spend shadow microcredits before cutover.
      await prisma.billingWallet.update({
        where: { id: customerWalletId },
        data: {
          accountingUnitVersion,
          availableCredits: 0n,
          balanceMicrocredits: 500_000n,
        },
      });
      const res = await httpRequest(app)
        .post("/internal/billing/admission/request")
        .set("x-worker-api-key", WORKER_TEST_API_KEY)
        .send({
          admissionRequestId: `req-fractional-${accountingUnitVersion}`,
          logicalOperationId: `op-fractional-${accountingUnitVersion}`,
          attemptOrdinal: 1,
          runId: defaultRunId,
          assessmentId,
          executionLeaseToken: defaultLeaseToken,
          agentRole: "assessment-root",
          operationType: "SYNTHESIS",
          requestedProvider: "anthropic",
          requestedModel: "nghi/claude-sonnet-4.6",
          inputTokensUpperBound: 100,
          outputTokensUpperBound: 100,
        });
      assert.equal(res.status, expectedStatus);
      if (expectedStatus === 201) {
        const admission = successBody<BillableInvocationAdmissionResponse>(res);
        const persisted =
          await prisma.billableInvocationAdmission.findUniqueOrThrow({
            where: { id: admission.admissionId },
          });
        assert.equal(persisted.walletId, customerWalletId);
      } else {
        assert.equal(
          problemBody(res).code,
          BILLING_ERROR_CODES.paymentRequired,
        );
      }
    },
  );

  it("G-04 RED: admitted exposure covers a permitted cache-write bucket priced above ordinary input", async () => {
    // Why: Admission currently prices the input bound only at the ordinary input rate, although a published tariff may charge cache writes at a higher rate.
    // How: Replace this test's active tariff interval with a cache-write tariff, then compare the admitted exposure with a valid all-cache-write invocation.
    // Invariant: Within declared token bounds, settlement must not exceed the amount admitted solely because a priced bucket was omitted from exposure.
    const now = new Date();
    const transition = new Date(now.getTime() - 30_000);
    await prisma.customerModelTariffAssignment.update({
      where: { id: publishedAssignmentId },
      data: { effectiveTo: transition },
    });
    const snapshot = await prisma.customerModelTariffSnapshot.create({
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
        cacheWriteMicrocreditsPerMillion: 20_000_000n,
        idempotencyKey: `publish-g04-cache-write-${randomUUID()}`,
        requestFingerprint: "b".repeat(64),
        publishedBy: "system-test",
        auditReason: "G-04 exposure regression fixture",
      },
    });
    await prisma.customerModelTariffAssignment.create({
      data: {
        tariffSnapshotId: snapshot.id,
        scope: MODEL_PRICING_SCOPES.exactModel,
        normalizedScopeKey: "EXACT_MODEL:anthropic:nghi/claude-sonnet-4.6",
        effectiveFrom: transition,
        effectiveTo: null,
        createdBy: "system-test",
      },
    });

    const payload: BillableInvocationAdmissionRequest = {
      admissionRequestId: `req-g04-cache-write-${randomUUID()}`,
      logicalOperationId: `op-g04-cache-write-${randomUUID()}`,
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1_000,
      outputTokensUpperBound: 1,
    };
    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(payload);

    assert.equal(res.status, 201);
    const admission = successBody<BillableInvocationAdmissionResponse>(res);
    assert.equal(admission.tariffSnapshotId, snapshot.id);
    // 1,000 cache-write tokens * 20,000,000 per million plus one output token * 15,000,000 per million.
    assert.ok(
      BigInt(admission.initialExposureMicrocredits ?? "0") >= 20_015n,
      `Admitted ${admission.initialExposureMicrocredits} microcredits, but an in-bound cache-write call can cost 20,015`,
    );
  });

  it("rejects admission request with HTTP 402 PAYMENT_REQUIRED when customer wallet is insolvent", async () => {
    // Deplete customer wallet to 0
    await prisma.billingWallet.update({
      where: { id: customerWalletId },
      data: { availableCredits: 0n, balanceMicrocredits: 0n },
    });

    const payload: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-insolvent-test-1",
      logicalOperationId: "op-insolvent-test-1",
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 4096,
    };

    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(payload);

    assert.equal(res.status, 402, "Expected 402 for insolvent wallet");
    const problem = problemBody(res);
    assert.equal(problem.code, BILLING_ERROR_CODES.paymentRequired);
  });

  it("enforces per-wallet 3-slot concurrency limit: fourth active request is rejected", async () => {
    // First admission
    const req1: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-slot-1",
      logicalOperationId: "op-slot-1",
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 4096,
    };

    const res1 = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(req1);
    assert.equal(res1.status, 201, "First admission should succeed");

    // Second admission for same wallet while first is still ADMITTED
    const req2: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-slot-2",
      logicalOperationId: "op-slot-2",
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 4096,
    };

    // Different operations occupy all three slots, without sharing a logical retry identity.
    for (let slot = 2; slot <= 3; slot += 1) {
      const accepted = await httpRequest(app)
        .post("/internal/billing/admission/request")
        .set("x-worker-api-key", WORKER_TEST_API_KEY)
        .send({
          ...req2,
          admissionRequestId: `req-slot-${slot}`,
          logicalOperationId: `op-slot-${slot}`,
        });
      assert.equal(accepted.status, 201);
    }
    req2.admissionRequestId = "req-slot-4";
    req2.logicalOperationId = "op-slot-4";
    const res2 = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(req2);

    assert.ok(
      res2.status === 429 || res2.status === 409,
      `Expected 429 or 409 for slot limit, got ${res2.status}`,
    );
    const problem = problemBody(res2);
    assert.equal(
      problem.code,
      BILLING_ERROR_CODES.walletConcurrencyLimitExceeded,
    );
  });

  it("releases uncertain transport slots and permits a single replacement-lease Resume", async () => {
    // Seed an existing admission in OUTCOME_UNKNOWN under customer's wallet
    await prisma.billableInvocationAdmission.create({
      data: {
        invocationId: "inv-outcome-unknown-1",
        admissionRequestId: "req-outcome-unknown-1",
        requestFingerprint: "b".repeat(64),
        logicalOperationId: "op-unknown-1",
        attemptOrdinal: 1,
        fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET,
        userId: customerUserId,
        walletId: customerWalletId,
        assessmentId,
        runId: "run-prior-unknown",
        executionLeaseToken: "old-execution-lease",
        agentRole: "assessment-root",
        operationType: "SYNTHESIS",
        requestedModel: "nghi/claude-sonnet-4.6",
        resolvedProvider: "anthropic",
        resolvedModel: "nghi/claude-sonnet-4.6",
        runtimePolicyVersion: "v1",
        rolloutMode: BILLING_ROLLOUT_MODES.ADMISSION_REQUIRED,
        debitMode: MODEL_USAGE_DEBIT_MODES.OFF,
        appliedMaxOutputTokens: 4096,
        maximumExposureMicrocredits: 5_000_000n,
        initialExposureMicrocredits: 5_000_000n,
        capabilityDigest: deriveAdmissionCapabilityDigest("r".repeat(48)),
        tariffSnapshotId: publishedSnapshotId,
        state: ADMISSION_STATES.OUTCOME_UNKNOWN, // Unresolved state!
        admittedAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() + 240_000),
        correlationId: "cid-unknown-test",
      },
    });

    const unknown = await prisma.billableInvocationAdmission.findUniqueOrThrow({
      where: { invocationId: "inv-outcome-unknown-1" },
    });
    for (let slot = 2; slot <= 3; slot += 1) {
      const { id: _id, ...copy } = unknown;
      void _id;
      await prisma.billableInvocationAdmission.create({
        data: {
          ...copy,
          // These fixtures have no JSON policy/verdict/case payload; omit database JSON nulls on creation.
          sponsorshipPolicy: undefined,
          outputEvaluation: undefined,
          reconciliationData: undefined,
          invocationId: `inv-unknown-${slot}`,
          admissionRequestId: `req-unknown-${slot}`,
          logicalOperationId: `op-unknown-${slot}`,
          state:
            slot === 2
              ? ADMISSION_STATES.DISPATCH_UNKNOWN
              : ADMISSION_STATES.IN_FLIGHT,
        },
      });
    }
    // Attempt new admission request for same wallet
    const newReq: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-blocked-by-unknown",
      logicalOperationId: "op-new-1",
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 4096,
    };

    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(newReq);

    assert.equal(res.status, 201);
    // Explicit Resume keeps the stable graph operation while the new execution lease replaces the old attempt.
    const contenders = await Promise.all(
      ["req-resume-unknown", "req-resume-competing"].map((admissionRequestId) =>
        httpRequest(app)
          .post("/internal/billing/admission/request")
          .set("x-worker-api-key", WORKER_TEST_API_KEY)
          .send({
            ...newReq,
            admissionRequestId,
            logicalOperationId: "op-unknown-1",
          }),
      ),
    );
    assert.deepEqual(contenders.map((r) => r.status).sort(), [201, 409]);
    const resumed = contenders.find((r) => r.status === 201)!;
    const issued = successBody<BillableInvocationAdmissionResponse>(resumed);
    const replay = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        ...newReq,
        admissionRequestId: issued.admissionRequestId,
        logicalOperationId: "op-unknown-1",
      });
    assert.equal(
      successBody<BillableInvocationAdmissionResponse>(replay).attemptOrdinal,
      2,
    );
    assert.equal(issued.attemptOrdinal, 2);
    const old = await prisma.billableInvocationAdmission.findUniqueOrThrow({
      where: { invocationId: "inv-outcome-unknown-1" },
    });
    assert.equal(old.state, ADMISSION_STATES.OUTCOME_UNKNOWN);
    assert.equal(old.maximumExposureMicrocredits, 5_000_000n);
    // A second request with the same replacement lease cannot supersede the already admitted winner.
    const duplicate = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        ...newReq,
        admissionRequestId: "req-resume-duplicate",
        logicalOperationId: "op-unknown-1",
        attemptOrdinal: 3,
      });
    assert.equal(duplicate.status, 409);
    // Late usage can settle the old physical call, but cannot replace the newly admitted attempt or debit twice.
    const lateEvidence = {
      admissionId: old.id,
      invocationId: old.invocationId,
      capabilityToken: "r".repeat(48),
      attemptOrdinal: 1,
      providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
      inputTokens: 10,
      outputTokens: 2,
      totalTokens: 12,
    };
    const late = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(lateEvidence);
    assert.equal(late.status, 200);
    assert.equal(
      successBody<BillableInvocationSettlementResponse>(late).settled,
      true,
    );
    const lateReplay = await httpRequest(app)
      .post("/internal/billing/usage/settle")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(lateEvidence);
    assert.deepEqual(successBody(lateReplay), successBody(late));
    assert.equal(
      await prisma.modelUsageReceipt.count({ where: { admissionId: old.id } }),
      1,
    );
    assert.equal(
      (
        await prisma.billableInvocationAdmission.findUniqueOrThrow({
          where: { id: issued.admissionId },
        })
      ).state,
      ADMISSION_STATES.ADMITTED,
    );
  });

  it("enforces concurrent race condition serialization under wallet row lock", async () => {
    const reqA: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-race-A",
      logicalOperationId: "op-race-A",
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 4096,
    };

    const reqB: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-race-B",
      logicalOperationId: "op-race-B",
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 4096,
    };

    // Four simultaneous distinct operations contend on the wallet lock; exactly three may enter.
    const responses = await Promise.all(
      [
        reqA,
        reqB,
        {
          ...reqA,
          admissionRequestId: "req-race-C",
          logicalOperationId: "op-race-C",
        },
        {
          ...reqA,
          admissionRequestId: "req-race-D",
          logicalOperationId: "op-race-D",
        },
      ].map((payload) =>
        httpRequest(app)
          .post("/internal/billing/admission/request")
          .set("x-worker-api-key", WORKER_TEST_API_KEY)
          .send(payload),
      ),
    );
    assert.equal(
      responses.filter((response) => response.status === 201).length,
      3,
    );
    assert.equal(
      responses.filter((response) => response.status === 409).length,
      1,
    );
  });

  it("performs atomic CAS ADMITTED -> IN_FLIGHT on valid capability token and rejects invalid token", async () => {
    // 1. Create admission
    const req: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-cas-test-1",
      logicalOperationId: "op-cas-test-1",
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 4096,
    };

    const admitRes = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(req);
    assert.equal(admitRes.status, 201);
    const admitData =
      successBody<BillableInvocationAdmissionResponse>(admitRes);

    // 2. Consume with invalid capability token -> rejected
    const badConsumeRes = await httpRequest(app)
      .post("/internal/billing/admission/consume")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionId: admitData.admissionId,
        invocationId: admitData.invocationId,
        capabilityToken: "d".repeat(64), // Wrong token!
      });
    assert.equal(badConsumeRes.status, 422);
    const badProblem = problemBody(badConsumeRes);
    assert.equal(
      badProblem.code,
      BILLING_ERROR_CODES.admissionCapabilityMismatch,
    );

    // 3. Consume with correct capability token -> 200 IN_FLIGHT
    const goodConsumeRes = await httpRequest(app)
      .post("/internal/billing/admission/consume")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionId: admitData.admissionId,
        invocationId: admitData.invocationId,
        capabilityToken: admitData.capabilityToken,
      });
    assert.equal(goodConsumeRes.status, 200);

    // Verify DB state is now IN_FLIGHT and consumedAt is recorded
    const updated = await prisma.billableInvocationAdmission.findUnique({
      where: { id: admitData.admissionId },
    });
    assert.ok(updated);
    assert.equal(updated.state, ADMISSION_STATES.IN_FLIGHT);
    assert.ok(updated.consumedAt);
    assert.equal(updated.version, 2);
    assert.equal(
      (updated as Record<string, unknown>).rolloutMode,
      BILLING_ROLLOUT_MODES.ADMISSION_REQUIRED,
    );
    assert.equal(
      (updated as Record<string, unknown>).debitMode,
      MODEL_USAGE_DEBIT_MODES.OFF,
    );
  });

  it("transitions unconsumed ADMITTED to EXPIRED with audit trail when TTL expires", async () => {
    const expiredCapToken = "f".repeat(64);
    const expiredCapDigest = deriveAdmissionCapabilityDigest(expiredCapToken);

    // Seed an expired ADMITTED record
    const expiredRecord = await prisma.billableInvocationAdmission.create({
      data: {
        invocationId: "inv-expired-ttl-1",
        admissionRequestId: "req-expired-ttl-1",
        requestFingerprint: "e".repeat(64),
        logicalOperationId: "op-expired-1",
        attemptOrdinal: 1,
        fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET,
        userId: customerUserId,
        walletId: customerWalletId,
        assessmentId,
        runId: "run-expired-test",
        agentRole: "assessment-root",
        operationType: "SYNTHESIS",
        requestedModel: "nghi/claude-sonnet-4.6",
        resolvedProvider: "anthropic",
        resolvedModel: "nghi/claude-sonnet-4.6",
        runtimePolicyVersion: "v1",
        rolloutMode: BILLING_ROLLOUT_MODES.ADMISSION_REQUIRED,
        debitMode: MODEL_USAGE_DEBIT_MODES.OFF,
        appliedMaxOutputTokens: 4096,
        maximumExposureMicrocredits: 5_000_000n,
        initialExposureMicrocredits: 5_000_000n,
        capabilityDigest: expiredCapDigest,
        state: ADMISSION_STATES.ADMITTED,
        admittedAt: new Date(Date.now() - 400_000), // 400s ago
        expiresAt: new Date(Date.now() - 100_000), // Expired 100s ago!
        correlationId: "cid-expired-test",
      },
    });

    // Attempt consume on expired admission -> rejected with 422 admissionExpired
    const consumeRes = await httpRequest(app)
      .post("/internal/billing/admission/consume")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionId: expiredRecord.id,
        invocationId: expiredRecord.invocationId,
        capabilityToken: expiredCapToken,
      });
    assert.equal(consumeRes.status, 422);
    const problem = problemBody(consumeRes);
    assert.equal(problem.code, BILLING_ERROR_CODES.admissionExpired);

    // Verify DB state was transitioned to EXPIRED with version increment
    const transitioned = await prisma.billableInvocationAdmission.findUnique({
      where: { id: expiredRecord.id },
    });
    assert.ok(transitioned);
    assert.equal(transitioned.state, ADMISSION_STATES.EXPIRED);
    assert.equal(transitioned.version, 2);
  });

  it("enforces multi-factor idempotent replay: matching context returns existing admission; mismatched context or expired returns 409/410", async () => {
    const originalReq: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-replay-test-1",
      logicalOperationId: "op-replay-1",
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 4096,
    };

    // 1. Initial request -> 201
    const res1 = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(originalReq);
    assert.equal(res1.status, 201);
    const data1 = successBody<BillableInvocationAdmissionResponse>(res1);

    // 2. Exact lost-response replay -> 200 with identical invocationId and capabilityToken
    const resReplay = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(originalReq);
    assert.equal(resReplay.status, 200);
    const dataReplay =
      successBody<BillableInvocationAdmissionResponse>(resReplay);
    assert.equal(dataReplay.invocationId, data1.invocationId);
    assert.equal(dataReplay.capabilityToken, data1.capabilityToken);

    // Verify DB record for replay has decoupled rolloutMode and debitMode OFF
    const dbReplay = await prisma.billableInvocationAdmission.findUnique({
      where: { admissionRequestId: originalReq.admissionRequestId },
    });
    assert.ok(dbReplay);
    assert.equal(
      (dbReplay as Record<string, unknown>).rolloutMode,
      BILLING_ROLLOUT_MODES.ADMISSION_REQUIRED,
    );
    assert.equal(
      (dbReplay as Record<string, unknown>).debitMode,
      MODEL_USAGE_DEBIT_MODES.OFF,
    );

    // 3. Replay with same admissionRequestId but different payload/fingerprint -> 409 Conflict
    const resConflictFp = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        ...originalReq,
        requestedModel: "different-model", // Changed fingerprint!
      });
    assert.equal(resConflictFp.status, 409);
    const problemConflict = problemBody(resConflictFp);
    assert.equal(problemConflict.code, BILLING_ERROR_CODES.idempotencyConflict);

    // 4. Replay with same admissionRequestId but mismatched executionLeaseToken -> 403 / 409
    const resConflictLease = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        ...originalReq,
        executionLeaseToken: "different-unauthorized-lease",
      });
    assert.ok(
      resConflictLease.status === 403 || resConflictLease.status === 409,
      `Expected 403 or 409 for lease context mismatch, got ${resConflictLease.status}`,
    );
  });

  // =========================================================================
  // HARDENING TESTS (5 REQUESTED SAFETY INVARIANTS)
  // =========================================================================

  it("HARDENING-1: Server master secret isolation - rejects capability derivation with worker.apiKey", async () => {
    // Why: Capability HMAC tokens must be derived using a dedicated server master key (BILLING_ADMISSION_MASTER_KEY),
    // never WORKER_API_KEY which workers know and hold.
    // If derived with WORKER_API_KEY, the capability secret is compromised.
    // Seed an assessment runtime so context verification passes
    const leaseToken = "11111111-1111-1111-1111-111111111111";
    const runId = "22222222-2222-2222-2222-222222222222";
    await prisma.assessmentRuntime.upsert({
      where: { assessmentId },
      update: {
        leaseToken,
        leaseExpiresAt: new Date(Date.now() + 3600_000),
        currentExecutionId: runId,
      },
      create: {
        assessmentId,
        threadId: "00000000-0000-0000-0000-000000000001",
        rootAgentVersion: "1.0.0",
        checkpointNamespace: "test",
        leaseToken,
        leaseExpiresAt: new Date(Date.now() + 3600_000),
        currentExecutionId: runId,
        executionState: "RUNNING",
      },
    });

    const payload: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-hmac-secret-test",
      logicalOperationId: "op-hmac-1",
      attemptOrdinal: 1,
      runId,
      assessmentId,
      executionLeaseToken: leaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 2000,
    };

    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(payload);

    assert.equal(res.status, 201);
    const data = successBody<BillableInvocationAdmissionResponse>(res);

    // Capability token derived by worker using its own WORKER_API_KEY MUST NOT match the server-issued token!
    const workerForgedToken = deriveAdmissionCapabilitySecret(
      WORKER_TEST_API_KEY,
      payload.admissionRequestId,
      computeAdmissionRequestFingerprint(payload),
      data.invocationId,
    );
    assert.notEqual(
      data.capabilityToken,
      workerForgedToken,
      "Server capability token MUST NOT be derived from WORKER_API_KEY; must use dedicated server master secret!",
    );
  });

  it("HARDENING-2: Context & Authority Verification - rejects mismatched or expired execution lease with HTTP 403", async () => {
    // Why: An admission request for an assessment must prove possession of an active, unexpired lease token for that assessment.
    // 1. Seed AssessmentRuntime with valid UUID leaseToken and currentExecutionId
    const validLease = "33333333-3333-3333-3333-333333333333";
    const validRun = "44444444-4444-4444-4444-444444444444";
    await prisma.assessmentRuntime.upsert({
      where: { assessmentId },
      update: {
        leaseToken: validLease,
        leaseExpiresAt: new Date(Date.now() + 3600_000), // Valid for 1h
        currentExecutionId: validRun,
      },
      create: {
        assessmentId,
        threadId: "00000000-0000-0000-0000-000000000002",
        rootAgentVersion: "1.0.0",
        checkpointNamespace: "test",
        leaseToken: validLease,
        leaseExpiresAt: new Date(Date.now() + 3600_000),
        currentExecutionId: validRun,
        executionState: "RUNNING",
      },
    });

    // 2. Request admission with INVALID lease token -> must return 403 admissionContextMismatch
    const invalidLeasePayload: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-invalid-lease-1",
      logicalOperationId: "op-lease-1",
      attemptOrdinal: 1,
      runId: validRun,
      assessmentId,
      executionLeaseToken: "99999999-9999-9999-9999-999999999999", // Mismatched lease!
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 2000,
    };

    const resInvalidLease = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(invalidLeasePayload);

    assert.equal(
      resInvalidLease.status,
      403,
      "Expected HTTP 403 when executionLeaseToken does not match active AssessmentRuntime lease",
    );
    const problem = problemBody(resInvalidLease);
    assert.equal(problem.code, BILLING_ERROR_CODES.admissionContextMismatch);
  });

  it("HARDENING-2B: Platform Sponsorship Policy - rejects arbitrary requests without assessmentId or approved policy", async () => {
    // Why: Server must NEVER blindly grant PLATFORM_SPONSORED when assessmentId is missing.
    // Sponsorship is restricted to approved policies (e.g. RuleSetPreparationRun with requestedBy === 'SYSTEM').
    const unapprovedPayload: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-unapproved-sponsor-1",
      logicalOperationId: "op-unapproved-1",
      attemptOrdinal: 1,
      runId: "55555555-5555-5555-5555-555555555555",
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 2000,
    };

    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(unapprovedPayload);

    assert.equal(
      res.status,
      403,
      "Expected HTTP 403 for arbitrary request without assessmentId or approved sponsorship policy",
    );
    const problem = problemBody(res);
    assert.equal(problem.code, BILLING_ERROR_CODES.admissionContextMismatch);
  });

  it("HARDENING-3: Mandatory Token Bounds - rejects missing or non-positive bounds with HTTP 422", async () => {
    // Why: Token bounds define financial exposure. Omitting bounds must be rejected with 422,
    // never defaulted to a synthetic 5,000,000n microcredits.
    const leaseToken = "66666666-6666-6666-6666-666666666666";
    const runId = "77777777-7777-7777-7777-777777777777";
    await prisma.assessmentRuntime.upsert({
      where: { assessmentId },
      update: {
        leaseToken,
        leaseExpiresAt: new Date(Date.now() + 3600_000),
        currentExecutionId: runId,
      },
      create: {
        assessmentId,
        threadId: "00000000-0000-0000-0000-000000000003",
        rootAgentVersion: "1.0.0",
        checkpointNamespace: "test",
        leaseToken,
        leaseExpiresAt: new Date(Date.now() + 3600_000),
        currentExecutionId: runId,
        executionState: "RUNNING",
      },
    });

    const missingBoundsPayload: BillableInvocationAdmissionRequest = {
      admissionRequestId: "req-missing-bounds-1",
      logicalOperationId: "op-bounds-1",
      attemptOrdinal: 1,
      runId,
      assessmentId,
      executionLeaseToken: leaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      // inputTokensUpperBound and outputTokensUpperBound are omitted!
    };

    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(missingBoundsPayload);

    assert.equal(
      res.status,
      422,
      "Expected HTTP 422 when inputTokensUpperBound or outputTokensUpperBound are omitted",
    );
    const problem = problemBody(res);
    assert.equal(problem.code, BILLING_ERROR_CODES.validationFailed);
  });

  it("HARDENING-4: IN_FLIGHT Exemption from TTL - allows recovery of IN_FLIGHT invocation even after TTL passes", async () => {
    // Why: Per ADR-028, TTL (e.g. 300s) applies ONLY to unconsumed ADMITTED admissions.
    // An admission already transitioned to IN_FLIGHT must NOT be rejected by consume recovery after 5 minutes.
    const admissionId = `adm-inflight-past-ttl-${Date.now()}`;
    const invocationId = `inv-inflight-past-ttl-${Date.now()}`;
    const capabilityToken = "valid-cap-token-" + "c".repeat(32);
    const capabilityDigest = deriveAdmissionCapabilityDigest(capabilityToken);

    // Create an admission in IN_FLIGHT state with expiresAt 10 minutes in the past
    const tenMinutesAgo = new Date(Date.now() - 600_000);
    await prisma.billableInvocationAdmission.create({
      data: {
        id: admissionId,
        invocationId,
        admissionRequestId: `req-${admissionId}`,
        requestFingerprint: "fingerprint-inflight-1",
        logicalOperationId: "op-inflight-1",
        attemptOrdinal: 1,
        fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET,
        userId: customerUserId,
        walletId: customerWalletId,
        assessmentId,
        runId: "run-inflight-1",
        executionLeaseToken: "lease-inflight-1",
        agentRole: "assessment-root",
        operationType: "SYNTHESIS",
        requestedModel: "nghi/claude-sonnet-4.6",
        resolvedProvider: "anthropic",
        resolvedModel: "nghi/claude-sonnet-4.6",
        tariffSnapshotId: publishedSnapshotId,
        tariffAssignmentId: publishedAssignmentId,
        pricingResolution: MODEL_PRICING_SCOPES.exactModel,
        runtimePolicyVersion: "1.0",
        appliedMaxOutputTokens: 4096,
        maximumExposureMicrocredits: 61_440_000n,
        initialExposureMicrocredits: 61_440_000n,
        capabilityDigest,
        state: ADMISSION_STATES.IN_FLIGHT,
        version: 2,
        admittedAt: new Date(Date.now() - 700_000),
        expiresAt: tenMinutesAgo, // Past TTL!
        consumedAt: new Date(Date.now() - 650_000),
        correlationId: "corr-inflight-ttl",
      },
    });

    // Worker calls consume on this IN_FLIGHT admission for recovery
    const res = await httpRequest(app)
      .post("/internal/billing/admission/consume")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send({
        admissionId,
        invocationId,
        capabilityToken,
      });

    assert.equal(
      res.status,
      200,
      "IN_FLIGHT admission MUST return 200 idempotent recovery even if expiresAt has passed",
    );
    const data = successBody<{ state: string }>(res);
    assert.equal(data.state, ADMISSION_STATES.IN_FLIGHT);
  });

  it("rejects PLATFORM_SPONSORED call when no published tariff coverage exists", async () => {
    // 1. Seed a RuleSetPreparationRun with requestedBy: RULE_SET_PREPARATION_SYSTEM_ACTOR
    const source = await prisma.legalSourceVersion.create({
      data: {
        version: `sys-src-failclosed-${randomUUID()}`,
        // Billing exercises a pinned preparation corpus, so its independent fixtures use history.
        status: LegalSourceLifecycleStatus.SUPERSEDED,
        activatedAt: new Date(),
        sourceManifest: {},
      },
    });
    const prepRunId = `prep-sys-failclosed-${randomUUID()}`;
    await prisma.ruleSetPreparationRun.create({
      data: {
        id: prepRunId,
        legalSourceVersionId: source.id,
        requestedBy: RULE_SET_PREPARATION_SYSTEM_ACTOR,
        executionState: "RUNNING",
        correlationId: `corr-${prepRunId}`,
        idempotencyKey: `idem-${prepRunId}`,
      },
    });

    const req: BillableInvocationAdmissionRequest = {
      admissionRequestId: `req-sponsored-unapproved-${randomUUID()}`,
      logicalOperationId: "op-prep-failclosed-1",
      attemptOrdinal: 1,
      runId: prepRunId,
      preparationRunId: prepRunId,
      agentRole: "rule-preparation",
      operationType: "PREPARATION",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 4096,
    };

    // Keep server-owned run authority but remove current price coverage; missing price still fails closed.
    await prisma.customerModelTariffAssignment.updateMany({
      data: { effectiveTo: new Date(Date.now() - 100) },
    });
    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(req);

    assert.equal(res.status, 422);
    assert.equal(
      problemBody(res).code,
      BILLING_ERROR_CODES.modelPricingNoCoverage,
    );
  });

  it("admits PLATFORM_SPONSORED call using the shared pinned tariff without a customer wallet", async () => {
    // Shared published pricing is already available; no separate sponsorship setup is needed.
    // Sponsored calls now use the published tariff fixture above.

    // 2. Seed a RuleSetPreparationRun with requestedBy: RULE_SET_PREPARATION_SYSTEM_ACTOR
    const source = await prisma.legalSourceVersion.create({
      data: {
        version: `sys-src-approved-${randomUUID()}`,
        // Billing exercises a pinned preparation corpus, so its independent fixtures use history.
        status: LegalSourceLifecycleStatus.SUPERSEDED,
        activatedAt: new Date(),
        sourceManifest: {},
      },
    });
    const prepRunId = `prep-sys-approved-${randomUUID()}`;
    await prisma.ruleSetPreparationRun.create({
      data: {
        id: prepRunId,
        legalSourceVersionId: source.id,
        requestedBy: RULE_SET_PREPARATION_SYSTEM_ACTOR,
        executionState: "RUNNING",
        correlationId: `corr-${prepRunId}`,
        idempotencyKey: `idem-${prepRunId}`,
      },
    });

    const req: BillableInvocationAdmissionRequest = {
      admissionRequestId: `req-sponsored-approved-${randomUUID()}`,
      logicalOperationId: "op-prep-approved-1",
      attemptOrdinal: 1,
      runId: prepRunId,
      preparationRunId: prepRunId,
      agentRole: "rule-preparation",
      operationType: "PREPARATION",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 4096,
    };

    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(req);

    assert.equal(
      res.status,
      201,
      `Expected 201 Created for platform sponsored admission, got ${res.status}`,
    );
    const data = successBody<BillableInvocationAdmissionResponse>(res);
    assert.equal(
      data.fundingPrincipal,
      ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED,
    );

    // A price reference never grants permission to debit a customer wallet.
    assert.equal(data.tariffSnapshotId, publishedSnapshotId);
    assert.equal(data.tariffAssignmentId, publishedAssignmentId);
    assert.equal(data.sponsorshipPolicySnapshotId, null);

    // Shared 3M input / 15M output pricing gives 1000*3 + 4096*15 microcredits.
    const expectedExposureMicrocredits = 64_440n;
    assert.equal(
      BigInt(data.maximumExposureMicrocredits),
      expectedExposureMicrocredits,
      `Expected maximumExposureMicrocredits to be calculated from policy rates (${expectedExposureMicrocredits}), got ${data.maximumExposureMicrocredits}`,
    );

    // Verify DB record
    const dbRecord = await prisma.billableInvocationAdmission.findUnique({
      where: { id: data.admissionId },
    });
    assert.ok(dbRecord);
    assert.equal(dbRecord.walletId, null);
    assert.equal(dbRecord.userId, null);
    assert.equal(dbRecord.tariffSnapshotId, publishedSnapshotId);
    assert.equal(dbRecord.tariffAssignmentId, publishedAssignmentId);
    assert.equal(dbRecord.sponsorshipPolicySnapshotId, null);
    assert.equal(
      dbRecord.maximumExposureMicrocredits,
      expectedExposureMicrocredits,
    );
    assert.equal(dbRecord.runtimePolicyVersion, "WP8_PILOT_V1");
  });

  it("keeps shared published tariff snapshots immutable for sponsored work", async () => {
    // System sponsorship uses the same immutable catalog; changing a price requires a new snapshot.
    await assert.rejects(
      prisma.customerModelTariffSnapshot.update({
        where: { id: publishedSnapshotId },
        data: { inputMicrocreditsPerMillion: 1n },
      }),
      /append-only|immutable/i,
    );
    await assert.rejects(
      prisma.customerModelTariffSnapshot.delete({
        where: { id: publishedSnapshotId },
      }),
      /append-only|immutable/i,
    );
  });

  it("rejects overlapping shared price assignments used by sponsored work", async () => {
    // Reusing the catalog retains its existing interval exclusion rather than adding a second policy lifecycle.
    await assert.rejects(
      prisma.customerModelTariffAssignment.create({
        data: {
          tariffSnapshotId: publishedSnapshotId,
          scope: MODEL_PRICING_SCOPES.exactModel,
          normalizedScopeKey: "EXACT_MODEL:anthropic:nghi/claude-sonnet-4.6",
          effectiveFrom: new Date(Date.now() - 1000),
          effectiveTo: null,
          createdBy: "system-test",
        },
      }),
      /exclusion constraint|no_overlap/i,
    );
  });

  it("commits EXPIRED state to PostgreSQL on unconsumed expired replay before returning 422", async () => {
    // 1. Seed an unconsumed admission with state ADMITTED but expiresAt in the past
    const expiredReqId = `req-exp-replay-${randomUUID()}`;
    const invocationId = `inv-exp-${randomUUID()}`;
    const pastDate = new Date(Date.now() - 60_000); // 1 minute ago

    const reqPayload: BillableInvocationAdmissionRequest = {
      admissionRequestId: expiredReqId,
      logicalOperationId: "op-exp-1",
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 4096,
    };
    const fingerprint = computeAdmissionRequestFingerprint(reqPayload);

    const expiredAdmission = await prisma.billableInvocationAdmission.create({
      data: {
        admissionRequestId: expiredReqId,
        invocationId,
        requestFingerprint: fingerprint,
        logicalOperationId: reqPayload.logicalOperationId,
        attemptOrdinal: 1,
        fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET,
        userId: customerUserId,
        walletId: customerWalletId,
        assessmentId,
        runId: defaultRunId,
        executionLeaseToken: defaultLeaseToken,
        agentRole: "assessment-root",
        operationType: "SYNTHESIS",
        requestedModel: "nghi/claude-sonnet-4.6",
        resolvedProvider: "anthropic",
        resolvedModel: "nghi/claude-sonnet-4.6",
        tariffSnapshotId: publishedSnapshotId,
        tariffAssignmentId: publishedAssignmentId,
        pricingResolution: MODEL_PRICING_SCOPES.exactModel,
        runtimePolicyVersion: "WP8_PILOT_V1",
        appliedMaxOutputTokens: 4096,
        maximumExposureMicrocredits: 61_440_000n,
        initialExposureMicrocredits: 61_440_000n,
        capabilityDigest: "digest-" + "e".repeat(32),
        state: ADMISSION_STATES.ADMITTED,
        admittedAt: new Date(Date.now() - 360_000),
        expiresAt: pastDate,
        correlationId: "corr-exp-test",
      },
    });

    // 2. Replay the expired admission request
    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(reqPayload);

    // Invariant: Must return 422 admissionExpired
    assert.equal(res.status, 422);
    const problem = problemBody(res);
    assert.equal(problem.code, BILLING_ERROR_CODES.admissionExpired);

    // Invariant: The EXPIRED state transition MUST NOT be rolled back by transaction abort
    const dbRecord = await prisma.billableInvocationAdmission.findUnique({
      where: { id: expiredAdmission.id },
    });
    assert.ok(dbRecord);
    assert.equal(
      dbRecord.state,
      ADMISSION_STATES.EXPIRED,
      "PostgreSQL record MUST be committed as EXPIRED even though the HTTP response was an error (422)",
    );
  });

  it("preserves IN_FLIGHT when a pre-expiry consume commits while expired replay waits on its row lock", async () => {
    // Why: The replay reads ADMITTED outside its CAS update. A consume that
    // started before TTL may commit while that update waits; replay must
    // reread the winner instead of expiring a dispatched provider call.
    const requestPayload: BillableInvocationAdmissionRequest = {
      admissionRequestId: `req-expiry-race-${randomUUID()}`,
      logicalOperationId: `op-expiry-race-${randomUUID()}`,
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "claude-sonnet-4-6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 4096,
    };
    const admission = await prisma.billableInvocationAdmission.create({
      data: {
        admissionRequestId: requestPayload.admissionRequestId,
        invocationId: `inv-expiry-race-${randomUUID()}`,
        requestFingerprint: computeAdmissionRequestFingerprint(requestPayload),
        logicalOperationId: requestPayload.logicalOperationId,
        attemptOrdinal: 1,
        fundingPrincipal: ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET,
        userId: customerUserId,
        walletId: customerWalletId,
        assessmentId,
        runId: defaultRunId,
        executionLeaseToken: defaultLeaseToken,
        agentRole: "assessment-root",
        operationType: "SYNTHESIS",
        requestedModel: "claude-sonnet-4-6",
        resolvedProvider: "anthropic",
        resolvedModel: "claude-sonnet-4-6",
        tariffSnapshotId: publishedSnapshotId,
        tariffAssignmentId: publishedAssignmentId,
        pricingResolution: MODEL_PRICING_SCOPES.exactModel,
        runtimePolicyVersion: "WP8_PILOT_V1",
        appliedMaxOutputTokens: 4096,
        maximumExposureMicrocredits: 61_440_000n,
        initialExposureMicrocredits: 61_440_000n,
        capabilityDigest: `digest-${"f".repeat(32)}`,
        state: ADMISSION_STATES.ADMITTED,
        admittedAt: new Date(),
        expiresAt: new Date(Date.now() + 2500),
        correlationId: "corr-expiry-race",
      },
    });
    let releaseConsume!: () => void;
    let signalConsume!: () => void;
    const consumeReady = new Promise<void>((resolve) => {
      signalConsume = resolve;
    });
    const consumeRelease = new Promise<void>((resolve) => {
      releaseConsume = resolve;
    });
    const consuming = prisma.$transaction(async (tx) => {
      await tx.billableInvocationAdmission.update({
        where: { id: admission.id },
        data: {
          state: ADMISSION_STATES.IN_FLIGHT,
          consumedAt: new Date(),
          version: { increment: 1 },
        },
      });
      signalConsume();
      await consumeRelease;
    });

    await consumeReady;
    const waitUntilExpired = admission.expiresAt.getTime() - Date.now() + 100;
    if (waitUntilExpired > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitUntilExpired));
    }
    const replaying = httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(requestPayload)
      .then((response) => response);
    try {
      // Why: Observing PostgreSQL's row-lock wait proves the replay already
      // read the old ADMITTED version and reached its conditional expiry CAS.
      let sawLockWait = false;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const waiting = await prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT count(*)::bigint AS count
          FROM pg_stat_activity
          WHERE wait_event_type = 'Lock'
            AND query LIKE '%BillableInvocationAdmission%'
            AND pid <> pg_backend_pid()
        `;
        if ((waiting[0]?.count ?? 0n) > 0n) {
          sawLockWait = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(
        sawLockWait,
        true,
        "replay must wait on the consume row lock",
      );
    } finally {
      releaseConsume();
    }
    await consuming;
    const response = await replaying;
    assert.equal(response.status, 200);
    assert.equal(
      successBody<BillableInvocationAdmissionResponse>(response).state,
      ADMISSION_STATES.IN_FLIGHT,
    );
    const persisted =
      await prisma.billableInvocationAdmission.findUniqueOrThrow({
        where: { id: admission.id },
      });
    assert.equal(persisted.state, ADMISSION_STATES.IN_FLIGHT);
    assert.ok(persisted.consumedAt);
  });

  it("Middleware-to-API Integration (G-06): UsageMeteringMiddleware and WorkerApiClient drive server admission and consume against live NestJS API on Postgres test DB", async () => {
    // 1. Ensure ephemeral port is open and server is listening
    const port = listeningPort(app);
    assert.ok(port > 0, "Server must be listening on an ephemeral port");
    const apiBaseUrl = `http://127.0.0.1:${port}`;

    // 2. Setup DB fixtures on disposable Postgres test DB
    const source = await prisma.legalSourceVersion.create({
      data: {
        version: `sys-src-worker-integ-${randomUUID()}`,
        // Billing exercises a pinned preparation corpus, so its independent fixtures use history.
        status: LegalSourceLifecycleStatus.SUPERSEDED,
        activatedAt: new Date(),
        sourceManifest: {},
      },
    });
    const prepRunId = `prep-run-worker-integ-${randomUUID()}`;
    await prisma.ruleSetPreparationRun.create({
      data: {
        id: prepRunId,
        legalSourceVersionId: source.id,
        requestedBy: RULE_SET_PREPARATION_SYSTEM_ACTOR,
        executionState: "RUNNING",
        correlationId: `corr-${prepRunId}`,
        idempotencyKey: `idem-${prepRunId}`,
      },
    });

    // Sponsored calls now use the published tariff fixture above.

    // 3. Execute python runner invoking WorkerApiClient and UsageMeteringMiddleware with real HTTP
    const pythonScript = `
import asyncio
import json
import sys
from middleware.usage_metering import UsageMeteringMiddleware, AgentRunState, activate_agent_run_state
from tools.common.capabilities.platform.api_client import WorkerApiClient
from test_selected_rule_preparation import GovernedSelectedFixtureModel
from langchain_core.messages import HumanMessage

base_url = sys.argv[1]
worker_key = sys.argv[2]
prep_run_id = sys.argv[3]

client = WorkerApiClient(base_url, worker_key)
model = GovernedSelectedFixtureModel()
middleware = UsageMeteringMiddleware()

state = AgentRunState(
    run_id=prep_run_id,
    preparation_run_id=prep_run_id,
    agent_role="rule-set-preparation",
    api_client=client,
)

class Req:
    def __init__(self, m):
        self.model = m
        self.messages = [HumanMessage(content="test rule")]
        self.preparation_run_id = prep_run_id
        self.logical_operation_id = "op-worker-integ-1"

async def run():
    with activate_agent_run_state(state):
        req = Req(model)
        resp = await middleware.awrap_model_call(req, lambda r: model.ainvoke(r.messages))
        return resp

resp = asyncio.run(run())
print(json.dumps({"success": True, "calls": len(model.calls)}))
`;

    const repoRoot = resolve(apiRoot, "../..");
    const pythonBin = resolve(repoRoot, "deepagents/.venv/bin/python");
    const { stdout } = await execFileAsync(
      pythonBin,
      ["-c", pythonScript, apiBaseUrl, WORKER_TEST_API_KEY, prepRunId],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          PYTHONPATH: `${resolve(repoRoot, "deepagents")}:${resolve(repoRoot, "deepagents/tests")}`,
          PYTHONWARNINGS: "ignore",
          WORKER_ENVELOPE_ENCRYPTION_KEY:
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        },
        encoding: "utf-8",
      },
    );

    const lastJsonLine =
      stdout
        .trim()
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .pop() ?? "{}";
    console.log("FULL SOURCE STDOUT:", stdout);
    const parsed = pythonResult(lastJsonLine);
    assert.equal(parsed.success, true);
    assert.equal(parsed.calls, 1, "Model must have been called exactly once");

    // 4. Verify DB state in PostgreSQL: BillableInvocationAdmission was created and consumed to IN_FLIGHT
    const admission = await prisma.billableInvocationAdmission.findFirst({
      where: { preparationRunId: prepRunId },
    });
    assert.ok(admission, "Admission record must exist in PostgreSQL");
    assert.equal(
      admission.fundingPrincipal,
      ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED,
    );
    assert.ok(
      admission.state === ADMISSION_STATES.IN_FLIGHT ||
        admission.state === ADMISSION_STATES.OUTCOME_UNKNOWN ||
        admission.state === ADMISSION_STATES.SETTLED ||
        admission.state === ADMISSION_STATES.USAGE_PENDING,
      "Admission must be transitioned to IN_FLIGHT, OUTCOME_UNKNOWN, or SETTLED by worker execution",
    );
    assert.equal(admission.tariffSnapshotId, publishedSnapshotId);
    assert.equal(admission.sponsorshipPolicySnapshotId, null);
    assert.equal(admission.requestedModel, "nghi/claude-sonnet-4.6");
    assert.ok(admission.consumedAt !== null, "consumedAt must be stamped");
  });

  it("Middleware-to-API Integration (G-06 Fail-Closed): WorkerApiClient fails closed with HTTP 404 when preparationRunId is not found on server", async () => {
    const port = listeningPort(app);
    const apiBaseUrl = `http://127.0.0.1:${port}`;

    // Non-existent preparationRunId in DB: Server must return HTTP 404 NOT_FOUND per line 282
    const unapprovedPrepRunId = `unapproved-run-${randomUUID()}`;

    const pythonScript = `
import asyncio
import json
import sys
from middleware.usage_metering import UsageMeteringMiddleware, PaidAdmissionError, AgentRunState, activate_agent_run_state
from tools.common.capabilities.platform.api_client import WorkerApiClient, WorkerCallbackError
from test_selected_rule_preparation import GovernedSelectedFixtureModel
from langchain_core.messages import HumanMessage

base_url = sys.argv[1]
worker_key = sys.argv[2]
prep_run_id = sys.argv[3]

client = WorkerApiClient(base_url, worker_key)
model = GovernedSelectedFixtureModel()
middleware = UsageMeteringMiddleware()

state = AgentRunState(
    run_id=prep_run_id,
    preparation_run_id=prep_run_id,
    agent_role="rule-set-preparation",
    api_client=client,
)

class Req:
    def __init__(self, m):
        self.model = m
        self.messages = [HumanMessage(content="test rule")]
        self.preparation_run_id = prep_run_id
        self.logical_operation_id = "op-worker-failclosed-1"

async def run():
    with activate_agent_run_state(state):
        req = Req(model)
        try:
            resp = await middleware.awrap_model_call(req, lambda r: model.ainvoke(r.messages))
            return {"denied": False, "calls": len(model.calls)}
        except WorkerCallbackError as e:
            return {
                "denied": True,
                "error": type(e).__name__,
                "statusCode": getattr(e, "status_code", None),
                "message": str(e),
                "calls": len(model.calls),
            }
        except PaidAdmissionError as e:
            return {
                "denied": True,
                "error": type(e).__name__,
                "statusCode": None,
                "message": str(e),
                "calls": len(model.calls),
            }

res = asyncio.run(run())
print(json.dumps(res))
`;

    const repoRoot = resolve(apiRoot, "../..");
    const pythonBin = resolve(repoRoot, "deepagents/.venv/bin/python");

    const { stdout } = await execFileAsync(
      pythonBin,
      [
        "-c",
        pythonScript,
        apiBaseUrl,
        WORKER_TEST_API_KEY,
        unapprovedPrepRunId,
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          PYTHONPATH: `${resolve(repoRoot, "deepagents")}:${resolve(repoRoot, "deepagents/tests")}`,
          PYTHONWARNINGS: "ignore",
          WORKER_ENVELOPE_ENCRYPTION_KEY:
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        },
        encoding: "utf-8",
      },
    );

    const lastJsonLine =
      stdout
        .trim()
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .pop() ?? "{}";
    const parsed = pythonResult(lastJsonLine);
    assert.equal(parsed.denied, true, "Must have been denied by server");
    assert.equal(
      parsed.statusCode,
      404,
      "Server must return HTTP 404 NOT_FOUND for non-existent preparationRunId",
    );
    assert.ok(
      typeof parsed.message === "string" && parsed.message.includes("404"),
      "Error message must indicate HTTP 404",
    );
    assert.equal(
      parsed.calls,
      0,
      "Zero provider calls when admission is denied",
    );

    // Confirm no admission record exists
    const admission = await prisma.billableInvocationAdmission.findFirst({
      where: { preparationRunId: unapprovedPrepRunId },
    });
    assert.equal(
      admission,
      null,
      "No admission record must be created for unapproved run",
    );
  });

  it("HARDENING-G04-1: rejects non-positive token bounds (upper bound = 0) with HTTP 422 before admission", async () => {
    const payload = {
      admissionRequestId: `adm-zero-bound-${randomUUID()}`,
      logicalOperationId: `op-zero-bound-${randomUUID()}`,
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 0, // Bound = 0 must reject
      outputTokensUpperBound: 1000,
    };

    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(payload);

    assert.equal(res.status, 422, "Must reject with HTTP 422");
    assert.equal(problemBody(res).code, BILLING_ERROR_CODES.validationFailed);

    const admission = await prisma.billableInvocationAdmission.findFirst({
      where: { admissionRequestId: payload.admissionRequestId },
    });
    assert.equal(
      admission,
      null,
      "Zero admissions created on boundary rejection",
    );
  });

  it("HARDENING-G04-2: initialExposureMicrocredits is mandatory on insert and strictly immutable at database tier (rejects UPDATE including NULL -> value)", async () => {
    // 1. Issuing admission records initialExposureMicrocredits matching maximumExposureMicrocredits
    const validPayload = {
      admissionRequestId: `adm-immut-snap-${randomUUID()}`,
      logicalOperationId: `op-immut-snap-${randomUUID()}`,
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 2000,
    };

    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(validPayload);
    assert.equal(res.status, 201);

    const [row] = await prisma.$queryRaw<
      Array<{
        id: string;
        initialExposureMicrocredits: bigint | null;
        maximumExposureMicrocredits: bigint;
      }>
    >`
      SELECT id, "initialExposureMicrocredits", "maximumExposureMicrocredits"
      FROM "BillableInvocationAdmission"
      WHERE "admissionRequestId" = ${validPayload.admissionRequestId}
    `;
    assert.ok(row, "Admission row must exist");
    assert.ok(
      row.initialExposureMicrocredits !== null,
      "initialExposureMicrocredits must be populated on insert",
    );
    assert.equal(
      row.initialExposureMicrocredits,
      row.maximumExposureMicrocredits,
      "initialExposureMicrocredits must match approved maximumExposureMicrocredits",
    );

    // 2. Database tier rejects direct INSERT with NULL initialExposureMicrocredits
    const invalidId = randomUUID();
    await assert.rejects(
      async () => {
        await prisma.$executeRaw`
          INSERT INTO "BillableInvocationAdmission" (
            id, "invocationId", "admissionRequestId", "requestFingerprint", "logicalOperationId",
            "attemptOrdinal", "fundingPrincipal", "runId", "agentRole", "operationType",
            "requestedModel", "resolvedProvider", "resolvedModel", "runtimePolicyVersion",
            "appliedMaxOutputTokens", "maximumExposureMicrocredits", "capabilityDigest",
            "expiresAt", "correlationId", "initialExposureMicrocredits", "updatedAt"
          ) VALUES (
            ${invalidId}, ${"inv-" + invalidId}, ${"adm-req-" + invalidId}, 'fp-inv', ${"op-" + invalidId},
            1, 'PLATFORM_SPONSORED', 'run-inv', 'rule-set-preparation', 'PREPARATION',
            'nghi/claude-sonnet-4.6', 'anthropic', 'nghi/claude-sonnet-4.6', 'WP8_TEST',
            1000, 0, 'digest-inv', NOW() + INTERVAL '1 hour', 'corr-inv', NULL, NOW()
          )
        `;
      },
      /initialExposureMicrocredits is mandatory on insert/,
      "Database trigger MUST reject any new INSERT lacking initialExposureMicrocredits",
    );

    // 3. Database tier rejects direct UPDATE mutating initialExposureMicrocredits
    await assert.rejects(
      async () => {
        await prisma.$executeRaw`
          UPDATE "BillableInvocationAdmission"
          SET "initialExposureMicrocredits" = 999999
          WHERE id = ${row.id}
        `;
      },
      /initialExposureMicrocredits is immutable/,
      "Database trigger MUST reject any modification to initialExposureMicrocredits",
    );

    // 4. Database tier rejects mutating NULL -> value for historical records
    const histId = randomUUID();
    try {
      await prisma.$executeRaw`ALTER TABLE "BillableInvocationAdmission" DISABLE TRIGGER "BillableInvocationAdmission_initial_exposure_insert";`;
      await prisma.$executeRaw`
        INSERT INTO "BillableInvocationAdmission" (
          id, "invocationId", "admissionRequestId", "requestFingerprint", "logicalOperationId",
          "attemptOrdinal", "fundingPrincipal", "runId", "agentRole", "operationType",
          "requestedModel", "resolvedProvider", "resolvedModel", "runtimePolicyVersion",
          "appliedMaxOutputTokens", "maximumExposureMicrocredits", "capabilityDigest",
          "expiresAt", "correlationId", "initialExposureMicrocredits", "updatedAt"
        ) VALUES (
          ${histId}, ${"inv-" + histId}, ${"adm-req-" + histId}, 'fp-hist', ${"op-" + histId},
          1, 'PLATFORM_SPONSORED', 'run-hist', 'rule-set-preparation', 'PREPARATION',
          'nghi/claude-sonnet-4.6', 'anthropic', 'nghi/claude-sonnet-4.6', 'WP8_HIST',
          1000, 0, 'digest-hist', NOW() + INTERVAL '1 hour', 'corr-hist', NULL, NOW()
        )
      `;
    } finally {
      await prisma.$executeRaw`ALTER TABLE "BillableInvocationAdmission" ENABLE TRIGGER "BillableInvocationAdmission_initial_exposure_insert";`;
    }

    await assert.rejects(
      async () => {
        await prisma.$executeRaw`
          UPDATE "BillableInvocationAdmission"
          SET "initialExposureMicrocredits" = 500000
          WHERE id = ${histId}
        `;
      },
      /initialExposureMicrocredits is immutable/,
      "Database trigger MUST reject mutating historical NULL to a fabricated number",
    );
  });

  it("HARDENING-G04-3: replay of historical admission lacking snapshot preserves null and does not fabricate 0", async () => {
    // Rationale ("Why"): Historical admissions closed before migration 20261127090000 have initialExposureMicrocredits = NULL
    // and maximumExposureMicrocredits = 0. Replaying them must preserve the explicit absence of initial snapshot (null)
    // rather than fabricating "0" as if the initial exposure was zero.
    // Mechanism ("How"): Insert historical record with NULL snapshot, execute exact idempotent replay request, and assert initialExposureMicrocredits is null.
    // Invariants: Does not corrupt audit trail by fabricating historical values.
    const histAdmissionId = `adm-hist-null-${randomUUID()}`;
    const histInvocationId = `inv-hist-null-${randomUUID()}`;
    const histReqId = `req-hist-null-${randomUUID()}`;
    const histLogicalOpId = `op-hist-null-${randomUUID()}`;

    const replayReq: BillableInvocationAdmissionRequest = {
      admissionRequestId: histReqId,
      logicalOperationId: histLogicalOpId,
      attemptOrdinal: 1,
      runId: defaultRunId,
      assessmentId,
      executionLeaseToken: defaultLeaseToken,
      agentRole: "assessment-root",
      operationType: "SYNTHESIS",
      requestedProvider: "anthropic",
      requestedModel: "nghi/claude-sonnet-4.6",
      inputTokensUpperBound: 1000,
      outputTokensUpperBound: 4096,
    };

    const fingerprint = computeAdmissionRequestFingerprint(replayReq);

    // Disable trigger to insert historical legacy record with NULL initialExposureMicrocredits and maximumExposureMicrocredits = 0 (closed)
    await prisma.$executeRaw`ALTER TABLE "BillableInvocationAdmission" DISABLE TRIGGER "BillableInvocationAdmission_initial_exposure_insert";`;
    try {
      await prisma.$executeRaw`
        INSERT INTO "BillableInvocationAdmission" (
          "id", "invocationId", "admissionRequestId", "requestFingerprint", "logicalOperationId",
          "attemptOrdinal", "fundingPrincipal", "userId", "walletId", "assessmentId",
          "runId", "executionLeaseToken", "agentRole", "operationType", "requestedModel", "resolvedProvider",
          "resolvedModel", "appliedMaxOutputTokens", "maximumExposureMicrocredits", "runtimePolicyVersion",
          "capabilityDigest", "state", "admittedAt", "expiresAt", "correlationId",
          "rolloutMode", "debitMode", "initialExposureMicrocredits", "createdAt", "updatedAt"
        ) VALUES (
          ${histAdmissionId}, ${histInvocationId}, ${histReqId}, ${fingerprint}, ${histLogicalOpId},
          1, 'CUSTOMER_WALLET', ${customerUserId}, ${customerWalletId}, ${assessmentId},
          ${defaultRunId}, ${defaultLeaseToken}, 'assessment-root', 'SYNTHESIS', 'nghi/claude-sonnet-4.6', 'anthropic',
          'nghi/claude-sonnet-4.6', 4096, 0, 'WP8_TEST',
          'hist-digest', 'SETTLED', NOW(), NOW() + INTERVAL '1 hour', 'hist-corr',
          'ADMISSION_REQUIRED', 'OFF', NULL, NOW(), NOW()
        );
      `;
    } finally {
      await prisma.$executeRaw`ALTER TABLE "BillableInvocationAdmission" ENABLE TRIGGER "BillableInvocationAdmission_initial_exposure_insert";`;
    }

    // Replay the exact request
    const res = await httpRequest(app)
      .post("/internal/billing/admission/request")
      .set("x-worker-api-key", WORKER_TEST_API_KEY)
      .send(replayReq);

    assert.equal(res.status, 200);
    const body = successBody<BillableInvocationAdmissionResponse>(res);
    assert.equal(body.admissionId, histAdmissionId);
    assert.equal(body.maximumExposureMicrocredits, "0");
    // Invariant: initialExposureMicrocredits must preserve NULL ("không có snapshot lịch sử") and NOT fabricate "0"
    assert.strictEqual(
      body.initialExposureMicrocredits,
      null,
      "Replay of historical record lacking snapshot MUST return null, not fabricated 0",
    );
  });

  it("RuleSetPreparationBoundary-to-API Integration (G-06 Selected-Rule E2E): RuleSetPreparationBoundary.handle() drives real HTTP admission & consume against live NestJS API on Postgres test DB", async () => {
    const port = listeningPort(app);
    const apiBaseUrl = `http://127.0.0.1:${port}`;

    const source = await prisma.legalSourceVersion.create({
      data: {
        version: `sys-src-bnd-selected-${randomUUID()}`,
        // Billing exercises a pinned preparation corpus, so its independent fixtures use history.
        status: LegalSourceLifecycleStatus.SUPERSEDED,
        activatedAt: new Date(),
        sourceManifest: {},
      },
    });
    const prepRunId = `prep-run-bnd-sel-${randomUUID()}`;
    await prisma.ruleSetPreparationRun.create({
      data: {
        id: prepRunId,
        legalSourceVersionId: source.id,
        requestedBy: RULE_SET_PREPARATION_SYSTEM_ACTOR,
        executionState: "RUNNING",
        correlationId: `corr-${prepRunId}`,
        idempotencyKey: `idem-${prepRunId}`,
      },
    });

    // Sponsored calls now use the published tariff fixture above.

    const resultId = `res-bnd-sel-${randomUUID()}`;

    const pythonScript = `
import asyncio
import json
import sys
from unittest.mock import patch
from rule_set_preparation.boundary import RuleSetPreparationBoundary
from tools.common.capabilities.platform.api_client import WorkerApiClient
from test_selected_rule_preparation import GovernedSelectedFixtureModel

base_url = sys.argv[1]
worker_key = sys.argv[2]
prep_run_id = sys.argv[3]
result_id = sys.argv[4]

client = WorkerApiClient(base_url, worker_key)
client.claim_selected_rule_preparation = lambda run_id: {
    "revision": 1,
    "input": {"ruleId": "r1", "title": "Test Rule", "citations": []},
    "resultId": result_id,
}
client.record_selected_rule_instructions = lambda run_id, r: {"recorded": True}
client.validate_selected_rule_output = lambda run_id, output: {"valid": True}
client.complete_selected_rule_preparation = lambda *args: {"completed": True}

model = GovernedSelectedFixtureModel()
with patch("rule_set_preparation.selected_rule.resolve_agent_model", return_value=model):
    from types import SimpleNamespace
    cfg = SimpleNamespace(nestjs_api_base_url=base_url, worker_api_key=worker_key)
    boundary = RuleSetPreparationBoundary(cfg, api_client=client)
    res = boundary.handle({"preparationRunId": prep_run_id, "preparationRuleResultId": result_id}, "corr-bnd-selected")
    print(json.dumps({"success": True, "res": res, "calls": len(model.calls)}))
`;

    const repoRoot = resolve(apiRoot, "../..");
    const pythonBin = resolve(repoRoot, "deepagents/.venv/bin/python");

    const { stdout } = await execFileAsync(
      pythonBin,
      [
        "-c",
        pythonScript,
        apiBaseUrl,
        WORKER_TEST_API_KEY,
        prepRunId,
        resultId,
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          PYTHONPATH: `${resolve(repoRoot, "deepagents")}:${resolve(repoRoot, "deepagents/tests")}`,
          PYTHONWARNINGS: "ignore",
          WORKER_ENVELOPE_ENCRYPTION_KEY:
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        },
        encoding: "utf-8",
      },
    );

    const lastJsonLine =
      stdout
        .trim()
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .pop() ?? "{}";
    console.log("FULL SOURCE STDOUT:", stdout);
    const parsed = pythonResult(lastJsonLine);
    assert.equal(parsed.success, true);
    assert.equal(
      parsed.calls,
      1,
      "Model must have been called exactly once through boundary",
    );

    const admission = await prisma.billableInvocationAdmission.findFirst({
      where: { preparationRunId: prepRunId },
    });
    assert.ok(admission, "Admission record must exist in PostgreSQL");
    assert.equal(
      admission.fundingPrincipal,
      ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED,
    );
    assert.ok(
      admission.state === ADMISSION_STATES.IN_FLIGHT ||
        admission.state === ADMISSION_STATES.OUTCOME_UNKNOWN ||
        admission.state === ADMISSION_STATES.SETTLED ||
        admission.state === ADMISSION_STATES.USAGE_PENDING,
      `Admission state was ${admission.state}`,
    );
    assert.equal(admission.tariffSnapshotId, publishedSnapshotId);
    assert.equal(admission.sponsorshipPolicySnapshotId, null);
    assert.ok(
      admission.initialExposureMicrocredits !== null,
      "initialExposureMicrocredits must be stamped",
    );
    assert.equal(
      admission.initialExposureMicrocredits,
      admission.maximumExposureMicrocredits,
    );
  });

  it("RuleSetPreparationBoundary-to-API Integration (G-06 Full-Source E2E): RuleSetPreparationBoundary.handle() drives real HTTP admission & consume for whole-source run against live NestJS API on Postgres test DB", async () => {
    const port = listeningPort(app);
    const apiBaseUrl = `http://127.0.0.1:${port}`;

    const source = await prisma.legalSourceVersion.create({
      data: {
        version: `sys-src-bnd-full-${randomUUID()}`,
        // Billing exercises a pinned preparation corpus, so its independent fixtures use history.
        status: LegalSourceLifecycleStatus.SUPERSEDED,
        activatedAt: new Date(),
        sourceManifest: {},
      },
    });
    const prepRunId = `prep-run-bnd-full-${randomUUID()}`;
    await prisma.ruleSetPreparationRun.create({
      data: {
        id: prepRunId,
        legalSourceVersionId: source.id,
        requestedBy: RULE_SET_PREPARATION_SYSTEM_ACTOR,
        executionState: "RUNNING",
        correlationId: `corr-${prepRunId}`,
        idempotencyKey: `idem-${prepRunId}`,
      },
    });

    // Sponsored calls now use the published tariff fixture above.

    const pythonScript = `
import asyncio
import json
import sys
import os
# Importing pytest fixture helpers clears dotenv-owned environment names, even in this subprocess.
recovery_key = os.environ.get("WORKER_ENVELOPE_ENCRYPTION_KEY", "01" * 32)
from unittest.mock import patch
from rule_set_preparation.boundary import RuleSetPreparationBoundary
from tools.common.capabilities.platform.api_client import WorkerApiClient
from test_rule_set_preparation_runner_admission import GovernedRunnerModel, setup_governed_runner
from test_rule_set_preparation_agent import _bundle
import rule_set_preparation.agent as preparation_agent
from rule_set_preparation.review_frontier import ReviewFrontier
from pathlib import Path
from tempfile import TemporaryDirectory

base_url = sys.argv[1]
worker_key = sys.argv[2]
prep_run_id = sys.argv[3]
recovery_path = sys.argv[4]

class DummyPatch:
    def setattr(self, target, name, val):
        if isinstance(target, str):
            mod_name, attr = target.rsplit(".", 1)
            import importlib
            mod = importlib.import_module(mod_name)
            setattr(mod, attr, val)
        else:
            setattr(target, name, val)
    def setenv(self, k, v):
        os.environ[k] = v

setup_governed_runner(DummyPatch())
# Keep Python's identity guard and the server allowlist on the same canonical fixture route.
from conftest import use_model_routes
use_model_routes(DummyPatch(), {
    "routes": {"primary": {"provider": "anthropic", "protocol": "anthropic", "model": "nghi/claude-sonnet-4.6", "options": {"max_output_tokens": 4096, "context_window_tokens": 1000000}}},
    "roles": {"default": "primary", "rule-set-preparation": "primary", "claim-author": "primary"},
})
# Why: Importing Python test fixtures loads conftest, which clears dotenv-owned environment keys.
# How: Restore the dedicated test key and SQLite path after fixture imports, before any admission.
# Invariant: Full-source calls must persist an encrypted capability before consume or dispatch.
os.environ["WORKER_ENVELOPE_ENCRYPTION_KEY"] = sys.argv[5]
os.environ["WORKER_RECOVERY_DB_PATH"] = recovery_path

client = WorkerApiClient(base_url, worker_key)
client.claim_rule_set_preparation = lambda run_id: _bundle()
client.validate_compliance_rule_set = lambda run_id, packet: {"outcome": "PASSED", "failures": []}
client.submit_compliance_rule_set = lambda run_id, key, packet: {"state": "ACTIVATED", "submissionId": "sub-1"}
client.source_review_operation = lambda *args, **kwargs: {
    "outcome": "PASSED",
    "frontierRevision": 1,
    "frontierFingerprint": "a" * 64,
    "frontierStateFingerprint": "b" * 64,
    "progress": {},
    "records": [],
    "nextOffset": None,
}

timeline = []
# Match the canonical route authorized by the live server, rather than a Python-only fixture alias.
model = GovernedRunnerModel(model_name="nghi/claude-sonnet-4.6")
model.timeline = timeline

original_tools = preparation_agent.build_rule_set_tools
def legacy_tools(context):
    graph = context.source_graph
    context.inventory = None
    context.source_graph = None
    try:
        return original_tools(context)
    finally:
        context.source_graph = graph

with TemporaryDirectory(prefix="lcsp-billing-preparation-") as recovery, \\
     patch.dict(os.environ, {"WORKER_ENVELOPE_ENCRYPTION_KEY": recovery_key, "WORKER_RECOVERY_DB_PATH": str(Path(recovery) / "capability.sqlite3")}), \\
     patch.object(preparation_agent, "build_rule_set_tools", legacy_tools), \\
     patch.object(ReviewFrontier, "restore", lambda self, **kw: None), \\
     patch("model_policy.resolve_agent_model", return_value=model):
    from types import SimpleNamespace
    cfg = SimpleNamespace(nestjs_api_base_url=base_url, worker_api_key=worker_key)
    boundary = RuleSetPreparationBoundary(cfg, api_client=client)
    res = boundary.handle({"preparationRunId": prep_run_id}, "corr-bnd-full")
    print(json.dumps({"success": True, "res": res, "calls": len(model.calls), "timeline": timeline}))
`;

    const repoRoot = resolve(apiRoot, "../..");
    const pythonBin = resolve(repoRoot, "deepagents/.venv/bin/python");
    const recoveryDir = mkdtempSync(resolve(tmpdir(), "lcsp-full-source-"));
    let stdout: string;
    try {
      ({ stdout } = await execFileAsync(
        pythonBin,
        [
          "-c",
          pythonScript,
          apiBaseUrl,
          WORKER_TEST_API_KEY,
          prepRunId,
          resolve(recoveryDir, "recovery.db"),
          "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        ],
        {
          cwd: repoRoot,
          env: {
            ...process.env,
            PYTHONPATH: `${resolve(repoRoot, "deepagents")}:${resolve(repoRoot, "deepagents/tests")}`,
            PYTHONWARNINGS: "ignore",
          },
          encoding: "utf-8",
        },
      ));
    } finally {
      // Why: Each E2E run owns its encrypted recovery fixture and must leave no local customer-like data behind.
      // How: Remove SQLite, WAL, and SHM together after the subprocess exits, including on failure.
      // Invariant: Cleanup only targets the unique temporary directory created for this test.
      rmSync(recoveryDir, { recursive: true, force: true });
    }

    const lastJsonLine =
      stdout
        .trim()
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .pop() ?? "{}";
    console.log("FULL SOURCE STDOUT:", stdout);
    const parsed = pythonResult(lastJsonLine);
    assert.equal(parsed.success, true);
    assert.ok(
      typeof parsed.calls === "number" && parsed.calls >= 1,
      "Model must have been called through whole-source runner",
    );

    const admission = await prisma.billableInvocationAdmission.findFirst({
      where: { preparationRunId: prepRunId },
    });
    assert.ok(
      admission,
      "Admission record must exist in PostgreSQL for full-source run",
    );
    assert.equal(
      admission.fundingPrincipal,
      ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED,
    );
    assert.ok(
      admission.state === ADMISSION_STATES.IN_FLIGHT ||
        admission.state === ADMISSION_STATES.OUTCOME_UNKNOWN ||
        admission.state === ADMISSION_STATES.SETTLED ||
        admission.state === ADMISSION_STATES.USAGE_PENDING,
      `Admission state was ${admission.state}`,
    );
    assert.equal(admission.tariffSnapshotId, publishedSnapshotId);
    assert.equal(admission.sponsorshipPolicySnapshotId, null);
    assert.ok(
      admission.initialExposureMicrocredits !== null,
      "initialExposureMicrocredits must be stamped",
    );
    assert.equal(
      admission.initialExposureMicrocredits,
      admission.maximumExposureMicrocredits,
    );
  });
});
