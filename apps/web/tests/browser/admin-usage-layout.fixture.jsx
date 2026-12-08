// Production usage screen with isolated HTTP fixtures; never calls live billing or providers.
import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AdminUsageAlertSettingsPage } from "../../src/features/admin/components/organisms/admin-usage-alert-settings";
import policyFixture from "../../src/public/assets/mocks/admin-usage-alert-settings.json";
import { AdminUsagePage } from "../../src/features/admin/components/organisms/admin-usage-page";
import { setAppLocale } from "../../src/lib/locale";
import usage from "../../src/public/assets/mocks/admin-usage.json";
setAppLocale(new URL(location.href).searchParams.get("locale") === "en" ? "en" : "vi");
window.__usageRequests = [];
window.__usageSettingsWrites = [];
let policy = structuredClone(policyFixture);
if(new URL(location.href).searchParams.has("alerts")) policy.settings={...policy.settings,enabled:true,dailyCreditLimit:"1",minimumRequests:1};
window.fetch = async (url, options) => {
  if(String(url).includes("alert-settings")) {
    if(options?.method === "PUT") { const input=JSON.parse(options.body); window.__usageSettingsWrites.push(input); policy.settings={...input,version:input.version+1}; return Response.json({ok:true,data:policy.settings}); }
    return Response.json({ok:true,data:policy});
  }
  window.__usageRequests.push(String(url));
  return Response.json({ ok: true, data: usage });
};
const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
createRoot(document.getElementById("root")).render(
  <QueryClientProvider client={client}>
    <main className="mx-auto w-full max-w-7xl p-4 sm:p-6">
      {new URL(location.href).searchParams.has("settings") ? <AdminUsageAlertSettingsPage/> : <AdminUsagePage />}
    </main>
  </QueryClientProvider>,
);
