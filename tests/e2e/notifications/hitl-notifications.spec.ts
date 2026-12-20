import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { AUTH_ERROR_CODES } from "@lcsp/contracts/auth";
import {
  AGENT_EXECUTION_STATES,
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_EVENT_ACTOR_TYPES,
  ASSESSMENT_LIFECYCLE_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
} from "@lcsp/contracts/assessment";
import {
  authenticateBillingE2e,
  BILLING_E2E_TOKENS,
} from "../fixtures/billing-auth.js";

const mockFixture = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/notifications.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

const ASSESSMENT_ID = "11111111-1111-4111-8111-111111111111";
const HUMAN_REQUEST_ID = "22222222-2222-4222-8222-222222222222";
const NOTIFICATION_ID = "33333333-3333-4333-8333-333333333333";

function makeRuntimeEventPayload(input: {
  emittedAt: string;
  lifecycleState: string;
  executionState: string;
  includeHumanRequestOpenEvent: boolean;
}) {
  const canonicalEvents = input.includeHumanRequestOpenEvent
    ? [
        {
          eventId: "44444444-4444-4444-8444-444444444444",
          assessmentId: ASSESSMENT_ID,
          threadId: "55555555-5555-4555-8555-555555555555",
          sequence: 12,
          timestamp: input.emittedAt,
          actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
          eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.HUMAN_RESOLUTION_CHANGED,
          payload: {
            requestId: HUMAN_REQUEST_ID,
            fromStatus: null,
            toStatus: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
            caseRevision: 1,
          },
        },
      ]
    : [];

  return [
    "retry: 250",
    "event: workspace.runtime",
    `data: ${JSON.stringify({
      emitted_at: input.emittedAt,
      canonical_assessments: [
        {
          assessmentId: ASSESSMENT_ID,
          lifecycle: {
            state: input.lifecycleState,
            assessmentRevision: input.includeHumanRequestOpenEvent ? 5 : 4,
          },
          runtime: {
            threadId: "55555555-5555-4555-8555-555555555555",
            rootAgentVersion: "root-agent-v2",
            checkpointNamespace: ASSESSMENT_ID,
            checkpointId: "ckpt-e2e",
            currentExecutionId: "66666666-6666-4666-8666-666666666666",
            executionState: input.executionState,
            eventSequence: input.includeHumanRequestOpenEvent ? 12 : 11,
            startedAt: "2026-12-04T09:00:00.000Z",
            lastResumedAt: null,
            updatedAt: input.emittedAt,
          },
        },
      ],
      canonical_events: canonicalEvents,
      agent_stream_events: [],
    })}`,
    "",
    "",
  ].join("\n");
}

