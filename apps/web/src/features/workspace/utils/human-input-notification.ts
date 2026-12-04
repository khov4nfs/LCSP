import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_LIFECYCLE_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
  type AssessmentEvent,
} from "@lcsp/contracts/assessment";
import type { CanonicalAssessmentRuntimeSnapshot } from "@lcsp/contracts/evidence";

export type HumanInputAlert = {
  assessmentId: string;
  requestCount: number;
  primaryRequestId: string | null;
};

export type HumanInputAlertTracker = {
  initialized: boolean;
  seenEventIds: Set<string>;
  waitingAssessmentIds: Set<string>;
};

export type NotificationVisibilityInput = {
  visibilityState: DocumentVisibilityState;
  hasFocus: boolean;
  inputNeededEnabled: boolean;
  desktopEnabled: boolean;
  desktopPermission: NotificationPermission | "unsupported";
};

export type NotificationDeliveryPlan = {
  inAppTopRightToast: boolean;
  deferToastUntilVisible: boolean;
  tabBarBadge: boolean;
  desktopPopup: boolean;
};

const MAX_SEEN_EVENT_IDS = 2_000;
const RETAINED_SEEN_EVENT_IDS = 1_000;

/**
 * Business purpose: Create an empty tracker that records baseline SSE state before emitting live alerts.
 *
 * Business rules:
 * - Initial snapshots must seed baseline state without triggering retroactive notifications.
 *
 * Execution flow:
 * 1. Return an uninitialized tracker with empty event and waiting-assessment sets.
 *
 * Failure cases:
 * - None: pure state initialization.
 *
 * Side effects:
 * - Allocates new in-memory tracker sets without modifying external state.
 */
export function createHumanInputAlertTracker(): HumanInputAlertTracker {
  return {
    initialized: false,
    seenEventIds: new Set<string>(),
    waitingAssessmentIds: new Set<string>(),
  };
}

/**
 * Business purpose: Detect newly opened Human-in-the-loop (HITL) input alerts from workspace SSE snapshots.
 *
 * Business rules:
 * - The first SSE snapshot seeds already-existing `WAITING_FOR_HUMAN` states and event IDs without alerting.
 * - Subsequent snapshots emit at most one merged alert per assessment when new open requests or a new transition to `WAITING_FOR_HUMAN` occur.
 * - Assessments leaving `WAITING_FOR_HUMAN` (for example returning to `ACTIVE`) are cleared from the waiting set so future HITL pauses alert again.
 *
 * Execution flow:
 * 1. On initial snapshot, populate `waitingAssessmentIds` and `seenEventIds`, mark initialized, and return empty array.
 * 2. On subsequent snapshots, scan unseen canonical events chronologically for `HUMAN_RESOLUTION_CHANGED (OPEN)` and `ASSESSMENT_LIFECYCLE_CHANGED (WAITING_FOR_HUMAN)`.
 * 3. Diff current `canonicalAssessments` against `waitingAssessmentIds` to detect state transitions and clear resolved assessments.
 * 4. Merge signals per `assessmentId` into deduplicated `HumanInputAlert` entries and trim `seenEventIds` if bounded limit is exceeded.
 *
 * Failure cases:
 * - Empty or unchanged snapshots return an empty array without modifying alert counts.
 *
 * Side effects:
 * - Mutates the supplied `tracker` sets in place to maintain deduplication state across SSE ticks.
 */
