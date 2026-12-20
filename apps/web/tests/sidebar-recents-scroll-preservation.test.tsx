import assert from "node:assert/strict";
import { test } from "node:test";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  AppRouterContext,
  type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { settle } from "./support/dom.ts";
import { TooltipProvider } from "../src/components/ui/tooltip.tsx";
import {
  AppSidebar,
  SIDEBAR_RECENT_LOAD_STATES,
} from "../src/features/workspace/components/organisms/app-sidebar.tsx";
import type { AssessmentSummary } from "../src/features/workspace/types/workspace.types.ts";

function noop() {}

const testRouter = {
  back: noop,
  forward: noop,
  refresh: noop,
  push: noop,
  replace: noop,
  prefetch: noop,
  bfcacheId: "test-bfcache",
} as unknown as AppRouterInstance;

function makeAssessments(count: number): AssessmentSummary[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `assessment-${index + 1}`,
    name: `Assessment ${index + 1}`,
    lifecycle: {
      state: "ACTIVE",
      assessmentRevision: 1,
    },
    runtime: null,
    created_at: "2026-12-19T08:00:00.000Z",
  }));
}

/**
 * Simulates the route-keyed remount performed by `AppShell` (`key={assessmentId ?? getAppShellKey(pathname)}`)
 * when navigating from `/workspace` to an assessment workspace `/assessments/<id>`.
 */
function renderSidebarShell(params: {
  root: ReturnType<typeof createRoot>;
  queryClient: QueryClient;
  shellKey: string;
  pathname: string;
  assessments: AssessmentSummary[];
  recentLoadState?: (typeof SIDEBAR_RECENT_LOAD_STATES)[keyof typeof SIDEBAR_RECENT_LOAD_STATES];
}) {
  act(() => {
    params.root.render(
      <AppRouterContext.Provider value={testRouter}>
        <QueryClientProvider client={params.queryClient}>
          <TooltipProvider key={params.shellKey}>
            <AppSidebar
              accountControl={<span data-testid="account" />}
              assessments={params.assessments}
              onBack={noop}
              onForward={noop}
              onOpenSettings={noop}
              onSearch={noop}
              onSignOut={noop}
              onToggleCollapse={noop}
              pathname={params.pathname}
              recentLoadState={
                params.recentLoadState ?? SIDEBAR_RECENT_LOAD_STATES.idle
              }
              signOutPending={false}
            />
          </TooltipProvider>
        </QueryClientProvider>
      </AppRouterContext.Provider>,
    );
  });
}

test("preserves sidebar recent assessments scroll position across route-keyed shell remounts", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const assessments = makeAssessments(20);

  try {
    renderSidebarShell({
      root,
      queryClient,
      shellKey: "workspace",
      pathname: "/workspace",
      assessments,
    });
    await settle();

    const initialScroller = container.querySelector<HTMLElement>(
      '[data-slot="sidebar-recents-scroll"]',
    );
    assert.ok(initialScroller, "sidebar recents scroll container is mounted");
    // The version list remains scrollable without displaying a native scrollbar.
    assert.ok(initialScroller.classList.contains("overflow-y-auto"));
    assert.ok(initialScroller.classList.contains("scrollbar-none"));

    // Simulate user scrolling down to select an assessment near the bottom.
    act(() => {
      initialScroller.scrollTop = 240;
      initialScroller.dispatchEvent(new window.Event("scroll", { bubbles: false }));
    });
    assert.equal(initialScroller.scrollTop, 240);

    // Navigate to a selected assessment workspace (causes route-key remount of AssessmentAppShell/AppSidebar).
    renderSidebarShell({
      root,
      queryClient,
      shellKey: "assessment-18",
      pathname: "/assessments/assessment-18",
      assessments,
    });
    await settle();

    const remountedScroller = container.querySelector<HTMLElement>(
      '[data-slot="sidebar-recents-scroll"]',
    );
    assert.ok(
      remountedScroller,
      "sidebar recents scroll container is mounted after route change",
    );
    assert.equal(
      remountedScroller.scrollTop,
      240,
      "sidebar recents scrollTop must stay at 240 instead of resetting to 0",
    );

    // Also verify when the remounted sidebar briefly renders a loading state before assessments arrive.
    renderSidebarShell({
      root,
      queryClient,
      shellKey: "assessment-19",
      pathname: "/assessments/assessment-19",
      assessments: [],
      recentLoadState: SIDEBAR_RECENT_LOAD_STATES.loading,
    });
    await settle();

    renderSidebarShell({
      root,
      queryClient,
      shellKey: "assessment-19",
      pathname: "/assessments/assessment-19",
      assessments,
      recentLoadState: SIDEBAR_RECENT_LOAD_STATES.idle,
    });
    await settle();

    const loadedScroller = container.querySelector<HTMLElement>(
      '[data-slot="sidebar-recents-scroll"]',
    );
    assert.ok(loadedScroller);
    assert.equal(
      loadedScroller.scrollTop,
      240,
      "sidebar recents scrollTop must still restore to 240 after loading state resolves",
    );
  } finally {
    act(() => {
      root.unmount();
    });
    queryClient.clear();
    container.remove();
  }
});
