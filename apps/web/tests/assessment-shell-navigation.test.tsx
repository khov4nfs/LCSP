import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveMessage } from "@lcsp/i18n";
import React, { act, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ZapIcon } from "lucide-react";

import { click, installFetch, render, settle } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { Button } from "../src/components/ui/button.tsx";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../src/components/ui/tooltip.tsx";
import { NotificationBell } from "../src/features/notifications/components/organisms/notification-bell.tsx";
import { AppSidebar } from "../src/features/workspace/components/organisms/app-sidebar.tsx";
import { useWorkspaceUiStore } from "../src/features/workspace/stores/workspace-ui-store.ts";
import {
  useWorkspaceBreadcrumbTrail,
  WorkspaceBreadcrumbProvider,
} from "../src/features/workspace/hooks/use-workspace-breadcrumb-trail.tsx";
import { ShellHeaderMain } from "../src/features/workspace/components/molecules/shell-header-main.tsx";
import {
  buildShellBreadcrumb,
  resolveShellSectionTitle,
} from "../src/features/workspace/utils/shell-breadcrumb.ts";
import { ShellNavigationSheet } from "../src/features/workspace/components/molecules/shell-navigation-sheet.tsx";

setAppLocale("en");

const t = (key: string) =>
  resolveMessage("en", key as Parameters<typeof resolveMessage>[1]);

const NAVIGATION_LABEL_KEYS = [
  "pages.appShell.overview",
  "pages.appShell.assessments",
  "pages.appShell.followUpRequests",
  "pages.appShell.legalLibrary",
  "pages.appShell.reports",
  "pages.appShell.settings",
] as const;

function noop() {}

/** Mirrors how the shell wires the sheet: controlled open state + the shared sidebar as content. */
function SheetHarness({ pathname }: { pathname: string }) {
  const [open, setOpen] = useState(true);
  return (
    <TooltipProvider>
      <ShellNavigationSheet
        open={open}
        onOpenChange={setOpen}
        title={t("pages.appShell.mobileTitle")}
        description={t("pages.appShell.mobileDescription")}
      >
        <AppSidebar
          accountControl={<span data-testid="account" />}
          assessments={[]}
          onBack={noop}
          onForward={noop}
          onNavigate={() => setOpen(false)}
          onOpenSettings={noop}
          onSearch={noop}
          onSignOut={noop}
          onToggleCollapse={noop}
          pathname={pathname}
          signOutPending={false}
        />
      </ShellNavigationSheet>
    </TooltipProvider>
  );
}

function dialog(): HTMLElement | null {
  return document.body.querySelector('[role="dialog"]');
}

test("mobile navigation sheet opens with all seven destinations in the active locale", async () => {
  render(<SheetHarness pathname="/assessments" />);
  await settle();
  const sheet = dialog();
  assert.ok(sheet, "sheet dialog is open");
  assert.equal(
    sheet.querySelector('[data-slot="sheet-title"]')?.textContent,
    t("pages.appShell.mobileTitle"),
  );
  const entries = [...sheet.querySelectorAll("a, button")].map((element) =>
    (element.textContent ?? "").trim(),
  );
  for (const key of NAVIGATION_LABEL_KEYS) {
    assert.ok(
      entries.includes(t(key)),
      `${key} -> "${t(key)}" listed in the sheet`,
    );
  }
});

test("mobile navigation sheet marks only the current destination with aria-current", async () => {
  render(<SheetHarness pathname="/assessments" />);
  await settle();
  const current = [
    ...(dialog()?.querySelectorAll('[aria-current="page"]') ?? []),
  ];
  assert.equal(current.length, 1);
  assert.equal(
    (current[0].textContent ?? "").trim(),
    t("pages.appShell.assessments"),
  );
});

test("mobile navigation sheet closes from its close button", async () => {
  render(<SheetHarness pathname="/workspace" />);
  await settle();
  const close = dialog()?.querySelector('[data-slot="sheet-close"]');
  assert.ok(close, "close control is present");
  click(close);
  await settle();
  assert.equal(dialog(), null, "sheet is removed after close");
});

test("mobile navigation sheet closes on Escape", async () => {
  render(<SheetHarness pathname="/workspace" />);
  await settle();
  assert.ok(dialog());
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  await settle();
  assert.equal(dialog(), null, "sheet is removed after Escape");
});