export function detectNewHumanInputAlerts(
  tracker: HumanInputAlertTracker,
  snapshot: {
    canonicalAssessments: readonly CanonicalAssessmentRuntimeSnapshot[];
    canonicalEvents: readonly AssessmentEvent[];
  },
): HumanInputAlert[] {
  const currentWaitingIds = new Set<string>();
  for (const assessment of snapshot.canonicalAssessments) {
    if (
      assessment.lifecycle?.state ===
      ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN
    ) {
      currentWaitingIds.add(assessment.assessmentId);
    }
  }

  // Why: Prevent replaying historical HITL notifications when the user opens or refreshes LCSP.
  // How: Seed baseline events and active waiting assessments on the first SSE snapshot before emitting alerts.
  // Invariant: No notifications fire on initial hydration.
  if (!tracker.initialized) {
    tracker.initialized = true;
    for (const id of currentWaitingIds) {
      tracker.waitingAssessmentIds.add(id);
    }
    for (const event of snapshot.canonicalEvents) {
      tracker.seenEventIds.add(event.eventId);
    }
    trimSeenEventIds(tracker.seenEventIds);
    return [];
  }

  const perAssessment = new Map<
    string,
    { requestIds: string[]; transitionedToWaiting: boolean }
  >();

  // Process chronologically so multiple open requests in one batch keep natural order.
  const orderedEvents = [...snapshot.canonicalEvents].sort(
    (left, right) =>
      left.timestamp.localeCompare(right.timestamp) ||
      left.sequence - right.sequence,
  );

  for (const event of orderedEvents) {
    if (tracker.seenEventIds.has(event.eventId)) {
      continue;
    }
    tracker.seenEventIds.add(event.eventId);

    if (
      event.eventType ===
        AGENTIC_ASSESSMENT_EVENT_TYPES.HUMAN_RESOLUTION_CHANGED &&
      event.payload.toStatus === HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN
    ) {
      const entry = getOrCreateEntry(perAssessment, event.assessmentId);
      if (!entry.requestIds.includes(event.payload.requestId)) {
        entry.requestIds.push(event.payload.requestId);
      }
    } else if (
      event.eventType ===
        AGENTIC_ASSESSMENT_EVENT_TYPES.ASSESSMENT_LIFECYCLE_CHANGED &&
      event.payload.toState === ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN
    ) {
      const entry = getOrCreateEntry(perAssessment, event.assessmentId);
      entry.transitionedToWaiting = true;
    }
  }

  // Sync waitingAssessmentIds: clear assessments that left WAITING_FOR_HUMAN, detect newly waiting ones.
  for (const existingId of [...tracker.waitingAssessmentIds]) {
    if (!currentWaitingIds.has(existingId)) {
      tracker.waitingAssessmentIds.delete(existingId);
    }
  }
  for (const waitingId of currentWaitingIds) {
    if (!tracker.waitingAssessmentIds.has(waitingId)) {
      tracker.waitingAssessmentIds.add(waitingId);
      const entry = getOrCreateEntry(perAssessment, waitingId);
      entry.transitionedToWaiting = true;
    }
  }

  trimSeenEventIds(tracker.seenEventIds);

  const alerts: HumanInputAlert[] = [];
  for (const [assessmentId, entry] of perAssessment.entries()) {
    if (entry.requestIds.length === 0 && !entry.transitionedToWaiting) {
      continue;
    }
    alerts.push({
      assessmentId,
      requestCount: Math.max(1, entry.requestIds.length),
      primaryRequestId: entry.requestIds[0] ?? null,
    });
  }

  return alerts;
}

/**
 * Business purpose: Determine which browser notification channels should fire based on tab visibility, window focus, and user preferences.
 *
 * Business rules:
 * - Active LCSP tab (`visibilityState === "visible"` and `hasFocus === true`): show only the top-right in-app toast.
 * - Background browser tab (`visibilityState === "hidden"`): update browser tab title/favicon indicator only; do NOT show a native system notification merely for switching browser tabs.
 * - Visible LCSP tab while user works in another desktop window (`visibilityState === "visible"` and `hasFocus === false`): update tab indicator and display a native desktop notification via Service Worker when permission is granted.
 *
 * Execution flow:
 * 1. Evaluate `isTabVisible` and `isWindowFocused`.
 * 2. Compute delivery flags gated by `inputNeededEnabled`, `desktopEnabled`, and `desktopPermission`.
 *
 * Failure cases:
 * - Unsupported or denied desktop notification permissions suppress `desktopPopup` without disabling in-app or tab-bar alerts.
 *
 * Side effects:
 * - Pure decision function; performs no DOM or Notification API calls.
 */
