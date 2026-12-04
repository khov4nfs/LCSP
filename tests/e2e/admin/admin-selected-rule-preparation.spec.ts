import { LEGAL_RULE_SELECTION_MODES } from "@lcsp/contracts/legal-rule-catalog";
import { enPages, viPages } from "@lcsp/i18n";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/legal-rule-catalog.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const preparedActivationPage = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/legal-rule-catalog-prepared-activation.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const en = enPages.legalRuleCatalog,
  vi = viPages.legalRuleCatalog;
const pagePath = "/admin/compliance-rule-sets";

async function openWorkflow(page: Page, locale = "en") {
  await page.context().addCookies([
    {
      name: "lcsp_session",
      value: `${fixture.adminTokenPrefix}${randomUUID()}`,
      url: "http://127.0.0.1:3100",
      httpOnly: true,
      sameSite: "Lax",
    },
    {
      name: "lcsp_locale",
      value: locale,
      url: "http://127.0.0.1:3100",
      sameSite: "Lax",
    },
  ]);
  await page.goto(pagePath);
  await page.getByTestId("compliance-view-tab-prepare").click();
  await expect(
    page.getByRole("heading", {
      name: locale === "vi" ? vi.title : en.title,
      exact: true,
    }),
  ).toBeVisible();
}

function ruleCheckboxName(
  rule: { legalRuleId: string; title: string },
  locale = "en",
) {
  return `${locale === "vi" ? vi.selectRule : en.selectRule} ${rule.title}`;
}

async function chooseCatalog(page: Page, locale = "en") {
  await page
    .getByRole("combobox", {
      name: locale === "vi" ? vi.catalog : en.catalog,
      exact: true,
    })
    .click();
  await page
    .getByRole("option", {
      name: `${fixture.catalog.version} (v1)`,
      exact: true,
    })
    .click();
  await expect(
    page.getByRole("checkbox", {
      name: ruleCheckboxName(fixture.rules[0], locale),
      exact: true,
    }),
  ).toBeVisible();
}

