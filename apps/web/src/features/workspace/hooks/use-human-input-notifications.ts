"use client";

import type { AssessmentEvent } from "@lcsp/contracts/assessment";
import type { CanonicalAssessmentRuntimeSnapshot } from "@lcsp/contracts/evidence";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";

import {
  useNotificationPreferencesQuery,
  useUnreadNotificationCountQuery,
} from "@/lib/api/notification-queries";
import { apiQueryKeys } from "@/lib/api/query-keys";
import { useAssessmentsQuery } from "@/lib/api/workspace-queries";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot, subscribeToAppLocale } from "@/lib/locale";
import {
  broadcastNotificationSync,
  subscribeToNotificationSync,
  tryClaimCrossTabDelivery,
} from "@/features/notifications/utils/notification-tab-sync";
import {
  ensureNotificationServiceWorker,
  showServiceWorkerDesktopNotification,
  syncProgressiveAppBadge,
} from "@/features/notifications/utils/service-worker-notifications";
import {
  buildAssessmentAlertHref,
  createHumanInputAlertTracker,
  detectHumanInputNotificationChanges,
  resolveHumanInputNotificationChannels,
  type HumanInputAlert,
} from "../utils/human-input-notification";
import {
  createTabNotificationController,
  type TabNotificationController,
} from "../utils/tab-notification-badge";

const FALLBACK_ROUTER = {
  /**
   * Business purpose: Provide a safe navigation no-op when rendering outside a Next App Router provider.
   *
   * Business rules:
   * - Prevents crashes during isolated unit or Storybook component rendering.
   *
   * Execution flow:
   * 1. Accept target href and return without navigating.
   *
   * Failure cases:
   * - None: intentionally inert fallback.
   *
   * Side effects:
   * - None: pure no-op.
   */
  push: () => {},
};

/**
 * Business purpose: Resolve Next.js router safely without crashing in isolated test renders.
 *
 * Business rules:
 * - Returns the active App Router instance when mounted in Next.js, otherwise returns `FALLBACK_ROUTER`.
 *
 * Execution flow:
 * 1. Attempt to call `useRouter()`.
 * 2. Catch missing-router context errors and return `FALLBACK_ROUTER`.
 *
 * Failure cases:
 * - Missing App Router context falls back cleanly instead of throwing.
 *
 * Side effects:
 * - Read-only access to Next.js router context.
 */
function useSafeRouter() {
  try {
    return useRouter();
  } catch {
    return FALLBACK_ROUTER;
  }
}

/**
 * Business purpose: Coordinate HITL SSE alert detection, query cache invalidation, browser tab indicators, top-right toasts, and Service Worker desktop notifications.
 *
 * Business rules:
 * - Never fire alerts for pre-existing `WAITING_FOR_HUMAN` assessments on initial SSE hydration.
 * - Use backend-persisted notification preferences (`inAppEnabled`, `desktopEnabled`) and browser `Notification.permission`.
 * - Drive browser tab title/favicon badge from the authoritative persisted unread count so refresh, navigation, and multi-tab read actions stay synchronized.
 * - Deduplicate live toast/desktop notifications across open tabs using `tryClaimCrossTabDelivery`.
 * - Register `/sw.js` passively when permission is already `"granted"`, without ever requesting permission automatically on page load.
 *
 * Execution flow:
 * 1. Subscribe to persisted unread counts, preferences, and cross-tab sync events.
 * 2. Update `TabNotificationController` and `navigator.setAppBadge` whenever `unreadCount` or `locale` changes.
 * 3. Refetch notifications on `visibilitychange -> visible` or `focus`.
 * 4. On new SSE HITL alerts, invalidate notification queries, claim cross-tab delivery, and dispatch the active channel (top-right toast or Service Worker desktop notification).
 *
 * Failure cases:
 * - Missing assessment names fall back to the localized generic assessment label.
 * - Unsupported or denied browser APIs degrade gracefully without disrupting Notification Center or email delivery.
 *
 * Side effects:
 * - Updates `document.title` and favicon, invalidates TanStack Query caches, emits `BroadcastChannel` syncs, displays Sonner toasts, and invokes Service Worker notifications.
 */
