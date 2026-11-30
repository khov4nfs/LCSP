// Repeatable Prompt 8 browser receipt. Start the disposable assessment browser stack and Next on port 3416 first.
// Why: The Admin UI must be exercised against the real API and PostgreSQL, including stale compensation previews.
// How: Seed only the named test database, drive Chromium, and verify ledger and audit results after each mutation.
// Invariant: This script refuses any non-loopback or non-test database and never uses a real provider or wallet.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { chromium } from "@playwright/test";

const requireApi = createRequire(new URL("../apps/api/package.json", import.meta.url));
const { Client } = requireApi("pg");
const fixture = JSON.parse(readFileSync(new URL("../tmp/browser-browser-fixture.json", import.meta.url), "utf8"));
const port = Number(process.env.LCSP_TEST_PG_PORT ?? 55490);
const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${port}/lcsp_assessment_browser`;
const target = new URL(databaseUrl);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.port, "55490");
assert.equal(target.pathname, "/lcsp_assessment_browser");
assert.equal(fixture.database, "lcsp_assessment_browser");
assert.equal(fixture.api, "http://127.0.0.1:3415");

const base = "http://127.0.0.1:3416";
const db = new Client({ connectionString: databaseUrl });
const ids = Object.fromEntries(
  ["wallet", "admission", "invocation", "receipt", "debit", "case", "decisionAdmission", "decisionInvocation", "decisionCase"].map((key) => [key, randomUUID()]),
);
const compensationCaseId = `case-prompt8-comp-${ids.case}`;
const decisionCaseId = `case-prompt8-decision-${ids.decisionCase}`;

// Why: A browser-only fixture must represent a genuine prior ON debit without enabling live debit.
// How: Insert one historical debit, its matching receipt and case in a single disposable DB transaction.
// Invariant: No production database or real customer account is reached.
await db.connect();
try {
  await db.query("BEGIN");
  const userId = randomUUID();
  const owner = await db.query('INSERT INTO "User" (id,email,"passwordHash","emailVerified","failedLoginCount",role,"updatedAt") SELECT $1,$2,"passwordHash",true,0,role,now() FROM "User" WHERE email=$3 RETURNING id', [userId, `prompt8-${userId}@example.test`, fixture.email]);
  assert.equal(owner.rowCount, 1);
  await db.query('INSERT INTO "BillingWallet" (id,"userId","availableCredits","balanceMicrocredits","accountingUnitVersion",version,"updatedAt") VALUES ($1,$2,90,90000000,2,2,now())', [ids.wallet, userId]);
  await db.query('INSERT INTO "BillableInvocationAdmission" (id,"invocationId","admissionRequestId","requestFingerprint","logicalOperationId","fundingPrincipal","userId","walletId","runId","agentRole","operationType","requestedModel","resolvedProvider","resolvedModel","runtimePolicyVersion","rolloutMode","debitMode","appliedMaxOutputTokens","maximumExposureMicrocredits","initialExposureMicrocredits","capabilityDigest",state,"expiresAt","correlationId","updatedAt") VALUES ($1,$2,$3,$4,$5,\'CUSTOMER_WALLET\',$6,$7,$8,\'assessment-root\',\'SYNTHESIS\',\'claude-3-5-sonnet\',\'anthropic\',\'claude-3-5-sonnet\',\'v1\',\'DEBIT_ENABLED\',\'ON\',4096,10000000,10000000,$9,\'SETTLED\',now()+interval \'1 hour\',$10,now())', [ids.admission, ids.invocation, `req-${ids.admission}`, `fp-${ids.admission}`, `op-${ids.admission}`, userId, ids.wallet, `run-${ids.admission}`, "c".repeat(64), `corr-${ids.admission}`]);
  await db.query('INSERT INTO "ModelUsageReceipt" (id,"admissionId","invocationId","providerCompletionState","operationType","runtimePolicyVersion","inputTokens","outputTokens","totalTokens","calculatedMicrocredits","debitedMicrocredits","settledAt") VALUES ($1,$2,$3,\'COMPLETED\',\'SYNTHESIS\',\'v1\',1000,2000,3000,10000000,10000000,now())', [ids.receipt, ids.admission, ids.invocation]);
  await db.query('INSERT INTO "CreditLedgerEntry" (id,"userId","walletId","idempotencyKey",source,"deltaCredits","deltaMicrocredits","accountingUnitVersion","ledgerSource","admissionId") VALUES ($1,$2,$3,$4,\'MODEL_USAGE_DEBIT\',-10,-10000000,2,\'MODEL_USAGE_DEBIT\',$5)', [ids.debit, userId, ids.wallet, `debit-${ids.admission}`, ids.admission]);
  await db.query('INSERT INTO "BillingReconciliationCase" (id,"caseId","invocationId","admissionId",state,provider,"providerCorrelationId","updatedAt") VALUES ($1,$2,$3,$4,\'OPEN\',\'anthropic\',$5,now())', [ids.case, compensationCaseId, ids.invocation, ids.admission, `corr-${ids.admission}`]);
  await db.query('INSERT INTO "BillableInvocationAdmission" (id,"invocationId","admissionRequestId","requestFingerprint","logicalOperationId","fundingPrincipal","runId","agentRole","operationType","requestedModel","resolvedProvider","resolvedModel","runtimePolicyVersion","appliedMaxOutputTokens","maximumExposureMicrocredits","initialExposureMicrocredits","capabilityDigest",state,"expiresAt","correlationId","updatedAt") VALUES ($1,$2,$3,$4,$5,\'PLATFORM_SPONSORED\',$6,\'test-agent\',\'model_call\',\'claude-3-5-sonnet\',\'anthropic\',\'claude-3-5-sonnet\',\'v1\',4096,5000000,5000000,$7,\'DISPATCH_UNKNOWN\',now()+interval \'5 minutes\',$8,now())', [ids.decisionAdmission, ids.decisionInvocation, `req-${ids.decisionAdmission}`, `fp-${ids.decisionAdmission}`, `op-${ids.decisionAdmission}`, `run-${ids.decisionAdmission}`, "a".repeat(64), `corr-${ids.decisionAdmission}`]);
  await db.query('INSERT INTO "BillingReconciliationCase" (id,"caseId","invocationId","admissionId",state,provider,"providerCorrelationId","updatedAt") VALUES ($1,$2,$3,$4,\'OPEN\',\'anthropic\',$5,now())', [ids.decisionCase, decisionCaseId, ids.decisionInvocation, ids.decisionAdmission, `corr-${ids.decisionAdmission}`]);
  await db.query("COMMIT");
} catch (error) {
  await db.query("ROLLBACK");
  throw error;
}

const browser = await chromium.launch({ headless: true });
const errors = [];
const adminContext = await browser.newContext();

async function signIn(page, email) {
  await page.goto(`${base}/sign-in`);
  await page.getByRole("textbox", { name: /email/i }).fill(email);
  await page.locator("#password").fill(fixture.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/(admin|workspace)/);
}

async function openCase(page, caseId) {
  await page.goto(`${base}/admin/model-reconciliation`);
  await page.getByText(caseId).first().waitFor();
  await page.getByRole("row", { name: new RegExp(caseId) }).getByRole("button").click();
  await page.getByTestId("model-reconciliation-detail").waitFor();
}

async function fillCompensation(page, amount) {
  const form = page.getByTestId("model-reconciliation-compensation-form");
  await form.waitFor();
  await form.locator("input[name=amountMicrocredits]").fill(amount);
  await form.locator("textarea[name=reason]").fill("Prompt 8 disposable browser compensation fixture.");
  return form;
}

try {
  const admin = await adminContext.newPage();
  admin.on("pageerror", (error) => errors.push(error.message));
  await signIn(admin, fixture.adminEmail);
  await openCase(admin, decisionCaseId);
  const decision = admin.getByTestId("model-reconciliation-decision-form");
  await decision.locator("textarea").fill("Retain exposure pending independent provider evidence.");
  await decision.getByRole("button", { name: /Submit/i }).click();
  await admin.getByText(/Evidence pending/i).first().waitFor();

  await openCase(admin, compensationCaseId);
  const firstForm = await fillCompensation(admin, "4000000");
  await firstForm.getByRole("button", { name: /Submit/i }).click();
  await admin.getByText(/Remaining compensable microcredits: 6000000/i).waitFor();

  const stale = await adminContext.newPage();
  stale.on("pageerror", (error) => errors.push(error.message));
  await openCase(stale, compensationCaseId);
  const staleForm = await fillCompensation(stale, "4000000");
  const freshForm = await fillCompensation(admin, "4000000");
  await freshForm.getByRole("button", { name: /Submit/i }).click();
  await admin.getByText(/Remaining compensable microcredits: 2000000/i).waitFor();
  const rejection = stale.waitForResponse((response) => response.url().endsWith("/api/admin/billing/compensate"));
  await staleForm.getByRole("button", { name: /Submit/i }).click();
  assert.equal((await rejection).status(), 422);
  await stale.getByText(/Compensation was not recorded/i).waitFor();

  const invalidForm = await fillCompensation(admin, "2000001");
  assert.equal(await invalidForm.getByRole("button", { name: /Submit/i }).isDisabled(), true);

  const correlation = `prompt8-browser-${ids.case}`;
  await admin.route("**/api/admin/billing/compensate", (route) => route.continue({ headers: { ...route.request().headers(), "x-correlation-id": correlation } }));
  const finalForm = await fillCompensation(admin, "1000000");
  const finalResponse = admin.waitForResponse((response) => response.url().endsWith("/api/admin/billing/compensate"));
  await finalForm.getByRole("button", { name: /Submit/i }).click();
  assert.equal((await finalResponse).status(), 200);
  await admin.getByText(/Remaining compensable microcredits: 1000000/i).waitFor();

  const customerContext = await browser.newContext();
  const customer = await customerContext.newPage();
  customer.on("pageerror", (error) => errors.push(error.message));
  await signIn(customer, fixture.email);
  await customer.goto(`${base}/admin/model-reconciliation`);
  await customer.waitForURL(/\/workspace/);
  assert.deepEqual(errors, []);

  const ledger = await db.query('SELECT count(*)::int AS count, sum("deltaMicrocredits")::bigint AS total FROM "CreditLedgerEntry" WHERE "originalLedgerEntryId"=$1', [ids.debit]);
  assert.equal(ledger.rows[0].count, 3);
  assert.equal(ledger.rows[0].total, "9000000");
  const wallet = await db.query('SELECT "balanceMicrocredits" FROM "BillingWallet" WHERE id=$1', [ids.wallet]);
  assert.equal(wallet.rows[0].balanceMicrocredits, "99000000");
  const audit = await db.query('SELECT "eventType" FROM "AuditEvent" WHERE "correlationId"=$1 ORDER BY "createdAt"', [correlation]);
  assert.deepEqual(audit.rows.map((row) => row.eventType), ["AUTHORIZATION_DECISION", "billing.debit.compensated"]);
  const decisionReceipt = await db.query('SELECT count(*)::int AS count FROM "BillingReconciliationDecisionReceipt" WHERE "caseId"=$1', [decisionCaseId]);
  assert.equal(decisionReceipt.rows[0].count, 1);
  await admin.screenshot({ path: "/tmp/lcsp-prompt8-admin-reconciliation-browser.png", fullPage: true });
  console.log(JSON.stringify({ result: "PASS", decisionCaseId, compensationCaseId, ledgerRows: 3, compensatedMicrocredits: "9000000", correlation, customerRedirect: true, pageErrors: 0, screenshot: "/tmp/lcsp-prompt8-admin-reconciliation-browser.png" }));
} finally {
  await browser.close();
  await db.end();
}