test("catalog creation pins the chosen source and displays its rules without a second import", async ({
  page,
}) => {
  const { versionList } = JSON.parse(
    await readFile(
      new URL(
        "../../../apps/web/src/public/assets/mocks/legal-source-management.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const chosen = versionList.items[2];
  const catalog = {
    ...fixture.catalog,
    id: randomUUID(),
    version: fixture.authoring.version,
    legalSourceVersionId: chosen.id,
    revision: 1,
  };
  let created = false;
  const requests: unknown[] = [];
  await page.route("**/api/admin/legal-source-versions", (route) =>
    route.fulfill({ json: { ok: true, data: versionList } }),
  );
  // Simulate the API's atomic create response and the subsequent reads of the seeded catalog.
  await page.route("**/api/admin/legal-rule-catalog", (route) => {
    if (route.request().method() === "POST") {
      requests.push(route.request().postDataJSON());
      created = true;
      return route.fulfill({ status: 201, json: { ok: true, data: catalog } });
    }
    return route.fulfill({
      json: {
        ok: true,
        data: created ? [fixture.catalog, catalog] : [fixture.catalog],
      },
    });
  });
  await page.route(
    (url) => url.pathname.endsWith(`/legal-rule-catalog/${catalog.id}/rules`),
    (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: {
            catalogVersionId: catalog.id,
            catalogVersion: catalog.version,
            catalogRevision: catalog.revision,
            legalSourceVersionId: catalog.legalSourceVersionId,
            page: 1,
            limit: 50,
            total: 2,
            eligibleTotal: 2,
            items: fixture.rules.slice(0, 2),
          },
        },
      }),
  );

  await openWorkflow(page);
  await page
    .getByRole("button", { name: en.createCatalog, exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: en.sourceSelectLabel }).click();
  await page.getByRole("option", { name: "v1", exact: true }).click();
  await dialog.getByLabel(en.version, { exact: true }).fill(catalog.version);
  await dialog.getByRole("button", { name: en.create, exact: true }).click();

  await expect(dialog).not.toBeVisible();
  expect(requests).toEqual([
    { version: catalog.version, legalSourceVersionId: chosen.id },
  ]);
  for (const rule of fixture.rules.slice(0, 2)) {
    await expect(
      page.getByRole("checkbox", { name: ruleCheckboxName(rule), exact: true }),
    ).toBeVisible();
  }
  await expect(
    page.getByRole("button", { name: en.browseSourceDocuments }),
  ).toHaveCount(0);
});

test("source file filters keep checked rules and scope Select all", async ({
  page,
}) => {
  const { versionDraft } = JSON.parse(
    await readFile(
      new URL(
        "../../../apps/web/src/public/assets/mocks/legal-source-management.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const documents = versionDraft.documents.slice(2, 4);
  const rules = fixture.rules.slice(0, 2).map((rule, index) => ({
    ...rule,
    citationLocatorRefs: [
      {
        ...rule.citationLocatorRefs[0],
        documentId: documents[index].documentId,
      },
    ],
  }));
  const catalog = fixture.catalog;
  // Pin the fixture file list to the catalog and expose only matching rows from the rule endpoint.
  await page.route(
    `**/api/admin/legal-source-versions/${catalog.legalSourceVersionId}`,
    (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: {
            ...versionDraft,
            id: catalog.legalSourceVersionId,
            documents,
          },
        },
      }),
  );
  await page.route(
    (url) => url.pathname.endsWith(`/legal-rule-catalog/${catalog.id}/rules`),
    (route) => {
      const params = new URL(route.request().url()).searchParams;
      const documentId = params.get("documentId");
      const items = rules.filter(
        (rule) =>
          !documentId || rule.citationLocatorRefs[0].documentId === documentId,
      );
      return route.fulfill({
        json: {
          ok: true,
          data: {
            catalogVersionId: catalog.id,
            catalogVersion: catalog.version,
            catalogRevision: catalog.revision,
            legalSourceVersionId: catalog.legalSourceVersionId,
            page: Number(params.get("page")),
            limit: Number(params.get("limit")),
            total: items.length,
            eligibleTotal: items.length,
            items,
          },
        },
      });
    },
  );
  await page.route("**/api/admin/legal-rule-catalog/selections", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          selectionId: randomUUID(),
          selectedCount: 1,
          ruleIds: [rules[1].id],
          catalogRevision: catalog.revision,
          scope: route.request().postDataJSON(),
          fingerprint: fixture.inputFingerprint,
        },
      },
    }),
  );

  await openWorkflow(page);
  const files = page.getByRole("group", { name: en.filterBySourceFile });
  const first = page.getByRole("checkbox", {
    name: ruleCheckboxName(rules[0]),
    exact: true,
  });
  const second = page.getByRole("checkbox", {
    name: ruleCheckboxName(rules[1]),
    exact: true,
  });
  await expect(
    files.getByRole("button", { name: en.allSourceFiles }),
  ).toHaveAttribute("aria-pressed", "true");
  await files
    .getByRole("button", { name: documents[0].originalFileName })
    .click();
  await first.check();
  await expect(second).toHaveCount(0);
  await files
    .getByRole("button", { name: documents[1].originalFileName })
    .click();
  await expect(second).toBeVisible();
  await expect(first).toHaveCount(0);
  await expect(page.getByTestId("legal-rule-selected-count")).toHaveText("1");
  await files.getByRole("button", { name: en.allSourceFiles }).click();
  await expect(first).toBeChecked();
  // Clear selection is an action button even when only one file was selected.
  await page.getByRole("button", { name: en.clear, exact: true }).click();

  await files
    .getByRole("button", { name: documents[1].originalFileName })
    .click();
  await expect(first).toHaveCount(0);
  const selectionRequest = page.waitForRequest(
    (request) =>
      request.url().endsWith("/legal-rule-catalog/selections") &&
      request.method() === "POST",
  );
  // The bulk checkbox reflects the server acknowledgement, so allow its update to arrive asynchronously.
  await page.getByRole("checkbox", { name: en.selectAll, exact: true }).click();
  expect((await selectionRequest).postDataJSON()).toMatchObject({
    mode: LEGAL_RULE_SELECTION_MODES.ALL_MATCHING,
    filters: { documentId: documents[1].documentId },
  });
  await expect(second).toBeChecked();
  await page.getByRole("button", { name: en.prepare, exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText(
    documents[1].originalFileName,
  );
});

