import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  LEGAL_SOURCE_CHUNK_STATUSES,
  LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES,
  LEGAL_SOURCE_DOCUMENT_INGESTION_STATES,
} from "@lcsp/contracts/legal-source";

// Transport/UI fixtures only; these are not legal evidence or admission results.
const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/legal-source-lifecycle-ui.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const evidence = "docs/implementation-artifacts/lcsp-418";
const VERSION_LIST_PATH = "/admin/legal-source-versions";

test("shows complete articles and standalone citation labels in relation cards", async ({
  page,
  context,
}) => {
  // Mock transport only. The real admin route renders and formats the graph excerpt.
  const relations = JSON.parse(
    await readFile(
      new URL(
        "../../../apps/web/src/public/assets/mocks/legal-relations.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await context.addCookies([
    {
      name: "lcsp_session",
      value: "billing-e2e-admin",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  await page.route("**/api/admin/legal-source-versions/**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: new URL(route.request().url()).pathname.endsWith("/relations")
          ? [relations.articleDestination, relations.unresolvedClauseDestination]
          : fixture.version,
      },
    }),
  );
  await page.goto(`${VERSION_LIST_PATH}/${fixture.version.id}`);
  const destination = page
    .locator("dd")
    .filter({ hasText: relations.articleDestination.toDocumentTitle });
  await expect(destination).toContainText("1. Phạm vi thử nghiệm:");
  await expect(destination).toContainText("a) Giới hạn thử nghiệm.");
  await expect(destination).toContainText("2. Trách nhiệm báo cáo.");
  const heading = relations.articleDestination.toHierarchy.article;
  expect((await destination.innerText()).split(heading)).toHaveLength(2);

  // The unresolved citation is a standalone label, while its evidence is a sentence.
  await page.getByRole("tab", { name: "Amendments" }).click();
  const unresolved = relations.unresolvedClauseDestination;
  const unresolvedDestination = page
    .locator("dd")
    .filter({ hasText: unresolved.toDocumentTitle });
  await expect(
    unresolvedDestination.getByText("Khoản 3 Điều 60", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ has: unresolvedDestination }),
  ).toContainText(unresolved.evidenceText);
});

/** Serves the version list for the list route and the fixture version for every version route. */
function versionResponse(url: URL) {
  return url.pathname === `/api${VERSION_LIST_PATH}`
    ? fixture.versionList
    : fixture.version;
}

// Open the real admin dialog with an inferred status supplied by the API fixture.
test("legal effect modal uses the date-based default and evidence", async ({
  page,
  context,
}) => {
  await context.addCookies([
    {
      name: "lcsp_session",
      value: "billing-e2e-admin",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  const readyDocument = fixture.version.documents[2];
  await page.route("**/api/admin/legal-source**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data:
          route.request().method() === "PATCH"
            ? readyDocument
            : fixture.version,
      },
    }),
  );

  await page.goto(`${VERSION_LIST_PATH}/${fixture.version.id}`);
  await page
    .getByRole("row")
    .filter({ hasText: "Technical processing stub 3" })
    .getByRole("button", { name: "Edit legal effect" })
    .click();

  const modal = page.getByRole("dialog", {
    name: "Set provision legal effect",
  });
  await expect(modal.getByLabel("Effective date")).toHaveValue("2026-08-28");
  await expect(modal.getByLabel("Legal effect", { exact: true })).toHaveValue(
    LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
  );
  const { excerpt, signingDateSource } =
    readyDocument.provenance.extractedCommencement;
  const sourceRef = `${excerpt} ${signingDateSource.excerpt}`;
  await expect(modal.getByLabel("Status source reference")).toHaveValue(
    sourceRef,
  );

  // Saving uses the same reviewed-update contract as a manually entered status.
  const saved = page.waitForRequest(
    (request) =>
      request.method() === "PATCH" && request.url().endsWith("/effect"),
  );
  await modal.getByRole("button", { name: "Save legal effect" }).click();
  expect((await saved).postDataJSON()).toMatchObject({
    status: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
    effectiveDate: "2026-08-28",
    sourceRef,
  });
  await expect(modal).toHaveCount(0);
});

