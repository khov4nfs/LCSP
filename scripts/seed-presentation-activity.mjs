// Keep local presentation manifests separate from the previously seeded production cohort.
const REPORT_DIR =
  process.env.LCSP_PRESENTATION_REPORT_DIR ?? "reports/presentation-activity";
import { createHash, randomBytes, scryptSync } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const SEED_SOURCE = "SYNTHETIC_PRESENTATION_2026";
const people = [
  "Nguyễn Minh Anh",
  "Trần Hoàng Nam",
  "Lê Thu Hà",
  "Phạm Quang Huy",
  "Vũ Ngọc Linh",
  "Đặng Đức Anh",
  "Bùi Phương Thảo",
  "Đỗ Tuấn Kiệt",
  "Hồ Khánh Vy",
  "Phan Gia Bảo",
];
const names = [
  "Cổng dịch vụ khách hàng",
  "Nền tảng quản lý nhân sự",
  "Ứng dụng tư vấn sức khỏe",
  "Hệ thống thương mại điện tử",
  "Cổng tuyển dụng trực tuyến",
  "Nền tảng học tập cá nhân hóa",
  "Ứng dụng quản lý tài chính",
  "Hệ thống chăm sóc khách hàng",
  "Cổng đặt lịch dịch vụ",
  "Nền tảng quản lý hợp đồng",
];
/**
 * Business purpose: Generate reproducible presentation activity with balanced synthetic financial history.
 * Business rules:
 * - Data is explicitly synthetic in its provenance; it never represents bank confirmations, real provider execution or legal findings.
 * - Ten isolated identities use reserved .example addresses; deterministic IDs make reruns detectable without touching existing users.
 * Execution flow:
 * 1. Generate identities. 2. Schedule monthly funding and assessment scenarios. 3. Calculate exact integer usage debits and closing balances.
 * Failure cases:
 * - Dates before August 2026 reject; negative balances reject before any persistence.
 * Side effects:
 * - Pure data construction; no database access, notifications or provider calls.
 */