test("shell header truncates a long breadcrumb and keeps the actions as a separated sibling", () => {
  const longCurrent = "Assessment with a very long name ".repeat(6).trim();
  const longBreadcrumb = `${t("pages.appShell.workspaceNavigation")} / ${longCurrent}`;
  const container = render(
    <ShellHeaderMain
      breadcrumb={longBreadcrumb}
      actions={<button type="button">{t("pages.appShell.quickActions")}</button>}
    />,
  );
  const crumb = container.querySelector('[data-slot="shell-header-breadcrumb"]');
  const actions = container.querySelector('[data-slot="shell-header-actions"]');
  assert.ok(crumb && actions);
  // Breadcrumb shrinks (min-w-0 flex-1) and its current page segment ellipsizes instead of overlapping.
  assert.ok(crumb.classList.contains("min-w-0"));
  assert.ok(crumb.classList.contains("flex-1"));
  const page = crumb.querySelector('[data-slot="breadcrumb-page"]');
  assert.ok(page?.classList.contains("truncate"));
  assert.equal(page?.textContent, longCurrent);
  // Actions never shrink, sit directly after the breadcrumb and keep a gap from it.
  assert.equal(crumb.nextElementSibling, actions);
  assert.ok(actions.classList.contains("shrink-0"));
  assert.ok(actions.classList.contains("ml-3"));
  assert.equal(
    actions.querySelector("button")?.textContent,
    t("pages.appShell.quickActions"),
  );
});

test("shell header breadcrumb separator swaps ChevronRightIcon to ChevronDownIcon and opens sibling dropdown", async () => {
  const container = render(
    <ShellHeaderMain
      breadcrumb="Workspace / Follow-up requests"
      siblings={[
        { key: "/workspace", label: "Overview", href: "/workspace" },
        {
          key: "/workspace/compliance",
          label: "Follow-up requests",
          href: "/workspace/compliance",
          active: true,
        },
        { key: "/laws", label: "Legal library", href: "/laws" },
      ]}
      actions={<button type="button">Quick actions</button>}
    />,
  );
  const trigger = container.querySelector("[data-slot='dropdown-menu-trigger']");
  assert.ok(trigger, "separator must render DropdownMenuTrigger when siblings are provided");
  assert.ok(trigger.querySelector("svg.lucide-chevron-right"));
  assert.equal(trigger.querySelector("svg.lucide-chevron-down"), null);
  click(trigger);
  await settle();
  assert.ok(trigger.querySelector("svg.lucide-chevron-down"));
  assert.equal(trigger.querySelector("svg.lucide-chevron-right"), null);
  const hrefs = Array.from(
    document.body.querySelectorAll("[data-slot='dropdown-menu-item']"),
  ).map((item) => item.getAttribute("href"));
  assert.deepEqual(hrefs, ["/workspace", "/workspace/compliance", "/laws"]);
});

test("platform section collapse button toggles platform navigation links while keeping New accessible", async () => {
  useWorkspaceUiStore.getState().setPlatformSectionCollapsed(false);
  const container = render(
    <TooltipProvider>
      <AppSidebar
        accountControl={<span data-testid="account" />}
        assessments={[]}
        onBack={noop}
        onForward={noop}
        onOpenSettings={noop}
        onSearch={noop}
        onSignOut={noop}
        onToggleCollapse={noop}
        pathname="/workspace"
        signOutPending={false}
      />
    </TooltipProvider>,
  );
  await settle();

  const trigger = container.querySelector<HTMLButtonElement>(
    '[data-platform-collapse-trigger="true"]',
  );
  assert.ok(trigger, "platform collapse button is present");
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(
    trigger.getAttribute("aria-label"),
    t("pages.appShell.platformCollapse"),
  );
  const triggerIcon = trigger.querySelector("svg");
  assert.ok(triggerIcon?.classList.contains("rotate-0"));
  assert.ok(container.querySelector('a[href="/assessments"]'));

  click(trigger);
  await settle();

  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(
    trigger.getAttribute("aria-label"),
    t("pages.appShell.platformExpand"),
  );
  assert.ok(trigger.querySelector("svg")?.classList.contains("rotate-180"));
  assert.equal(container.querySelector('a[href="/assessments"]'), null);
  assert.ok(
    container.querySelector('a[href="/assessments/new"]'),
    "New assessment link remains visible when Platform is collapsed",
  );

  click(trigger);
  await settle();

  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.ok(container.querySelector('a[href="/assessments"]'));
  useWorkspaceUiStore.getState().setPlatformSectionCollapsed(false);
});

