import assert from "node:assert/strict";
import test from "node:test";
import {
  BILLING_ADMIN_PERIODS,
  BILLING_ADMIN_PAYMENT_FILTERS,
} from "@lcsp/contracts/billing";
import {
  parseBillingNavigation,
  billingNavigationParams,
} from "../src/features/admin/utils/admin-billing-navigation.ts";
test("invalid billing URL fields normalize independently and valid search survives", () => {
  const state = parseBillingNavigation(
    "?view=invalid&period=90D&status=wrong&page=-1&search=%20alice%40example.com%20",
  );
  assert.equal(state.view, "OVERVIEW");
  assert.equal(state.period, BILLING_ADMIN_PERIODS.d90);
  assert.equal(state.status, BILLING_ADMIN_PAYMENT_FILTERS.all);
  assert.equal(state.page, 1);
  assert.equal(state.search, "alice@example.com");
  assert.deepEqual(
    parseBillingNavigation(
      `?${billingNavigationParams({ ...state, view: "TRANSACTIONS", page: 2 })}`,
    ),
    { ...state, view: "TRANSACTIONS", page: 2 },
  );
});

test("Admin billing BFF forwards bounded search and rejects oversized input before upstream", async (t) => {
  const { NextRequest } = await import("next/server");
  const { GET } = await import("../src/app/api/admin/billing/route.ts");
  const { GET: exportReport } =
    await import("../src/app/api/admin/billing/export/route.ts");
  const { readFile } = await import("node:fs/promises");
  const fixture = JSON.parse(
    await readFile(
      new URL(
        "../src/public/assets/mocks/admin-billing-workbench.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const paths: URL[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL | string) => {
    const path = new URL(String(url));
    paths.push(path);
    return Response.json({
      ok: true,
      data: path.pathname.endsWith("/export")
        ? { period: fixture.period, items: fixture.items }
        : { ...fixture, items: fixture.items.slice(0, 20) },
    });
  });
  const request = (path: string) =>
    new NextRequest(`http://localhost${path}`, {
      headers: {
        cookie: "lcsp_session=admin-session",
        "x-correlation-id": "billing-search-test",
      },
    });
  assert.equal(
    (await GET(request("/api/admin/billing?search=demo-25%40lcsp.local")))
      .status,
    200,
  );
  assert.equal(
    (
      await exportReport(
        request("/api/admin/billing/export?search=demo-25%40lcsp.local"),
      )
    ).status,
    200,
  );
  assert.equal(paths.length, 2);
  assert.equal(paths[0]?.searchParams.get("search"), "demo-25@lcsp.local");
  assert.equal(paths[1]?.searchParams.get("search"), "demo-25@lcsp.local");
  assert.equal(
    (await GET(request(`/api/admin/billing?search=${"x".repeat(201)}`))).status,
    400,
  );
  assert.equal(paths.length, 2);
});

test("CSV neutralizes formula prefixes even behind Unicode whitespace", async () => {
  const { escapeBillingCsvValue } =
    await import("../src/features/admin/utils/admin-billing-navigation.ts");
  for (const value of [
    "=1+1",
    " +1+1",
    "\uFEFF=1+1",
    "\u00A0@SUM(1)",
    "\tcommand",
  ]) {
    assert.ok(escapeBillingCsvValue(value).startsWith("\"'"));
  }
  assert.equal(
    escapeBillingCsvValue('normal "reference"'),
    '"normal ""reference"""',
  );
  assert.equal(escapeBillingCsvValue("100000"), '"100000"');
});
