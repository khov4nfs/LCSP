// Production Pricing workbench with isolated HTTP fixtures; this does not claim live billing evidence.
import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AdminPricingPage } from "../../src/features/admin/components/organisms/admin-pricing-page";
import { setAppLocale } from "../../src/lib/locale";
import configuration from "../../src/public/assets/mocks/admin-ai-configuration.json";
import overview from "../../src/public/assets/mocks/admin-model-pricing.json";
import responses from "../../src/public/assets/mocks/admin-ai-browser-responses.json";
setAppLocale("vi");
window.__prices = [];
window.fetch = async (url, options) => {
  if (options?.method === "POST") {
    window.__prices.push(JSON.parse(options.body));
    return Response.json(responses.priceConflict, { status: 409 });
  }
  return Response.json({
    ok: true,
    data: String(url).includes("ai-configuration") ? configuration : overview,
  });
};
const client = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
createRoot(document.getElementById("root")).render(
  <QueryClientProvider client={client}>
    <main className="mx-auto w-full max-w-7xl p-4 sm:p-6">
      <AdminPricingPage />
    </main>
  </QueryClientProvider>,
);
