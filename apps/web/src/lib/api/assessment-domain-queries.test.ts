import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { HUMAN_RESOLUTION_REQUEST_STATUSES } from "@lcsp/contracts/assessment";
import { syncAfterHumanRequestAnswer } from "./assessment-domain-queries";
import { apiQueryKeys } from "./query-keys";

test("syncAfterHumanRequestAnswer invalidates notifications and broadcasts cross-tab sync only when resolved", async () => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://lcsp.example.test/assessments/a-1",
  });
  const previousWindow = globalThis.window;
  (globalThis as { window: unknown }).window = dom.window;

  try {
    const invalidatedKeys: Array<readonly unknown[]> = [];
    const client = {
      invalidateQueries: async (filters?: { queryKey?: readonly unknown[] }) => {
        if (filters?.queryKey) {
          invalidatedKeys.push(filters.queryKey);
        }
      },
    };

    // Unresolved answer (e.g., doesNotKnow / pendingReview) leaves unread notifications untouched.
    await syncAfterHumanRequestAnswer(client, "a-1", {
      requestId: "11111111-1111-4111-8111-111111111111",
      requestRevision: 1,
      caseRevision: 1,
      status: HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
      factId: null,
      resumed: false,
      replayed: false,
    });
    assert.deepEqual(invalidatedKeys, [["assessment", "a-1"]]);
    assert.equal(
      dom.window.localStorage.getItem("lcsp:notifications-sync:ts"),
      null,
    );

    invalidatedKeys.length = 0;

    // Resolved answer invalidates notification queries and emits cross-tab sync.
    await syncAfterHumanRequestAnswer(client, "a-1", {
      requestId: "11111111-1111-4111-8111-111111111111",
      requestRevision: 1,
      caseRevision: 2,
      status: HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED,
      factId: "22222222-2222-4222-8222-222222222222",
      resumed: true,
      replayed: false,
    });
    assert.deepEqual(invalidatedKeys, [
      ["assessment", "a-1"],
      apiQueryKeys.notifications.all(),
    ]);
    assert.notEqual(
      dom.window.localStorage.getItem("lcsp:notifications-sync:ts"),
      null,
    );
  } finally {
    (globalThis as { window: unknown }).window = previousWindow;
  }
});
