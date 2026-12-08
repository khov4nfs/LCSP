import {readFile} from "node:fs/promises";
import {test,expect} from "@playwright/test";
import {AI_PROVIDER_TYPES} from "@lcsp/contracts/shared";
import {authenticateBillingE2e,BILLING_E2E_TOKENS} from "../fixtures/billing-auth.js";

for(const width of [1440,390]){
 test(`Admin discovers models and configures provider monitoring at ${width}px`,async({page})=>{
  await authenticateBillingE2e(page,BILLING_E2E_TOKENS.admin);await page.setViewportSize({width,height:1100});
  const fixture=JSON.parse(await readFile(new URL("../../../apps/web/src/public/assets/mocks/ai-provider-management.json",import.meta.url),"utf8"));
  const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));let saves=0;let testEmails=0;
  await page.route("**/api/admin/ai-configuration**",async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith("/test-email")){testEmails++;return route.fulfill({json:{ok:true,data:{sent:true}}});}
   if(path.endsWith("/providers/models"))return route.fulfill({json:{ok:true,data:fixture.models}});
   if(path.endsWith("/account"))return route.fulfill({json:{ok:true,data:fixture.account}});
   if(path.endsWith("/monitoring")){
    if(route.request().method()==="PUT"){saves++;const body=route.request().postDataJSON();fixture.monitoring={...fixture.monitoring,version:2,settings:body.settings};}
    return route.fulfill({json:{ok:true,data:fixture.monitoring}});
   }
   return route.fulfill({json:{ok:true,data:fixture.configuration}});
  });
  await page.goto("/admin/ai-configuration");
  await page.getByRole("button",{name:"Edit: TeamSocLo test",exact:true}).click();
  const dialog=page.getByRole("dialog");
  await expect(dialog.getByRole("combobox",{name:"Management provider",exact:true})).toHaveValue("TEAMSOCLO");
  await expect(dialog.getByRole("heading",{name:"Provider monitoring",exact:true})).toHaveCount(0);
  await page.keyboard.press("Escape");await page.getByTestId("ai-tab-monitoring").click();
  const monitoring=page.getByRole("tabpanel",{name:"Provider monitoring",exact:true});
  await monitoring.getByRole("button",{name:"Check account",exact:true}).click();
  await expect(monitoring.getByText("81%",{exact:true})).toBeVisible();
  await monitoring.getByLabel("Check quota every minute",{exact:true}).check();
  await monitoring.getByLabel("Email quota alerts",{exact:true}).check();
  await expect(monitoring.getByLabel("Alert recipient",{exact:true})).toHaveValue("minhpnq1807@gmail.com");
  await expect(monitoring.getByLabel("Alert threshold (%)",{exact:true})).toHaveValue("80");
  await monitoring.getByRole("button",{name:"Send alert now",exact:true}).click();
  await expect(monitoring.getByText("Quota alert sent to minhpnq1807@gmail.com",{exact:true})).toBeVisible();expect(testEmails).toBe(1);
  await monitoring.getByRole("button",{name:"Save monitoring",exact:true}).click();
  await expect(monitoring.getByText("Monitoring saved",{exact:true})).toBeVisible();expect(saves).toBe(1);
  await page.getByTestId("ai-tab-models").click();
  await page.getByRole("button",{name:"Edit: Test model",exact:true}).click();
  await dialog.getByRole("button",{name:"Load models",exact:true}).click();
  await dialog.getByRole("combobox",{name:"Choose a discovered model",exact:true}).selectOption("claude-sonnet-5.5");
  await expect(dialog.getByLabel("Exact model ID",{exact:true})).toHaveValue("claude-sonnet-5.5");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);expect(errors).toEqual([]);
 });
 test(`Admin inspects provider history before manual settlement preview at ${width}px`,async({page})=>{
  await authenticateBillingE2e(page,BILLING_E2E_TOKENS.admin);await page.setViewportSize({width,height:1100});
  const fixture=JSON.parse(await readFile(new URL("../../../apps/web/src/public/assets/mocks/ai-provider-management.json",import.meta.url),"utf8"));
  const settlement=JSON.parse(await readFile(new URL("../../../apps/web/src/public/assets/mocks/model-reconciliation-settlement-flow.json",import.meta.url),"utf8"));
  let historyPages:number[]=[];let previews=0;let confirmations=0;const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
  await page.route("**/api/admin/ai-configuration**",async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith("/requests")){const body=route.request().postDataJSON();historyPages.push(body.page);return route.fulfill({json:{ok:true,data:{...fixture.history,page:body.page}}});}
   if(path.endsWith("/evidence"))return route.fulfill({json:{ok:true,data:fixture.evidence}});
   return route.fulfill({json:{ok:true,data:fixture.configuration}});
  });
  await page.route("**/api/admin/billing/reconciliation/cases**",async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith("/settlement/preview")){previews++;const body=route.request().postDataJSON();expect(body.inputTokens).toBe(12);expect(body.cachedInputTokens).toBe(1000);expect(body.outputTokens).toBe(42);expect(body.providerResponseId).toBe("message-id");expect(body.auditRationale).toContain(fixture.evidence.evidenceId);return route.fulfill({json:{ok:true,data:settlement.preview}});}
   if(path.endsWith("/settlement/confirm")){confirmations++;return route.fulfill({json:{ok:true,data:settlement.settled}});}
   return route.fulfill({json:{ok:true,data:path.endsWith("/cases")?{items:[settlement.row],page:1,pageSize:20,total:1}:settlement.detail}});
  });
  await page.goto("/admin/model-reconciliation");await page.getByRole("button",{name:/Demo · Bổ sung token/}).click();
  const dialog=page.getByRole("dialog");await dialog.locator("summary:visible").filter({hasText:"View provider requests"}).click();
  await dialog.getByRole("combobox",{name:"Provider connection",exact:true}).selectOption("primary");
  await expect(dialog.locator("p:visible").filter({hasText:/selected API key’s history/})).toBeVisible();
  await dialog.getByRole("button",{name:"Next",exact:true}).click();await expect.poll(()=>historyPages.includes(2)).toBe(true);
  await dialog.getByRole("tab",{name:"Actions",exact:true}).click();const actions=dialog.getByRole("tabpanel",{name:"Actions",exact:true});await actions.locator("summary:visible").filter({hasText:"View provider requests"}).click();
  await actions.getByRole("combobox",{name:"Provider connection",exact:true}).selectOption("primary");
  await actions.getByRole("button",{name:"Review this request",exact:true}).click();
  await expect(actions.getByText("Manual attribution required",{exact:true})).toBeVisible();
  await expect(actions.getByRole("button",{name:"Fill usage for preview",exact:true})).toBeDisabled();
  await actions.getByLabel(/I have checked that this request/).check();await actions.getByRole("button",{name:"Fill usage for preview",exact:true}).click();
  await expect(actions.getByLabel("Uncached input tokens",{exact:true})).toHaveValue("12");
  await actions.getByLabel("Provider request / response ID",{exact:true}).fill("message-id");
  await actions.getByRole("button",{name:"Review cost",exact:true}).click();
  await expect(actions.getByRole("button",{name:"Confirm settlement",exact:true})).toBeVisible();expect(previews).toBe(1);expect(confirmations).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);expect(errors).toEqual([]);
 });
}

