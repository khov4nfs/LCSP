import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES } from "@lcsp/contracts/legal-source";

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

/** Serves the version list for the list route and the fixture version for every version route. */
function versionResponse(url: URL) {
  return url.pathname === `/api${VERSION_LIST_PATH}`
    ? fixture.versionList
    : fixture.version;
}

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
  let imports = 0;
  await page.route("**/api/admin/legal-source**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST") {
      if (url.pathname.endsWith("/upload")) {
        uploads++;
        expect(route.request().postData()).toContain(
          LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES.REFERENCE_ONLY,
        );
      } else if (url.pathname.endsWith("/import")) {
        imports++;
        expect(route.request().postDataJSON().corpusRole).toBe(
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
  await page
    .getByRole("link", { name: fixture.version.version, exact: true })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`${VERSION_LIST_PATH}/${fixture.version.id}$`),
  );
  await expect(
    page.getByRole("heading", {
      name: `Legal Source Version ${fixture.version.version}`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByText("Technical ingestion stub")).toHaveCount(0);
  await expect(page.getByText(`Version ${fixture.version.version}`, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Documents", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Build rules", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Results", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Draft management", exact: true })).toHaveCount(0);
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
  await expect(page.getByText(/Document accepted by the server/)).toBeVisible();
  await page
    .getByRole("button", { name: "Import from URL", exact: true })
    .click();
  const importDialog = page.getByRole("dialog");
  await importDialog
    .getByLabel("Document purpose", { exact: true })
    .selectOption(LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES.REFERENCE_ONLY);
  await importDialog
    .locator('input[type="url"]')
    .fill("https://example.test/technical-stub.txt");
  await importDialog
    .getByRole("button", { name: "Import document", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(imports).toBe(1);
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
