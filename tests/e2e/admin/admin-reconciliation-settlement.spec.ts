import {readFile} from "node:fs/promises";
import {test,expect} from "@playwright/test";
import {ADMISSION_STATES,RECONCILIATION_CASE_STATES} from "@lcsp/contracts/billing";
import {authenticateBillingE2e,BILLING_E2E_TOKENS} from "../fixtures/billing-auth.js";
for(const width of [1440,390,320]) {
 test(`Admin reviews recovered usage before one explicit settlement at ${width}px`,async({page})=>{
  await authenticateBillingE2e(page,BILLING_E2E_TOKENS.admin);
  await page.setViewportSize({width,height:1100});
  const fixture=JSON.parse(await readFile(new URL("../../../apps/web/src/public/assets/mocks/model-reconciliation-settlement-flow.json",import.meta.url),"utf8"));
  let settled=false;let previews=0;let confirmations=0;const errors:string[]=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.route("**/api/admin/billing/reconciliation/cases**",async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith("/settlement/preview")) {previews++;expect(confirmations).toBe(0);return route.fulfill({json:{ok:true,data:fixture.preview}});}
   if(path.endsWith("/settlement/confirm")) {confirmations++;expect(route.request().postDataJSON().previewToken).toBe(fixture.preview.previewToken);settled=true;return route.fulfill({json:{ok:true,data:fixture.settled}});}
   if(path.endsWith("/cases")) return route.fulfill({json:{ok:true,data:{items:settled?[]:[fixture.row],page:1,pageSize:20,total:settled?0:1}}});
   const detail=structuredClone(fixture.detail);
   if(settled){detail.state=RECONCILIATION_CASE_STATES.SETTLED_WITH_USAGE;detail.admission.state=ADMISSION_STATES.SETTLED;detail.operational.calculatedMicrocredits=fixture.settled.calculatedMicrocredits;detail.operational.debitedMicrocredits=fixture.settled.debitedMicrocredits;}
   return route.fulfill({json:{ok:true,data:detail}});
  });
  await page.goto("/admin/model-reconciliation");
  await page.getByRole("button",{name:/Demo · Bổ sung token/}).click();
  const dialog=page.getByRole("dialog");await dialog.getByRole("tab",{name:"Actions",exact:true}).click();
  await dialog.getByLabel("Uncached input tokens",{exact:true}).fill("12000");
  await dialog.getByLabel("Output tokens",{exact:true}).fill("1500");
  await dialog.getByLabel("Total tokens (if known)",{exact:true}).fill("13500");
  await dialog.getByLabel("Provider request / response ID",{exact:true}).fill("provider-proof-1");
  await dialog.getByLabel("Evidence source / reason (at least 10 characters)",{exact:true}).fill("Verified from provider request log");
  await dialog.getByRole("button",{name:"Review cost",exact:true}).click();
  await expect(dialog.getByRole("button",{name:"Confirm settlement",exact:true})).toBeVisible();
  expect(previews).toBe(1);expect(confirmations).toBe(0);
  await dialog.getByRole("button",{name:"Edit usage",exact:true}).click();
  await expect(dialog.getByLabel("Uncached input tokens",{exact:true})).toHaveValue("12000");
  await dialog.getByRole("button",{name:"Review cost",exact:true}).click();
  await dialog.getByRole("button",{name:"Confirm settlement",exact:true}).click();
  await expect(dialog.getByText("Settlement completed",{exact:true})).toBeVisible();
  expect(previews).toBe(2);expect(confirmations).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(errors).toEqual([]);
 });
}
