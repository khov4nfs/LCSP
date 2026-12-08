import {
  RULE_SET_DIFF_CHANGE_KINDS as changeKinds,
  type RuleSetDiff,
} from "@lcsp/contracts/compliance-rule-set";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
} from "@lcsp/contracts/assessment-domain";
import { ARTIFACT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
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

test("the comparison groups matching changes and pages through them", async ({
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
    unchanged: 0,
    overlap: 0,
    entries: Array.from({ length: 43 }, (_, index) => ({
      assessmentRuleId: `src-${String(index).padStart(64, "0")}:change-rule`,
      concept: `Rule change ${index + 1}`,
      kind: index % 2 === 0 ? changeKinds.ADDED : changeKinds.REMOVED,
      // Removed rules have a group that appears only in the predecessor. The last added rule is ungrouped.
      mainGroup:
        index === 42
          ? undefined
          : index % 2 === 0
            ? RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE
            : RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS,
      baseDigest: index % 2 === 0 ? null : "a".repeat(64),
      candidateDigest: index % 2 === 0 ? "b".repeat(64) : null,
    })),
  };
  // Give the first added and removed rows distinct detail data in their owning versions.
  const [rule] = fixture.ruleSet.assessmentRules;
  const [requirement] = fixture.ruleSet.legalRequirements;
  const candidate = {
    ...fixture,
    ruleSet: {
      ...fixture.ruleSet,
      assessmentRules: [
        {
          ...rule,
          assessmentRuleId: diff.entries[0].assessmentRuleId,
          investigationGoals: ["Inspect the new consent workflow."],
        },
      ],
    },
  };
  const predecessor = {
    ...fixture,
    ruleSet: {
      ...fixture.ruleSet,
      ruleSetVersionId: diff.baseRuleSetVersionId,
      lifecycleState: ARTIFACT_LIFECYCLE_STATES.SUPERSEDED,
      legalRequirements: [
        { ...requirement, qualifiers: ["Historical request deadline."] },
      ],
      assessmentRules: [
        {
          ...rule,
          assessmentRuleId: diff.entries[1].assessmentRuleId,
          investigationGoals: ["Inspect the original request workflow."],
        },
      ],
    },
  };
  let predecessorReads = 0;
  await page.route(`**/api${resultUrl}`, (route) =>
    route.fulfill({ json: { ok: true, data: candidate } }),
  );
  await page.route(
    `**/api/admin/compliance-rule-sets/${diff.baseRuleSetVersionId}`,
    (route) => {
      predecessorReads += 1;
      return route.fulfill({ json: { ok: true, data: predecessor } });
    },
  );
  await page.route(`**/api${resultUrl}/diff`, (route) =>
    route.fulfill({ json: { ok: true, data: diff } }),
  );
  await page.context().addCookies([
    { name: "lcsp_session", value: "billing-e2e-admin", url: baseURL },
    { name: "lcsp_locale", value: "en", url: baseURL },
  ]);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(resultUrl);

  // Open the second review tab with the keyboard on a narrow screen.
  const groupsTab = page.getByRole("tab", {
    name: "Rules by group",
    exact: true,
  });
  const diffTab = page.getByRole("tab", {
    name: "Changes from the previous version",
  });
  const panel = page.getByTestId("rule-set-diff-panel");
  await expect(groupsTab).toHaveAttribute("aria-selected", "true");
  await expect(panel).toHaveCount(0);
  await diffTab.press("Enter");
  await expect(diffTab).toHaveAttribute("aria-selected", "true");
  const rows = panel.getByTestId("diff-rule-row");
  const summary = panel.getByTestId("diff-summary").locator("dd");
  const next = panel.getByRole("button", { name: "Next", exact: true });
  const previous = panel.getByRole("button", { name: "Previous", exact: true });
  await expect(rows).toHaveCount(20);
  const consentGroup = RULE_CATALOG_GROUP_DEFINITIONS.CONSENT_AND_NOTICE.nameEn;
  const rightsGroup = RULE_CATALOG_GROUP_DEFINITIONS.DATA_SUBJECT_RIGHTS.nameEn;
  // The comparison uses the same vertical group navigation and count badges as grouped review.
  const groupList = panel.getByRole("tablist", { name: "Changes by group" });
  const consentTab = groupList.getByRole("tab", {
    name: `${consentGroup} · Changes: 21`,
  });
  const rightsTab = groupList.getByRole("tab", {
    name: `${rightsGroup} · Changes: 21`,
  });
  const ungroupedTab = groupList.getByRole("tab", {
    name: "Ungrouped · Changes: 1",
  });
  await expect(groupList).toHaveAttribute("aria-orientation", "vertical");
  await expect(groupList.getByRole("tab", { name: /All groups/ })).toHaveCount(
    0,
  );
  await expect(consentTab).toHaveAttribute("aria-selected", "true");
  const mobileList = (await groupList.boundingBox())!;
  const mobilePanel = (await panel.getByRole("tabpanel").boundingBox())!;
  expect(mobileList.y + mobileList.height).toBeLessThan(mobilePanel.y);
  // Pages are scoped to the selected group.
  await expect(
    panel.getByRole("heading", { name: consentGroup }),
  ).toBeVisible();
  await expect(panel.getByRole("heading", { name: rightsGroup })).toHaveCount(
    0,
  );
  // With zero shared rules, the comparison starts directly with the summary and changes.
  await expect(panel.getByTestId("diff-zero-overlap")).toHaveCount(0);
  // The user's rule names remain visible without source-prefixed identifiers.
  await expect(rows.first()).toContainText("Rule change 1");
  const addedDetails = rows.first().locator("summary");
  await expect(
    rows.first().getByText("Inspect the new consent workflow."),
  ).toBeHidden();
  await addedDetails.click();
  await expect(
    rows.first().getByText("Inspect the new consent workflow."),
  ).toBeVisible();
  await addedDetails.press("Enter");
  await expect(
    rows.first().getByText("Inspect the new consent workflow."),
  ).toBeHidden();
  await expect(panel.getByText(/src-[0-9a-f]{64}:change-rule/)).toHaveCount(0);
  await expect(previous).toBeDisabled();
  await expect(panel.getByText("Page 1 of 2")).toBeVisible();
  await next.click();
  await expect(rows.first()).toContainText("Rule change 41");
  await expect(rows).toHaveCount(1);
  await expect(panel.getByRole("heading")).toHaveText([consentGroup]);
  await expect(next).toBeDisabled();
  await expect(panel.getByText("Page 2 of 2")).toBeVisible();
  await previous.click();
  await expect(panel.getByText("Page 1 of 2")).toBeVisible();
  await next.click();

  await panel.getByTestId("diff-filter-ADDED").click();
  await expect(panel.getByText("Page 1 of 2")).toBeVisible();
  await expect(rows).toHaveCount(20);
  await expect(rows.last()).toContainText("Rule change 39");
  await expect(summary).toHaveText(["22", "21", "0", "0"]);
  await next.click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Rule change 41");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );

  await panel.getByTestId("diff-filter-CHANGED").click();
  await expect(panel.getByText("No differences")).toBeVisible();
  await expect(next).toHaveCount(0);

  // A group from the predecessor is selectable and combines with the change-kind filter.
  await rightsTab.press("Enter");
  await expect(rightsTab).toHaveAttribute("aria-selected", "true");
  await expect(panel.getByText("No differences")).toBeVisible();
  await panel.getByTestId("diff-filter-REMOVED").click();
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toContainText("Rule change 2");
  await expect(panel.getByText("Page 1 of 2")).toBeVisible();
  expect(predecessorReads).toBe(0);
  await rows.first().locator("summary").press("Enter");
  await expect(
    rows.first().getByText("Historical request deadline."),
  ).toBeVisible();
  await expect(
    rows.first().getByText("Inspect the original request workflow."),
  ).toBeVisible();
  expect(predecessorReads).toBe(1);

  // Preserve the selected comparison group when returning from grouped review.
  await page.setViewportSize({ width: 1440, height: 900 });
  await groupsTab.click();
  await expect(panel).toBeHidden();
  await diffTab.click();
  await expect(rightsTab).toHaveAttribute("aria-selected", "true");
  const desktopList = (await groupList.boundingBox())!;
  const desktopPanel = (await panel.getByRole("tabpanel").boundingBox())!;
  expect(desktopList.x + desktopList.width).toBeLessThan(desktopPanel.x);
  await ungroupedTab.click();
  await panel.getByTestId("diff-filter-ADDED").click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Rule change 43");

  await page.goto(`${resultUrl}?compare=1`);
  await expect(diffTab).toHaveAttribute("aria-selected", "true");
  await expect(rows).toHaveCount(20);
});
