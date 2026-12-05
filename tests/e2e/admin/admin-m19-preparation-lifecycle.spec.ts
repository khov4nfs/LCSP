import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { RULE_CATALOG_GROUP_IDS } from "@lcsp/contracts/assessment-domain";
import {
  AGENT_EXECUTION_STATES,
  ARTIFACT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";
import {
  RULE_SET_PREPARATION_FAILURE_REASONS,
  RULE_SET_PREPARATION_REFUSAL_REASONS,
  RULE_SET_REACTIVATION_REASONS,
} from "@lcsp/contracts/compliance-rule-set";
import { enPages, viPages } from "@lcsp/i18n";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

const prepFixture = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/admin-rule-set-preparation.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

const catalogFixture = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/legal-rule-catalog.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

const m19Fixture = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/admin/m19-preparation-lifecycle.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

const { versionDraft: sourceVersion } = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/legal-source-management.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

test.beforeEach(async ({ page }) => {
  // The catalog now waits for its pinned source document before querying rules.
  // Serve that dependency explicitly; never enable import against an unscoped catalog.
  await page.route(/\/api\/admin\/legal-source-versions\/[^/?]+$/, (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          ...sourceVersion,
          id: new URL(route.request().url()).pathname.split("/").at(-1),
          documents: [
            {
              ...sourceVersion.documents[2],
              documentId:
                catalogFixture.rules[0].citationLocatorRefs[0].documentId,
            },
          ],
        },
      },
    }),
  );
});

const en = enPages.complianceRuleSets;
const enCat = enPages.legalRuleCatalog;
const vi = viPages.complianceRuleSets;

