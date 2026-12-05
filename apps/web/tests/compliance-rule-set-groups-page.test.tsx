// The DOM globals must exist before the UI primitives are loaded, so this import stays first.
import {
  buttons,
  byText,
  click,
  installFetch,
  render,
  settle,
} from "./support/dom.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
} from "@lcsp/contracts/assessment-domain";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  complianceRuleSetResultSchema,
} from "@lcsp/contracts/compliance-rule-set";
import { LocaleProvider } from "../src/components/providers/locale-provider.tsx";
import { AdminBreadcrumb } from "../src/features/admin/components/molecules/admin-breadcrumb.tsx";
import { resolveAdminBreadcrumb } from "../src/features/admin/config/admin-sidebar.config.ts";
import { AdminBreadcrumbProvider } from "../src/features/admin/hooks/use-admin-breadcrumb-trail.tsx";
import { problemEnvelope } from "../src/lib/api/problem-envelope.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { ComplianceRuleSetGroupsPage } from "../src/features/admin/components/organisms/compliance-rule-set-groups-page.tsx";

setAppLocale("en");

const fixture = complianceRuleSetResultSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../src/public/assets/mocks/admin-compliance-rule-set-result.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);
const grouped = structuredClone(fixture);
grouped.ruleSet.assessmentRules = [
  {
    ...structuredClone(fixture.ruleSet.assessmentRules[0]),
    assessmentRuleId: "R-A",
    concept: "Rule A",
    mainGroup: RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS,
  },
  {
    ...structuredClone(fixture.ruleSet.assessmentRules[0]),
    assessmentRuleId: "R-B",
    concept: "Rule B",
  },
];
const ID = grouped.ruleSet.ruleSetVersionId;
const ROUTE = `GET /api/admin/compliance-rule-sets/${ID}`;

function open() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  return render(
    <LocaleProvider initialLocale="en">
      <QueryClientProvider client={client}>
        {/* Reproduce the admin shell so the page can register its parent links. */}
        <AdminBreadcrumbProvider>
          <AdminBreadcrumb
            crumbs={resolveAdminBreadcrumb(
              `/admin/compliance-rule-sets/${ID}/groups`,
            )}
          />
          <ComplianceRuleSetGroupsPage ruleSetVersionId={ID} />
        </AdminBreadcrumbProvider>
      </QueryClientProvider>
    </LocaleProvider>,
  );
}

test("the page switches rule groups and links back, read-only", async () => {
  const stub = installFetch({ [ROUTE]: grouped });
  try {
    const rendered = open();
    await settle();
    const text = rendered.textContent ?? "";
    assert.match(text, /Rules by group/);
    assert.ok(text.includes(grouped.ruleSet.version));
    assert.ok(
      text.includes(RULE_CATALOG_GROUP_DEFINITIONS.DATA_SUBJECT_RIGHTS.nameEn),
    );
    assert.match(text, /Rule A/);
    assert.doesNotMatch(text, /Rule B/);
    const ungrouped = rendered.querySelector(
      '[role="tab"][aria-label^="Ungrouped"]',
    );
    click(ungrouped);
    assert.match(rendered.textContent ?? "", /Rule B/);
    assert.doesNotMatch(rendered.textContent ?? "", /Rule A/);
    const hrefs = [...rendered.querySelectorAll("a")].map((link) =>
      link.getAttribute("href"),
    );
    assert.ok(
      hrefs.includes(`/admin/compliance-rule-sets/${ID}`),
      "back to the result page",
    );
    assert.ok(
      hrefs.includes("/admin/compliance-rule-sets"),
      "back to the rule sets",
    );
    assert.equal(
      stub.calls.filter((call) => call.method !== "GET").length,
      0,
      "read-only",
    );
  } finally {
    stub.restore();
  }
});

test("an unknown version shows a not-found state without a retry button", async () => {
  const stub = installFetch({
    [ROUTE]: Response.json(
      problemEnvelope(COMPLIANCE_RULE_SET_ERROR_CODES.ruleSetNotFound, 404),
      { status: 404 },
    ),
  });
  try {
    const rendered = open();
    await settle();
    assert.match(rendered.textContent ?? "", /not found/i);
    assert.equal(byText(rendered, "button", "Retry"), null);
  } finally {
    stub.restore();
  }
});

test("a failed load shows an error with a working retry", async () => {
  const routes: Record<string, unknown> = {
    [ROUTE]: Response.json(problemEnvelope("UPSTREAM_UNAVAILABLE", 503), {
      status: 503,
    }),
  };
  const stub = installFetch(routes);
  try {
    const rendered = open();
    await settle();
    assert.match(rendered.textContent ?? "", /Could not load rule set result/);
    routes[ROUTE] = grouped;
    click(
      buttons(rendered).find((button) =>
        /Retry/.test(button.textContent ?? ""),
      ) ?? null,
    );
    await settle(8);
    assert.match(rendered.textContent ?? "", /Rules by group/);
  } finally {
    stub.restore();
  }
});