async function setupCustomerWorkspaceRoutes(
  page: Page,
  options: {
    initialUnread?: number;
    preferences?: {
      inAppEnabled: boolean;
      emailEnabled: boolean;
      desktopEnabled: boolean;
      locale: "en" | "vi";
    };
  } = {},
) {
  await authenticateBillingE2e(page, BILLING_E2E_TOKENS.customer);

  const itemTemplate = {
    ...mockFixture.items[0],
    id: NOTIFICATION_ID,
    assessmentId: ASSESSMENT_ID,
    assessmentName: "Payments Compliance Review",
    humanRequestId: HUMAN_REQUEST_ID,
    deepLinkPath: `/assessments/${ASSESSMENT_ID}?requestId=${HUMAN_REQUEST_ID}`,
    readAt: (options.initialUnread ?? 0) > 0 ? null : "2026-12-04T09:30:00.000Z",
  };

  const state = {
    items: (options.initialUnread ?? 0) > 0 ? [itemTemplate] : ([] as Array<typeof itemTemplate>),
    preferences: options.preferences ?? {
      inAppEnabled: true,
      emailEnabled: true,
      desktopEnabled: false,
      locale: "en",
    },
    sseRequestCount: 0,
    preferencePatchPayloads: [] as Array<Record<string, unknown>>,
  };

  const countState = () => {
    const unreadCount = state.items.filter((item) => item.readAt === null).length;
    const openCount = state.items.filter(
      (item) => item.resolutionState === "OPEN",
    ).length;
    return { unreadCount, openCount };
  };

  await page.route("**/api/auth/profile", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          id: "usr_customer_mock",
          email: "customer@example.com",
          display_name: "Customer E2E",
          role: "CUSTOMER",
        },
      },
    }),
  );

  await page.route("**/api/workspace", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          id: "usr_customer_mock",
          email: "customer@example.com",
          display_name: "Customer E2E",
          role: "CUSTOMER",
        },
      },
    }),
  );

  await page.route("**/api/auth/sessions", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: [],
      },
    }),
  );

  await page.route("**/api/assessments", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: [
          {
            id: ASSESSMENT_ID,
            name: "Payments Compliance Review",
            repositoryName: "acme/payments",
            branch: "main",
            status: ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN,
            createdAt: "2026-12-04T09:00:00.000Z",
            updatedAt: "2026-12-04T10:00:00.000Z",
          },
        ],
      },
    }),
  );

  await page.route(`**/api/assessments/${ASSESSMENT_ID}*`, (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          id: ASSESSMENT_ID,
          name: "Payments Compliance Review",
          status: ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN,
        },
      },
    }),
  );

  await page.route("**/api/notifications/unread-count", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: countState(),
      },
    }),
  );

  await page.route("**/api/notifications/read-all", (route) => {
    let updatedCount = 0;
    const now = new Date().toISOString();
    state.items = state.items.map((item) => {
      if (item.readAt === null) {
        updatedCount++;
        return { ...item, readAt: now };
      }
      return item;
    });
    return route.fulfill({
      json: {
        ok: true,
        data: { updatedCount, ...countState() },
      },
    });
  });

  await page.route("**/api/notifications/preferences", async (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      state.preferencePatchPayloads.push(body);
      state.preferences = { ...state.preferences, ...body } as typeof state.preferences;
    }
    return route.fulfill({
      json: {
        ok: true,
        data: state.preferences,
      },
    });
  });

  await page.route("**/api/notifications/*/read", (route) => {
    const id = route.request().url().split("/").slice(-2)[0];
    const now = new Date().toISOString();
    state.items = state.items.map((item) =>
      item.id === id ? { ...item, readAt: item.readAt ?? now } : item,
    );
    const updated = state.items.find((item) => item.id === id) ?? state.items[0];
    return route.fulfill({
      json: {
        ok: true,
        data: { notification: updated, ...countState() },
      },
    });
  });

  await page.route("**/api/notifications?*", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          items: state.items,
          total: state.items.length,
          hasMore: false,
          ...countState(),
        },
      },
    }),
  );

  await page.route("**/api/notifications", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          items: state.items,
          total: state.items.length,
          hasMore: false,
          ...countState(),
        },
      },
    }),
  );

  return state;
}