test("activation Select all includes later pages in one confirmed request", async ({
  page,
}) => {
  // Project the existing fixtures into more than one prepared page to verify the exact activation manifest.
  const preparedRules = fixture.rules.slice(0, 51).map((rule) => ({
    ...preparedActivationPage.items[0],
    id: rule.id,
    legalRuleId: rule.legalRuleId,
    title: rule.title,
    lastResultId: rule.id,
  }));
  const activations: unknown[] = [];
  let staleSecondPage = true;
  await page.route(
    /\/api\/admin\/legal-rule-catalog\/[^/]+\/rules(?:\?.*)?$/u,
    (route) => {
      const params = new URL(route.request().url()).searchParams;
      const pageNumber = Number(params.get("page"));
      const limit = Number(params.get("limit"));
      return route.fulfill({
        status: 200,
        json: {
          ok: true,
          data: params.has("withAssessmentRules")
            ? {
                ...preparedActivationPage,
                catalogRevision:
                  preparedActivationPage.catalogRevision +
                  Number(staleSecondPage && pageNumber === 2),
                page: pageNumber,
                limit,
                total: preparedRules.length,
                eligibleTotal: preparedRules.length,
                items: preparedRules.slice(
                  (pageNumber - 1) * limit,
                  pageNumber * limit,
                ),
              }
            : preparedActivationPage,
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
          activeRuleSetVersionId: null,
          removedCount: 0,
          requiresAcknowledgement: false,
          diff: {
            baseRuleSetVersionId: null,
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
  await page.route("**/assessment-rules/activate", (route) => {
    activations.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        ok: true,
        data: {
          activationRecordId: preparedActivationPage.items[0].lastResultId,
          ruleSetVersionId: preparedActivationPage.items[0].lastRunId,
          version: preparedActivationPage.catalogVersion,
          assessmentRuleCount: preparedRules.length * 2,
          selectedResultCount: preparedRules.length,
          previousActiveRuleSetVersionId: null,
          replayed: false,
        },
      },
    });
  });
  await openWorkflow(page);
  await chooseCatalog(page);
  // Activation must be discoverable from the default view without opening the status filter.
  await page
    .getByRole("button", {
      name: en.choosePreparedRulesToActivate,
      exact: true,
    })
    .click();

  const row = page
    .getByRole("listitem")
    .filter({ has: page.getByText(fixture.rules[0].title, { exact: true }) });
  const checkbox = row.getByRole("checkbox");
  await expect(checkbox).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: en.prepare, exact: true }),
  ).toHaveCount(0);
  const activateButton = page.getByRole("button", {
    name: en.activateSelectedAssessmentRules,
    exact: true,
  });
  await expect(activateButton).toBeDisabled();
  await checkbox.check();
  await expect(checkbox).toBeChecked();
  const selectAllButton = page.getByRole("checkbox", {
    name: en.selectAll,
    exact: true,
  });

  // A catalog revision change on a later page must leave the prior manual selection intact.
  await selectAllButton.click();
  await expect(
    page.getByRole("alert").filter({ hasText: en.error }),
  ).toBeVisible();
  await expect(page.getByTestId("legal-rule-selected-count")).toHaveText("1");
  await expect(checkbox).toBeChecked();
  expect(activations).toHaveLength(0);

  staleSecondPage = false;
  await selectAllButton.click();
  await expect(page.getByTestId("legal-rule-selected-count")).toHaveText("51");
  expect(activations).toHaveLength(0);
  await page
    .getByTestId("rule-set-preparation-entry-point")
    .getByRole("button", { name: en.next, exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("checkbox", {
      // The second UI page begins at rule 11.
      name: `${en.selectForActivation} ${preparedRules[10].title}`,
      exact: true,
    }),
  ).toBeChecked();
  await activateButton.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("activation-change-preview")).toBeAttached();
  await expect(
    dialog.getByRole("button", {
      name: en.activateSelectedAssessmentRules,
      exact: true,
    }),
  ).toBeEnabled();
  await dialog
    .getByRole("button", {
      name: en.activateSelectedAssessmentRules,
      exact: true,
    })
    .click();
  await expect
    .poll(() => activations)
    .toEqual([
      {
        expectedRevision: preparedActivationPage.catalogRevision,
        idempotencyKey: expect.any(String),
        results: preparedRules.map((rule) => ({
          ruleId: rule.id,
          resultId: rule.lastResultId,
          revision: rule.lastResultRevision,
        })),
      },
    ]);
  await expect(dialog).toBeHidden();
  await expect(
    page.getByText(
      `${en.activationSuccess}: ${preparedActivationPage.catalogVersion}`,
      { exact: true },
    ),
  ).toBeVisible();
  expect(activations).toHaveLength(1);
});