export function useHumanInputNotifications(input: {
  emittedAt: string | null;
  canonicalAssessments: readonly CanonicalAssessmentRuntimeSnapshot[];
  canonicalEvents: readonly AssessmentEvent[];
}) {
  const router = useSafeRouter();
  const queryClient = useQueryClient();
  const assessmentsQuery = useAssessmentsQuery();
  const preferencesQuery = useNotificationPreferencesQuery();
  const unreadQuery = useUnreadNotificationCountQuery();

  const locale = useSyncExternalStore(
    subscribeToAppLocale,
    getAppLocaleSnapshot,
    getAppLocaleSnapshot,
  );

  const inputNeededEnabled = preferencesQuery.data?.inAppEnabled ?? true;
  const desktopEnabled = preferencesQuery.data?.desktopEnabled ?? false;
  const unreadCount = unreadQuery.data?.unreadCount ?? 0;

  const trackerRef = useRef(createHumanInputAlertTracker());
  const tabControllerRef = useRef<TabNotificationController | null>(null);
  const assessmentNamesRef = useRef<Map<string, string>>(new Map());
  const routerRef = useRef(router);
  const prefsRef = useRef({ inputNeededEnabled, desktopEnabled });

  useEffect(() => {
    routerRef.current = router;
    prefsRef.current = { inputNeededEnabled, desktopEnabled };
  }, [router, inputNeededEnabled, desktopEnabled]);

  // Passively register Service Worker when desktop notifications are already enabled and permitted.
  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      desktopEnabled &&
      "Notification" in window &&
      window.Notification.permission === "granted"
    ) {
      void ensureNotificationServiceWorker();
    }
  }, [desktopEnabled]);

  // Keep a fast synchronous lookup map of assessmentId -> assessment name for alerts.
  useEffect(() => {
    if (assessmentsQuery.data?.kind !== "loaded") {
      return;
    }
    const nextMap = new Map<string, string>();
    for (const assessment of assessmentsQuery.data.assessments) {
      nextMap.set(assessment.id, assessment.name);
    }
    assessmentNamesRef.current = nextMap;
  }, [assessmentsQuery.data]);

  const resolveAssessmentName = useCallback((assessmentId: string): string => {
    return (
      assessmentNamesRef.current.get(assessmentId) ??
      resolveAppMessage("pages.workspace.notifications.fallbackAssessmentName")
    );
  }, []);

  const showTopRightToast = useCallback(
    (alert: HumanInputAlert) => {
      const assessmentName = resolveAssessmentName(alert.assessmentId);
      const href = buildAssessmentAlertHref(
        alert.assessmentId,
        alert.primaryRequestId,
      );
      const description =
        alert.requestCount > 1
          ? formatAppMessage(
              "pages.workspace.notifications.inputNeededMultiple",
              {
                assessmentName,
                count: alert.requestCount,
              },
            )
          : formatAppMessage(
              "pages.workspace.notifications.inputNeededSingle",
              {
                assessmentName,
              },
            );

      toast.warning(
        resolveAppMessage("pages.workspace.notifications.inputNeededTitle"),
        {
          id: `hitl-alert-${alert.assessmentId}`,
          position: "top-right",
          duration: 10_000,
          description,
          action: {
            label: resolveAppMessage(
              "pages.workspace.notifications.openAssessmentAction",
            ),
            /**
             * Business purpose: Navigate directly to the assessment request when the user clicks the toast action.
             *
             * Business rules:
             * - Uses `routerRef.current.push` with the deep-linked assessment href.
             *
             * Execution flow:
             * 1. Trigger client-side navigation to `href`.
             *
             * Failure cases:
             * - In isolated non-router environments, `FALLBACK_ROUTER.push` safely no-ops.
             *
             * Side effects:
             * - Navigates the browser route to the target assessment page.
             */
            onClick: () => {
              routerRef.current.push(href);
            },
          },
        },
      );
    },
    [resolveAssessmentName],
  );

  const showDesktopPopup = useCallback(
    (alert: HumanInputAlert) => {
      const assessmentName = resolveAssessmentName(alert.assessmentId);
      const href = buildAssessmentAlertHref(
        alert.assessmentId,
        alert.primaryRequestId,
      );
      const title = resolveAppMessage(
        "pages.workspace.notifications.inputNeededTitle",
      );
      const body =
        alert.requestCount > 1
          ? formatAppMessage(
              "pages.workspace.notifications.inputNeededMultiple",
              {
                assessmentName,
                count: alert.requestCount,
              },
            )
          : formatAppMessage(
              "pages.workspace.notifications.inputNeededSingle",
              {
                assessmentName,
              },
            );

      void showServiceWorkerDesktopNotification({
        title,
        body,
        tag: `lcsp-hitl-${alert.assessmentId}`,
        deepLinkPath: href,
        /**
         * Business purpose: Route the user to the target assessment when desktop notification falls back to window click.
         *
         * Business rules:
         * - Uses Next router ref so stale closures cannot target an unmounted router instance.
         *
         * Execution flow:
         * 1. Push `target` deep link onto `routerRef.current`.
         *
         * Failure cases:
         * - Non-router contexts safely invoke `FALLBACK_ROUTER.push`.
         *
         * Side effects:
         * - Navigates the browser to the deep-linked assessment request.
         */
        onFallbackNavigate: (target) => routerRef.current.push(target),
      });
    },
    [resolveAssessmentName],
  );

  // Maintain tab controller lifecycle and synchronize across tabs + visibility focus.
  useEffect(() => {
    const controller = createTabNotificationController();
    tabControllerRef.current = controller;

    /**
     * Business purpose: Refetch notification queries whenever another tab updates state or this tab regains visibility/focus.
     *
     * Business rules:
     * - Invalidates the `notifications` React Query namespace so unread badge, list, and preferences stay current.
     *
     * Execution flow:
     * 1. Invalidate `apiQueryKeys.notifications.all()`.
     *
     * Failure cases:
     * - Background refetch errors are handled by TanStack Query without crashing UI.
     *
     * Side effects:
     * - Triggers notification query invalidation.
     */
    function refreshNotifications() {
      void queryClient.invalidateQueries({
        queryKey: apiQueryKeys.notifications.all(),
      });
    }

    /**
     * Business purpose: Refetch notifications when the user returns to or focuses the LCSP tab.
     *
     * Business rules:
     * - Refreshes only when `document.visibilityState === "visible"` or window receives `"focus"`.
     *
     * Execution flow:
     * 1. Check visibility state and call `refreshNotifications()`.
     *
     * Failure cases:
     * - Hidden visibility transitions are ignored.
     *
     * Side effects:
     * - Invalidates notification queries.
     */
    function handleVisibilityOrFocus() {
      if (
        typeof document !== "undefined" &&
        document.visibilityState !== "visible"
      ) {
        return;
      }
      refreshNotifications();
    }

    const unsubscribeSync = subscribeToNotificationSync(refreshNotifications);
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    window.addEventListener("focus", handleVisibilityOrFocus);

    return () => {
      unsubscribeSync();
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      window.removeEventListener("focus", handleVisibilityOrFocus);
      controller.dispose();
      tabControllerRef.current = null;
    };
  }, [queryClient]);

  // Synchronize document.title, favicon unread indicator, and progressive app badge from authoritative unreadCount.
  useEffect(() => {
    syncProgressiveAppBadge(unreadCount);

    if (unreadCount <= 0) {
      tabControllerRef.current?.clear();
      return;
    }

    const tabTitle = formatAppMessage(
      "pages.workspace.notifications.tabUnreadTitle",
      { count: unreadCount },
    );
    tabControllerRef.current?.show(unreadCount, tabTitle);
  }, [unreadCount, locale]);

  // Process incoming SSE workspace snapshots for newly opened HITL requests.
  useEffect(() => {
    if (
      typeof document === "undefined" ||
      typeof window === "undefined" ||
      input.emittedAt === null
    ) {
      return;
    }

    const { alerts, shouldRefreshNotifications } =
      detectHumanInputNotificationChanges(trackerRef.current, {
        canonicalAssessments: input.canonicalAssessments,
        canonicalEvents: input.canonicalEvents,
      });

    if (shouldRefreshNotifications) {
      // Why: Refresh Notification Center and browser tab badge immediately when requests either open or resolve/exit WAITING_FOR_HUMAN.
      // How: Invalidate the `notifications` React Query namespace whenever `shouldRefreshNotifications` is true.
      // Invariant: Popup toast and desktop notifications still fire strictly for newly opened `alerts`.
      void queryClient.invalidateQueries({
        queryKey: apiQueryKeys.notifications.all(),
      });
    }

    if (alerts.length === 0) {
      return;
    }

    broadcastNotificationSync();

    const desktopPermission: NotificationPermission | "unsupported" =
      "Notification" in window ? window.Notification.permission : "unsupported";

    const { inputNeededEnabled: allowInApp, desktopEnabled: allowDesktop } =
      prefsRef.current;

    const plan = resolveHumanInputNotificationChannels({
      visibilityState: document.visibilityState,
      hasFocus: document.hasFocus(),
      inputNeededEnabled: allowInApp,
      desktopEnabled: allowDesktop,
      desktopPermission,
    });

    for (const alert of alerts) {
      const claimId = `${alert.assessmentId}:${alert.primaryRequestId ?? alert.requestCount}`;
      if ((plan.inAppTopRightToast || plan.desktopPopup) && !tryClaimCrossTabDelivery(claimId)) {
        continue;
      }

      if (plan.inAppTopRightToast) {
        showTopRightToast(alert);
      }

      if (plan.desktopPopup) {
        showDesktopPopup(alert);
      }
    }
  }, [
    input.emittedAt,
    input.canonicalAssessments,
    input.canonicalEvents,
    queryClient,
    showTopRightToast,
    showDesktopPopup,
  ]);
}
