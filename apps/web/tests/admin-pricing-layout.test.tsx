import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import { setAppLocale } from "../src/lib/locale.ts";
import { apiQueryKeys } from "../src/lib/api/query-keys.ts";
import { AdminPricingPage } from "../src/features/admin/components/organisms/admin-pricing-page.tsx";

// Preserve the existing pricing data while testing that secondary workflows no longer occupy the whole page.
test("pricing keeps creation on demand and exposes a single active table panel", async (t) => {
  setAppLocale("en");
  const fixture = async (name: string) =>
    JSON.parse(
      await readFile(
        new URL(`../src/public/assets/mocks/${name}.json`, import.meta.url),
        "utf8",
      ),
    );
  const overview = await fixture("admin-model-pricing");
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  t.after(() => client.clear());
  client.setQueryData(apiQueryKeys.admin.modelPricing({}), overview);
  const markup = renderToString(
    <QueryClientProvider client={client}>
      <AdminPricingPage />
    </QueryClientProvider>,
  );
  assert.ok(
    !markup.includes('data-testid="model-price-form"'),
    "Creation must not push the overview below a full-page form",
  );
  assert.ok(markup.includes('data-testid="open-model-price-form"'));
  assert.equal((markup.match(/role="tab"/g) ?? []).length, 2);
  assert.equal((markup.match(/aria-selected="true"/g) ?? []).length, 1);
  assert.ok(
    markup.includes('data-testid="pricing-operational-summary"'),
    "Operational counts belong in one compact summary, not four dashboard cards",
  );
  assert.ok(
    markup.includes('data-testid="pricing-mobile-models"'),
    "Phone users need model-first records instead of a squeezed desktop table",
  );
});