test.describe("LCSP-433 HITL Multi-Channel Notifications", () => {
  test("Notification Center loads unread count, marks individual/all read, and navigates via deep link", async ({
    page,
  }) => {
    await setupCustomerWorkspaceRoutes(page, { initialUnread: 1 });
    await page.route("**/api/workspace/runtime-events*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: makeRuntimeEventPayload({
          emittedAt: "2026-12-04T10:00:00.000Z",
          lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
          executionState: AGENT_EXECUTION_STATES.RUNNING,
          includeHumanRequestOpenEvent: false,
        }),
      }),
    );

    await page.goto("/workspace");

    const bell = page.locator('[data-slot="notification-bell-trigger"]');
    await expect(bell).toBeVisible();
    await expect(
      page.locator('[data-slot="notification-unread-badge"]'),
    ).toHaveText("1");

    // Tab title reflects unread notification count and badged SVG favicon is active
    await expect(page).toHaveTitle(/^\(1\) /);
    const faviconHref = await page
      .locator('link[rel="icon"]')
      .first()
      .getAttribute("href");
    expect(faviconHref).toContain("data:image/svg+xml");

    await bell.click();
    const popover = page.locator('[data-slot="notification-center-popover"]');
    await expect(popover).toBeVisible();

    const item = popover.locator(
      `[data-slot="notification-item"][data-notification-id="${NOTIFICATION_ID}"]`,
    );
    await expect(item).toHaveAttribute("data-unread", "true");
    await expect(item).toContainText("Payments Compliance Review");

    // Mark all read clears badge, keeps item history rendered, and restores browser tab title
    await popover.getByRole("button", { name: /Mark all as read/i }).click();
    await expect(
      page.locator('[data-slot="notification-unread-badge"]'),
    ).toHaveCount(0);
    await expect(page).not.toHaveTitle(/^\(1\) /);
    await expect(item).toHaveAttribute("data-unread", "false");

    // Clicking the notification navigates to /assessments/:id?requestId=:requestId
    await item.click();
    await expect(page).toHaveURL(
      new RegExp(`/assessments/${ASSESSMENT_ID}\\?requestId=${HUMAN_REQUEST_ID}`),
      { timeout: 30_000 },
    );
  });

  test("SSE new HITL event shows top-right toast when tab is focused and Service Worker popup when unfocused", async ({
    page,
  }) => {
    const state = await setupCustomerWorkspaceRoutes(page, {
      initialUnread: 0,
      preferences: {
        inAppEnabled: true,
        emailEnabled: true,
        desktopEnabled: true,
        locale: "en",
      },
    });

    // Spy on ServiceWorkerRegistration.showNotification and force visibility/focus transitions
    await page.addInitScript(() => {
      const captured: Array<{ title: string; options: Record<string, unknown> }> = [];
      (window as unknown as { __capturedDesktopNotifs: typeof captured }).__capturedDesktopNotifs =
        captured;
      (window as unknown as { __mockHasFocus: boolean }).__mockHasFocus = true;
      document.hasFocus = () =>
        Boolean((window as unknown as { __mockHasFocus: boolean }).__mockHasFocus);

      Object.defineProperty(window, "Notification", {
        configurable: true,
        value: {
          permission: "granted",
          requestPermission: async () => "granted",
        },
      });

      const mockRegistration = {
        active: {},
        scope: "/",
        showNotification: async (title: string, options: Record<string, unknown>) => {
          captured.push({ title, options });
        },
      };
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: {
          register: async () => mockRegistration,
          ready: Promise.resolve(mockRegistration),
        },
      });
    });

    let ssePhase: "seed" | "focused-hitl" | "unfocused-hitl" = "seed";
    const deliveredPhases: string[] = [];
    page.on("pageerror", (err) => console.error("[E2E pageerror]", err.message));
    await page.route("**/api/workspace/runtime-events*", (route) => {
      deliveredPhases.push(ssePhase);
      if (ssePhase === "seed") {
        // Initial SSE tick(s): ACTIVE (must NOT alert)
        return route.fulfill({
          status: 200,
          contentType: "text/event-stream",
          body: makeRuntimeEventPayload({
            emittedAt: "2026-12-04T10:00:00.000Z",
            lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
            executionState: AGENT_EXECUTION_STATES.RUNNING,
            includeHumanRequestOpenEvent: false,
          }),
        });
      }
      if (ssePhase === "focused-hitl") {
        // Transition to WAITING_FOR_HUMAN while focused -> top-right toast
        state.items = [
          {
            ...mockFixture.items[0],
            id: NOTIFICATION_ID,
            assessmentId: ASSESSMENT_ID,
            assessmentName: "Payments Compliance Review",
            humanRequestId: HUMAN_REQUEST_ID,
            deepLinkPath: `/assessments/${ASSESSMENT_ID}?requestId=${HUMAN_REQUEST_ID}`,
            readAt: null,
          },
        ];
        return route.fulfill({
          status: 200,
          contentType: "text/event-stream",
          body: makeRuntimeEventPayload({
            emittedAt: "2026-12-04T10:01:00.000Z",
            lifecycleState: ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN,
            executionState: AGENT_EXECUTION_STATES.INTERRUPTED,
            includeHumanRequestOpenEvent: true,
          }),
        });
      }
      // 3rd phase: new batch in a second assessment while browser window lost focus -> desktop SW notification
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: [
          "retry: 250",
          "event: workspace.runtime",
          `data: ${JSON.stringify({
            emitted_at: "2026-12-04T10:02:00.000Z",
            canonical_assessments: [
              {
                assessmentId: "77777777-7777-4777-8777-777777777777",
                lifecycle: {
                  state: ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN,
                  assessmentRevision: 2,
                },
                runtime: {
                  threadId: "88888888-8888-4888-8888-888888888888",
                  rootAgentVersion: "root-agent-v2",
                  checkpointNamespace: "77777777-7777-4777-8777-777777777777",
                  checkpointId: "ckpt-2",
                  currentExecutionId: "99999999-9999-4999-8999-999999999999",
                  executionState: AGENT_EXECUTION_STATES.INTERRUPTED,
                  eventSequence: 3,
                  startedAt: "2026-12-04T09:50:00.000Z",
                  lastResumedAt: null,
                  updatedAt: "2026-12-04T10:02:00.000Z",
                },
              },
            ],
            canonical_events: [],
            agent_stream_events: [],
          })}`,
          "",
          "",
        ].join("\n"),
      });
    });

    await page.goto("/workspace");

    // Ensure initial SSE baseline snapshot was ingested without producing a toast.
    await expect.poll(() => deliveredPhases.length).toBeGreaterThanOrEqual(1);
    const toastAction = page.getByRole("button", { name: /View request/i });
    await expect(toastAction).toHaveCount(0);

    // Emit HITL pause while tab is focused -> top-right toast appears.
    ssePhase = "focused-hitl";
    await expect(toastAction).toBeVisible({ timeout: 10_000 });
    await expect(
      page.locator(
        '[data-sonner-toaster][data-y-position="top"][data-x-position="right"] [data-sonner-toast]',
      ),
    ).toBeVisible();

    // Switch window focus away BEFORE advancing SSE to the next HITL pause.
    await page.evaluate(() => {
      (window as unknown as { __mockHasFocus: boolean }).__mockHasFocus = false;
    });
    ssePhase = "unfocused-hitl";

    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (
                window as unknown as {
                  __capturedDesktopNotifs: Array<{ title: string }>;
                }
              ).__capturedDesktopNotifs.length,
          ),
        { timeout: 10_000 },
      )
      .toBeGreaterThanOrEqual(1);
  });

  test("Settings persists notification preferences and handles explicit desktop permission grant flow", async ({
    page,
  }) => {
    const state = await setupCustomerWorkspaceRoutes(page, {
      initialUnread: 0,
      preferences: {
        inAppEnabled: true,
        emailEnabled: true,
        desktopEnabled: false,
        locale: "en",
      },
    });
    await page.route("**/api/workspace/runtime-events*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: makeRuntimeEventPayload({
          emittedAt: "2026-12-04T10:00:00.000Z",
          lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
          executionState: AGENT_EXECUTION_STATES.RUNNING,
          includeHumanRequestOpenEvent: false,
        }),
      }),
    );

    await page.addInitScript(() => {
      let perm: NotificationPermission = "default";
      Object.defineProperty(window, "Notification", {
        configurable: true,
        value: {
          get permission() {
            return perm;
          },
          requestPermission: async () => {
            perm = "granted";
            return perm;
          },
        },
      });
      const mockRegistration = {
        active: {},
        scope: "/",
        showNotification: async () => {},
      };
      Object.defineProperty(navigator, "serviceWorker", {
        configurable: true,
        value: {
          register: async () => mockRegistration,
          ready: Promise.resolve(mockRegistration),
        },
      });
    });

    await page.goto("/workspace/settings?section=general");

    // Toggle Email preference off and verify PATCH /api/notifications/preferences
    const emailSwitch = page.getByRole("switch", {
      name: /HITL email notifications/i,
    });
    await expect(emailSwitch).toBeChecked();
    await emailSwitch.click();

    await expect
      .poll(() => state.preferencePatchPayloads.some((p) => p.emailEnabled === false))
      .toBe(true);

    // Explicit desktop permission button appears on permission=default and grants + persists desktopEnabled=true
    const enableDesktopBtn = page.getByRole("button", {
      name: /Enable desktop notifications/i,
    });
    await expect(enableDesktopBtn).toBeVisible();
    await enableDesktopBtn.click();

    await expect
      .poll(() => state.preferencePatchPayloads.some((p) => p.desktopEnabled === true))
      .toBe(true);
  });

  test("LCSP-440 Desktop and mobile headers render NotificationBell next to Zap icon Quick actions trigger", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (error) => {
      pageErrors.push(error.message);
    });

    await setupCustomerWorkspaceRoutes(page, { initialUnread: 1 });
    await page.route("**/api/workspace/runtime-events*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: makeRuntimeEventPayload({
          emittedAt: "2026-12-04T10:00:00.000Z",
          lifecycleState: ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN,
          executionState: AGENT_EXECUTION_STATES.RUNNING,
          includeHumanRequestOpenEvent: false,
        }),
      }),
    );

    const viewports = [
      { label: "desktop-1440", width: 1440, height: 900 },
      { label: "desktop-1024", width: 1024, height: 768 },
      { label: "mobile-390", width: 390, height: 844 },
    ];

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto("/workspace");

      const bell = page.locator('[data-slot="notification-bell-trigger"]');
      const quickActions = page.locator('[data-slot="quick-actions-trigger"]');

      await expect(bell, `${vp.label}: Notification bell must be visible`).toBeVisible();
      await expect(
        page.locator('[data-slot="notification-unread-badge"]'),
        `${vp.label}: Notification unread badge proves client hydration completed`,
      ).toHaveText("1");
      await expect(
        quickActions,
        `${vp.label}: Quick actions Zap icon button must be visible`,
      ).toBeVisible();

      // Verify Zap icon-only button has zero visible text and retains accessible label
      await expect(quickActions.locator("svg.lucide-zap")).toBeVisible();
      const visibleText = await quickActions.innerText();
      expect(visibleText.trim(), `${vp.label}: Quick actions should be icon-only`).toBe("");
      const ariaLabel = await quickActions.getAttribute("aria-label");
      expect(ariaLabel?.trim().length ?? 0).toBeGreaterThan(0);

      // Verify both header buttons fit within the viewport and Bell sits immediately left of Quick actions
      const bellBox = await bell.boundingBox();
      const quickBox = await quickActions.boundingBox();
      expect(bellBox).not.toBeNull();
      expect(quickBox).not.toBeNull();
      if (bellBox && quickBox) {
        expect(bellBox.x).toBeGreaterThanOrEqual(0);
        expect(bellBox.x + bellBox.width).toBeLessThanOrEqual(vp.width);
        expect(quickBox.x).toBeGreaterThan(bellBox.x);
        expect(quickBox.x + quickBox.width).toBeLessThanOrEqual(vp.width);
      }

      // Click NotificationBell -> popover opens cleanly
      await bell.click();
      const popover = page.locator('[data-slot="notification-center-popover"]');
      await expect(popover).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(popover).toHaveCount(0);

      // Click Quick actions Zap icon -> dialog opens cleanly
      await quickActions.click();
      const dialog = page.locator('[data-component="QuickActionsDialog"]');
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    }

    // Verify desktop with collapsed left sidebar keeps Bell + Quick actions inside viewport and interactive
    await page.setViewportSize({ width: 1280, height: 800 });
    const collapseButton = page.getByRole("button", {
      name: /Collapse platform navigation/i,
    });
    await expect(collapseButton).toBeVisible();
    await collapseButton.click();

    const bellDesktopCollapsed = page.locator('[data-slot="notification-bell-trigger"]');
    const quickDesktopCollapsed = page.locator('[data-slot="quick-actions-trigger"]');
    await expect(bellDesktopCollapsed).toBeVisible();
    await expect(quickDesktopCollapsed).toBeVisible();
    const quickCollapsedBox = await quickDesktopCollapsed.boundingBox();
    expect(quickCollapsedBox).not.toBeNull();
    if (quickCollapsedBox) {
      expect(quickCollapsedBox.x + quickCollapsedBox.width).toBeLessThanOrEqual(1280);
    }

    expect(pageErrors).toEqual([]);
    const unexpectedConsoleErrors = consoleErrors.filter(
      (line) =>
        !line.includes("ERR_FAILED") &&
        !line.includes("EventSource") &&
        !line.includes("404 (Not Found)"),
    );
    expect(unexpectedConsoleErrors).toEqual([]);
  });

  test("Answering an open HumanRequest directly in the assessment page marks its notification read and clears the bell badge", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const state = await setupCustomerWorkspaceRoutes(page, { initialUnread: 1 });
    let requestResolved = false;

    await page.route("**/api/workspace/runtime-events*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: makeRuntimeEventPayload({
          emittedAt: "2026-12-04T10:00:00.000Z",
          lifecycleState: requestResolved
            ? ASSESSMENT_LIFECYCLE_STATES.ACTIVE
            : ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN,
          executionState: requestResolved
            ? AGENT_EXECUTION_STATES.RUNNING
            : AGENT_EXECUTION_STATES.INTERRUPTED,
          includeHumanRequestOpenEvent: false,
        }),
      }),
    );

    await page.route(`**/api/assessments/${ASSESSMENT_ID}**`, async (route) => {
      const url = new URL(route.request().url());
      const suffix = url.pathname.slice(`/api/assessments/${ASSESSMENT_ID}`.length);
      if (
        suffix === `/human-requests/${HUMAN_REQUEST_ID}/answers` &&
        route.request().method() === "POST"
      ) {
        requestResolved = true;
        const resolvedAt = "2026-12-04T10:05:00.000Z";
        state.items = state.items.map((item) =>
          item.humanRequestId === HUMAN_REQUEST_ID
            ? {
                ...item,
                resolutionState: "RESOLVED",
                resolvedAt,
                readAt: item.readAt ?? resolvedAt,
              }
            : item,
        );
        return route.fulfill({
          json: {
            ok: true,
            data: {
              requestId: HUMAN_REQUEST_ID,
              requestRevision: 1,
              caseRevision: 2,
              status: HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED,
              factId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
              resumed: true,
              replayed: false,
            },
          },
        });
      }

      if (suffix === "" || suffix === "/") {
        return route.fulfill({
          json: {
            ok: true,
            data: {
              assessment_id: ASSESSMENT_ID,
              owner_id: "usr_customer_mock",
              name: "Payments Compliance Review",
              lifecycle: {
                state: requestResolved
                  ? ASSESSMENT_LIFECYCLE_STATES.ACTIVE
                  : ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN,
                assessmentRevision: requestResolved ? 6 : 5,
              },
              runtime: {
                threadId: "55555555-5555-4555-8555-555555555555",
                rootAgentVersion: "root-agent-v2",
                checkpointNamespace: ASSESSMENT_ID,
                checkpointId: "ckpt-e2e",
                currentExecutionId: "66666666-6666-4666-8666-666666666666",
                executionState: requestResolved
                  ? AGENT_EXECUTION_STATES.RUNNING
                  : AGENT_EXECUTION_STATES.INTERRUPTED,
                eventSequence: 12,
                startedAt: "2026-12-04T09:00:00.000Z",
                lastResumedAt: null,
                updatedAt: "2026-12-04T10:00:00.000Z",
              },
              case: {
                caseRevision: requestResolved ? 2 : 1,
                auditRequestRevision: 0,
                auditMode: "CUSTOMER_SELECTED",
                ruleSetVersionId: "44444444-4444-4444-8444-444444444444",
                ruleSet: {
                  ruleSetVersionId: "44444444-4444-4444-8444-444444444444",
                  version: "2026.10.p1",
                  legalSourceVersion: "2026.10",
                  legalRequirementCount: 1,
                  assessmentRuleCount: 1,
                },
                repositorySnapshotId: "55555555-5555-4555-8555-555555555555",
                repositoryScanJobId: "job-1",
                repositoryCommit: "a".repeat(40),
                coverage: [],
                decisions: [],
                facts: [],
                artifacts: [],
              },
              created_at: "2026-12-04T09:00:00.000Z",
              updated_at: "2026-12-04T10:00:00.000Z",
              correlationId: "corr-e2e-notif",
            },
          },
        });
      }

      if (suffix === "/human-requests") {
        return route.fulfill({
          json: {
            ok: true,
            data: {
              caseRevision: requestResolved ? 2 : 1,
              requests: [
                {
                  requestId: HUMAN_REQUEST_ID,
                  requestRevision: requestResolved ? 1 : 0,
                  openedCaseRevision: 1,
                  status: requestResolved
                    ? HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED
                    : HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
                  checkpointId: null,
                  resolvedFactId: requestResolved
                    ? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1"
                    : null,
                  answers: requestResolved
                    ? [
                        {
                          idempotencyKey: "ans-1",
                          requestDigest: "a".repeat(64),
                          actorId: "usr_customer_mock",
                          answeredAt: "2026-12-04T10:05:00.000Z",
                          caseRevision: 2,
                          requestRevision: 1,
                          doesNotKnow: false,
                          answer: "true",
                        },
                      ]
                    : [],
                  dependencies: [
                    { assessmentRuleId: "RULE-1", criterionIds: ["C-1"] },
                  ],
                  factNeed: null,
                  assessmentRuleId: "RULE-1",
                  criterionIds: ["C-1"],
                  question: "Does the payment flow process personal data?",
                  unresolvedFact: "Personal data processing confirmation",
                  decisionImpact: [
                    "Determines personal data protection obligations.",
                  ],
                  resolutionAttempts: ["Inspected payment service config."],
                  controlType: "BOOLEAN",
                  choices: [],
                  legalCitations: [],
                },
              ],
            },
          },
        });
      }

      if (suffix === "/events") {
        return route.fulfill({
          json: {
            ok: true,
            data: {
              assessmentId: ASSESSMENT_ID,
              events: [],
              hasMore: false,
              nextAfterSequence: null,
            },
          },
        });
      }

      if (suffix === "/rules") {
        return route.fulfill({
          json: {
            ok: true,
            data: {
              assessmentId: ASSESSMENT_ID,
              auditMode: "CUSTOMER_SELECTED",
              auditRevision: 0,
              ruleSetVersionId: "44444444-4444-4444-8444-444444444444",
              ruleSetDigest: "digest",
              repositorySnapshotId: "55555555-5555-4555-8555-555555555555",
              repositoryCommit: "a".repeat(40),
              latestRequestId: null,
              latestRequestStatus: null,
              total: 1,
              offset: 0,
              nextOffset: null,
              rules: [
                {
                  assessmentRuleId: "RULE-1",
                  assessmentRuleVersion: "1.0.0",
                  concept: "Personal data disclosure",
                  summary: "Personal data processing check",
                  legalRequirements: [
                    {
                      legalRequirementId: "REQ-1",
                      title: "Personal data protection",
                    },
                  ],
                  progress: "NOT_SELECTED",
                  decisionId: null,
                },
              ],
            },
          },
        });
      }

      if (suffix === "/repository-setup") {
        return route.fulfill({
          json: {
            ok: true,
            data: {
              assessmentId: ASSESSMENT_ID,
              lifecycle: {
                state: ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN,
                assessmentRevision: 5,
              },
              connection: { repositoryFullName: "acme/payments" },
              snapshot: { commitSha: "a".repeat(40) },
              scanJob: null,
            },
          },
        });
      }

      if (suffix === "/runtime/control") {
        return route.fulfill({
          json: {
            ok: true,
            data: {
              state: "RUNNING",
              targetRunId: "66666666-6666-4666-8666-666666666666",
              requestId: null,
            },
          },
        });
      }

      return route.fulfill({ json: { ok: true, data: {} } });
    });

    await page.goto(`/assessments/${ASSESSMENT_ID}?requestId=${HUMAN_REQUEST_ID}`);

    // Bell initially shows unread count 1 and tab title carries "(1) ".
    const bell = page.locator('[data-slot="notification-bell-trigger"]');
    await expect(bell).toBeVisible();
    await expect(
      page.locator('[data-slot="notification-unread-badge"]'),
    ).toHaveText("1");
    await expect(page).toHaveTitle(/^\(1\) /);

    // Answer the open question directly without opening NotificationBell.
    await page.getByRole("radio", { name: /^Yes$/i }).click();
    await page.getByRole("button", { name: /Submit answer/i }).click();

    // Unread badge and tab title indicator clear immediately after resolution.
    await expect(
      page.locator('[data-slot="notification-unread-badge"]'),
    ).toHaveCount(0);
    await expect(page).not.toHaveTitle(/^\(1\) /);

    // Opening NotificationBell shows the item is marked read and resolved.
    await bell.click();
    const popover = page.locator('[data-slot="notification-center-popover"]');
    await expect(popover).toBeVisible();
    const item = popover.locator(
      `[data-slot="notification-item"][data-notification-id="${NOTIFICATION_ID}"]`,
    );
    await expect(item).toHaveAttribute("data-unread", "false");
    await expect(item).toContainText("Resolved");
  });

  test("Next BFF /api/notifications rejects unauthenticated callers with 401 envelope", async ({
    page,
  }) => {
    const response = await page.request.get("/api/notifications");
    expect(response.status()).toBe(401);
    const body = await response.json();
    expect(body.ok).toBe(false);
    expect(body.problem.status).toBe(401);
    expect([
      AUTH_ERROR_CODES.sessionInvalid,
      AUTH_ERROR_CODES.authRequired,
    ]).toContain(body.problem.code);
  });
});
