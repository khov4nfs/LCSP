import assert from "node:assert/strict";
import test from "node:test";
import { readUsageNavigation, usageNavigationUrl } from "../src/features/admin/utils/admin-usage-navigation.ts";
import { USAGE_CHART_METRICS, USAGE_DASHBOARD_TABS } from "../src/features/admin/config/admin-usage.config.ts";
import { USAGE_ANALYTICS_DIMENSIONS } from "@lcsp/contracts/billing";

test("navigation round trips selected task without discarding unrelated URL state", () => {
  const state={tab:USAGE_DASHBOARD_TABS.models,metric:USAGE_CHART_METRICS.tokens,modelGroup:USAGE_ANALYTICS_DIMENSIONS.FEATURE};
  const url=usageNavigationUrl("http://localhost/admin/usage?keep=yes#details",state);
  assert.deepEqual(readUsageNavigation(url.search),state);
  assert.equal(url.searchParams.get("keep"),"yes");
  assert.equal(url.hash,"#details");
  assert.equal(url.pathname,"/admin/usage");
});

test("unsupported URL state cannot create a new tab, metric or dimension", () => {
  assert.deepEqual(readUsageNavigation("?tab=UNSUPPORTED&metric=OTHER&group=INVALID"),readUsageNavigation(""));
});
