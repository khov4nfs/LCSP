import {readFile} from "node:fs/promises";
import {expect,test} from "@playwright/test";
import {DEFAULT_USAGE_ALERT_SETTINGS} from "@lcsp/contracts/billing";
import {authenticateBillingE2e,BILLING_E2E_TOKENS} from "../fixtures/billing-auth.js";

for (const width of [1440,390,320]) {
  test(`usage operational warnings remain informational and readable at ${width}px`,async({page})=>{
    const report=JSON.parse(await readFile(new URL("../../../apps/web/src/public/assets/mocks/admin-usage-operational-warnings.json",import.meta.url),"utf8"));
    await authenticateBillingE2e(page,BILLING_E2E_TOKENS.admin);
    await page.setViewportSize({width,height:950});
    const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
    await page.route("**/api/admin/usage**",route=>route.fulfill({json:{ok:true,data:new URL(route.request().url()).pathname.endsWith("alert-settings")?{settings:DEFAULT_USAGE_ALERT_SETTINGS,today:report.summary,from:report.from,to:report.to}:report}}));
    await page.goto("/admin/usage");
    await page.getByRole("tab",{name:"History",exact:true}).click();
    await expect(page.locator('[data-operational-warning]:visible').first()).toBeVisible();
    if(width>=1280) await page.locator('tbody tr[aria-haspopup="dialog"]').first().click();
    else await page.getByRole("button",{name:/Invocation details Operational warning demo/}).first().click();
    const dialog=page.getByRole("dialog");
    await expect(dialog.getByRole("heading",{name:"Configuration warnings"})).toBeVisible();
    await expect(dialog.getByText("Actual cost exceeded the estimate",{exact:true})).toBeVisible();
    await expect(dialog.getByText("Output limit reached",{exact:true})).toBeVisible();
    await expect(dialog.getByText("Completed",{exact:true})).toBeVisible();
    await expect(dialog.getByText("Estimated cost (credits):",{exact:true})).toBeVisible();
    await expect(dialog.getByText("Actual cost (credits):",{exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
}
