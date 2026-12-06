import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {billingReconciliationCaseItemSchema, ADMISSION_STATES} from "@lcsp/contracts/billing";
import {reconciliationView} from "../src/features/admin/utils/admin-model-reconciliation-view.ts";
import {resolveAppMessage} from "../src/lib/i18n.ts";
import {setAppLocale} from "../src/lib/locale.ts";
const rows=billingReconciliationCaseItemSchema.array().parse(JSON.parse(readFileSync(new URL("../src/public/assets/mocks/model-reconciliation-scenarios.json",import.meta.url),"utf8")));
test("held execution explains same-wallet waiting without suggesting an account ban",()=>{
 setAppLocale("en");
 const view=reconciliationView(rows.find(row=>row.admission.state === ADMISSION_STATES.DISPATCH_UNKNOWN)!);
 assert.equal(view.statusKey,"pages.admin.modelReconciliation.workspace.waitingOutcome");
 const hint=resolveAppMessage(view.hintKey);
 assert.match(hint,/slot is released/);
 assert.match(hint,/additional charge/);
});
test("completed unpriced usage explains saved answer and no debit without promising wallet solvency",()=>{
 const view=reconciliationView(rows.find(row=>row.admission.state === ADMISSION_STATES.PRICING_PENDING)!);
 assert.equal(view.statusKey,"pages.admin.modelReconciliation.workspace.pricing");
 assert.equal(view.hintKey,"pages.admin.modelReconciliation.workspace.pricingHint");
 const hint=resolveAppMessage(view.hintKey);
 assert.match(hint,/saved/);
 assert.match(hint,/No credits have been debited/);
});

test("completed missing usage releases only physical concurrency and stays financially pending",()=>{
 setAppLocale("en");
 const view=reconciliationView({...rows[0],admission:{...rows[0].admission,state:ADMISSION_STATES.USAGE_PENDING}});
 assert.equal(view.impact,"RELEASED");
 assert.equal(view.statusKey,"pages.admin.modelReconciliation.workspace.usagePending");
 assert.match(resolveAppMessage(view.hintKey),/no credits were debited/);
});

test("uncertain transport releases physical capacity but stays awaiting outcome verification",()=>{
 const view=reconciliationView(rows.find(row=>row.admission.state===ADMISSION_STATES.DISPATCH_UNKNOWN)!);
 assert.equal(view.impact,"RELEASED");
 assert.equal(view.statusKey,"pages.admin.modelReconciliation.workspace.waitingOutcome");
});
