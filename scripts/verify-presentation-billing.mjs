// Keep local presentation manifests separate from the previously seeded production cohort.
const REPORT_DIR =
  process.env.LCSP_PRESENTATION_REPORT_DIR ?? "reports/presentation-activity";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(
  new URL("../apps/api/package.json", import.meta.url),
);
const { Client } = require("pg");
process.loadEnvFile(".env");
const m = JSON.parse(readFileSync(`${REPORT_DIR}/manifest.json`, "utf8"));
const c = new Client({ connectionString: process.env.DATABASE_URL });
await c.connect();
// Read-only repeatable snapshot verifies only manifest-owned identities; no repair can hide a financial discrepancy.
try {
  await c.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const ids = m.ids.users;
  const checks = {};
  const expectedCredits = m.summary.creditedOrders ?? m.summary.orders - 4;
  const wallets = await c.query(
    `SELECT w.id,w."userId",w."balanceMicrocredits"::text AS balance,w."availableCredits"::text AS credits,COALESCE(SUM(l."deltaMicrocredits"),0)::text AS ledger,COALESCE(SUM(l."deltaCredits"),0)::text AS "ledgerCredits" FROM "BillingWallet" w LEFT JOIN "CreditLedgerEntry" l ON l."walletId"=w.id WHERE w."userId"=ANY($1::text[]) GROUP BY w.id`,
    [ids],
  );
  checks.wallets =
    wallets.rows.length === 10 &&
    wallets.rows.every(
      (r) =>
        r.balance === r.ledger &&
        r.credits === r.ledgerCredits &&
        BigInt(r.balance) / 1000000n === BigInt(r.credits),
    );
  const credits = await c.query(
    `SELECT o.id,o."userId",o."amountMinorUnits"::text AS amount,o."creditUnits"::text AS credits,p."userId" AS "paymentUser",p."amountMinorUnits"::text AS paid,p."reconciliationStatus",l."userId" AS "ledgerUser",l."deltaMicrocredits"::text AS delta FROM "BillingOrder" o LEFT JOIN "PaymentTransaction" p ON p."billingOrderId"=o.id LEFT JOIN "CreditLedgerEntry" l ON l."billingOrderId"=o.id WHERE o."userId"=ANY($1::text[]) AND o.status='CREDITED'`,
    [ids],
  );
  checks.fundedOrders =
    credits.rows.length === expectedCredits &&
    new Set(credits.rows.map((r) => r.id)).size === expectedCredits &&
    credits.rows.every(
      (r) =>
        r.amount === r.paid &&
        r.amount === r.credits &&
        r.reconciliationStatus === "MATCHED" &&
        r.userId === r.paymentUser &&
        r.userId === r.ledgerUser &&
        BigInt(r.delta) === BigInt(r.credits) * 1000000n,
    );
  const telemetry = await c.query(
    `SELECT count(*)::int AS count FROM "ModelUsageReceipt" r JOIN "ModelUsageReceipt" t ON t."observedInvocationId"=r."invocationId" AND t."recordKind"='TELEMETRY' AND t."userId"=r."userId" AND t."assessmentId"=r."assessmentId" AND t."runId"=r."runId" AND t."totalTokens"=r."totalTokens" WHERE r."recordKind"='SETTLEMENT' AND r."userId"=ANY($1::text[])`,
    [ids],
  );
  checks.telemetryLinked = telemetry.rows[0].count === m.summary.usage;
  const rates = {
    "claude-sonnet-4-6": 2010n,
    "claude-opus-4-6": 6030n,
    "claude-haiku-4-5": 1005n,
  };
  const debits = await c.query(
    `SELECT r.id,r."userId",r.model,r."inputTokens"::text AS input,r."cachedInputTokens"::text AS cache,r."outputTokens"::text AS output,r."totalTokens"::text AS total,r."debitedMicrocredits"::text AS charge,a."chargedMicrocredits"::text AS "admissionCharge",a."userId" AS "admissionUser",a.state,l."deltaMicrocredits"::text AS delta,l."userId" AS "ledgerUser" FROM "ModelUsageReceipt" r JOIN "BillableInvocationAdmission" a ON a.id=r."admissionId" LEFT JOIN "CreditLedgerEntry" l ON l."admissionId"=a.id WHERE r."userId"=ANY($1::text[])`,
    [ids],
  );
  checks.usageDebits =
    debits.rows.length === m.summary.usage &&
    new Set(debits.rows.map((r) => r.id)).size === m.summary.usage &&
    debits.rows.every(
      (r) =>
        r.charge === r.admissionCharge &&
        BigInt(r.delta) === -BigInt(r.charge) &&
        r.userId === r.admissionUser &&
        r.userId === r.ledgerUser &&
        r.state === "SETTLED" &&
        BigInt(r.total) ===
          BigInt(r.input) + BigInt(r.cache) + BigInt(r.output) &&
        BigInt(r.charge) === BigInt(r.total) * rates[r.model],
    );
  const unresolved = await c.query(
    `SELECT count(*)::int AS count FROM "CreditLedgerEntry" l JOIN "BillingOrder" o ON o.id=l."billingOrderId" WHERE o."userId"=ANY($1::text[]) AND o.status<>'CREDITED'`,
    [ids],
  );
  checks.noUnpaidCredits = unresolved.rows[0].count === 0;
  const running = await c.query(
    `SELECT "walletId",MIN(balance) AS minimum FROM (SELECT "walletId",SUM("deltaMicrocredits") OVER(PARTITION BY "walletId" ORDER BY "createdAt",id) AS balance FROM "CreditLedgerEntry" WHERE "userId"=ANY($1::text[])) s GROUP BY "walletId"`,
    [ids],
  );
  checks.noHistoricalOverdraft = running.rows.every(
    (r) => BigInt(r.minimum) >= 0n,
  );
  const states = await c.query(
    'SELECT status,count(*)::int AS count FROM "BillingOrder" WHERE "userId"=ANY($1::text[]) GROUP BY status',
    [ids],
  );
  const monthly = await c.query(
    `SELECT to_char("occurredAt",'YYYY-MM') AS month,count(*)::int AS calls,SUM("totalTokens")::text AS tokens,SUM("debitedMicrocredits")::text AS debit FROM "ModelUsageReceipt" WHERE "userId"=ANY($1::text[]) GROUP BY 1 ORDER BY 1`,
    [ids],
  );
  await c.query("COMMIT");
  const report = {
    source: m.source,
    synthetic: true,
    verifiedAt: new Date().toISOString(),
    summary: m.summary,
    checks,
    orderStates: states.rows,
    monthly: monthly.rows,
    successfulPaymentRate: `${expectedCredits}/${m.summary.payments} (${((expectedCredits / m.summary.payments) * 100).toFixed(2)}%)`,
    creditedOrderRate: `${expectedCredits}/${m.summary.orders} (${((expectedCredits / m.summary.orders) * 100).toFixed(2)}%)`,
  };
  writeFileSync(
    `${REPORT_DIR}/verification.json`,
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report));
  if (Object.values(checks).some((x) => !x))
    throw Error("Financial verification failed");
} finally {
  await c.end();
}
