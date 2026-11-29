import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { LOCALES } from "@lcsp/contracts/shared";
import { resolveMessage } from "@lcsp/i18n";

const read = (relative: string) =>
  readFile(new URL(`../src/${relative}`, import.meta.url), "utf8");

const SHELL = "features/workspace/components/organisms/assessment-app-shell.tsx";
const SIDEBAR = "features/workspace/components/organisms/app-sidebar.tsx";
const NAV_ITEM = "features/workspace/components/molecules/sidebar-nav-item.tsx";
const ACCOUNT_TRIGGER =
  "features/workspace/components/molecules/sidebar-account-trigger.tsx";
const HEADER_CONTROLS =
  "features/workspace/components/molecules/sidebar-header-controls.tsx";
const TABS =
  "features/assessment-runtime/components/organisms/assessment-workspace-layout.tsx";
const BREADCRUMB = "features/workspace/utils/shell-breadcrumb.ts";

test("R143/R144 sidebar nav items follow the Figma 36px pitch, 204px block and 7px control radius", async () => {
  const [item, sidebar] = await Promise.all([read(NAV_ITEM), read(SIDEBAR)]);
  assert.match(item, /\bh-8\b/);
  assert.match(item, /\bpx-2\b/);
  assert.match(item, /\brounded-sm\b/);
  assert.doesNotMatch(item, /\brounded-lg\b/);
  assert.match(item, /w-0\.75/);
  // 32px items separated by a 4px gap give the Figma 36px pitch.
  assert.match(sidebar, /flex flex-col gap-1/);
  assert.match(sidebar, /shrink-0 px-2 pt-3/);
});

test("R143/R144 sidebar identity uses the LCSPLogo lockup and keeps the Workspace caption", async () => {
  const sidebar = await read(SIDEBAR);
  assert.match(sidebar, /variant=\{LCSP_LOGO_VARIANTS\.lockup\}/);
  assert.doesNotMatch(sidebar, /variant=\{LCSP_LOGO_VARIANTS\.mark\}/);
  assert.match(sidebar, /pages\.appShell\.workspaceNavigation/);
});

test("R143/R144 account block shows the My workspace / Account & preferences pair", async () => {
  const trigger = await read(ACCOUNT_TRIGGER);
  assert.match(trigger, /pages\.appShell\.accountLabel/);
  assert.match(trigger, /pages\.appShell\.accountDescription/);
  assert.match(trigger, /bg-brand-mint/);
  assert.match(trigger, /text-\[11px\]|text-xs/);
});

test("R145/R146 header is 48px with a sidebar trigger, separator, breadcrumb and EN locale menu", async () => {
  const shell = await read(SHELL);
  assert.match(shell, /<header className="flex h-12 shrink-0/);
  assert.doesNotMatch(shell, /h-13/);
  assert.match(shell, /data-slot="shell-header-separator"/);
  assert.match(shell, /buildShellBreadcrumb/);
  assert.match(shell, /ChevronDownIcon/);
  // The old two-line uppercase eyebrow must be gone.
  assert.doesNotMatch(shell, /tracking-\[0\.14em\]/);
  assert.doesNotMatch(shell, /\buppercase\b/);
  // Sidebar toggle lives in the header; the sidebar control row only keeps search/back/forward.
  assert.match(shell, /showToggle=\{false\}/);
  const controls = await read(HEADER_CONTROLS);
  assert.match(controls, /showToggle = true/);
});

test("R145/R146 breadcrumb builder joins workspace and current page with the shared separator", async () => {
  const { buildShellBreadcrumb, SHELL_BREADCRUMB_SEPARATOR } = await import(
    new URL(`../src/${BREADCRUMB}`, import.meta.url).href
  );
  assert.equal(SHELL_BREADCRUMB_SEPARATOR, " / ");
  assert.equal(
    buildShellBreadcrumb({ rootLabel: "Workspace", currentLabel: "Overview" }),
    "Workspace / Overview",
  );
  assert.equal(
    buildShellBreadcrumb({ rootLabel: "Workspace", currentLabel: "" }),
    "Workspace",
  );
  assert.equal(
    buildShellBreadcrumb({ rootLabel: "Workspace", currentLabel: "Workspace" }),
    "Workspace",
  );
});

test("R147 assessment tabs use the Figma segmented control metrics", async () => {
  const tabs = await read(TABS);
  assert.match(tabs, /min-h-9/);
  assert.match(tabs, /bg-muted p-0\.75/);
  assert.match(tabs, /\bh-7\.5\b/);
  assert.match(tabs, /\bpx-6\b/);
  assert.match(tabs, /\brounded-sm\b/);
  assert.match(tabs, /border border-border bg-card text-foreground shadow-xs/);
  assert.doesNotMatch(tabs, /rounded-lg bg-muted p-1/);
});

test("R017 mobile customer navigation lists all seven destinations and can be closed", async () => {
  const [shell, nav] = await Promise.all([
    read(SHELL),
    read("features/workspace/config/app-shell-navigation.ts"),
  ]);
  for (const key of [
    "overview",
    "assessments",
    "followUpRequests",
    "legalLibrary",
    "reports",
    "artifacts",
  ]) {
    assert.match(nav, new RegExp(`pages\\.appShell\\.${key}`));
  }
  assert.match(shell, /<SheetContent side="left"/);
  assert.match(shell, /pages\.appShell\.mobileTitle/);
});

test("shell copy resolves in en and vi with Figma wording", () => {
  const [en, vi] = [LOCALES[0], LOCALES[1]];
  for (const locale of [en, vi]) {
    for (const key of [
      "pages.appShell.accountLabel",
      "pages.appShell.accountDescription",
    ]) {
      const value = resolveMessage(
        locale,
        key as Parameters<typeof resolveMessage>[1],
      );
      assert.ok(value && value !== key, `${locale} ${key}`);
    }
  }
  assert.equal(resolveMessage("en", "pages.appShell.accountLabel"), "My workspace");
  assert.equal(
    resolveMessage("en", "pages.appShell.accountDescription"),
    "Account & preferences",
  );
  assert.equal(resolveMessage("en", "pages.appShell.legalLibrary"), "Legal library");
});
