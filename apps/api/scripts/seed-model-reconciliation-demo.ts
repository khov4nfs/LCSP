import { readFileSync, readdirSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import {
  PrismaClient,
  AdmissionState,
  AdmissionFundingPrincipal,
  CreditLedgerSource,
} from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  billingReconciliationCaseItemSchema,
  MODEL_USAGE_DEBIT_MODES,
  MODEL_PRICING_SCOPES,
  TOKEN_BUCKET_POLICIES,
  CREDIT_LEDGER_SOURCES,
  RECONCILIATION_CASE_STATES,
  BILLING_ROLLOUT_MODES,
} from "@lcsp/contracts/billing";
import { upsertReconciliation } from "../src/modules/billing/infrastructure/persistence/admission-reconciliation.store.js";

/**
 * Business purpose: Add isolated local reconciliation scenarios for visual and Admin workflow rehearsal.
 * Business rules:
 * - Refuse every database except loopback lcsp_local and every fixture outside the demo namespace.
 * - Do not change real users, wallet balances, receipts or ledger entries; repeat runs preserve prior demo decisions.
 * Execution flow:
 * 1. Validate the database and scenario asset. 2. Apply the additive pending-pricing migration locally.
 * 3. Create demo-only owners, assessments, demo wallets and invocation-owned cases with an explicit opening credit for the settlement rehearsal in one transaction.
 * Failure cases:
 * - Invalid target or fixture aborts before writes; transaction failure leaves no partial demo entities.
 * Side effects:
 * - Writes only clearly named local demo entities; sends no provider requests or payment actions.
 */