export function buildActivity(now = new Date()) {
  if (now < new Date("2026-08-01T00:00:00Z")) throw Error("Invalid date range");
  const id = (key) => {
    const h = createHash("sha256")
      .update(`${SEED_SOURCE}:${key}`)
      .digest("hex");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
  };
  const users = [],
    assessments = [],
    orders = [],
    payments = [],
    ledger = [],
    admissions = [],
    usage = [];
  const modelRates = [
    ["claude-sonnet-4-6", 2010, "assessment-root", "AGENT_MODEL"],
    ["claude-sonnet-4-6", 2010, "repository-researcher", "SOURCE_READER"],
    ["claude-sonnet-4-6", 2010, "rule-set-preparation", "AGENT_MODEL"],
    ["claude-opus-4-6", 6030, "claim-author", "SYNTHESIS"],
    ["claude-haiku-4-5", 1005, "response-transform", "RESPONSE_TRANSFORM"],
    ["claude-sonnet-4-6", 2010, "root", "AGENT_MODEL"],
  ];
  for (let u = 0; u < 10; u++) {
    const userId = id(`user-${u}`),
      walletId = id(`wallet-${u}`);
    let balance = 0n;
    users.push({
      id: userId,
      walletId,
      email: `${["minhanh", "hoangnam", "thuha", "quanghuy", "ngoclinh", "ducanh", "phuongthao", "tuankiet", "khanhvy", "giabao"][u]}@workspace.example`,
      displayName: people[u],
      createdAt: new Date(Date.UTC(2026, 7, 1, 0, u)),
    });
    for (let month = 7; month <= now.getUTCMonth(); month++) {
      const time = new Date(Date.UTC(2026, month, 1 + (u % 3), 3 + (u % 6)));
      if (time > now) continue;
      const orderId = id(`order-${u}-${month}`),
        amount = BigInt([100000, 200000, 300000, 500000][(u + month) % 4]);
      balance += amount * 1000000n;
      orders.push({
        id: orderId,
        userId,
        paymentCode: `LCSP${createHash("sha256").update(orderId).digest("hex").slice(0, 12).toUpperCase()}`,
        idempotencyKey: `${SEED_SOURCE}:fund:${u}:${month}`,
        status: "CREDITED",
        amountMinorUnits: amount,
        creditUnits: amount,
        createdAt: time,
        updatedAt: time,
        creditedAt: time,
        expiresAt: new Date(time.getTime() + 1800000),
      });
      payments.push({
        id: id(`payment-${u}-${month}`),
        provider: "INTERNAL_SCENARIO",
        providerTransactionId: `${SEED_SOURCE}:${u}:${month}`,
        amountMinorUnits: amount,
        reconciliationStatus: "MATCHED",
        userId,
        billingOrderId: orderId,
        receivedAt: time,
        reconciledAt: time,
        createdAt: time,
        updatedAt: time,
        sanitizedPayload: {
          source: SEED_SOURCE,
          synthetic: true,
          bankTransferOccurred: false,
        },
        processingComplete: true,
      });
      ledger.push({
        id: id(`credit-${u}-${month}`),
        userId,
        walletId,
        billingOrderId: orderId,
        idempotencyKey: `${SEED_SOURCE}:credit:${u}:${month}`,
        source: "BILLING_ORDER_CREDIT",
        ledgerSource: "BILLING_ORDER_CREDIT",
        referenceId: SEED_SOURCE,
        deltaCredits: amount,
        deltaMicrocredits: amount * 1000000n,
        accountingUnitVersion: 2,
        createdAt: time,
      });
      for (let a = 0; a < 2 + (u % 3); a++) {
        const at = new Date(time.getTime() + (a + 1) * 86400000 + u * 3600000);
        if (at > now) continue;
        const assessmentId = id(`assessment-${u}-${month}-${a}`),
          runId = id(`run-${u}-${month}-${a}`);
        // Drafts remain honest and usable: synthetic usage scenarios do not manufacture legal reports or repository evidence.
        assessments.push({
          id: assessmentId,
          ownerId: userId,
          name: `${names[(u + a) % names.length]} — ${String(month + 1).padStart(2, "0")}/2026`,
          description: `Rà soát việc thu thập, phân quyền truy cập và lưu giữ dữ liệu cá nhân trong ${names[(u + a) % names.length].toLowerCase()}.`,
          lifecycleState: "CREATED",
          lifecycleRevision: 0,
          createdAt: at,
          updatedAt: at,
        });
        for (let step = 0; step < 6 + (u % 4); step++) {
          const stamp = new Date(at.getTime() + step * 125000);
          if (stamp > now) continue;
          const [model, rate, agentRole, operationType] = modelRates[step % 6];
          const input = BigInt(
              4500 + ((u * 1171 + a * 937 + month * 419 + step * 2341) % 31000),
            ),
            cache = BigInt(((u + step) % 4) * 1200),
            output = BigInt(300 + ((u * 331 + step * 277) % 3200)),
            total = input + cache + output;
          const charge = total * BigInt(rate);
          const beforeBalance = balance;
          balance -= charge;
          if (balance < 0n) throw Error("Negative balance");
          const admissionId = id(`admission-${u}-${month}-${a}-${step}`),
            invocationId = id(`invocation-${u}-${month}-${a}-${step}`);
          admissions.push({
            id: admissionId,
            invocationId,
            admissionRequestId: id(`request-${invocationId}`),
            requestFingerprint: createHash("sha256")
              .update(invocationId)
              .digest("hex"),
            logicalOperationId: invocationId,
            fundingPrincipal: "CUSTOMER_WALLET",
            userId,
            walletId,
            assessmentId,
            runId,
            agentRole,
            operationType,
            requestedModel: model,
            resolvedProvider: "anthropic",
            resolvedModel: model,
            runtimePolicyVersion: SEED_SOURCE,
            rolloutMode: "DEBIT_ENABLED",
            debitMode: "ON",
            appliedMaxOutputTokens: 8192,
            maximumExposureMicrocredits: charge,
            initialExposureMicrocredits: charge,
            capabilityDigest: createHash("sha256")
              .update(`${SEED_SOURCE}:${admissionId}`)
              .digest("hex"),
            state: "SETTLED",
            admittedAt: stamp,
            expiresAt: new Date(stamp.getTime() + 300000),
            consumedAt: stamp,
            settledAt: new Date(stamp.getTime() + 30000),
            chargedMicrocredits: charge,
            correlationId: SEED_SOURCE,
            createdAt: stamp,
            updatedAt: stamp,
          });
          usage.push({
            id: id(`receipt-${invocationId}`),
            admissionId,
            invocationId,
            recordKind: "SETTLEMENT",
            providerCompletionState: "COMPLETED",
            finishReason: "end_turn",
            operationType,
            routeProtocol: "ANTHROPIC",
            runtimePolicyVersion: SEED_SOURCE,
            durationMs: 4500 + ((u * 2341 + step * 3409) % 47000),
            modelStep: step,
            attemptOrdinal: 1,
            inputTokens: input,
            cachedInputTokens: cache,
            cacheWriteTokens: 0n,
            outputTokens: output,
            totalTokens: total,
            inputTokensIncludingCache: input + cache,
            calculatedMicrocredits: charge,
            debitedMicrocredits: charge,
            chargedMicrocredits: charge,
            settlementIdempotencyKey: `${SEED_SOURCE}:settle:${invocationId}`,
            settledAt: stamp,
            userId,
            assessmentId,
            runId,
            agentRole,
            provider: "anthropic",
            model,
            status: "SETTLED",
            attemptStatus: "COMPLETED",
            availabilityReason: SEED_SOURCE,
            effectiveRuntimeModel: {
              source: SEED_SOURCE,
              synthetic: true,
              providerCallOccurred: false,
              model,
            },
            createdAt: stamp,
            occurredAt: stamp,
          });
          // Whole-credit deltas project the change in floor(balance) exactly; microcredits remain authoritative.
          ledger.push({
            id: id(`debit-${invocationId}`),
            userId,
            walletId,
            idempotencyKey: `${SEED_SOURCE}:debit:${invocationId}`,
            source: "MODEL_USAGE_DEBIT",
            ledgerSource: "MODEL_USAGE_DEBIT",
            referenceId: SEED_SOURCE,
            admissionId,
            deltaCredits: balance / 1000000n - beforeBalance / 1000000n,
            deltaMicrocredits: -charge,
            accountingUnitVersion: 2,
            createdAt: stamp,
          });
        }
      }
    }
    users[u].balance = balance;
  }
  return {
    source: SEED_SOURCE,
    generatedAt: now,
    users,
    assessments,
    orders,
    payments,
    ledger,
    admissions,
    usage,
  };
}

