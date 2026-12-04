// Production Admin page and pricing form; all HTTP responses below are isolated browser fixtures, not live DB evidence.
import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AdminAiConfigurationPage } from "../../src/features/admin/components/organisms/admin-ai-configuration-page";
import { AdminModelPriceForm } from "../../src/features/admin/components/organisms/admin-model-price-form";
import { setAppLocale } from "../../src/lib/locale";
import many from "../../src/public/assets/mocks/admin-ai-configuration-many.json";
import initial from "../../src/public/assets/mocks/admin-ai-configuration.json";
import overview from "../../src/public/assets/mocks/admin-model-pricing.json";
import responses from "../../src/public/assets/mocks/admin-ai-browser-responses.json";
setAppLocale("vi");
window.__submissions = [];
window.__prices = [];
window.__modelProbes = [];
let saved = structuredClone(initial);
const scenario = new URLSearchParams(location.search).get("scenario");
if (scenario === "many") saved = structuredClone(many);
window.__connectionChecks = [];
window.fetch = async (url, options) => {
  if (String(url).includes("/models/") && String(url).endsWith("/check")) {
    window.__modelProbes.push(String(url));
    await new Promise((resolve) => setTimeout(resolve, 200));
    return Response.json({
      ok: true,
      data: window.__probeFailure
        ? responses.modelProbeFailure
        : responses.modelProbe,
    });
  }
  if (String(url).endsWith("/check")) {
    window.__connectionChecks.push(JSON.parse(options.body));
    return Response.json({ ok: true, data: responses.connectionCheck });
  }
  if (String(url).includes("model-pricing")) {
    if (options?.method === "POST") {
      window.__prices.push(JSON.parse(options.body));
      return Response.json(responses.priceConflict, { status: 409 });
    }
    return Response.json({ ok: true, data: overview });
  }
  if (scenario === "loading") return new Promise(() => {});
  if (scenario === "error")
    return Response.json(responses.configurationLoadError, { status: 503 });
  if (scenario === "empty")
    return Response.json({ ok: true, data: responses.emptyConfiguration });
  if (options?.method === "PUT") {
    const input = JSON.parse(options.body);
    window.__submissions.push(input);
    saved = {
      ...saved,
      version: saved.version + 1,
      connections: input.connections.map(({ apiKey, ...connection }) => ({
        ...connection,
        hasApiKey: true,
      })),
      models: input.models,
      roles: input.roles,
    };
  }
  return Response.json({ ok: true, data: saved });
};
const client = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
createRoot(document.getElementById("root")).render(
  <QueryClientProvider client={client}>
    <main className="mx-auto w-full max-w-5xl space-y-12 p-4 sm:p-6">
      <AdminAiConfigurationPage />
      <AdminModelPriceForm />
    </main>
  </QueryClientProvider>,
);