async function main() {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const env = { ...parse(readFileSync(resolve(root, ".env"))), ...process.env };
  const url = env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const target = new URL(url);
  if (
    !["127.0.0.1", "localhost"].includes(target.hostname) ||
    target.pathname !== "/lcsp_local" ||
    (target.port && target.port !== "5432")
  )
    throw new Error("Demo seed requires loopback lcsp_local:5432");
  const raw: unknown = JSON.parse(
    readFileSync(
      resolve(
        root,
        "apps/web/src/public/assets/mocks/model-reconciliation-scenarios.json",
      ),
      "utf8",
    ),
  );
  const scenarios = billingReconciliationCaseItemSchema.array().parse(raw);
  if (
    scenarios.some(
      (row) =>
        !row.caseId.startsWith("recon-demo-") ||
        !row.operational?.customerName?.startsWith("Demo ·") ||
        !row.operational.customerEmail?.endsWith("@lcsp.local"),
    )
  )
    throw new Error("Demo-only fixture required");
  // Only the reviewed additive migration is eligible here; unrelated schema work must be handled separately.
  const prisma = new PrismaClient({ adapter: new PrismaPg(url) });
  try {
    const applied = await prisma.$queryRaw<
      Array<{ migration_name: string }>
    >`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL`;
    const appliedNames = new Set(applied.map((row) => row.migration_name));
    const pendingMigrations = readdirSync(
      resolve(root, "apps/api/prisma/migrations"),
      { withFileTypes: true },
    )
      .filter((entry) => entry.isDirectory() && !appliedNames.has(entry.name))
      .map((entry) => entry.name);
    if (
      pendingMigrations.some(
        (name) =>
          ![
            "20261206100000_billing_pricing_pending",
            "20261206110000_billing_usage_pending",
          ].includes(name),
      )
    ) {
      throw new Error(
        "Unrelated pending migrations: handle schema rollout before demo seed",
      );
    }
    if (pendingMigrations.length > 0) {
      execFileSync(
        "pnpm",
        ["--filter", "@lcsp/api", "exec", "prisma", "migrate", "deploy"],
        { cwd: root, env: { ...env, DATABASE_URL: url }, stdio: "pipe" },
      );
    }
    await prisma.$transaction(async (tx) => {
      for (const row of scenarios) {
        const context = row.operational!;
        const caseState = Object.values(RECONCILIATION_CASE_STATES).find(
          (value) => value === row.state,
        );
        if (!caseState) throw new Error("Unknown demo reconciliation state");
        if (
          await tx.billableInvocationAdmission.findUnique({
            where: { id: row.admissionId },
          })
        )
          continue;
        await tx.user.create({
          data: {
            id: row.admission.userId!,
            email: context.customerEmail!,
            displayName: context.customerName!,
            passwordHash: randomBytes(48).toString("hex"),
            emailVerified: false,
            failedLoginCount: 0,
          },
        });
        // A dedicated local-only case has a real original price and an opening demo ledger credit for the manual flow.
        const settlementDemo = row.caseId === "recon-demo-settlement";
        const openingCredits = settlementDemo ? 1000n : 0n;
        let demoSnapshotId: string | null = null;
        if (settlementDemo) {
          demoSnapshotId = "snapshot-recon-demo-settlement";
          const rate = 2_010_000_000n;
          await tx.customerModelTariffSnapshot.create({
            data: {
              id: demoSnapshotId,
              scope: MODEL_PRICING_SCOPES.exactModel,
              provider: row.provider,
              resolvedModel: context.resolvedModel,
              normalizedScopeKey: `EXACT_MODEL:${row.provider}:${context.resolvedModel}`,
              version: 1,
              accountingUnitVersion: 2,
              inputMicrocreditsPerMillion: rate,
              outputMicrocreditsPerMillion: rate,
              reasoningPolicy: TOKEN_BUCKET_POLICIES.includedInOutput,
              cachedInputPolicy: TOKEN_BUCKET_POLICIES.separateRate,
              cachedInputMicrocreditsPerMillion: rate,
              cacheWritePolicy: TOKEN_BUCKET_POLICIES.separateRate,
              cacheWriteMicrocreditsPerMillion: rate,
              cacheWrite5mMicrocreditsPerMillion: rate,
              cacheWrite1hMicrocreditsPerMillion: rate,
              idempotencyKey: "seed-recon-demo-settlement",
              requestFingerprint: createHash("sha256")
                .update("seed-recon-demo-settlement")
                .digest("hex"),
              publishedBy: "local-demo",
              auditReason: "Local manual settlement demonstration only",
            },
          });
        }
        await tx.billingWallet.create({
          data: {
            id: row.admission.walletId!,
            userId: row.admission.userId!,
            availableCredits: openingCredits,
            balanceMicrocredits: openingCredits * 1_000_000n,
            accountingUnitVersion: 2,
          },
        });
        if (settlementDemo)
          await tx.creditLedgerEntry.create({
            data: {
              userId: row.admission.userId!,
              walletId: row.admission.walletId!,
              idempotencyKey: "seed-recon-demo-settlement",
              source: CREDIT_LEDGER_SOURCES.GOODWILL_CREDIT,
              ledgerSource: CreditLedgerSource.GOODWILL_CREDIT,
              deltaCredits: openingCredits,
              deltaMicrocredits: openingCredits * 1_000_000n,
              accountingUnitVersion: 2,
              requestFingerprint: createHash("sha256")
                .update("demo-opening-credit")
                .digest("hex"),
            },
          });
        const assessmentId = `assessment-${row.caseId}`;
        await tx.assessment.create({
          data: {
            id: assessmentId,
            name: context.assessmentName!,
            ownerId: row.admission.userId!,
          },
        });
        const now = new Date();
        const pending =
          row.admission.state === AdmissionState.PRICING_PENDING ||
          row.admission.state === AdmissionState.USAGE_PENDING;
        const noUsage =
          row.admission.state === AdmissionState.CONFIRMED_NO_USAGE;
        await tx.billableInvocationAdmission.create({
          data: {
            id: row.admissionId,
            invocationId: row.invocationId,
            admissionRequestId: `request-${row.caseId}`,
            requestFingerprint: createHash("sha256")
              .update(row.caseId)
              .digest("hex"),
            logicalOperationId: `operation-${row.caseId}`,
            fundingPrincipal: AdmissionFundingPrincipal.CUSTOMER_WALLET,
            userId: row.admission.userId,
            walletId: row.admission.walletId,
            assessmentId,
            runId: `run-${row.caseId}`,
            agentRole: "assessment-root",
            operationType: "SYNTHESIS",
            requestedModel: context.resolvedModel,
            resolvedProvider: row.provider,
            resolvedModel: context.resolvedModel,
            runtimePolicyVersion: "LOCAL_DEMO",
            rolloutMode: settlementDemo
              ? BILLING_ROLLOUT_MODES.DEBIT_ENABLED
              : BILLING_ROLLOUT_MODES.ADMISSION_REQUIRED,
            debitMode: settlementDemo
              ? MODEL_USAGE_DEBIT_MODES.ON
              : MODEL_USAGE_DEBIT_MODES.OFF,
            tariffSnapshotId: demoSnapshotId,
            appliedMaxOutputTokens: 4096,
            maximumExposureMicrocredits: BigInt(
              noUsage ? "0" : row.admission.maximumExposureMicrocredits,
            ),
            initialExposureMicrocredits: BigInt(
              row.admission.maximumExposureMicrocredits,
            ),
            capabilityDigest: createHash("sha256")
              .update(randomBytes(32))
              .digest("hex"),
            state: row.admission.state as AdmissionState,
            correlationId: row.providerCorrelationId,
            expiresAt: new Date(now.getTime() + 300000),
            consumedAt: now,
            settlementFingerprint: pending
              ? createHash("sha256").update(`usage-${row.caseId}`).digest("hex")
              : null,
          },
        });
        await upsertReconciliation(tx, {
          where: { invocationId: row.invocationId },
          create: {
            id: row.caseId,
            caseId: row.caseId,
            admissionId: row.admissionId,
            invocationId: row.invocationId,
            state: caseState,
            provider: row.provider,
            providerCorrelationId: row.providerCorrelationId,
            auditRationale:
              row.caseId === "recon-demo-3"
                ? "Demo: completed provider usage is retained while its original price is unavailable."
                : row.caseId === "recon-demo-4"
                  ? "Demo: completed usage includes cache-write tokens without the corresponding TTL price."
                  : row.auditRationale,
            resolvedAt: noUsage ? now : null,
            resolvedBy: noUsage ? "local-demo" : null,
            conflictingPayload: {
              reason: context.reason,
              ...(context.totalTokens != null && !noUsage
                ? {
                    totalTokens: Number(context.totalTokens),
                    inputTokens: row.caseId === "recon-demo-4" ? 3000 : 10000,
                    outputTokens: row.caseId === "recon-demo-4" ? 1730 : 2480,
                    ...(row.caseId === "recon-demo-4"
                      ? { cacheWrite1hTokens: 4000, cacheWriteTokens: 4000 }
                      : {}),
                    providerResponseId: `response-${row.caseId}`,
                  }
                : {}),
            },
          },
          update: {},
        });
      }
    });
    console.log(
      `Local demo ready: ${scenarios.length} scenarios, no provider calls; only namespaced demo wallets and opening credit.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Demo seed failed");
  process.exitCode = 1;
});