test("AI settings stay clean on load, navigation, save and reverting an edit",async({page})=>{
 await authenticateBillingE2e(page,BILLING_E2E_TOKENS.admin);
 const fixture=JSON.parse(await readFile(new URL("../../../apps/web/src/public/assets/mocks/ai-provider-management.json",import.meta.url),"utf8"));
 let configuration=fixture.configuration;
 await page.route("**/api/admin/ai-configuration",async route=>{
  if(route.request().method()==="PUT"){
   const input=route.request().postDataJSON();
   configuration={...input,version:input.version+1,connections:input.connections.map(({apiKey,...connection}:Record<string,unknown>)=>({...connection,hasApiKey:true}))};
  }
  return route.fulfill({json:{ok:true,data:configuration}});
 });
 await page.goto("/admin/ai-configuration");
 await expect(page.getByRole("button",{name:"Edit: TeamSocLo test",exact:true})).toBeVisible();
 await expect(page.getByTestId("ai-unsaved-notice")).toHaveCount(0);
 await page.getByTestId("ai-tab-roles").click();
 await expect(page.getByTestId("ai-unsaved-notice")).toHaveCount(0);
 await page.getByTestId("ai-tab-connections").click();
 await page.getByRole("button",{name:"Edit: TeamSocLo test",exact:true}).click();
 const dialog=page.getByRole("dialog");
 await expect(page.getByTestId("ai-unsaved-notice")).toHaveCount(0);
 await dialog.getByLabel("Name",{exact:true}).fill("Renamed connection");
 await expect(page.getByTestId("ai-unsaved-notice")).toHaveCount(1);
 await dialog.getByRole("button",{name:"Save configuration",exact:true}).click();
 await expect(page.getByRole("button",{name:"Edit: Renamed connection",exact:true})).toBeVisible();
 await expect(page.getByTestId("ai-unsaved-notice")).toHaveCount(0);
 await page.getByRole("button",{name:"Edit: Renamed connection",exact:true}).click();
 await dialog.getByLabel("Name",{exact:true}).fill("Temporary edit");
 await expect(page.getByTestId("ai-unsaved-notice")).toHaveCount(1);
 await dialog.getByLabel("Name",{exact:true}).fill("Renamed connection");
 await expect(page.getByTestId("ai-unsaved-notice")).toHaveCount(0);
});

