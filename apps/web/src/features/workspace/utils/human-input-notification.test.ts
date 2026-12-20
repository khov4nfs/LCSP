import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_EXECUTION_STATES,
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_EVENT_ACTOR_TYPES,
  ASSESSMENT_LIFECYCLE_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
  type AssessmentEvent,
} from "@lcsp/contracts/assessment";
import type { CanonicalAssessmentRuntimeSnapshot } from "@lcsp/contracts/evidence";
import {
  buildAssessmentAlertHref,
  createHumanInputAlertTracker,
  detectHumanInputNotificationChanges,
  detectNewHumanInputAlerts,
  resolveHumanInputNotificationChannels,
} from "./human-input-notification";

const ASSESSMENT_ID = "11111111-1111-4111-8111-111111111111";
const THREAD_ID = "22222222-2222-4222-8222-222222222222";
const REQUEST_ID_1 = "33333333-3333-4333-8333-333333333333";
const REQUEST_ID_2 = "44444444-4444-4444-8444-444444444444";

function makeSnapshotAssessment(
  state: (typeof ASSESSMENT_LIFECYCLE_STATES)[keyof typeof ASSESSMENT_LIFECYCLE_STATES],
  revision = 1,
): CanonicalAssessmentRuntimeSnapshot {
  return {
    assessmentId: ASSESSMENT_ID,
    lifecycle: {
      state,
      assessmentRevision: revision,
    } as CanonicalAssessmentRuntimeSnapshot["lifecycle"],
    runtime: {
      threadId: THREAD_ID,
      rootAgentVersion: "v1",
      checkpointNamespace: ASSESSMENT_ID,
      checkpointId: null,
      currentExecutionId: null,
      executionState: AGENT_EXECUTION_STATES.INTERRUPTED,
      eventSequence: revision,
      startedAt: null,
      lastResumedAt: null,
      updatedAt: "2026-12-04T12:00:00.000Z",
    },
  };
}

function makeHumanRequestOpenedEvent(
  eventId: string,
  requestId: string,
  sequence: number,
): AssessmentEvent {
  return {
    eventId,
    assessmentId: ASSESSMENT_ID,
    threadId: THREAD_ID,
    sequence,
    timestamp: "2026-12-04T12:00:01.000Z",
    eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.HUMAN_RESOLUTION_CHANGED,
    actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
    payload: {
      requestId,
      fromStatus: null,
      toStatus: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
      caseRevision: 1,
    },
  };
}

function makeLifecycleWaitingEvent(
  eventId: string,
  sequence: number,
): AssessmentEvent {
  return {
    eventId,
    assessmentId: ASSESSMENT_ID,
    threadId: THREAD_ID,
    sequence,
    timestamp: "2026-12-04T12:00:02.000Z",
    eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.ASSESSMENT_LIFECYCLE_CHANGED,
    actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
    payload: {
      fromState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
      toState: ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN,
      assessmentRevision: 2,
    },
  };
}

test("detectNewHumanInputAlerts seeds initial SSE snapshot without alerting and merges batch events", () => {
  const tracker = createHumanInputAlertTracker();

  // Initial snapshot already has an old waiting assessment; must not fire alerts.
  const initial = detectNewHumanInputAlerts(tracker, {
    canonicalAssessments: [
      makeSnapshotAssessment(ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN, 1),
    ],
    canonicalEvents: [
      makeHumanRequestOpenedEvent(
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        REQUEST_ID_1,
        1,
      ),
    ],
  });
  assert.deepEqual(initial, []);

  // Assessment resumes to ACTIVE -> cleared from waiting set without alerting.
  const resumed = detectNewHumanInputAlerts(tracker, {
    canonicalAssessments: [
      makeSnapshotAssessment(ASSESSMENT_LIFECYCLE_STATES.ACTIVE, 2),
    ],
    canonicalEvents: [],
  });
  assert.deepEqual(resumed, []);

  // Assessment pauses again with 2 new open requests + lifecycle transition in one snapshot.
  const alerted = detectNewHumanInputAlerts(tracker, {
    canonicalAssessments: [
      makeSnapshotAssessment(ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN, 3),
    ],
    canonicalEvents: [
      makeHumanRequestOpenedEvent(
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        REQUEST_ID_1,
        2,
      ),
      makeHumanRequestOpenedEvent(
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
        REQUEST_ID_2,
        3,
      ),
      makeLifecycleWaitingEvent("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4", 4),
    ],
  });
  assert.deepEqual(alerted, [
    {
      assessmentId: ASSESSMENT_ID,
      requestCount: 2,
      primaryRequestId: REQUEST_ID_1,
    },
  ]);

  // Repeating identical snapshot emits nothing.
  const duplicate = detectNewHumanInputAlerts(tracker, {
    canonicalAssessments: [
      makeSnapshotAssessment(ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN, 3),
    ],
    canonicalEvents: [
      makeHumanRequestOpenedEvent(
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
        REQUEST_ID_1,
        2,
      ),
      makeHumanRequestOpenedEvent(
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
        REQUEST_ID_2,
        3,
      ),
      makeLifecycleWaitingEvent("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4", 4),
    ],
  });
  assert.deepEqual(duplicate, []);
});

