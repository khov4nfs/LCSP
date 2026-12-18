import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { expect, test } from "@playwright/test";
import { WORKFLOW_PHASES } from "@lcsp/contracts/shared";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

const fixture = JSON.parse(
  readFileSync(
    new URL(
      "../../../apps/web/src/public/assets/mocks/admin-observability.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

test("renders the Admin workflow, retained log and host history at both viewport sizes", async ({
  page,
}, info) => {
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  await page.route("**/api/admin/workflow-monitoring/stream", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify(fixture.workflow)}\n\n`,
    }),
  );
  await page.route("**/api/admin/system-monitoring", (route) =>
    route.fulfill({
      json: { ok: true, data: fixture.metrics },
    }),
  );
  await page.goto("/admin/monitoring");
  // Retained history seeds the cursor but cannot replay animations.
  await expect(
    page.getByRole("heading", { name: "Live execution workflow" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /fit view/i })).toBeVisible();
  await expect(page.locator("[data-packet-phase]")).toHaveCount(0);
  await page.getByRole("button", { name: "Fit view" }).click();
  // Navigate the observed Root → Tree Researcher → child relationship.
  await page.getByRole("button", { name: /Assessment Root #.*Running/ }).click();
  const details = page.getByRole("complementary").filter({ hasText: "Execution details" });
  await expect(details.getByText(/Direct delegates/)).toBeVisible();
  await details.getByRole("button", { name: /Tree Researcher/ }).click();
  await expect(details.getByText("Parent agent", { exact: true })).toBeVisible();
  await expect(details.getByRole("button", { name: /General-purpose Agent/ })).toBeVisible();
  await page.screenshot({ path: info.outputPath("workflow-desktop.png") });
  await page.getByRole("tab", { name: "Live Logs" }).click();
  await expect(page.getByText("Request", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Performance" }).click();
  const history = page.getByRole("combobox", { name: "History window" });
  await expect(history).toBeVisible();
  await history.selectOption("5");
  await expect(page.getByRole("img", { name: "Receive" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("img", { name: "Receive" })).toBeVisible();
  await page.screenshot({
    path: info.outputPath("performance-mobile.png"),
    fullPage: true,
  });
});

test("a live SSE request and response each animate once, including after reconnect", async ({ page }) => {
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
  const readers = new Set<ServerResponse>();
  const snapshot = structuredClone(fixture.workflow.snapshot);
  const initial = snapshot.timeline.events[0];
  const publish = () => {
    for (const response of readers) response.write(`data: ${JSON.stringify({ snapshot })}\n\n`);
  };
  // Use a real persistent EventSource response so duplicate frames and reconnects exercise the browser.
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream", "Access-Control-Allow-Origin": "*" });
    readers.add(response);
    response.once("close", () => readers.delete(response));
    response.write("retry: 100\n\n");
    publish();
  });
  await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected fixture listener");
    await page.route("**/api/admin/workflow-monitoring/stream", route => route.fulfill({
      status: 302, headers: { Location: `http://127.0.0.1:${address.port}/stream` },
    }));
    await page.route("**/api/admin/system-monitoring", route => route.fulfill({ json: { ok: true, data: fixture.metrics } }));
    await page.goto("/admin/monitoring");
    await expect(page.getByRole("button", { name: "Fit view" })).toBeVisible();
    await expect(page.locator("[data-packet-phase]")).toHaveCount(0);
    const requestId = "aaaaaaaa-aaaa-4aaa-8aaa-000000000051";
    snapshot.timeline.events.push({ ...initial, id: requestId, sequence: 2 });
    snapshot.timeline.sequence = 2;
    publish();
    await expect(page.locator('[data-packet-phase="REQUEST"]')).toHaveCount(1);
    publish();
    await expect(page.locator('[data-packet-phase="REQUEST"]')).toHaveCount(1);
    snapshot.timeline.events.push({
      ...initial, id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000052", sequence: 3,
      phase: WORKFLOW_PHASES.response,
    });
    snapshot.timeline.sequence = 3;
    publish();
    await expect(page.locator('[data-packet-phase="RESPONSE"]')).toHaveCount(1);
    for (const response of readers) response.end();
    await expect.poll(() => readers.size).toBe(1);
    await expect(page.locator("[data-packet-phase]")).toHaveCount(0);
  } finally {
    for (const response of readers) response.end();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
