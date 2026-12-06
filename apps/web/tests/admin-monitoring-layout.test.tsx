import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import AdminMonitoringRoutePage from "../src/app/(admin)/admin/monitoring/page";
import { setAppLocale } from "../src/lib/locale";

test("Monitoring has one localized page heading and two distinct card sections", () => {
  setAppLocale("en");
  const client = new QueryClient();
  const html = renderToString(
    <QueryClientProvider client={client}>
      <AdminMonitoringRoutePage />
    </QueryClientProvider>,
  );

  assert.match(html, /<h1[^>]*>System monitoring<\/h1>/);
  assert.match(html, /<h2[^>]*>Live execution workflow<\/h2>/);
  assert.match(html, /<h2[^>]*>Runtime and infrastructure<\/h2>/);
  assert.equal((html.match(/data-slot="card-header"/g) ?? []).length, 2);
});