// Hold the POST until the browser proves the confirmation is no longer blocking the table.
test("rechunk closes the confirmation while the request is pending", async ({
  page,
  context,
}) => {
  await context.addCookies([
    {
      name: "lcsp_session",
      value: "billing-e2e-admin",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  const ready = fixture.version.documents[2];
  const queued = {
    ...ready,
    ingestionState: LEGAL_SOURCE_DOCUMENT_INGESTION_STATES.PENDING,
    attempt: ready.attempt + 1,
    chunkCount: 0,
    canRechunk: false,
  };
  let releaseRequest!: () => void;
  const pendingRequest = new Promise<void>((resolve) => {
    releaseRequest = resolve;
  });
  let releaseRefresh!: () => void;
  const pendingRefresh = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  let requests = 0;
  let accepted = false;
  let workerDocument = queued;
  await page.route("**/api/admin/legal-source-versions/**", async (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.url().endsWith("/rechunk")) {
      requests += 1;
      await pendingRequest;
      // Reject the first submission to verify recovery without a fabricated server status.
      if (requests === 1) {
        await route.abort();
        return;
      }
      accepted = true;
      await route.fulfill({ json: { ok: true, data: queued } });
      return;
    }
    if (request.url().endsWith("/relations")) {
      await route.fulfill({ json: { ok: true, data: [] } });
      return;
    }
    if (accepted) await pendingRefresh;
    await route.fulfill({
      json: {
        ok: true,
        data: {
          ...fixture.version,
          documents: fixture.version.documents.map((document: { id: string }) =>
            accepted && document.id === ready.id ? workerDocument : document,
          ),
        },
      },
    });
  });

  try {
    await page.goto(`${VERSION_LIST_PATH}/${fixture.version.id}`);
    const row = page.getByRole("row").filter({ hasText: ready.title });
    const rechunkButton = row.getByRole("button", {
      name: "Re-chunk",
      exact: true,
    });
    await rechunkButton.click();
    const confirmation = page.getByRole("dialog", {
      name: "Re-chunk this document?",
    });
    await expect(confirmation).toContainText(
      "replaces the saved date and recalculates the default legal status",
    );
    const requested = page.waitForRequest(
      (request) =>
        request.method() === "POST" && request.url().endsWith("/rechunk"),
    );
    const confirmRechunk = confirmation.getByRole("button", {
      name: "Re-chunk",
      exact: true,
    });
    await confirmRechunk.click();
    await requested;
    await expect(confirmation).toHaveCount(0);
    // Submission and queue acceptance should keep the same active badge as worker processing.
    const status = row.getByRole("status");
    const processingBadge = status.getByText("Processing", { exact: true });
    await expect(processingBadge).toHaveClass(/\brounded-full\b/);
    await expect(rechunkButton).toBeDisabled();
    releaseRequest();
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "The request could not be completed. Try again.",
    );
    await expect(row.getByRole("status")).toHaveText("Ready");
    await expect(rechunkButton).toBeEnabled();
    await rechunkButton.click();
    await confirmRechunk.click();
    // Once the POST response disables rechunk, the badge must remain stable through the queued state.
    await expect(rechunkButton).toHaveCount(0);
    await expect(processingBadge).toBeVisible();
    expect(requests).toBe(2);
    // A finished attempt returns to the canonical status after the background refresh.
    workerDocument = { ...ready, attempt: queued.attempt };
    releaseRefresh();
    await expect(status).toHaveText("Ready");
  } finally {
    releaseRequest();
    releaseRefresh();
  }
});

test("source version numbers match in the list and workspace without catalog revision suffixes", async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "lcsp_session", value: "billing-e2e-admin", url: baseURL }]);
  // Exercise the persisted generated label in both the history table and the opened version.
  const numberedVersion = { ...fixture.version, version: "legal-library.v3" };
  const numberedList = {
    ...fixture.versionList,
    items: fixture.versionList.items.map((item: { id: string }) =>
      item.id === numberedVersion.id
        ? { ...item, version: numberedVersion.version }
        : item,
    ),
  };
  await page.route("**/api/admin/legal-source-versions**", (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({ json: { ok: true, data: url.pathname === `/api${VERSION_LIST_PATH}` ? numberedList : numberedVersion } });
  });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(VERSION_LIST_PATH);
  const versionLink = page.getByRole("link", { name: "Version 3", exact: true });
  await expect(versionLink).toHaveCount(1);
  await versionLink.click();
  await expect(page.getByRole("heading", { name: "Version 3", exact: true })).toBeVisible();
  await expect(page.getByText(numberedVersion.version, { exact: true })).toHaveCount(0);

  // The source-scoped picker numbers its catalogs without showing their revision counters.
  const { catalog } = JSON.parse(
    await readFile(
      new URL(
        "../../../apps/web/src/public/assets/mocks/legal-rule-catalog.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await page.route("**/api/admin/legal-rule-catalog", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: [
          { ...catalog, legalSourceVersionId: numberedVersion.id },
          {
            ...catalog,
            id: "00000000-0000-4000-8000-000000000047",
            legalSourceVersionId: numberedVersion.id,
            version: "another-catalog",
            revision: 7,
          },
        ],
      },
    }),
  );
  const workspace = page.getByTestId("legal-source-version-workspace");
  await workspace
    .getByRole("button", { name: "Build rules", exact: true })
    .click();
  const selector = workspace.getByRole("combobox", {
    name: "Legal Rule catalog",
  });
  const selectedLabel = selector.locator('[data-slot="select-value"]');
  await expect(selectedLabel).toHaveText("Catalog 1");
  await selector.click();
  await expect(
    page.getByRole("option", { name: "Catalog 1", exact: true }),
  ).toBeVisible();
  await page.getByRole("option", { name: "Catalog 2", exact: true }).click();
  await expect(selectedLabel).toHaveText("Catalog 2");
});