export function resolveHumanInputNotificationChannels(
  input: NotificationVisibilityInput,
): NotificationDeliveryPlan {
  const isTabVisible = input.visibilityState === "visible";
  const isWindowFocused = input.hasFocus;
  const canShowDesktop =
    input.desktopEnabled && input.desktopPermission === "granted";

  if (isTabVisible && isWindowFocused) {
    return {
      inAppTopRightToast: input.inputNeededEnabled,
      deferToastUntilVisible: false,
      tabBarBadge: false,
      desktopPopup: false,
    };
  }

  if (!isTabVisible) {
    return {
      inAppTopRightToast: false,
      deferToastUntilVisible: false,
      tabBarBadge: input.inputNeededEnabled,
      desktopPopup: false,
    };
  }

  // Tab is visible (for example side-by-side or behind another desktop window), while the user is focused on another application window.
  return {
    inAppTopRightToast: false,
    deferToastUntilVisible: false,
    tabBarBadge: input.inputNeededEnabled,
    desktopPopup: canShowDesktop,
  };
}

/**
 * Business purpose: Construct the canonical customer route for answering an assessment's pending HITL request.
 *
 * Business rules:
 * - Include `?requestId=...` when available so the assessment page lands directly on the Information requests tab.
 *
 * Execution flow:
 * 1. Encode `assessmentId` and optionally append encoded `requestId`.
 *
 * Failure cases:
 * - Missing `primaryRequestId` falls back to `/assessments/:id`.
 *
 * Side effects:
 * - Pure string helper.
 */
export function buildAssessmentAlertHref(
  assessmentId: string,
  primaryRequestId: string | null,
): string {
  const basePath = `/assessments/${encodeURIComponent(assessmentId)}`;
  return primaryRequestId
    ? `${basePath}?requestId=${encodeURIComponent(primaryRequestId)}`
    : basePath;
}

/**
 * Business purpose: Retrieve or initialize the per-assessment alert accumulator entry for the current SSE snapshot.
 *
 * Business rules:
 * - Each assessment receives at most one accumulator entry per snapshot pass so batch requests merge into a single alert.
 *
 * Execution flow:
 * 1. Look up `assessmentId` in the accumulator map.
 * 2. Insert and return a new entry if none exists yet.
 *
 * Failure cases:
 * - None: always returns a valid accumulator record.
 *
 * Side effects:
 * - Inserts a new entry into the supplied `map` when absent.
 */
function getOrCreateEntry(
  map: Map<string, { requestIds: string[]; transitionedToWaiting: boolean }>,
  assessmentId: string,
) {
  let entry = map.get(assessmentId);
  if (!entry) {
    entry = { requestIds: [], transitionedToWaiting: false };
    map.set(assessmentId, entry);
  }
  return entry;
}

/**
 * Business purpose: Cap the deduplication set of seen SSE event IDs to prevent unbounded browser memory growth.
 *
 * Business rules:
 * - Once `seenEventIds` exceeds `MAX_SEEN_EVENT_IDS`, evict oldest entries down to `RETAINED_SEEN_EVENT_IDS`.
 *
 * Execution flow:
 * 1. Check current set size against `MAX_SEEN_EVENT_IDS`.
 * 2. Delete oldest entries in insertion order until target retention size is reached.
 *
 * Failure cases:
 * - Sizes within the bound return immediately without mutation.
 *
 * Side effects:
 * - Deletes oldest entries from the supplied `seenEventIds` set in place.
 */
function trimSeenEventIds(seenEventIds: Set<string>) {
  if (seenEventIds.size <= MAX_SEEN_EVENT_IDS) {
    return;
  }
  const excess = seenEventIds.size - RETAINED_SEEN_EVENT_IDS;
  let removed = 0;
  for (const eventId of seenEventIds) {
    seenEventIds.delete(eventId);
    removed += 1;
    if (removed >= excess) {
      break;
    }
  }
}