/**
 * Business purpose: Expose seeded settled invocations to usage analytics without creating another financial debit.
 * Business rules:
 * - Telemetry observes the original invocation and admission; only its linked settlement owns charges.
 * - Token, owner, assessment, run and timestamp identities are copied exactly; provider response IDs are not duplicated.
 * Execution flow:
 * 1. Copy the usage metadata. 2. Assign a deterministic observation identity. 3. Remove all settlement authority and retain the observed charge only as metadata.
 * Failure cases:
 * - Database uniqueness and telemetry shape constraints reject duplicate or malformed observations.
 * Side effects:
 * - Pure projection; no wallet mutation, provider request or persistence.
 */
export function telemetryForSettlement(receipt) {
  return {
    ...receipt,
    id: `telemetry:${receipt.invocationId}`,
    invocationId: `telemetry:${receipt.invocationId}`,
    admissionId: null,
    recordKind: "TELEMETRY",
    telemetryEventId: `${SEED_SOURCE}:${receipt.id}`,
    observedInvocationId: receipt.invocationId,
    telemetryAdmissionId: receipt.admissionId,
    observedChargeMicrocredits: receipt.debitedMicrocredits,
    providerResponseId: null,
    calculatedMicrocredits: null,
    debitedMicrocredits: 0n,
    chargedMicrocredits: 0n,
    shadowMicrocredits: null,
    settlementIdempotencyKey: null,
    settledAt: null,
    paymentRequired: false,
  };
}

/**
 * Business purpose: Populate the explicitly selected presentation database with one isolated synthetic cohort.
 * Business rules:
 * - Explicit --apply is required; only the authorized lcsp_prod endpoint or loopback lcsp_local is accepted; existing cohort or conflicting identities abort.
 * - All financial records and wallet projections are committed atomically; provenance identifies synthetic payments and usage.
 * Execution flow:
 * 1. Construct and validate data. 2. Preview without writes or insert the cohort within one transaction. 3. Verify wallet-to-ledger parity. 4. Save provenance only after success.
 * Failure cases:
 * - Existing records, constraint failures or balance mismatches roll back the entire cohort; no existing customer data is overwritten.
 * Side effects:
 * - Writes synthetic account and activity rows plus a local provenance manifest; never sends bank callbacks, email, jobs or provider requests.
 */
