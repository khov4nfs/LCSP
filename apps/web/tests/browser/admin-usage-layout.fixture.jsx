// Production usage screen with isolated HTTP fixtures; never calls live billing or providers.
import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AdminUsagePage } from "../../src/features/admin/components/organisms/admin-usage-page";
import { setAppLocale } from "../../src/lib/locale";
import usage from "../../src/public/assets/mocks/admin-usage.json";
setAppLocale("vi");
window.__usageRequests = [];
window.fetch = async (url) => {
  window.__usageRequests.push(String(url));
  return Response.json({ ok: true, data: usage });
};
const client = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
createRoot(document.getElementById("root")).render(
  <QueryClientProvider client={client}>
    <main className="mx-auto w-full max-w-7xl p-4 sm:p-6">
      <AdminUsagePage />
    </main>
  </QueryClientProvider>,
);
