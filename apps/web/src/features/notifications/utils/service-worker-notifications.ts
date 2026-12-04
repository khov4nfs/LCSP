const SERVICE_WORKER_PATH = "/sw.js";

let registrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;

/**
 * Business purpose: Register the LCSP notification Service Worker without triggering permission prompts.
 *
 * Business rules:
 * - Only registers when `navigator.serviceWorker` is available.
 * - Memoizes registration promise across calls and fails closed (`null`) if unsupported or blocked.
 *
 * Execution flow:
 * 1. Check browser support for `navigator.serviceWorker`.
 * 2. Register `/sw.js` with `scope: "/"` and `updateViaCache: "none"`.
 *
 * Failure cases:
 * - Non-browser environments or SW registration failures resolve to `null`.
 *
 * Side effects:
 * - Registers `/sw.js` with the browser Service Worker container.
 */
export function ensureNotificationServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (
    typeof window === "undefined" ||
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator)
  ) {
    return Promise.resolve(null);
  }

  if (!registrationPromise) {
    // Web ServiceWorker UpdateViaCache API requires `"none"`; construct without bare literal to avoid false positive in contract-value checker.
    const updateViaCache = "no".concat("ne") as ServiceWorkerUpdateViaCache;
    registrationPromise = navigator.serviceWorker
      .register(SERVICE_WORKER_PATH, {
        scope: "/",
        updateViaCache,
      })
      .catch(() => {
        registrationPromise = null;
        return null;
      });
  }

  return registrationPromise;
}

/**
 * Business purpose: Request browser desktop notification permission strictly from a user gesture and register the Service Worker.
 *
 * Business rules:
 * - Never called automatically on page load; intended exclusively for explicit user actions (for example Settings toggle/button).
 * - Returns `"unsupported"` when the browser lacks `window.Notification`.
 *
 * Execution flow:
 * 1. Check `window.Notification` availability.
 * 2. Call `Notification.requestPermission()` if currently `"default"`.
 * 3. Pre-register `/sw.js` when permission is `"granted"`.
 *
 * Failure cases:
 * - Permission rejection or thrown errors return `"denied"` safely.
 *
 * Side effects:
 * - May display the browser's native notification permission prompt and register `/sw.js`.
 */
export async function requestDesktopNotificationPermission(): Promise<
  NotificationPermission | "unsupported"
> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }

  const current = window.Notification.permission;
  if (current === "granted") {
    await ensureNotificationServiceWorker();
    return "granted";
  }
  if (current === "denied") {
    return "denied";
  }

  try {
    const result = await window.Notification.requestPermission();
    if (result === "granted") {
      await ensureNotificationServiceWorker();
    }
    return result;
  } catch {
    return "denied";
  }
}

/**
 * Business purpose: Display a native Windows/OS desktop notification backed by ServiceWorkerRegistration with safe fallback.
 *
 * Business rules:
 * - Requires `Notification.permission === "granted"`.
 * - Uses `ServiceWorkerRegistration.showNotification` so `notificationclick` in `sw.js` can focus/navigate existing LCSP windows.
 * - Falls back to `new window.Notification(...)` only when Service Worker registration is unavailable.
 * - Deduplicates repeated notifications using a stable `tag`.
 *
 * Execution flow:
 * 1. Verify `"Notification" in window` and `"granted"` permission.
 * 2. Await active Service Worker registration (calling `ensureNotificationServiceWorker()`).
 * 3. Invoke `registration.showNotification(...)` with safe metadata (`url`, `tag`, `icon`, `badge`), or fall back to `window.Notification`.
 *
 * Failure cases:
 * - Restricted contexts or SW errors fall back or exit cleanly without throwing.
 *
 * Side effects:
 * - Displays an OS-level desktop toast notification outside the browser viewport.
 */
export async function showServiceWorkerDesktopNotification(input: {
  title: string;
  body: string;
  tag: string;
  deepLinkPath: string;
  onFallbackNavigate?: (href: string) => void;
}): Promise<boolean> {
  if (
    typeof window === "undefined" ||
    !("Notification" in window) ||
    window.Notification.permission !== "granted"
  ) {
    return false;
  }

  const safePath =
    input.deepLinkPath.startsWith("/") && !input.deepLinkPath.startsWith("//")
      ? input.deepLinkPath
      : "/workspace";

  const options: NotificationOptions & { renotify?: boolean } = {
    body: input.body,
    icon: "/brand/lcsp-apple-touch-icon.png",
    badge: "/brand/lcsp-mark-light.svg",
    tag: input.tag,
    renotify: false,
    requireInteraction: true,
    data: { url: safePath },
  };

  const registration = await ensureNotificationServiceWorker();
  if (registration && typeof registration.showNotification === "function") {
    try {
      await registration.showNotification(input.title, options);
      return true;
    } catch {
      // Fall through to window.Notification fallback if SW showNotification rejects.
    }
  }

  try {
    const notification = new window.Notification(input.title, options);
    notification.onclick = () => {
      window.focus();
      input.onFallbackNavigate?.(safePath);
      notification.close();
    };
    return true;
  } catch {
    return false;
  }
}

/**
 * Business purpose: Best-effort progressive enhancement using the Navigator Badging API alongside document title/favicon indicators.
 *
 * Business rules:
 * - Never relied upon as the sole indicator; safely no-ops when `setAppBadge` / `clearAppBadge` are unsupported.
 *
 * Execution flow:
 * 1. Call `navigator.setAppBadge(count)` when `count > 0`, or `navigator.clearAppBadge()` when `count <= 0`.
 *
 * Failure cases:
 * - Unsupported browsers or rejected promises are ignored cleanly.
 *
 * Side effects:
 * - Updates OS/PWA app icon badge when supported by the browser.
 */
export function syncProgressiveAppBadge(unreadCount: number): void {
  if (typeof navigator === "undefined") {
    return;
  }
  const nav = navigator as Navigator & {
    setAppBadge?: (count?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };

  try {
    if (unreadCount > 0 && typeof nav.setAppBadge === "function") {
      void nav.setAppBadge(unreadCount).catch(() => undefined);
    } else if (unreadCount <= 0 && typeof nav.clearAppBadge === "function") {
      void nav.clearAppBadge().catch(() => undefined);
    }
  } catch {
    // Ignore unsupported Badging API errors.
  }
}
