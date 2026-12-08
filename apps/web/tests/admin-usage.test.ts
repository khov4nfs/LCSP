import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  MODEL_ATTEMPT_STATUSES,
  adminUsageQuerySchema,
  billingLlmUsageReportSchema,
} from "@lcsp/contracts/billing";
import { GET } from "../src/app/api/admin/usage/route.ts";
import {
  adminUsageFiltersSchema,
  toUsageQuery,
  toUsageFilterDefaults,
} from "../src/features/admin/schemas/admin-usage.schema.ts";
import { DEFAULT_USAGE_FILTERS } from "../src/features/admin/config/admin-usage.config.ts";
import { ADMIN_NAV_ITEMS, resolveAdminSection } from "../src/features/admin/config/admin-sidebar.config.ts";
import { getAdminRouteRedirectPath } from "../src/admin-route-middleware.ts";

test("usage BFF denies unauthenticated access before any upstream call", async () => {
  const response = await GET(
    new NextRequest("http://localhost/api/admin/usage"),
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).ok, false);
});
test("usage period/filter validation is bounded and date fields produce UTC boundaries", () => {
  assert.equal(
    adminUsageQuerySchema.safeParse({ from: "2020-01-01T00:00:00Z" }).success,
    false,
  );
  assert.equal(
    adminUsageQuerySchema.safeParse({ attemptStatus: "bogus" }).success,
    false,
  );
  assert.equal(
    adminUsageFiltersSchema.safeParse(DEFAULT_USAGE_FILTERS).success,
    true,
  );
  assert.deepEqual(
    toUsageQuery({
      ...DEFAULT_USAGE_FILTERS,
      from: "2026-10-01",
      to: "2026-10-22",
      provider: " APX ",
    }),
    {
      from: "2026-10-01T00:00:00.000Z",
      to: "2026-10-22T23:59:59.999Z",
      provider: "APX",
    },
  );
});
test("preparation usage scope resolves ownership on the API and cannot claim another scope", () => {
  const usage = {
    preparationRunId: "run",
    runId: "run",
    invocationId: "physical",
    agentRole: "claim-author",
    provider: "APX",
    model: "claude-sonnet-4-6-free",
    attemptStatus: MODEL_ATTEMPT_STATUSES.OUTCOME_UNKNOWN,
    occurredAt: "2026-10-22T16:00:00Z",
  };
  assert.equal(billingLlmUsageReportSchema.safeParse(usage).success, true);
  assert.equal(
    billingLlmUsageReportSchema.safeParse({ ...usage, runId: "different" })
      .success,
    false,
  );
  assert.equal(
    billingLlmUsageReportSchema.safeParse({ ...usage, assessmentId: "other" })
      .success,
    false,
  );
  assert.equal(
    billingLlmUsageReportSchema.safeParse({
      ...usage,
      failureClass: "secret raw message",
    }).success,
    false,
  );
});
test("usage navigation follows existing Admin role boundary", () => {
  assert.ok(ADMIN_NAV_ITEMS.some((x) => x.href === "/admin/usage"));
  assert.equal(ADMIN_NAV_ITEMS.filter((x) => x.href === "/admin/legal-source-versions").length, 1);
  assert.equal(ADMIN_NAV_ITEMS.some((x) => x.href === "/admin/legal-sources"), false);
  assert.equal(ADMIN_NAV_ITEMS.some((x) => x.href === "/admin/compliance-rule-sets"), false);
  assert.equal(
    getAdminRouteRedirectPath({
      pathname: "/admin/usage",
      search: "",
      hasSession: true,
      userRole: AUTH_USER_ROLES.customer,
    }),
    "/workspace",
  );
  assert.equal(
    getAdminRouteRedirectPath({
      pathname: "/admin/usage",
      search: "",
      hasSession: true,
      userRole: AUTH_USER_ROLES.admin,
    }),
    null,
  );
});

 test("legal source version and document routes use the Legal Sources navigation section", () => {
  assert.equal(resolveAdminSection("/admin/legal-source-versions")?.href, "/admin/legal-source-versions");
  assert.equal(resolveAdminSection("/admin/legal-source-versions/version-1")?.href, "/admin/legal-source-versions");
  assert.equal(resolveAdminSection("/admin/legal-source-versions/version-1/documents/doc-1")?.href, "/admin/legal-source-versions");
  assert.equal(resolveAdminSection("/admin/compliance-rule-sets/history")?.href, "/admin/legal-source-versions");
  assert.equal(resolveAdminSection("/admin/overview")?.href, "/admin");
});

test("Admin usage defaults to twenty rows on initial load and filter reset", () => {
  assert.equal(adminUsageQuerySchema.parse({}).pageSize, 20);
  assert.equal(adminUsageQuerySchema.parse(toUsageQuery(DEFAULT_USAGE_FILTERS)).pageSize, 20);
});

test("filter modal initializes from applied scope without mutating the report query", () => {
  const query = adminUsageQuerySchema.parse({ from: "2026-12-01T10:00:00Z", to: "2026-12-04T10:00:00Z", model: "example-model", userId: "owner", userEmail: "qa-1@example.com", page: 2 });
  const draft = toUsageFilterDefaults(query);
  assert.equal(draft.from, "2026-12-01");
  assert.equal(draft.to, "2026-12-04");
  assert.equal(draft.model, "example-model");
  assert.equal(draft.userEmail, "qa-1@example.com");
  draft.model = "another-model";
  assert.equal(query.model, "example-model");
});

test("warning policy BFF rejects unauthenticated reads and writes", async () => {
  const route = await import("../src/app/api/admin/usage/alert-settings/route.ts");
  assert.equal((await route.GET(new NextRequest("http://localhost/api/admin/usage/alert-settings"))).status, 401);
  assert.equal((await route.PUT(new NextRequest("http://localhost/api/admin/usage/alert-settings", { method: "PUT" }))).status, 401);
});

test("Admin user filters use email rather than exposing opaque user or run IDs", async () => {
  const { USAGE_FILTER_FIELDS } = await import("../src/features/admin/config/admin-usage.config.ts");
  const query = adminUsageQuerySchema.parse({ userEmail: "  QA-1@Example.com  " });
  assert.equal("userEmail" in query ? query.userEmail : undefined, "qa-1@example.com");
  assert.equal((USAGE_FILTER_FIELDS as readonly string[]).includes("userId"), false);
  assert.equal((USAGE_FILTER_FIELDS as readonly string[]).includes("runId"), false);
  assert.equal((USAGE_FILTER_FIELDS as readonly string[]).includes("userEmail"), true);
});

// Cohort scope is normalized by the API contract and survives reopening the filter dialog.
test("email domain scope validates exact domains and restores the applied cohort", () => {
  const query = adminUsageQuerySchema.parse({ userEmailDomain: " Workspace.Example " });
  assert.equal(query.userEmailDomain, "workspace.example");
  assert.equal(toUsageFilterDefaults(query).userEmailDomain, "workspace.example");
  for (const domain of ["@workspace.example", "https://workspace.example", "*.example", "workspace", "bad domain.example"]) {
    assert.equal(adminUsageQuerySchema.safeParse({ userEmailDomain: domain }).success, false);
  }
});
