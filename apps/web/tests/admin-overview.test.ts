import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement, StrictMode } from "react";
import type { MessageKey } from "@lcsp/i18n";
import {
  ADMIN_OVERVIEW_ACTION_KEYS,
  ADMIN_OVERVIEW_PERIODS,
  type AdminOverviewPeriod,
  type AdminOverviewStats,
} from "@lcsp/contracts/auth";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});
const testWindow = dom.window;
(globalThis as unknown as { self: unknown }).self = testWindow;
for (const name of [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLButtonElement",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "MutationObserver",
  "getComputedStyle",
] as const) {
  Object.defineProperty(globalThis, name, {
    configurable: true,
    value: name === "window" ? testWindow : testWindow[name],
  });
}
for (const name of ["requestAnimationFrame", "cancelAnimationFrame"] as const) {
  Object.defineProperty(globalThis, name, {
    configurable: true,
    value: testWindow[name].bind(testWindow),
  });
}
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});
Object.defineProperty(testWindow, "matchMedia", {
  configurable: true,
  value: () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }),
});

const { createRoot } = await import("react-dom/client");
const { formatAppMessage, resolveAppMessage } = await import("../src/lib/i18n.ts");
const { AdminPeriodSelector } = await import(
  "../src/features/admin/components/molecules/admin-period-selector.tsx"
);
const { AdminOverviewMetricCard } = await import(
  "../src/features/admin/components/atoms/admin-overview-metric-card.tsx"
);
const { AdminAssessmentActivityCard } = await import(
  "../src/features/admin/components/molecules/admin-assessment-activity-card.tsx"
);
const { AdminUserStatusCard } = await import(
  "../src/features/admin/components/molecules/admin-user-status-card.tsx"
);
const { AdminRecentActivityCard } = await import(
  "../src/features/admin/components/molecules/admin-recent-activity-card.tsx"
);
const { AdminLegalSourceStatusCard } = await import(
  "../src/features/admin/components/molecules/admin-legal-source-status-card.tsx"
);
const { AdminOperationalPrioritiesCard } = await import(
  "../src/features/admin/components/molecules/admin-operational-priorities-card.tsx"
);

const fixtureData: AdminOverviewStats = {
  period: ADMIN_OVERVIEW_PERIODS.p30d,
  periodDays: 30,
  summary: {
    totalUsers: { count: 876, periodChange: 38 },
    activeUsers: { count: 842, percentageOfTotal: 96.1 },
    assessments: { totalCount: 2417, periodCompletedCount: 312 },
    currentLegalSource: {
      version: "v2026.08.31",
      sourceCount: 184,
      ruleCount: null,
    },
  },
  assessmentActivity: {
    points: [
      {
        date: "2026-08-20",
        timestamp: "2026-08-20T00:00:00.000Z",
        startedCount: 12,
        completedCount: 10,
      },
      {
        date: "2026-09-02",
        timestamp: "2026-09-02T00:00:00.000Z",
        startedCount: 24,
        completedCount: 18,
      },
    ],
    totalStarted: 36,
    totalCompleted: 312,
    startDate: "2026-08-20T00:00:00.000Z",
    endDate: "2026-09-02T00:00:00.000Z",
  },
  accountDistribution: {
    activeCount: 842,
    invitedCount: 64,
    suspendedCount: 34,
    deactivatedCount: 0,
    totalCount: 940,
  },
  recentActivity: [
    {
      id: "evt-1",
      eventType: "AUTH_ADMIN_USER_SUSPENDED",
      actionKey: ADMIN_OVERVIEW_ACTION_KEYS.suspendedAccount,
      occurredAt: "2026-09-11T10:24:00.000Z",
      adminEmail: "admin@example.com",
      adminName: "Admin",
      target: "linh@example.com",
    },
    {
      id: "evt-2",
      eventType: "LEGAL_SOURCE_VERSION_ACTIVATED",
      actionKey: ADMIN_OVERVIEW_ACTION_KEYS.activatedLegalSource,
      occurredAt: "2026-09-11T09:05:00.000Z",
      adminEmail: "admin@example.com",
      adminName: "Admin",
      target: "v2026.08.31",
    },
  ],
  legalSourceStatus: {
    current: {
      version: "v2026.08.31",
      sourceCount: 184,
      ruleCount: null,
      activatedAt: "2026-08-31T00:00:00.000Z",
    },
    draft: {
      version: "v2026.09.02-draft",
      sourceCount: 188,
      ruleCount: null,
      createdAt: "2026-09-02T00:00:00.000Z",
    },
  },
  operationalPriorities: {
    awaitingInputCount: 12,
    failedAssessmentsCount: 6,
    pendingLegalReviewsCount: 4,
    totalExceptionsCount: 18,
    totalOutstandingCount: 22,
    totalLegalSourcesCount: 372,
  },
};