test("M19 lifecycle: filters historical rule sets, enforces reactivation attestation, and records verified receipt (52, 112, 113, 115)", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on("pageerror", (error) => consoleErrors.push(error.message));

  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);

  let reactivateCalls = 0;
  let capturedBody: Record<string, unknown> | null = null;
  // Publication suffixes can repeat across sources, but the displayed history sequence is global.
  const active = {
    ...prepFixture.activeRuleSet,
    version: "legal-library.v5.p1",
    legalSourceVersion: "legal-library.v5",
    versionNumber: 2,
  };
  const previous = {
    ...m19Fixture.supersededRuleSet,
    version: "legal-library.v4.p1",
    legalSourceVersion: "legal-library.v4",
    versionNumber: 1,
  };
  let historyState = {
    preparation: {
      ...prepFixture.clean.preparation,
      activeRuleSetVersionId: prepFixture.activeRuleSet.ruleSetVersionId,
      canStart: false,
      canReplace: true,
      refusalReason:
        RULE_SET_PREPARATION_REFUSAL_REASONS.ACTIVE_RULE_SET_EXISTS,
      currentRun: null,
    },
    ruleSets: [active, previous],
    preparations: [
      {
        ...m19Fixture.samplePreparationRun,
        executionState: AGENT_EXECUTION_STATES.FAILED,
        failureReason: RULE_SET_PREPARATION_FAILURE_REASONS.MODEL_ERROR,
        retryable: true,
        resumable: true,
      },
    ],
  };

  await page.route("**/api/admin/compliance-rule-sets", (route) =>
    route.fulfill({ json: { ok: true, data: historyState } }),
  );
  await page.route("**/api/admin/legal-rule-catalog", (route) =>
    route.fulfill({ json: { ok: true, data: [catalogFixture.catalog] } }),
  );
  await page.route(
    `**/api/admin/legal-rule-catalog/${catalogFixture.catalog.id}/rules**`,
    (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: {
            catalogVersionId: catalogFixture.catalog.id,
            catalogVersion: catalogFixture.catalog.version,
            catalogRevision: catalogFixture.catalog.revision,
            legalSourceVersionId: catalogFixture.catalog.legalSourceVersionId,
            total: catalogFixture.rules.length,
            eligibleTotal: catalogFixture.rules.length,
            page: 1,
            limit: 50,
            items: catalogFixture.rules,
          },
        },
      }),
  );
  await page.route(
    `**/api/admin/compliance-rule-sets/${m19Fixture.supersededRuleSet.ruleSetVersionId}/reactivate`,
    async (route) => {
      reactivateCalls += 1;
      capturedBody = route.request().postDataJSON() as Record<string, unknown>;
      historyState = {
        ...historyState,
        preparation: {
          ...historyState.preparation,
          activeRuleSetVersionId: m19Fixture.supersededRuleSet.ruleSetVersionId,
        },
        ruleSets: [
          {
            ...previous,
            lifecycleState: ARTIFACT_LIFECYCLE_STATES.ACTIVE,
            supersededAt: null,
          },
          {
            ...active,
            lifecycleState: ARTIFACT_LIFECYCLE_STATES.SUPERSEDED,
            supersededAt: "2026-10-15T08:00:00.000Z",
          },
        ],
      };
      await route.fulfill({
        json: { ok: true, data: m19Fixture.reactivationReceipt },
      });
    },
  );

  await page.goto("/admin/compliance-rule-sets");
  const activeCard = page.locator(
    `[data-compliance-rule-set-active="${active.ruleSetVersionId}"]`,
  );
  await expect(activeCard.getByText("Version 2", { exact: true })).toHaveCount(
    1,
  );
  await expect(
    activeCard.getByText("Version 5", { exact: true }),
  ).toBeVisible();
  await expect(
    activeCard.getByText(active.ruleSetDigest, { exact: true }),
  ).toHaveCount(0);
  await page.getByLabel(en.versionFilters.searchPlaceholder).fill("Version 1");
  const reactivate = page.getByTestId(
    `reactivate-rule-set-${m19Fixture.supersededRuleSet.ruleSetVersionId}`,
  );
  const resultLink = page
    .getByRole("row")
    .filter({ has: reactivate })
    .getByRole("link", { name: en.viewResult });
  const detailHref = `/admin/compliance-rule-sets/${m19Fixture.supersededRuleSet.ruleSetVersionId}`;
  await expect(reactivate).toBeVisible();
  // Both actions use square, icon-only controls while retaining accessible names.
  await expect(resultLink).toHaveAttribute("href", detailHref);
  await expect(resultLink).toHaveText("");
  await expect(reactivate).toHaveText("");
  await expect(reactivate).toHaveAccessibleName(en.reactivation.action);
  const desktopView = (await resultLink.boundingBox())!;
  const desktopReactivate = (await reactivate.boundingBox())!;
  expect(desktopView.width).toBeCloseTo(desktopView.height);
  expect(desktopReactivate.width).toBeCloseTo(desktopReactivate.height);
  expect(desktopView.height).toBeCloseTo(desktopReactivate.height);
  expect(desktopView.y).toBeCloseTo(desktopReactivate.y);
  const tooltip = page.locator('[data-slot="tooltip-content"]');
  await resultLink.hover();
  await expect(tooltip.filter({ hasText: en.viewResult })).toBeVisible();
  await reactivate.focus();
  await expect(
    tooltip.filter({ hasText: en.reactivation.action }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 360, height: 800 });
  await resultLink.scrollIntoViewIfNeeded();
  await expect(resultLink).toBeInViewport();
  await reactivate.scrollIntoViewIfNeeded();
  await expect(reactivate).toBeInViewport();
  const mobileView = (await resultLink.boundingBox())!;
  const mobileReactivate = (await reactivate.boundingBox())!;
  expect(mobileView.y).toBeLessThan(mobileReactivate.y);
  expect(mobileView.width).toBeCloseTo(mobileReactivate.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
  await page.setViewportSize({ width: 1440, height: 900 });

  await reactivate.click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(en.reactivation.title)).toBeVisible();
  await dialog.getByTestId("confirm-rule-set-reactivation").click();
  await expect(
    dialog.getByText(en.reactivation.errors.confirmationRequired),
  ).toBeVisible();
  expect(reactivateCalls).toBe(0);

  await dialog.getByRole("checkbox").check();
  await dialog.getByTestId("confirm-rule-set-reactivation").click();
  await expect(
    dialog.getByTestId("rule-set-reactivation-receipt"),
  ).toBeVisible();
  expect(reactivateCalls).toBe(1);
  expect(capturedBody?.reason).toBe(
    RULE_SET_REACTIVATION_REASONS.SEMANTIC_AUTHORITY_CONTAINMENT,
  );
  expect(capturedBody?.expectedActiveRuleSetVersionId).toBe(
    prepFixture.activeRuleSet.ruleSetVersionId,
  );

  await dialog
    .getByRole("button", { name: en.reactivation.backToRuleSets, exact: true })
    .click();
  await page.getByTestId("compliance-view-tab-recovery").click();
  await expect(
    page.getByText(en.recovery.latestRunLabel, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: en.recovery.resumeRun, exact: true }),
  ).toBeVisible();
  expect(consoleErrors).toEqual([]);
});