test("resolveHumanInputNotificationChannels routes active tab, hidden tab, and unfocused Windows window", () => {
  // 1. User is actively looking at the LCSP tab: top-right toast only.
  assert.deepEqual(
    resolveHumanInputNotificationChannels({
      visibilityState: "visible",
      hasFocus: true,
      inputNeededEnabled: true,
      desktopEnabled: true,
      desktopPermission: "granted",
    }),
    {
      inAppTopRightToast: true,
      deferToastUntilVisible: false,
      tabBarBadge: false,
      desktopPopup: false,
    },
  );

  // 2. User switched to a different tab in the browser: tab badge only (no native system popup merely for tab switch).
  assert.deepEqual(
    resolveHumanInputNotificationChannels({
      visibilityState: "hidden",
      hasFocus: false,
      inputNeededEnabled: true,
      desktopEnabled: true,
      desktopPermission: "granted",
    }),
    {
      inAppTopRightToast: false,
      deferToastUntilVisible: false,
      tabBarBadge: true,
      desktopPopup: false,
    },
  );

  // 3. User has LCSP open in browser, but is working in another Windows window: tab badge + Windows desktop popup.
  assert.deepEqual(
    resolveHumanInputNotificationChannels({
      visibilityState: "visible",
      hasFocus: false,
      inputNeededEnabled: true,
      desktopEnabled: true,
      desktopPermission: "granted",
    }),
    {
      inAppTopRightToast: false,
      deferToastUntilVisible: false,
      tabBarBadge: true,
      desktopPopup: true,
    },
  );

  // 4. Desktop permission denied suppresses desktopPopup without affecting tab-bar notifications.
  assert.deepEqual(
    resolveHumanInputNotificationChannels({
      visibilityState: "visible",
      hasFocus: false,
      inputNeededEnabled: true,
      desktopEnabled: true,
      desktopPermission: "denied",
    }),
    {
      inAppTopRightToast: false,
      deferToastUntilVisible: false,
      tabBarBadge: true,
      desktopPopup: false,
    },
  );
});

test("buildAssessmentAlertHref creates request deep links when requestId is present", () => {
  assert.equal(
    buildAssessmentAlertHref("assessment/1", "req/2"),
    "/assessments/assessment%2F1?requestId=req%2F2",
  );
  assert.equal(
    buildAssessmentAlertHref("assessment-1", null),
    "/assessments/assessment-1",
  );
});

test("detectHumanInputNotificationChanges signals notification refresh without alerting when requests resolve or exit waiting", () => {
  const tracker = createHumanInputAlertTracker();

  const initial = detectHumanInputNotificationChanges(tracker, {
    canonicalAssessments: [
      makeSnapshotAssessment(ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN, 1),
    ],
    canonicalEvents: [],
  });
  assert.deepEqual(initial, { alerts: [], shouldRefreshNotifications: false });

  // Request resolved in workspace/email -> assessment leaves WAITING_FOR_HUMAN and emits RESOLVED event.
  const resolved = detectHumanInputNotificationChanges(tracker, {
    canonicalAssessments: [
      makeSnapshotAssessment(ASSESSMENT_LIFECYCLE_STATES.ACTIVE, 2),
    ],
    canonicalEvents: [
      {
        eventId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9",
        assessmentId: ASSESSMENT_ID,
        threadId: THREAD_ID,
        sequence: 5,
        timestamp: "2026-12-04T12:05:00.000Z",
        eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.HUMAN_RESOLUTION_CHANGED,
        actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
        payload: {
          requestId: REQUEST_ID_1,
          fromStatus: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
          toStatus: HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED,
          caseRevision: 2,
        },
      },
    ],
  });
  assert.deepEqual(resolved, { alerts: [], shouldRefreshNotifications: true });

  // Repeating the same steady ACTIVE state does not re-trigger notification refresh.
  const steady = detectHumanInputNotificationChanges(tracker, {
    canonicalAssessments: [
      makeSnapshotAssessment(ASSESSMENT_LIFECYCLE_STATES.ACTIVE, 2),
    ],
    canonicalEvents: [
      {
        eventId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9",
        assessmentId: ASSESSMENT_ID,
        threadId: THREAD_ID,
        sequence: 5,
        timestamp: "2026-12-04T12:05:00.000Z",
        eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.HUMAN_RESOLUTION_CHANGED,
        actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
        payload: {
          requestId: REQUEST_ID_1,
          fromStatus: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
          toStatus: HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED,
          caseRevision: 2,
        },
      },
    ],
  });
  assert.deepEqual(steady, { alerts: [], shouldRefreshNotifications: false });
});