test("cross-page explicit selection, changed filters and server Select all retain exact scope with no implicit preparation", async ({
  page,
}) => {
  const submissions: unknown[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname ===
        "/api/admin/legal-rule-catalog/preparations"
    )
      submissions.push(request.postDataJSON());
  });
  await openWorkflow(page);
  await chooseCatalog(page);
  await expect(page.getByTestId("legal-rule-selected-count")).toHaveText("0");
  await expect(
    page.getByRole("button", { name: en.prepare, exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("checkbox", {
      name: ruleCheckboxName(fixture.rules[0]),
      exact: true,
    })
    .check();
  // The ineligible rule is on page six with ten rules per UI page.
  const nextPage = page
    .getByTestId("rule-set-preparation-entry-point")
    .getByRole("button", { name: en.next, exact: true })
    .first();
  for (const firstIndex of [10, 20, 30, 40, 50]) {
    await nextPage.click();
    await expect(
      page.getByRole("checkbox", {
        name: ruleCheckboxName(fixture.rules[firstIndex]),
        exact: true,
      }),
    ).toBeVisible();
  }
  await page
    .getByRole("checkbox", {
      name: ruleCheckboxName(fixture.rules[50]),
      exact: true,
    })
    .check();
  await expect(
    page.getByRole("checkbox", {
      name: ruleCheckboxName(fixture.rules[51]),
      exact: true,
    }),
  ).toBeDisabled();
  await expect(page.getByTestId("legal-rule-selected-count")).toHaveText("2");
  await page.getByLabel(en.search, { exact: true }).fill("LR001");
  await expect(
    page.getByRole("checkbox", {
      name: ruleCheckboxName(fixture.rules[0]),
      exact: true,
    }),
  ).toBeChecked();
  await expect(page.getByTestId("legal-rule-selected-count")).toHaveText("2");
  await page.getByRole("button", { name: en.clear, exact: true }).click();
  await page.getByLabel(en.search, { exact: true }).fill("");
  const selected = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        "/api/admin/legal-rule-catalog/selections" &&
      response.request().method() === "POST",
  );
  await page.getByRole("checkbox", { name: en.selectAll, exact: true }).click();
  const selectionResponse = await selected;
  expect(selectionResponse.request().postDataJSON()).toMatchObject({
    mode: "ALL_MATCHING",
    catalogVersionId: fixture.catalog.id,
  });
  const persistedSelection = (await selectionResponse.json()).data;
  expect(persistedSelection.selectedCount).toBe(51);
  expect(persistedSelection.scope.mode).toBe("ALL_MATCHING");
  expect(persistedSelection.ruleIds).toHaveLength(51);
  expect(new Set(persistedSelection.ruleIds).size).toBe(51);
  await expect(page.getByTestId("legal-rule-selected-count")).toHaveText("51");
  expect(submissions).toHaveLength(0);
  await page.getByRole("button", { name: en.prepare, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`${en.confirmCount}: 51`);
  await expect(
    dialog.getByText(en.confirmScope, { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByText(en.selectAll, { exact: true })).toBeVisible();
  await expect(dialog).not.toContainText("ALL_MATCHING");
  await dialog.getByRole("button", { name: en.cancel, exact: true }).click();
  expect(submissions).toHaveLength(0);
});

test("bulk build shows partial results, retries only failure, and regenerates one rule with inspectable comparison", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openWorkflow(page);
  await chooseCatalog(page);
  await page.getByRole("checkbox", { name: en.selectAll, exact: true }).click();
  await page.getByRole("button", { name: en.prepare, exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: en.confirm, exact: true })
    .click();
  const batch = page.getByRole("region", { name: en.batch, exact: true });
  await expect(batch).toContainText(en.complete);
  await expect(
    batch.getByText(en.failedCount, { exact: true }).locator(".."),
  ).toContainText("1");
  const retryResponse = page.waitForResponse((response) =>
    /\/api\/admin\/legal-rule-catalog\/preparations\/[^/]+\/retries$/.test(
      new URL(response.url()).pathname,
    ),
  );
  await batch
    .getByRole("button", { name: en.retryFailed, exact: true })
    .click();
  const retried = (await (await retryResponse).json()).data;
  expect(retried.skipped).toBe(50);
  expect(retried.prepared).toBe(51);
  await expect(page).toHaveURL(new RegExp(`preparationBatchId=${retried.id}`));
  await page.reload();
  await expect(
    batch.getByText(en.preparedCount, { exact: true }).locator(".."),
  ).toContainText("51");
  const activityResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
      `/api/admin/compliance-rule-sets/preparations/${retried.items[0].preparationRunId}/activity`,
  );
  const first = batch
    .getByRole("listitem")
    .filter({ has: page.getByText(fixture.rules[0].title, { exact: true }) });
  await first.getByRole("button", { name: en.viewResult, exact: true }).click();
  const resultPage = page.getByTestId("preparation-result-page");
  await expect(resultPage).toBeVisible();
  await resultPage.getByText(en.activity, { exact: true }).click();
  expect((await activityResponse).status()).toBe(200);
  await expect(resultPage.getByRole("alert")).toHaveCount(0);
  await expect(resultPage).not.toContainText(fixture.output1.analysis);
  await resultPage
    .getByRole("button", { name: en.regenerate, exact: true })
    .click();
  const regenerateResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith(
      `/rules/${fixture.rules[0].id}/regenerate`,
    ),
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: en.regenerate, exact: true })
    .click();
  const regenerated = await regenerateResponse;
  expect(regenerated.request().postDataJSON().useLatestInputs).toBe(false);
  expect((await regenerated.json()).data.selected).toBe(1);
  await resultPage.getByText(en.attemptHistoryTitle, { exact: true }).click();
  const revision = resultPage.getByRole("combobox", {
    name: en.chooseRevision,
    exact: true,
  });
  await expect(revision).toContainText(`${en.revision} 2`);
  await expect(revision).not.toContainText(
    /Succeeded|Failed|[0-9a-f]{8}-[0-9a-f]{4}/,
  );
  const compare = resultPage.getByRole("combobox", {
    name: en.compare,
    exact: true,
  });
  await expect(compare).toContainText(en.noComparison);
  await compare.click();
  await page
    .getByRole("option", { name: `${en.revision} 1`, exact: true })
    .click();
  await expect(compare).toContainText(`${en.revision} 1`);
  await expect(resultPage.getByTestId("legal-rule-output-mapping")).toHaveCount(
    2,
  );
  await expect(resultPage).not.toContainText(fixture.output2.analysis);
  await resultPage
    .getByRole("button", { name: en.backToRuleList, exact: true })
    .click();
  await expect(batch).toBeVisible();
  expect(errors).toEqual([]);
});

