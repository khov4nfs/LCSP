import {readFile} from "node:fs/promises";
import {expect,test} from "@playwright/test";
import {BILLING_ROLLOUT_MODES, MODEL_USAGE_DEBIT_MODES, RECONCILIATION_CASE_STATES, RECONCILIATION_QUEUE_VIEWS} from "@lcsp/contracts/billing";
import {authenticateBillingE2e,BILLING_E2E_TOKENS} from "../fixtures/billing-auth.js";

test.beforeEach(async ({page})=>{
 await authenticateBillingE2e(page,BILLING_E2E_TOKENS.admin);
 const scenarios=JSON.parse(await readFile(new URL("../../../apps/web/src/public/assets/mocks/model-reconciliation-scenarios.json",import.meta.url),"utf8"));
 await page.route("**/api/admin/billing/reconciliation/cases**",async route=>{
  const url=new URL(route.request().url());
  const id=url.pathname.split("/").at(-1);
  if(id === "cases") {
   const resolved=url.searchParams.get("view") === RECONCILIATION_QUEUE_VIEWS.resolved;
   const items=scenarios.filter((item:{state:string})=>(item.state === RECONCILIATION_CASE_STATES.CONFIRMED_NO_USAGE) === resolved);
   return route.fulfill({json:{ok:true,data:{items,total:items.length,page:1,pageSize:20}}});
  }
  const item=scenarios.find((row:{caseId:string})=>row.caseId === id);
  return route.fulfill({json:{ok:true,data:{...item,hasConflictingPayload:undefined,admission:{...item.admission,id:item.admissionId,invocationId:item.invocationId,rolloutMode:BILLING_ROLLOUT_MODES.ADMISSION_REQUIRED,debitMode:MODEL_USAGE_DEBIT_MODES.OFF,requestedModel:item.operational.resolvedModel,resolvedProvider:item.provider,resolvedModel:item.operational.resolvedModel},conflictingPayload:{reason:item.operational.reason,totalTokens:Number(item.operational.totalTokens),inputTokens:3000,outputTokens:1730,cacheWrite1hTokens:4000},evidenceArtifact:null,compensationPreview:null}}});
 });
});

test("pricing pending explains released concurrency and offers no false no-usage action",async({page})=>{
 const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
 await page.goto("/admin/model-reconciliation");
 await expect(page.getByRole("button",{name:"Demo · Gia Huy",exact:true})).toBeVisible();
 await expect(page.locator('[data-slot-impact="held"]').first()).toBeVisible();
 await page.getByRole("button",{name:"Demo · Gia Huy",exact:true}).click();
 const dialog=page.getByRole("dialog");
 await expect(dialog).toBeVisible();
 const headingBox=await dialog.locator('[data-slot="dialog-title"]').boundingBox();
 const descriptionBox=await dialog.locator('[data-slot="dialog-description"]').boundingBox();
 // Allow subpixel font/animation rounding while still rejecting overlapping text rows.
 expect(descriptionBox!.y+1).toBeGreaterThanOrEqual(headingBox!.y+headingBox!.height);
 await expect(dialog.getByText("Waiting for pricing",{exact:true})).toBeVisible();
 await expect(dialog.getByText("4,000",{exact:true}).first()).toBeVisible();
 await dialog.getByRole("tab",{name:"Actions",exact:true}).click();
 await expect(dialog.locator('option[value="CONFIRM_NO_USAGE"]')).toHaveCount(0);
 await page.keyboard.press("Escape");
 await page.getByRole("tab",{name:"Resolved",exact:true}).click();
 await expect(page.getByRole("button",{name:"Demo · Ngọc Linh",exact:true})).toBeVisible();
 await expect(page.getByRole("button",{name:"Demo · Gia Huy",exact:true})).toHaveCount(0);
 await expect(page.getByRole("button",{name:/Next page/})).toHaveCount(0);
 expect(errors).toEqual([]);
});

for(const width of [390,320]) test(`reconciliation detail remains usable at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:850});
 await page.goto("/admin/model-reconciliation");
 await page.getByRole("button").filter({hasText:"Demo · Gia Huy"}).click();
 const dialog=page.getByRole("dialog");
 await expect(dialog).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
 await dialog.getByRole("tab",{name:"Actions",exact:true}).click();
 await dialog.getByText("Other case actions",{exact:true}).click();
 await expect(dialog.locator('[data-testid="model-reconciliation-decision-form"] [name="auditRationale"]')).toBeVisible();
 await expect(dialog.locator('option[value="CONFIRM_NO_USAGE"]')).toHaveCount(0);
});

test("unknown outcomes keep manual investigation actions available",async({page})=>{
 await page.goto("/admin/model-reconciliation");
 await page.getByRole("button",{name:"Demo · Minh Anh",exact:true}).click();
 const dialog=page.getByRole("dialog");
 await expect(dialog.getByText("Awaiting outcome verification", {exact:true})).toBeVisible();
 await expect(dialog.getByText(/holds one of the three AI slots for the same wallet/)).toBeVisible();
 await expect(dialog.getByText(/does not suspend the account/)).toBeVisible();
 await expect(dialog.getByRole("tab",{name:"Details",exact:true})).toBeVisible();
 await dialog.getByRole("tab",{name:"Actions",exact:true}).click();
 await dialog.getByText("Other case actions",{exact:true}).click();
 await expect(dialog.locator('option[value="MAINTAIN_EXPOSURE"]')).toHaveText("Keep pending");
 await expect(dialog.locator('option[value="FLAG_INTEGRITY_REVIEW"]')).toHaveText("Review usage and pricing");
 await expect(dialog.locator('option[value="ESCALATE"]')).toHaveText("Escalate case");
 await expect(dialog.locator(`option[value="CONFIRM_NO_USAGE"]`)).toHaveText("Confirm no usage");
 await expect(dialog.getByRole("button",{name:"Save decision"})).toBeDisabled();
});

test("completed missing usage shows released concurrency without a no-usage decision", async ({page}) => {
 await page.goto("/admin/model-reconciliation");
 await page.getByRole("button", {name:"Demo · Hoàng Nam",exact:true}).click();
 const dialog=page.getByRole("dialog");
 await expect(dialog.getByText("Waiting for token usage",{exact:true})).toBeVisible();
 await expect(dialog.getByText(/no credits were debited/)).toBeVisible();
 await dialog.getByRole("tab",{name:"Actions",exact:true}).click();
 await expect(dialog.locator('option[value="CONFIRM_NO_USAGE"]')).toHaveCount(0);
});