function renderComponent(element: React.ReactElement) {
  const container = testWindow.document.createElement("div");
  testWindow.document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(createElement(StrictMode, null, element));
  });
  return {
    container,
    cleanup: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

test("AdminPeriodSelector renders selected period and opens dropdown menu on click", () => {
  let selected: AdminOverviewPeriod = ADMIN_OVERVIEW_PERIODS.p30d;
  const { container, cleanup } = renderComponent(
    createElement(AdminPeriodSelector, {
      selectedPeriod: selected,
      onSelectPeriod: (p) => {
        selected = p;
      },
    }),
  );

  const button = container.querySelector("button");
  assert.ok(button);
  const expectedP30Label = resolveAppMessage(
    "pages.admin.overview.periods.p30d" as MessageKey,
  );
  assert.equal(button.textContent?.trim(), expectedP30Label);

  // Click to open
  act(() => {
    button.dispatchEvent(new testWindow.MouseEvent("click", { bubbles: true }));
  });

  const options = container.querySelectorAll("[role='option']");
  assert.equal(options.length, 3);

  // Select 7 days
  act(() => {
    options[0].dispatchEvent(
      new testWindow.MouseEvent("click", { bubbles: true }),
    );
  });

  assert.equal(selected, ADMIN_OVERVIEW_PERIODS.p7d);
  cleanup();
});

test("AdminPeriodSelector supports full keyboard navigation (ArrowDown, ArrowUp, Enter, Escape)", () => {
  let selected: AdminOverviewPeriod = ADMIN_OVERVIEW_PERIODS.p30d;
  const { container, cleanup } = renderComponent(
    createElement(AdminPeriodSelector, {
      selectedPeriod: selected,
      onSelectPeriod: (p) => {
        selected = p;
      },
    }),
  );

  const trigger = container.querySelector("button");
  assert.ok(trigger);

  // Open with ArrowDown
  act(() => {
    trigger.dispatchEvent(
      new testWindow.KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
      }),
    );
  });

  let listbox = container.querySelector("[role='listbox']");
  assert.ok(listbox);

  // Test Escape closes listbox
  act(() => {
    listbox?.dispatchEvent(
      new testWindow.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  assert.equal(container.querySelector("[role='listbox']"), null);

  // Re-open with ArrowUp
  act(() => {
    trigger.dispatchEvent(
      new testWindow.KeyboardEvent("keydown", {
        key: "ArrowUp",
        bubbles: true,
      }),
    );
  });
  listbox = container.querySelector("[role='listbox']");
  assert.ok(listbox);

  // Navigate with ArrowDown
  act(() => {
    listbox?.dispatchEvent(
      new testWindow.KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
      }),
    );
  });

  // Select with Enter
  act(() => {
    listbox?.dispatchEvent(
      new testWindow.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });

  assert.equal(selected, ADMIN_OVERVIEW_PERIODS.p90d);
  cleanup();
});

test("AdminOverviewMetricCard renders label, value, subtitle and handles unavailable state gracefully", () => {
  const { container, cleanup } = renderComponent(
    createElement(AdminOverviewMetricCard, {
      label: "Total users",
      value: 876,
      subtitle: "+38 in the last 30 days",
    }),
  );

  assert.match(container.textContent ?? "", /Total users/);
  assert.match(container.textContent ?? "", /876/);
  assert.match(container.textContent ?? "", /\+38 in the last 30 days/);
  cleanup();

  // Test null / unavailable value rendering dash
  const { container: containerNull, cleanup: cleanupNull } = renderComponent(
    createElement(AdminOverviewMetricCard, {
      label: "Total users",
      value: null,
      subtitle: "—",
    }),
  );

  assert.match(containerNull.textContent ?? "", /—/);
  cleanupNull();
});

test("AdminAssessmentActivityCard renders points, completion count and labels", () => {
  const { container, cleanup } = renderComponent(
    createElement(AdminAssessmentActivityCard, {
      points: fixtureData.assessmentActivity.points,
      totalCompleted: fixtureData.assessmentActivity.totalCompleted,
      totalStarted: 312,
      totalUsersCount: 876,
      periodDays: 30,
      startDate: fixtureData.assessmentActivity.startDate,
      endDate: fixtureData.assessmentActivity.endDate,
    }),
  );

  const title = resolveAppMessage(
    "pages.admin.overview.assessmentActivity.title" as MessageKey,
  );

  assert.match(container.textContent ?? "", new RegExp(title, "i"));
  assert.match(container.textContent ?? "", /312/);
  // Assert the localized cohort count, not an English-only phrase.
  assert.ok(
    (container.textContent ?? "").includes(
      formatAppMessage(
        "pages.admin.overview.assessmentActivity.completedInCohort" as MessageKey,
        { count: fixtureData.assessmentActivity.totalCompleted },
      ),
    ),
  );
  cleanup();
});

test("AdminUserStatusCard renders status rows and total count accurately", () => {
  const { container, cleanup } = renderComponent(
    createElement(AdminUserStatusCard, {
      distribution: fixtureData.accountDistribution,
    }),
  );

  const title = resolveAppMessage(
    "pages.admin.overview.accountStatus.title" as MessageKey,
  );
  const activeLabel = resolveAppMessage(
    "pages.admin.overview.accountStatus.active" as MessageKey,
  );
  const invitedLabel = resolveAppMessage(
    "pages.admin.overview.accountStatus.invited" as MessageKey,
  );
  const suspendedLabel = resolveAppMessage(
    "pages.admin.overview.accountStatus.suspended" as MessageKey,
  );

  assert.match(container.textContent ?? "", new RegExp(title, "i"));
  assert.match(container.textContent ?? "", new RegExp(activeLabel, "i"));
  assert.match(container.textContent ?? "", /842/);
  assert.match(container.textContent ?? "", new RegExp(invitedLabel, "i"));
  assert.match(container.textContent ?? "", /64/);
  assert.match(container.textContent ?? "", new RegExp(suspendedLabel, "i"));
  assert.match(container.textContent ?? "", /34/);
  assert.match(container.textContent ?? "", /940/);
  cleanup();
});

test("AdminRecentActivityCard renders audit-safe table rows with localized actions", () => {
  const { container, cleanup } = renderComponent(
    createElement(AdminRecentActivityCard, {
      items: fixtureData.recentActivity,
    }),
  );

  const title = resolveAppMessage(
    "pages.admin.overview.recentActivity.title" as MessageKey,
  );
  const suspendedStatusLabel = resolveAppMessage(
    "pages.admin.overview.recentActivity.statuses.suspended" as MessageKey,
  );

  assert.match(container.textContent ?? "", new RegExp(title, "i"));
  assert.match(
    container.textContent ?? "",
    new RegExp(suspendedStatusLabel, "i"),
  );
  assert.match(container.textContent ?? "", /linh@example\.com/);
  assert.match(container.textContent ?? "", /v2026\.08\.31/);
  cleanup();

  // Test human-readable action labels when target is null or opaque
  const suspendedActionLabel = resolveAppMessage(
    "pages.admin.overview.recentActivity.actions.suspendedAccount" as MessageKey,
  );
  const activatedActionLabel = resolveAppMessage(
    "pages.admin.overview.recentActivity.actions.activatedLegalSource" as MessageKey,
  );
  const { container: fallbackContainer, cleanup: fallbackCleanup } =
    renderComponent(
      createElement(AdminRecentActivityCard, {
        items: [
          {
            id: "evt-null",
            eventType: "AUTH_ADMIN_USER_SUSPENDED",
            actionKey: ADMIN_OVERVIEW_ACTION_KEYS.suspendedAccount,
            occurredAt: "2026-09-11T10:24:00.000Z",
            adminEmail: null,
            adminName: null,
            target: null,
          },
          {
            id: "evt-opaque",
            eventType: "event.legal-source.activated.v1",
            actionKey: ADMIN_OVERVIEW_ACTION_KEYS.activatedLegalSource,
            occurredAt: "2026-09-11T10:24:00.000Z",
            adminEmail: null,
            adminName: null,
            target: "legal-source-version:f73e163f-f4ef-4c92-a9fa-04188b41a685",
          },
        ],
      }),
    );
  // Assert localized action and status labels instead of English-only strings so VI test defaults pass.
  const fallbackText = fallbackContainer.textContent ?? "";
  assert.match(fallbackText, new RegExp(suspendedActionLabel, "i"));
  assert.match(fallbackText, new RegExp(activatedActionLabel, "i"));
  assert.doesNotMatch(fallbackText, /AUTH_ADMIN_USER_SUSPENDED/);
  assert.doesNotMatch(fallbackText, /event\.legal-source\.activated\.v1/);
  assert.doesNotMatch(fallbackText, /legal-source-version:/);
  assert.match(fallbackText, new RegExp(suspendedStatusLabel, "i"));
  fallbackCleanup();
});

test("AdminLegalSourceStatusCard renders CURRENT and DRAFT legalSource boxes with null rule counts preserved as dash", () => {
  const { container, cleanup } = renderComponent(
    createElement(AdminLegalSourceStatusCard, {
      legalSourceStatus: fixtureData.legalSourceStatus,
    }),
  );

  const title = resolveAppMessage(
    "pages.admin.overview.legalSourceStatus.title" as MessageKey,
  );
  const currentBadge = resolveAppMessage(
    "pages.admin.overview.legalSourceStatus.currentLabel" as MessageKey,
  );
  const draftBadge = resolveAppMessage(
    "pages.admin.overview.legalSourceStatus.draftLabel" as MessageKey,
  );

  assert.match(container.textContent ?? "", new RegExp(title, "i"));
  assert.match(container.textContent ?? "", new RegExp(currentBadge, "i"));
  // Generated versions use the active locale; custom draft names remain unchanged.
  assert.ok(
    (container.textContent ?? "").includes(
      formatAppMessage("common.ui.numberedVersion", { version: "2026.08.31" }),
    ),
  );
  assert.match(container.textContent ?? "", /184/);
  assert.match(container.textContent ?? "", /—/); // Rule count is null -> renders as —
  assert.match(container.textContent ?? "", new RegExp(draftBadge, "i"));
  assert.match(container.textContent ?? "", /v2026\.09\.02-draft/);
  cleanup();

  // Test missing / error legalSourceStatus renders dash instead of claiming authoritative absence
  const noPublishedLabel = resolveAppMessage(
    "pages.admin.overview.legalSourceStatus.noPublished" as MessageKey,
  );
  const { container: missingContainer, cleanup: missingCleanup } =
    renderComponent(
      createElement(AdminLegalSourceStatusCard, {
        legalSourceStatus: undefined,
      }),
    );
  assert.doesNotMatch(
    missingContainer.textContent ?? "",
    new RegExp(noPublishedLabel, "i"),
  );
  assert.match(missingContainer.textContent ?? "", /—/);
  missingCleanup();
});

test("AdminOperationalPrioritiesCard renders live operational counts without hardcoded placeholders", () => {
  const { container, cleanup } = renderComponent(
    createElement(AdminOperationalPrioritiesCard, {
      priorities: {
        awaitingInputCount: 3,
        failedAssessmentsCount: 1,
        pendingLegalReviewsCount: 2,
        totalExceptionsCount: 4,
        totalOutstandingCount: 6,
        totalLegalSourcesCount: 9,
      },
    }),
  );

  const text = container.textContent ?? "";
  assert.match(text, /3/);
  assert.match(text, /1/);
  assert.match(text, /2/);
  assert.match(text, /4/);
  assert.match(text, /6/);
  assert.match(text, /9/);
  assert.doesNotMatch(text, /\b184\b/);
  assert.doesNotMatch(text, /\b22\b/);
  assert.doesNotMatch(text, /\b18\b/);
  cleanup();

  const { container: zeroContainer, cleanup: zeroCleanup } = renderComponent(
    createElement(AdminOperationalPrioritiesCard, {
      priorities: {
        awaitingInputCount: 0,
        failedAssessmentsCount: 0,
        pendingLegalReviewsCount: 0,
        totalExceptionsCount: 0,
        totalOutstandingCount: 0,
        totalLegalSourcesCount: 0,
      },
    }),
  );
  const zeroText = zeroContainer.textContent ?? "";
  assert.doesNotMatch(zeroText, /\b12\b/);
  assert.doesNotMatch(zeroText, /\b184\b/);
  assert.doesNotMatch(zeroText, /\b22\b/);
  zeroCleanup();
});

// A 90-day selection must not silently discard earlier buckets or invent activity for zero values.
test("activity chart keeps all 14 buckets and scales nonzero bars to the observed peak", () => {
  const points = Array.from({ length: 14 }, (_, index) => ({
    date: `2026-11-${String(index + 1).padStart(2, "0")}`,
    timestamp: new Date(Date.UTC(2026, 10, index + 1)).toISOString(),
    startedCount: index === 0 ? 10 : 0,
    completedCount: index === 0 ? 5 : 0,
  }));
  const { container, cleanup } = renderComponent(createElement(AdminAssessmentActivityCard, { points, periodDays: 90, endDate: "2026-11-15T00:00:00Z" }));
  const labels = [...container.querySelectorAll<HTMLElement>("[aria-label]")].map(node => node.getAttribute("aria-label")!).filter(label => label.includes("2026-11-"));
  assert.equal(new Set(labels).size, 14);
  const bars = [...container.querySelectorAll<HTMLElement>("[style]")].filter(node => node.style.height.endsWith("%"));
  assert.ok(bars.some(node => node.style.height === "100%"));
  assert.ok(bars.some(node => node.style.height === "50%"));
  assert.equal(bars.filter(node => parseFloat(node.style.height) > 0).length, 2);
  cleanup();
});

test("activity tooltips describe the complete bucket interval and all-zero series stay empty", async () => {
  const { projectAdminActivityChart } = await import("../src/features/admin/utils/admin-activity-chart.ts");
  const points = [
    { date: "2026-09-07", timestamp: "2026-09-07T00:00:00Z", startedCount: 0, completedCount: 0 },
    { date: "2026-09-14", timestamp: "2026-09-14T00:00:00Z", startedCount: 0, completedCount: 0 },
  ];
  const projected = projectAdminActivityChart(points, "2026-09-21T00:00:00Z");
  assert.equal(projected[0].dateRange, "2026-09-07 – 2026-09-13");
  assert.equal(projected[1].dateRange, "2026-09-14 – 2026-09-20");
  assert.ok(projected.every(point => point.startedHeight === 0 && point.completedHeight === 0));
  assert.deepEqual(projectAdminActivityChart([]), []);
});