test("M19 workflow: JSON dry-run check -> stale reset -> import -> explicit activation & VN copy (94, 97, 114, 116)", async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on("pageerror", (error) => consoleErrors.push(error.message));

  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);

  const ruleId = catalogFixture.rules[0].id as string;
  const resultId = "36900000-0000-4000-8000-000000000501";
  const batchId = "66666666-6666-4666-8666-666666666602";
  const dryRunFlags: boolean[] = [];
  let activateCalls = 0;

  await page.route("**/api/admin/compliance-rule-sets", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          ...prepFixture.clean,
          ruleSets: [prepFixture.activeRuleSet],
        },
      },
    }),
  );
  await page.route("**/api/admin/legal-rule-catalog", (route) =>
    route.fulfill({ json: { ok: true, data: [catalogFixture.catalog] } }),
  );
  await page.route(
    `**/api/admin/legal-rule-catalog/${catalogFixture.catalog.id}/rules**`,
    (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: {
            catalogVersionId: catalogFixture.catalog.id,
            catalogVersion: catalogFixture.catalog.version,
            catalogRevision: catalogFixture.catalog.revision,
            legalSourceVersionId: catalogFixture.catalog.legalSourceVersionId,
            total: catalogFixture.rules.length,
            eligibleTotal: catalogFixture.rules.length,
            page: 1,
            limit: 50,
            items: catalogFixture.rules,
          },
        },
      }),
  );
  await page.route(
    `**/api/admin/legal-rule-catalog/${catalogFixture.catalog.id}/assessment-rules/import`,
    async (route) => {
      const payload = route.request().postDataJSON() as { dryRun?: boolean };
      const dryRun = payload.dryRun === true;
      dryRunFlags.push(dryRun);
      await route.fulfill({
        json: {
          ok: true,
          data: {
            catalogVersionId: catalogFixture.catalog.id,
            catalogRevision: dryRun ? 1 : 2,
            legalSourceVersionId: catalogFixture.catalog.legalSourceVersionId,
            dryRun,
            imported: [
              {
                ruleId,
                resultId: dryRun ? null : resultId,
                revision: 1,
                assessmentRuleCount: 1,
                replayed: false,
              },
            ],
            excludedItems: [],
            unmatched: [],
          },
        },
      });
    },
  );
  // Confirmation stays disabled until the pinned selection's preview is ready.
  await page.route("**/assessment-rules/activation-preview", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          activeRuleSetVersionId: prepFixture.activeRuleSet.ruleSetVersionId,
          removedCount: 0,
          requiresAcknowledgement: false,
          diff: {
            baseRuleSetVersionId: prepFixture.activeRuleSet.ruleSetVersionId,
            candidateRuleSetVersionId: null,
            added: 0,
            removed: 0,
            changed: 0,
            unchanged: 0,
            overlap: 0,
            entries: [],
          },
        },
      },
    }),
  );
  await page.route(
    `**/api/admin/legal-rule-catalog/${catalogFixture.catalog.id}/assessment-rules/activate`,
    async (route) => {
      activateCalls += 1;
      await route.fulfill({
        json: {
          ok: true,
          data: {
            activationRecordId: "99999999-9999-4999-8999-999999999911",
            ruleSetVersionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            version: "2026.11.p1",
            assessmentRuleCount: 1,
            selectedResultCount: 1,
            previousActiveRuleSetVersionId:
              prepFixture.activeRuleSet.ruleSetVersionId,
            replayed: false,
          },
        },
      });
    },
  );
  await page.route(
    `**/api/admin/legal-rule-catalog/rules/${ruleId}/results**`,
    (route) =>
      route.fulfill({
        json: { ok: true, data: m19Fixture.ruleResultHistory },
      }),
  );
  await page.route(
    `**/api/admin/legal-rule-catalog/preparations/${batchId}`,
    (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: {
            id: batchId,
            selectionId: "77777777-7777-4777-8777-777777777711",
            requestedBy: "admin@example.com",
            createdAt: "2026-10-14T03:00:00.000Z",
            scope: {
              catalogVersionId: catalogFixture.catalog.id,
              expectedRevision: 1,
              mode: "EXPLICIT",
              filters: { search: "" },
              ruleIds: [ruleId],
            },
            selected: 1,
            prepared: 1,
            failed: 0,
            skipped: 0,
            complete: true,
            items: [
              {
                ruleId,
                resultId,
                skipped: false,
                legalRuleId: "LR001",
                title: "Notice rule 1",
                revision: 2,
                preparationRunId: "55555555-5555-4555-8555-555555555502",
                executionState: AGENT_EXECUTION_STATES.SUCCEEDED,
                failureCode: null,
                output: null,
              },
            ],
            ruleSet: {
              legalRequirements: [],
              assessmentRules: [],
              contextRelations: [],
            },
          },
        },
      }),
  );

  await page.goto("/admin/compliance-rule-sets");
  await page.getByTestId("compliance-view-tab-prepare").click();
  await expect(
    page.getByRole("button", { name: enCat.scopeAuthAction, exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: enCat.catalog, exact: true }).click();
  await page
    .getByRole("menuitem", { name: enCat.importAssessmentRules, exact: true })
    .click();

  const importDoc = {
    schemaVersion: 1,
    catalogVersionId: catalogFixture.catalog.id,
    expectedCatalogRevision: 1,
    legalSourceVersionId: catalogFixture.catalog.legalSourceVersionId,
    dryRun: false,
    items: [
      {
        ruleId,
        legalRequirements: [
          {
            legalRequirementId: "REQ-VN-01",
            title: "Lưu trữ nhật ký truy cập 02 năm",
            proposition:
              "Hệ thống phải lưu trữ thông tin tài khoản và nhật ký xử lý tối thiểu 02 năm.",
            applicabilityConditions: [
              "Doanh nghiệp cung cấp dịch vụ trên không gian mạng tại Việt Nam",
            ],
            qualifiers: ["Tối thiểu 02 năm"],
            exceptions: [],
            nonRepositoryDuty: false,
            sourceRefs: [],
            coverage: {
              state: "COVERED_BY_ASSESSMENT_RULES",
              nonAssessableReason: null,
            },
          },
        ],
        contextRelations: [],
        assessmentRules: [
          {
            assessmentRuleId: "AR-VN-01",
            // Imported rules carry the canonical assessment grouping.
            mainGroup: RULE_CATALOG_GROUP_IDS.AI_RISK_MANAGEMENT_ASSURANCE,
            legalRequirementIds: ["REQ-VN-01"],
            concept: "Kiểm tra cơ chế lưu trữ nhật ký truy cập",
            requiredEvidence: [
              "Cấu hình lưu giữ log trong mã nguồn hoặc chính sách hệ thống.",
            ],
            sourceRefs: [],
            criteria: [
              {
                criterionId: "CR-VN-01",
                legalRequirementIds: ["REQ-VN-01"],
                investigationFocus:
                  "Thời hạn lưu giữ log đạt tối thiểu 730 ngày.",
              },
            ],
          },
        ],
      },
    ],
    excludedItems: [],
  };

  const dialog = page.getByRole("dialog");
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "vn-development-rules.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(importDoc), "utf8"),
  });

  await dialog
    .getByRole("button", { name: enCat.importCheck, exact: true })
    .click();
  await expect(
    dialog.getByRole("alert").filter({ hasText: enCat.importCheckPassed }),
  ).toBeVisible();

  // Toggling self-attestation invalidates the earlier dry run.
  await dialog.getByRole("checkbox", { name: enCat.importSelfAttest }).check();
  await expect(
    dialog.getByRole("button", { name: enCat.importConfirm, exact: true }),
  ).toBeDisabled();
  // LCSP-436 removed the manual selfAttestReason input and applies a canonical default upon check/import.

  await dialog
    .getByRole("button", { name: enCat.importCheck, exact: true })
    .click();
  await expect(
    dialog.getByRole("alert").filter({ hasText: enCat.importCheckPassed }),
  ).toBeVisible();

  await dialog
    .getByRole("button", { name: enCat.importConfirm, exact: true })
    .click();
  await expect(
    dialog.getByRole("alert").filter({ hasText: enCat.importDone }),
  ).toBeVisible();
  expect(activateCalls).toBe(0);
  expect(dryRunFlags).toEqual([true, true, false]);

  await expect(
    dialog.getByRole("button", {
      name: enCat.importReviewActivation,
      exact: true,
    }),
  ).toBeDisabled();
  await dialog
    .getByRole("button", { name: enCat.importSelectAllEligible, exact: true })
    .click();
  await dialog
    .getByRole("button", { name: enCat.importReviewActivation, exact: true })
    .click();
  await dialog
    .getByRole("button", { name: enCat.importConfirmActivation, exact: true })
    .click();
  await expect(
    dialog.getByText(enCat.importStepActive, { exact: true }),
  ).toBeVisible();
  expect(activateCalls).toBe(1);

  await dialog
    .getByRole("button", { name: enCat.importBackToCatalog, exact: true })
    .click();

  // Verify responsive zero horizontal overflow across viewports.
  for (const vp of [
    { width: 1440, height: 900 },
    { width: 1280, height: 800 },
    { width: 768, height: 1024 },
    { width: 390, height: 844 },
    { width: 320, height: 568 },
  ]) {
    await page.setViewportSize(vp);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  // Verify Vietnamese locale rendering cleanly on reload without crash.
  await page.context().addCookies([
    {
      name: "lcsp_locale",
      value: "vi",
      url: "http://127.0.0.1:3100",
      sameSite: "Lax",
    },
  ]);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: vi.title, exact: true }),
  ).toBeVisible();
  expect(consoleErrors).toEqual([]);
});
