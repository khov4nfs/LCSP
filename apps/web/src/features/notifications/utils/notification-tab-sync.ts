const NOTIFICATION_SYNC_CHANNEL = "lcsp:notifications-sync";
const NOTIFICATION_SYNC_STORAGE_KEY = "lcsp:notifications-sync:ts";
const ALERT_CLAIM_STORAGE_PREFIX = "lcsp:hitl-alert-claim:";
const ALERT_CLAIM_TTL_MS = 30_000;

/**
 * Business purpose: Broadcast a notification state change across all open LCSP tabs in the same browser profile.
 *
 * Business rules:
 * - Uses `BroadcastChannel` when supported and writes a timestamped `localStorage` fallback event for compatibility.
 *
 * Execution flow:
 * 1. Post sync message to `BroadcastChannel` if available.
 * 2. Update `localStorage` sync timestamp key to trigger `storage` events in sibling tabs.
 *
 * Failure cases:
 * - SSR or storage-restricted contexts degrade silently without throwing.
 *
 * Side effects:
 * - Emits a `BroadcastChannel` message and writes `localStorage` sync timestamp.
 */
export function broadcastNotificationSync(): void {
  if (typeof window === "undefined") return;

  try {
    if ("BroadcastChannel" in window) {
      const channel = new window.BroadcastChannel(NOTIFICATION_SYNC_CHANNEL);
      channel.postMessage({ type: "SYNC", at: Date.now() });
      channel.close();
    }
  } catch {
    // Ignore BroadcastChannel errors in restricted contexts.
  }

  try {
    window.localStorage.setItem(
      NOTIFICATION_SYNC_STORAGE_KEY,
      String(Date.now()),
    );
  } catch {
    // Ignore localStorage quota/privacy-mode errors.
  }
}

/**
 * Business purpose: Subscribe to cross-tab notification sync events so unread counts, Notification Center, and tab badges stay consistent across tabs.
 *
 * Business rules:
 * - Listens to both `BroadcastChannel` and `window.storage` fallback events.
 * - Cleans up channel and event listeners on disposal.
 *
 * Execution flow:
 * 1. Register `BroadcastChannel` listener if available.
 * 2. Register `window` `"storage"` listener for `NOTIFICATION_SYNC_STORAGE_KEY`.
 * 3. Return cleanup callback closing the channel and removing listener.
 *
 * Failure cases:
 * - Non-browser or restricted environments return a safe no-op cleanup.
 *
 * Side effects:
 * - Opens a `BroadcastChannel` and registers a `window` storage listener.
 */
export function subscribeToNotificationSync(
  onSync: () => void,
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  let channel: BroadcastChannel | null = null;
  try {
    if ("BroadcastChannel" in window) {
      channel = new window.BroadcastChannel(NOTIFICATION_SYNC_CHANNEL);
      channel.onmessage = () => {
        onSync();
      };
    }
  } catch {
    channel = null;
  }

  /**
   * Business purpose: React to sibling-tab `localStorage` sync writes when `BroadcastChannel` is unavailable.
   *
   * Business rules:
   * - Triggers `onSync` only for `NOTIFICATION_SYNC_STORAGE_KEY`.
   *
   * Execution flow:
   * 1. Check `event.key` and invoke `onSync()`.
   *
   * Failure cases:
   * - Unrelated storage keys are ignored.
   *
   * Side effects:
   * - Invokes caller's query invalidation callback.
   */
  function handleStorage(event: StorageEvent) {
    if (event.key === NOTIFICATION_SYNC_STORAGE_KEY) {
      onSync();
    }
  }

  window.addEventListener("storage", handleStorage);

  return () => {
    window.removeEventListener("storage", handleStorage);
    try {
      channel?.close();
    } catch {
      // Ignore close errors.
    }
  };
}

/**
 * Business purpose: Coordinate multi-tab alert delivery so multiple open LCSP tabs do not fire duplicate desktop notifications or toasts for the same HITL batch.
 *
 * Business rules:
 * - Uses a bounded TTL claim in `localStorage` keyed by `(assessmentId, claimKey)`.
 * - If another tab already claimed delivery within `ALERT_CLAIM_TTL_MS`, returns `false`.
 * - Falls back to `true` if `localStorage` is unavailable so single-tab delivery still works.
 *
 * Execution flow:
 * 1. Read existing claim timestamp for `claimId` from `localStorage`.
 * 2. Return `false` if claimed within `ALERT_CLAIM_TTL_MS`; otherwise write current timestamp and return `true`.
 *
 * Failure cases:
 * - Storage restrictions fall back to `true` without crashing.
 *
 * Side effects:
 * - Writes a short-lived claim key to `window.localStorage`.
 */
export function tryClaimCrossTabDelivery(
  claimId: string,
  nowMs: number = Date.now(),
): boolean {
  if (typeof window === "undefined") return true;

  try {
    const key = `${ALERT_CLAIM_STORAGE_PREFIX}${claimId}`;
    const existingRaw = window.localStorage.getItem(key);
    if (existingRaw !== null) {
      const existingAt = Number(existingRaw);
      if (Number.isFinite(existingAt) && nowMs - existingAt < ALERT_CLAIM_TTL_MS) {
        return false;
      }
    }
    window.localStorage.setItem(key, String(nowMs));
    return true;
  } catch {
    return true;
  }
}
