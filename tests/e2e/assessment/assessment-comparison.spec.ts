import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import {
  assessmentComparisonSchema,
  COMPARISON_SNAPSHOT_SOURCES,
  RULE_COMPARISON_VERDICTS,
  RULE_TRANSITIONS,
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
} from "@lcsp/contracts/assessment-domain";
import { RULE_DECISION_CRITERION_OUTCOMES } from "@lcsp/contracts/assessment";
import { assessmentFinalReportV3Schema } from "@lcsp/contracts/assessment-report";
// Use the emitted ESM extension so the root NodeNext typecheck resolves the fixture.
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

const fixture = assessmentComparisonSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../../../apps/web/src/public/assets/mocks/assessment-comparison.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);
const baseId = fixture.base.assessmentId;
const targetId = fixture.target.assessmentId;
const route = "/assessments/" + baseId + "/compare/" + targetId;
const api = "**/api/assessments/" + baseId + "/comparison/" + targetId;
const catalogGroup = RULE_CATALOG_GROUP_IDS.AUDIT_TRACEABILITY_ACCOUNTABILITY;
const catalogLabel = RULE_CATALOG_GROUP_DEFINITIONS[catalogGroup].nameEn;

test.beforeEach(async ({ page }) => {
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.customer);
});

test("renders the report comparison on mobile, keeps split members together and downloads JSON", async ({
  page,
}) => {
  // Windows can cold-compile the workspace page and BFF routes separately.
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 360, height: 740 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const warmed = await page.request.get(
    "/api/assessments/" + baseId + "/comparison/" + targetId,
  );
  expect(warmed.ok()).toBe(true);
  // Put enough ordinary rules in one catalog group to exercise that group's pagination.
  await page.route(api, (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          ...fixture,
          rules: fixture.rules.map((rule) =>
            rule.lineageGroupId ? rule : { ...rule, mainGroup: catalogGroup },
          ),
        },
      },
    }),
  );
  await page.goto(route);
  await expect(
    page.getByRole("heading", { name: "Assessment comparison" }),
  ).toBeVisible();
  await expect(page.getByText("60%", { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText("80%", { exact: true })).toBeVisible();
  await expect(
    page.getByText("The assessments use different rule sets."),
  ).toBeVisible();
  await expect(
    page.getByText("Rule links awaiting administrator review: 1."),
  ).toBeAttached();
  await page.getByRole("button", { name: /Ungrouped/ }).click();
  const split = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading", { name: "Rule split" }) })
    .last();
  await expect(
    split.getByText("Combined logging control", { exact: false }),
  ).toBeAttached();
  await expect(
    split.getByText("Infrastructure logging control", { exact: false }),
  ).toBeAttached();
  await page
    .getByRole("button", {
      name: new RegExp(catalogLabel),
    })
    .click();
  await expect(page.getByText("Control 30", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(page.getByText("Control 30", { exact: true })).toBeAttached();
  const frame = page.locator('[data-surface="assessment-workspace"]').first();
  expect(
    await frame.evaluate((node) => ({
      scrolls: node.scrollHeight > node.clientHeight,
      fits: node.scrollWidth <= node.clientWidth,
    })),
  ).toEqual({ scrolls: true, fits: true });
  const downloaded = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download JSON" }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe("comparison.json");
  expect(
    assessmentComparisonSchema.parse(
      JSON.parse(readFileSync((await file.path())!, "utf8")),
    ).comparisonDigest,
  ).toBe(fixture.comparisonDigest);
  expect(errors).toEqual([]);
});

test("opens a grouped rule in the sidebar workspace and aligns both reports", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const report = assessmentFinalReportV3Schema.parse(
    JSON.parse(
      readFileSync(
        new URL(
          "../../../apps/web/src/public/assets/mocks/assessment-comparison-report.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
  // Distinct rationales for the same rule expose any cross-version mix-up.
  const comparison = {
    ...fixture,
    rules: fixture.rules.map((rule) =>
      rule.previousRuleId === "control-0"
        ? {
            ...rule,
            previousRuleId: report.ruleDetails[0].assessmentRuleId,
            currentRuleId: report.ruleDetails[0].assessmentRuleId,
            mainGroup: catalogGroup,
          }
        : rule.concept === "Control 2"
          ? { ...rule, mainGroup: catalogGroup }
          : rule,
    ),
  };
  await page.route(api, (route) =>
    route.fulfill({ json: { ok: true, data: comparison } }),
  );
  const requests: string[] = [];
  const targetRationale = "Retention is enforced by the updated purge job.";
  for (const [side, rationale] of [
    [comparison.base, "Retention relies on the earlier cleanup job."],
    // This side deliberately wraps across many more lines than the base.
    [comparison.target, targetRationale.repeat(12)],
  ] as const) {
    const artifactPath = `/api/assessments/${side.assessmentId}/artifacts/${side.reportArtifactId}/report`;
    const data = structuredClone(report);
    data.assessmentId = side.assessmentId;
    data.artifactId = side.reportArtifactId!;
    data.ruleDetails[0].decision.rationale = rationale;
    await page.route(`**${artifactPath}`, (route) => {
      requests.push(artifactPath);
      return route.fulfill({ json: { ok: true, data } });
    });
  }
  await page.goto(route);
  const control = page.getByRole("button", { name: "Control 1", exact: true });
  await expect(control).toBeHidden();
  await page
    .getByRole("button", {
      name: new RegExp(catalogLabel),
    })
    .click();
  expect(requests).toHaveLength(0);
  await control.click();
  const detail = page.getByRole("article", { name: "Control 1" });
  // The first group card and detail panel start at the same vertical position on desktop.
  const sidebar = page.locator('[data-slot="comparison-rule-sidebar"]');
  const firstGroup = sidebar.locator('[data-slot="collapsible"]').first();
  const groupBox = await firstGroup.boundingBox();
  const detailBox = await detail.boundingBox();
  expect(Math.abs(groupBox!.y - detailBox!.y)).toBeLessThanOrEqual(1);
  await expect(control).toHaveAttribute("aria-current", "true");
  await expect(page).toHaveURL(/rule=after%3A/);
  await expect(
    detail.getByText("Retention relies on the earlier cleanup job."),
  ).toBeVisible();
  await expect(detail.getByText(targetRationale.repeat(12))).toBeVisible();
  await expect(detail.getByText("Data Protection Decree · art-1")).toHaveCount(
    2,
  );
  await expect(
    detail.getByText("apps/api/src/retention/purge.ts:10-42"),
  ).toHaveCount(2);
  // React development mode can restart an aborted fetch, but must use exactly these two source pins.
  expect(new Set(requests)).toEqual(
    new Set(
      [comparison.base, comparison.target].map(
        (side) =>
          `/api/assessments/${side.assessmentId}/artifacts/${side.reportArtifactId}/report`,
      ),
    ),
  );
  for (const name of [
    "Decision rationale",
    "Criterion results",
    "Evidence",
    "Legal citations",
  ]) {
    const section = detail.getByRole("region", { name, exact: true });
    const before = await section
      .getByRole("group", { name: "Previous assessment" })
      .boundingBox();
    const after = await section
      .getByRole("group", { name: "Current assessment" })
      .boundingBox();
    expect(before?.y).toBe(after?.y);
    expect(before?.height).toBe(after?.height);
    expect(before!.x).toBeLessThan(after!.x);
  }
  await page.reload();
  await expect(detail).toBeVisible();
  await expect(control).toHaveAttribute("aria-current", "true");
  const nextRule = page.getByRole("button", { name: "Control 2", exact: true });
  await nextRule.click();
  await expect(page.getByRole("article", { name: "Control 2" })).toBeVisible();
  await expect(nextRule).toHaveAttribute("aria-current", "true");
  await page.goBack();
  await expect(detail).toBeVisible();
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(control).toBeHidden();
  expect(
    await detail.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await detail.getByRole("button", { name: "Back to rules" }).click();
  await expect(detail).toBeHidden();
  await expect(control).toBeFocused();
  // A mobile round trip restores the workspace offset as well as keyboard focus.
  const frame = page.locator('[data-surface="assessment-workspace"]');
  const listScrollTop = await frame.evaluate((node) => node.scrollTop);
  await control.click();
  await detail.getByRole("button", { name: "Back to rules" }).click();
  await expect
    .poll(() => frame.evaluate((node) => node.scrollTop))
    .toBe(listScrollTop);
});

test("compares changed criterion outcomes before either report is published", async ({
  page,
}) => {
  const report = assessmentFinalReportV3Schema.parse(
    JSON.parse(
      readFileSync(
        new URL(
          "../../../apps/web/src/public/assets/mocks/assessment-comparison-report.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
  const rule = report.ruleDetails[0];
  const previousDecisionId = report.ruleDetails[0].decisionId;
  const currentDecisionId = report.artifactId;
  const livePins = {
    reportArtifactId: null,
    reportDigest: null,
    snapshotSource: COMPARISON_SNAPSHOT_SOURCES.LIVE_DECISIONS,
  };
  // Use distinct exact decision pins while preserving a shared rule identity.
  const live = assessmentComparisonSchema.parse({
    ...fixture,
    isProvisional: true,
    base: { ...fixture.base, ...livePins },
    target: { ...fixture.target, ...livePins },
    rules: fixture.rules.map((row) =>
      row.previousRuleId === "control-0"
        ? {
            ...row,
            previousDecisionId,
            currentDecisionId,
            previousVerdict: RULE_COMPARISON_VERDICTS.NON_COMPLIANT,
            currentVerdict: RULE_COMPARISON_VERDICTS.COMPLIANT,
            transition: RULE_TRANSITIONS.IMPROVED,
            mainGroup: catalogGroup,
          }
        : row,
    ),
  });
  await page.route(api, (route) =>
    route.fulfill({ json: { ok: true, data: live } }),
  );
  const requests: string[] = [];
  for (const [side, decisionId, rationale, outcome] of [
    [
      live.base,
      previousDecisionId,
      "The earlier decision records the existing control.",
      RULE_DECISION_CRITERION_OUTCOMES.NOT_MET,
    ],
    [
      live.target,
      currentDecisionId,
      "The updated decision records the revised control.",
      RULE_DECISION_CRITERION_OUTCOMES.MET,
    ],
  ] as const) {
    await page.route(
      `**/api/assessments/${side.assessmentId}/comparison-decisions/${decisionId}`,
      (route) => {
        requests.push(decisionId);
        return route.fulfill({
          json: {
            ok: true,
            data: {
              assessmentId: side.assessmentId,
              assessmentRuleId: "control-0",
              decisionId,
              concept: rule.concept,
              legalIntent: rule.legalIntent,
              applicabilityGuidance: rule.applicabilityGuidance,
              rationale,
              requirements: report.legalRequirements.map(
                ({ proposition }) => proposition,
              ),
              findings: [],
              criteria: rule.criteria.map(({ criterionId, statement }) => ({
                criterionId,
                statement,
                outcome,
                rationale:
                  rule.criteriaDecisions.find(
                    (criterion) => criterion.criterionId === criterionId,
                  )?.rationale ?? "",
                missingInformation: null,
              })),
              evidence: [],
              legalReferences: rule.sourceRefs.map(
                ({ documentId, locator }) => ({ documentId, locator }),
              ),
            },
          },
        });
      },
    );
  }
  await page.goto(route);
  await page
    .getByRole("button", { name: new RegExp(catalogLabel) })
    .click({ timeout: 15_000 });
  expect(requests).toHaveLength(0);
  await page.getByRole("button", { name: "Control 1", exact: true }).click();
  const dialog = page.getByRole("article", { name: "Control 1" });
  await expect(dialog.getByText("Changed", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Not met", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Met", { exact: true })).toBeVisible();
  // The rule's static text stays available without preceding the execution results.
  await expect(
    dialog.getByText(rule.legalIntent, { exact: true }),
  ).toBeHidden();
  await dialog
    .getByRole("button", { name: "Rule", exact: true })
    .first()
    .click();
  await expect(
    dialog.getByText(rule.legalIntent, { exact: true }).first(),
  ).toBeVisible();
  await expect(
    dialog.getByText(rule.legalIntent, { exact: true }).last(),
  ).toBeVisible();
  await expect(
    dialog.getByText("The earlier decision records the existing control."),
  ).toBeVisible();
  await expect(
    dialog.getByText("The updated decision records the revised control."),
  ).toBeVisible();
  expect(new Set(requests)).toEqual(
    new Set([previousDecisionId, currentDecisionId]),
  );
});

test("omits the different-scope notice for a same-version equivalent comparison", async ({
  page,
}) => {
  const same = structuredClone(fixture);
  same.target.ruleSetVersionId = same.base.ruleSetVersionId;
  same.target.ruleSetVersion = same.base.ruleSetVersion;
  same.target.ruleSetDigest = same.base.ruleSetDigest;
  same.scope = {
    equivalent: true,
    sameRuleSet: true,
    onlyInBaseScope: [],
    onlyInTargetScope: [],
  };
  same.lineage.pendingReviewCount = 0;
  await page.route(api, (r) => r.fulfill({ json: { ok: true, data: same } }));
  await page.goto(route);
  // The dev server may have to compile the page and its client data before showing results.
  await expect(page.getByText("80%", { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    page.getByRole("heading", { name: "Comparison scope" }),
  ).toHaveCount(0);
});
