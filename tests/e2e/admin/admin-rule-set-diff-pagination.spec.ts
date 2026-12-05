import {
  RULE_SET_DIFF_CHANGE_KINDS as changeKinds,
  type RuleSetDiff,
} from "@lcsp/contracts/compliance-rule-set";
import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/admin-compliance-rule-set-result.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const versionId = fixture.ruleSet.ruleSetVersionId;
const resultUrl = `/admin/compliance-rule-sets/${versionId}`;

test("the comparison pages through matching changes and resets when the filter changes", async ({
  page,
  baseURL,
}) => {
  // Interleave two change kinds, each spanning more than twenty rows.
  const diff: RuleSetDiff = {
    baseRuleSetVersionId: "00000000-0000-4000-8000-000000000001",
    candidateRuleSetVersionId: versionId,
    added: 22,
    removed: 21,
    changed: 0,
    unchanged: 1,
    overlap: 1,
    entries: Array.from({ length: 43 }, (_, index) => ({
      assessmentRuleId: `DIFF-RULE-${index + 1}`,
      concept: `Rule change ${index + 1}`,
      kind: index % 2 === 0 ? changeKinds.ADDED : changeKinds.REMOVED,
      baseDigest: index % 2 === 0 ? null : "a".repeat(64),
      candidateDigest: index % 2 === 0 ? "b".repeat(64) : null,
    })),
  };
  await page.route(`**/api${resultUrl}`, (route) =>
    route.fulfill({ json: { ok: true, data: fixture } }),
  );
  await page.route(`**/api${resultUrl}/diff`, (route) =>
    route.fulfill({ json: { ok: true, data: diff } }),
  );
  await page.context().addCookies([
    { name: "lcsp_session", value: "billing-e2e-admin", url: baseURL },
    { name: "lcsp_locale", value: "en", url: baseURL },
  ]);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`${resultUrl}?compare=1`);

  const panel = page.getByTestId("rule-set-diff-panel");
  const rows = panel.getByTestId("diff-rule-row");
  const summary = panel.getByTestId("diff-summary").locator("dd");
  const next = panel.getByRole("button", { name: "Next", exact: true });
  const previous = panel.getByRole("button", { name: "Previous", exact: true });
  await expect(rows).toHaveCount(20);
  await expect(previous).toBeDisabled();
  await expect(panel.getByText("Page 1 of 3")).toBeVisible();
  await next.click();
  await expect(rows.first()).toContainText("Rule change 21");
  await next.click();
  await expect(rows).toHaveCount(3);
  await expect(next).toBeDisabled();
  await expect(panel.getByText("Page 3 of 3")).toBeVisible();
  await previous.click();
  await expect(panel.getByText("Page 2 of 3")).toBeVisible();
  await next.click();

  await panel.getByTestId("diff-filter-ADDED").click();
  await expect(panel.getByText("Page 1 of 2")).toBeVisible();
  await expect(rows).toHaveCount(20);
  await expect(rows.last()).toContainText("Rule change 39");
  await expect(summary).toHaveText(["22", "21", "0", "1"]);
  await next.click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Rule change 41");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );

  await panel.getByTestId("diff-filter-CHANGED").click();
  await expect(panel.getByText("No differences")).toBeVisible();
  await expect(next).toHaveCount(0);
});