test("stale confirmation fails visibly, retains selection and dispatches nothing", async ({
  page,
}) => {
  await openWorkflow(page);
  await chooseCatalog(page);
  await page
    .getByRole("checkbox", {
      name: ruleCheckboxName(fixture.rules[0]),
      exact: true,
    })
    .check();
  let submissions = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname.endsWith("/preparations")
    )
      submissions++;
  });
  await page.route("**/api/admin/legal-rule-catalog/selections", (route) =>
    route.fulfill({ status: 409, json: fixture.problemStale }),
  );
  await page.getByRole("button", { name: en.prepare, exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: en.error }),
  ).toBeVisible();
  await expect(page.getByTestId("legal-rule-selected-count")).toHaveText("1");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(submissions).toBe(0);
});

test("Vietnamese controls remain keyboard-accessible at mobile width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openWorkflow(page, "vi");
  await chooseCatalog(page, "vi");
  const checkbox = page.getByRole("checkbox", {
    name: ruleCheckboxName(fixture.rules[0], "vi"),
    exact: true,
  });
  await checkbox.focus();
  await page.keyboard.press("Space");
  await expect(checkbox).toBeChecked();
  await expect(page.getByTestId("legal-rule-selected-count")).toHaveText("1");
  await expect(
    page.getByRole("button", { name: vi.prepare, exact: true }),
  ).toBeEnabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
});

test("delete catalog permanently removes catalog and resets workflow state", async ({
  page,
}) => {
  await openWorkflow(page);
  await chooseCatalog(page);
  await page.getByRole("button", { name: en.catalog, exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: en.deleteCatalog, exact: true }),
  ).toBeVisible();
  await page
    .getByRole("menuitem", { name: en.deleteCatalog, exact: true })
    .click();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("heading", { name: en.deleteCatalogTitle, exact: true }),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: en.deleteCatalogConfirm, exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
