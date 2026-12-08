import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import AdminMonitoringRoutePage from "../src/app/(admin)/admin/monitoring/page";
import { setAppLocale } from "../src/lib/locale";

test("Monitoring keeps one heading and exposes the five operations tabs", () => {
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
  for (const name of [
    "Live Workflow",
    "Performance",
    "Containers &amp; Processes",
    "Agent Activity",
    "Live Logs",
  ]) {
    assert.ok(html.includes(name));
  }
});
