import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

// Verify the Admin form with isolated API fixtures; no provider key or inference is used.
for (const width of [1440, 390]) {
  test(`Admin discovers DeepSeek and configures reasoning at ${width}px`, async ({
    page,
  }) => {
    await authenticateBillingE2e(page, BILLING_E2E_TOKENS.admin);
    await page.setViewportSize({ width, height: 1100 });
    let saved: Record<string, unknown> | undefined;
    const fixture = JSON.parse(
      await readFile(
        "apps/web/src/public/assets/mocks/deepseek-provider-management.json",
        "utf8",
      ),
    );
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/api/admin/ai-configuration**", async (route) => {
      if (route.request().method() === "PUT") {
        saved = route.request().postDataJSON();
        fixture.configuration = {
          ...saved,
          version: 2,
          connections: fixture.configuration.connections,
        };
      }
      return route.fulfill({
        json: {
          ok: true,
          data: new URL(route.request().url()).pathname.endsWith(
            "/providers/models",
          )
            ? fixture.models
            : fixture.configuration,
        },
      });
    });
    await page.goto("/admin/ai-configuration?tab=MODELS");
    await page
      .getByRole("button", { name: "Edit: DeepSeek Flash", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog
      .getByRole("button", { name: "Load models", exact: true })
      .click();
    await dialog
      .getByRole("combobox", { name: "Choose a discovered model", exact: true })
      .selectOption("deepseek-flash");
    await expect(
      dialog.getByLabel("Maximum output tokens", { exact: true }),
    ).toHaveValue("32768");
    await dialog
      .getByRole("combobox", { name: "Thinking", exact: true })
      .selectOption("ENABLED");
    await dialog
      .getByRole("combobox", { name: "Reasoning effort", exact: true })
      .selectOption("LOW");
    await dialog
      .getByRole("combobox", { name: "Thinking", exact: true })
      .selectOption("DISABLED");
    await expect(
      dialog.getByRole("combobox", { name: "Reasoning effort", exact: true }),
    ).toHaveValue("DEFAULT");
    await expect(
      dialog.getByRole("combobox", { name: "Reasoning effort", exact: true }),
    ).toBeDisabled();
    await dialog
      .getByRole("button", { name: "Save configuration", exact: true })
      .click();
    await expect.poll(() => saved).toBeDefined();
    expect(saved).toMatchObject({
      models: [
        {
          model: "deepseek-flash",
          maxOutputTokens: 32768,
          inference: { thinking: "DISABLED", effort: "DEFAULT" },
        },
      ],
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    expect(errors).toEqual([]);
  });
}