test("ShellHeaderMain bounds multi-segment breadcrumbs and keeps NotificationBell beside the Zap quick-actions icon trigger", async () => {
  setAppLocale("en");
  const fetchStub = installFetch({
    "GET /api/notifications/unread-count": { unreadCount: 1, openCount: 1 },
    "GET /api/notifications": {
      items: [],
      total: 0,
      hasMore: false,
      unreadCount: 1,
      openCount: 1,
    },
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  try {
    const container = render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ShellHeaderMain
            breadcrumb="Workspace / Assessments"
            actions={
              <>
                <NotificationBell />
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        data-slot="quick-actions-trigger"
                        aria-label={t("pages.appShell.quickActions")}
                      >
                        <ZapIcon className="size-4" aria-hidden="true" />
                      </Button>
                    }
                  />
                  <TooltipContent>{t("pages.appShell.quickActions")}</TooltipContent>
                </Tooltip>
              </>
            }
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await settle();

    const breadcrumbContainer = container.querySelector(
      '[data-slot="shell-header-breadcrumb"]',
    );
    assert.ok(breadcrumbContainer?.classList.contains("overflow-hidden"));
    assert.ok(
      breadcrumbContainer
        ?.querySelector('[data-slot="breadcrumb"]')
        ?.classList.contains("min-w-0"),
    );

    const actions = container.querySelector('[data-slot="shell-header-actions"]');
    assert.ok(actions, "header actions slot is rendered");
    const bell = actions.querySelector('[data-slot="notification-bell-trigger"]');
    assert.ok(bell, "NotificationBell renders in shared desktop/mobile header actions");
    assert.equal(bell.closest(".lg\\:hidden"), null);

    const quickActions = actions.querySelector<HTMLButtonElement>(
      '[data-slot="quick-actions-trigger"]',
    );
    assert.ok(quickActions, "Zap icon Quick actions button is rendered");
    assert.equal((quickActions.textContent ?? "").trim(), "");
    assert.equal(quickActions.getAttribute("aria-label"), t("pages.appShell.quickActions"));
    assert.ok(quickActions.querySelector("svg.lucide-zap"));
  } finally {
    fetchStub.restore();
    client.clear();
  }
});

test("ShellHeaderMain renders a single interactive chevron separator when a section with siblings leads into a deeper assessment crumb", async () => {
  setAppLocale("vi");
  try {
    function AssessmentTrailProbe() {
      useWorkspaceBreadcrumbTrail(5, [
        { key: "assessment", label: "LCSP harness test 2" },
      ]);
      return null;
    }

    const container = render(
      <WorkspaceBreadcrumbProvider>
        <AssessmentTrailProbe />
        <ShellHeaderMain
          breadcrumb={buildShellBreadcrumb({
            rootLabel: "Nền tảng",
            currentLabel: "Đánh giá",
          })}
          currentHref="/assessments"
          siblings={[
            { key: "/workspace", label: "Tổng quan", href: "/workspace" },
            {
              key: "/assessments",
              label: "Đánh giá",
              href: "/assessments",
              active: true,
            },
          ]}
          actions={<button type="button">Quick actions</button>}
        />
      </WorkspaceBreadcrumbProvider>,
    );
    await settle();

    const separators = container.querySelectorAll(
      '[data-slot="breadcrumb-separator"]',
    );
    assert.equal(
      separators.length,
      1,
      `Expected exactly 1 separator between "Đánh giá" and "LCSP harness test 2", saw ${separators.length}`,
    );
    assert.ok(
      separators[0]?.querySelector('[data-slot="dropdown-menu-trigger"]'),
      "Single separator between top section and assessment name retains sibling dropdown trigger",
    );
    assert.equal(
      resolveShellSectionTitle({
        assessmentId: "07bf69cc-8fdd-44f5-bc89-0aa71e4ead38",
        activeWorkspaceLabel: "Đánh giá",
        activeAssessmentLabel: "Tổng quan",
        fallbackTitle: "Đánh giá",
      }),
      "Đánh giá",
    );
  } finally {
    setAppLocale("en");
  }
});