async function main() {
  const data = buildActivity();
  const summary = Object.fromEntries(
    Object.entries(data)
      .filter(([, v]) => Array.isArray(v))
      .map(([k, v]) => [k, v.length]),
  );
  const manifest = {
    source: SEED_SOURCE,
    synthetic: true,
    bankTransfersOccurred: false,
    providerCallsOccurred: false,
    legalReportsGenerated: false,
    generatedAt: data.generatedAt,
    summary,
    ids: Object.fromEntries(
      Object.entries(data)
        .filter(([, v]) => Array.isArray(v))
        .map(([k, v]) => [k, v.map((x) => x.id)]),
    ),
  };
  manifest.ids.telemetry = data.usage.map((r) => telemetryForSettlement(r).id);
  manifest.summary.telemetry = data.usage.length;
  if (!process.argv.includes("--apply")) {
    console.log(JSON.stringify({ dryRun: true, ...summary }));
    return;
  }
  // Preview is pure and works on clean CI checkouts; only an explicit write needs database secrets.
  process.loadEnvFile(".env");
  const target = new URL(process.env.DATABASE_URL);
  const authorizedProd =
    target.hostname === "163.61.183.129" && target.pathname === "/lcsp_prod";
  const authorizedLocal =
    ["127.0.0.1", "localhost"].includes(target.hostname) &&
    target.pathname === "/lcsp_local";
  if (!authorizedProd && !authorizedLocal) throw Error("Unexpected target");
  const ops = await import("@lcsp/api/operations");
  const p = new ops.PrismaService();
  try {
    await p.$transaction(
      async (tx) => {
        if (
          await tx.user.count({
            where: { id: { in: data.users.map((x) => x.id) } },
          })
        )
          throw Error("Cohort already exists; no changes made");
        for (const u of data.users) {
          const salt = randomBytes(16).toString("hex"),
            secret = randomBytes(48).toString("hex");
          await tx.user.create({
            data: {
              id: u.id,
              email: u.email,
              displayName: u.displayName,
              passwordHash: `${salt}:${scryptSync(secret, salt, 64).toString("hex")}`,
              emailVerified: true,
              failedLoginCount: 0,
              role: "CUSTOMER",
              createdAt: u.createdAt,
              updatedAt: u.createdAt,
            },
          });
        }
        await tx.billingWallet.createMany({
          data: data.users.map((u) => ({
            id: u.walletId,
            userId: u.id,
            balanceMicrocredits: u.balance,
            availableCredits: u.balance / 1000000n,
            accountingUnitVersion: 2,
            createdAt: u.createdAt,
            updatedAt: new Date(),
          })),
        });
        await tx.assessment.createMany({ data: data.assessments });
        await tx.assessmentCase.createMany({
          data: data.assessments.map((a) => ({
            assessmentId: a.id,
            createdAt: a.createdAt,
            updatedAt: a.updatedAt,
          })),
        });
        await tx.billingOrder.createMany({ data: data.orders });
        await tx.paymentTransaction.createMany({ data: data.payments });
        await tx.billableInvocationAdmission.createMany({
          data: data.admissions,
        });
        await tx.modelUsageReceipt.createMany({ data: data.usage });
        await tx.modelUsageReceipt.createMany({
          data: data.usage.map(telemetryForSettlement),
        });
        await tx.creditLedgerEntry.createMany({ data: data.ledger });
        for (const u of data.users) {
          const sum = await tx.creditLedgerEntry.aggregate({
            where: { walletId: u.walletId },
            _sum: { deltaMicrocredits: true },
          });
          if (sum._sum.deltaMicrocredits !== u.balance)
            throw Error("Ledger parity mismatch");
        }
      },
      { timeout: 120000, maxWait: 10000 },
    );
    // Preserve the existing cohort manifest on previews and rejected duplicate runs.
    mkdirSync(REPORT_DIR, { recursive: true });
    writeFileSync(
      `${REPORT_DIR}/manifest.json`,
      JSON.stringify(manifest, null, 2),
    );
    console.log(JSON.stringify({ applied: true, ...summary }));
  } finally {
    await p.$disconnect();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