// Tab selection is navigation state and must survive a document reload without saving settings.
test('AI configuration preserves each tab on reload and rejects invalid tab values', async ({page}) => {
 await authenticateBillingE2e(page,BILLING_E2E_TOKENS.admin);
 const fixture=JSON.parse(await readFile('apps/web/src/public/assets/mocks/ai-provider-management.json','utf8'));
 await page.route('**/api/admin/ai-configuration**', route=>route.fulfill({json:{ok:true,data:route.request().url().endsWith('/monitoring')?fixture.monitoring:fixture.configuration}}));
 await page.goto('/admin/ai-configuration');
 for(const tab of ['models','roles','monitoring','connections']){
  await page.getByTestId(`ai-tab-${tab}`).click();
  await page.reload();
  await expect(page.getByTestId(`ai-tab-${tab}`)).toHaveAttribute('aria-selected','true');
 }
 await page.goto('/admin/ai-configuration?tab=INVALID');
 await expect(page.getByTestId('ai-tab-connections')).toHaveAttribute('aria-selected','true');
});

// New models must expose discovery before a connection is chosen, rather than silently hiding the workflow.
test("Add model exposes discovery and fills the exact id from the selected connection", async ({page},testInfo) => {
 await authenticateBillingE2e(page,BILLING_E2E_TOKENS.admin);
 const fixture=JSON.parse(await readFile(new URL("../../../apps/web/src/public/assets/mocks/ai-provider-management.json",import.meta.url),"utf8"));
 fixture.configuration.connections.push({...fixture.configuration.connections[0],id:"custom",name:"Custom connection",providerType:AI_PROVIDER_TYPES.custom});
 await page.route("**/api/admin/ai-configuration**",async route=>{
  if(new URL(route.request().url()).pathname.endsWith("/providers/models"))return route.fulfill({json:{ok:true,data:fixture.models}});
  return route.fulfill({json:{ok:true,data:fixture.configuration}});
 });
 await page.goto("/admin/ai-configuration?tab=MODELS");
 await page.getByRole("button",{name:"Add model",exact:true}).click();
 const dialog=page.getByRole("dialog");
 const load=dialog.getByRole("button",{name:"Load models",exact:true});
 await expect(load).toBeVisible();
 await expect(load).toBeDisabled();
 await dialog.getByRole("combobox",{name:"Provider connection",exact:true}).selectOption(fixture.configuration.connections[0].id);
 await expect(load).toBeEnabled();
 await load.click();
 await dialog.getByRole("combobox",{name:"Choose a discovered model",exact:true}).selectOption("claude-sonnet-5.5");
 await expect(dialog.getByLabel("Exact model ID",{exact:true})).toHaveValue("claude-sonnet-5.5");
 await page.screenshot({path:testInfo.outputPath("add-model-discovery.png")});
 await dialog.getByRole("combobox",{name:"Provider connection",exact:true}).selectOption("");
 await expect(load).toBeDisabled();
 await expect(dialog.getByRole("combobox",{name:"Choose a discovered model",exact:true})).toHaveCount(0);
 await dialog.getByRole("combobox",{name:"Provider connection",exact:true}).selectOption("custom");
 await expect(load).toBeDisabled();
 await expect(dialog.getByText("Model discovery is unavailable for this connection. Enter the exact model ID manually.",{exact:true})).toBeVisible();
 await dialog.getByLabel("Exact model ID",{exact:true}).fill("custom-model-id");
 await expect(dialog.getByLabel("Exact model ID",{exact:true})).toHaveValue("custom-model-id");
});
