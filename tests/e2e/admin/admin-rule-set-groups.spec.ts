import { RULE_CATALOG_GROUP_IDS } from "@lcsp/contracts/assessment-domain";
import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

const result = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/admin-compliance-rule-set-result.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
// Exercise the detail route requested for grouped review with a predictable version payload.
const versionId = "f6972ee4-e900-4282-b56c-b93951504703";
const url = `/admin/compliance-rule-sets/${versionId}`;

test("the groups sidebar scrolls on desktop and mobile and supports keyboard selection", async ({
  page,
  baseURL,
}) => {
  // Fill every group so the sidebar must scroll on desktop and mobile.
  const [rule] = result.ruleSet.assessmentRules;
  const groupIds = Object.values(RULE_CATALOG_GROUP_IDS);
  await page.route(`**/api/admin/compliance-rule-sets/${versionId}`, (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          ...result,
          ruleSet: {
            ...result.ruleSet,
            ruleSetVersionId: versionId,
            assessmentRules: [
              ...groupIds.map((mainGroup, index) => ({
                ...rule,
                // Match production rule IDs that carry a source fingerprint.
                assessmentRuleId: `src-${String(index).padStart(64, "0")}:check-rule`,
                mainGroup,
              })),
              {
                ...rule,
                assessmentRuleId: "RULE-LEGACY",
                concept: "Legacy rule",
              },
            ],
          },
        },
      },
    }),
  );
  await page.context().addCookies([
    { name: "lcsp_session", value: "billing-e2e-admin", url: baseURL },
    { name: "lcsp_locale", value: "en", url: baseURL },
  ]);
  await page.setViewportSize({ width: 1440, height: 650 });
  // Saved group links should open the combined version page.
  await page.goto(`${url}/groups`);
  await expect(page).toHaveURL(url);

  const list = page.getByRole("tablist", { name: "Rules per group" });
  const consent = list.getByRole("tab", {
    name: "Consent and notice · Rules: 1",
  });
  const ungrouped = list.getByRole("tab", { name: "Ungrouped · Rules: 1" });
  const panel = page.getByRole("tabpanel", {
    name: "Consent and notice · Rules: 1",
  });
  // Base UI may still be unmounting the previous panel during a tab switch.
  const ungroupedPanel = page.getByRole("tabpanel", {
    name: "Ungrouped · Rules: 1",
  });
  await expect(consent).toHaveAttribute("aria-selected", "true");
  // The grouped review remains the first selected tab even when opening a saved groups link.
  await expect(
    page.getByRole("tab", { name: "Rules by group", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("tab", { name: "Changes from the previous version" }),
  ).toBeVisible();
  await expect(panel.getByText(rule.concept, { exact: true })).toBeVisible();
  const ruleRow = panel
    .locator("details")
    .filter({ hasText: rule.concept })
    .first();
  const ruleSummary = ruleRow.locator("summary");
  const limits = ruleRow.getByText("Limits", { exact: true });
  await expect(ruleSummary).toHaveText(rule.concept);
  await expect(limits).toBeHidden();
  await ruleSummary.click();
  await expect(limits).toBeVisible();
  await expect(ruleRow.locator("dt")).toHaveText([
    "Limits",
    "Investigation goals",
  ]);
  await expect(ruleRow.locator("li")).toHaveText([
    ...result.ruleSet.legalRequirements[0].qualifiers,
    ...rule.investigationGoals,
  ]);
  await ruleSummary.press("Enter");
  await expect(limits).toBeHidden();
  // Requirements supply limits inside a rule without rendering their own rows or review action.
  await expect(
    panel.getByText(result.ruleSet.legalRequirements[0].title, { exact: true }),
  ).toHaveCount(0);
  await expect(
    panel.getByRole("button", {
      name: "Compare source excerpts & prepared rules",
    }),
  ).toHaveCount(0);
  await expect(page.getByText("Legacy rule", { exact: true })).toHaveCount(0);
  await expect(list.getByRole("tab")).toHaveCount(groupIds.length + 1);
  const listOverflow = () =>
    list.evaluate((element) => element.scrollHeight - element.clientHeight);
  expect(await listOverflow()).toBeGreaterThan(0);
  const desktopList = (await list.boundingBox())!;
  const desktopPanel = (await panel.boundingBox())!;
  expect(desktopList.x + desktopList.width).toBeLessThan(desktopPanel.x);
  await list.hover();
  await page.mouse.wheel(0, 250);
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);

  await consent.focus();
  await consent.press("End");
  await expect(ungrouped).toBeFocused();
  await ungrouped.press("Enter");
  await expect(
    ungroupedPanel.getByText("Legacy rule", { exact: true }),
  ).toBeVisible();

  await page.setViewportSize({ width: 360, height: 800 });
  await consent.click();
  await expect(panel.getByText(rule.concept, { exact: true })).toBeVisible();
  expect(await listOverflow()).toBeGreaterThan(0);
  const mobileList = (await list.boundingBox())!;
  const mobilePanel = (await panel.boundingBox())!;
  expect(mobileList.y + mobileList.height).toBeLessThan(mobilePanel.y);
  expect(mobilePanel.x + mobilePanel.width).toBeLessThanOrEqual(360);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
});