test("version lifecycle review, document dialogs, provenance and mobile layout", async ({
  page,
  context,
}) => {
  await context.addCookies([
    {
      name: "lcsp_session",
      value: "billing-e2e-admin",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let uploads = 0;
  await page.route("**/api/admin/legal-source**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST") {
      if (url.pathname.endsWith("/upload")) {
        uploads++;
        expect(route.request().postData()).toContain(
          LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES.REFERENCE_ONLY,
        );
      } else throw new Error(`Unexpected mutation: ${url.pathname}`);
      return route.fulfill({
        json: { ok: true, data: fixture.version.documents[0] },
      });
    }
    return route.fulfill({ json: { ok: true, data: versionResponse(url) } });
  });
  // The single legal library is entered from its version list; no source list or name exists.
  await page.goto(VERSION_LIST_PATH);
  await expect(
    page.getByRole("heading", { name: "Legal Source Versions", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: `Version ${fixture.version.version}`, exact: true }).click();
  await expect(page).toHaveURL(
    new RegExp(`${VERSION_LIST_PATH}/${fixture.version.id}$`),
  );
  // The compact header identifies the open version with its version badge.
  await expect(page.getByText("Technical ingestion stub")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: `Version ${fixture.version.version}`, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByTestId("legal-source-version-workspace").getByRole("button", { name: "Documents", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByTestId("legal-source-version-workspace").getByRole("button", { name: "Build rules", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Results", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Draft management", exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: `${evidence}/${process.env.LCSP_CAPTURE_BEFORE ? "before" : "after"}-version.png`,
    fullPage: true,
    animations: "disabled",
  });
  if (process.env.LCSP_CAPTURE_BEFORE) return;
  await page
    .getByRole("button", { name: "Review activation", exact: true })
    .click();
  const activation = page.getByRole("dialog");
  await expect(
    activation.getByRole("button", { name: "Activate version", exact: true }),
  ).toBeDisabled();
  await expect(
    activation.getByText(/not the configured official Vietnamese originals/),
  ).toBeVisible();
  await page.screenshot({
    path: `${evidence}/activation-blocked.png`,
    fullPage: true,
    animations: "disabled",
  });
  await activation
    .getByRole("button", { name: "Cancel", exact: true })
    .last()
    .click();
  await page.getByRole("button", { name: "Upload file", exact: true }).click();
  const upload = page.getByRole("dialog");
  await expect(upload).toBeVisible();
  await upload
    .getByLabel("Document purpose", { exact: true })
    .selectOption(LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES.REFERENCE_ONLY);
  await upload.locator('input[type="file"]').setInputFiles({
    name: "technical-stub.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Non-legal technical transport stub."),
  });
  await page.screenshot({
    path: `${evidence}/upload.png`,
    fullPage: true,
    animations: "disabled",
  });
  await upload
    .getByRole("button", { name: "Upload document", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(uploads).toBe(1);
  // A successful upload closes the dialog and returns the admin to the document list.
  await expect(
    page.getByRole("heading", { name: "Documents", exact: true }),
  ).toBeVisible();
  await page
    .getByText("Official source provenance", { exact: true })
    .first()
    .click();
  await expect(
    page.getByText(/Document number, issuing authority/).first(),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: `${evidence}/mobile.png`,
    fullPage: true,
    animations: "disabled",
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(errors).toEqual([]);
});

test("retired Legal Source routes redirect to the version list", async ({
  page,
  context,
}) => {
  await context.addCookies([
    {
      name: "lcsp_session",
      value: "billing-e2e-admin",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  await page.route("**/api/admin/legal-source**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: versionResponse(new URL(route.request().url())),
      },
    }),
  );
  for (const retired of [
    "/admin/legal-sources",
    "/admin/legal-sources/11111111-1111-4111-8111-111111111111",
  ]) {
    await page.goto(retired);
    await expect(page).toHaveURL(new RegExp(`${VERSION_LIST_PATH}$`));
    await expect(
      page.getByRole("heading", { name: "Legal Source Versions", exact: true }),
    ).toBeVisible();
  }
});

test("Vietnamese lifecycle copy and keyboard dialog focus", async ({
  page,
  context,
}) => {
  await context.addCookies([
    {
      name: "lcsp_session",
      value: "billing-e2e-admin",
      domain: "127.0.0.1",
      path: "/",
    },
    { name: "lcsp_locale", value: "vi", domain: "127.0.0.1", path: "/" },
  ]);
  await page.route("**/api/admin/legal-source**", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: versionResponse(new URL(route.request().url())),
      },
    }),
  );
  await page.goto(`/admin/legal-source-versions/${fixture.version.id}`);
  const review = page.getByRole("button", {
    name: "Xem xét kích hoạt",
    exact: true,
  });
  await review.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText(/không phải bản gốc tiếng Việt chính thức/),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", {
      name: "K\u00edch ho\u1ea1t phi\u00ean b\u1ea3n",
      exact: true,
    }),
  ).toBeDisabled();
  await page.screenshot({
    path: `${evidence}/activation-vi.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(review).toBeFocused();
});
