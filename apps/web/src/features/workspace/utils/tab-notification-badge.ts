const TAB_BLINK_INTERVAL_MS = 1_200;

/**
 * Business purpose: Build a data-URI SVG favicon combining the official LCSP mark geometry with a red unread count badge.
 *
 * Business rules:
 * - Counts above 9 display as `9+` to keep the badge legible at 16x16/32x32 tab sizes.
 * - Counts <= 0 return the default light mark path (`/brand/lcsp-mark-light.svg`).
 *
 * Execution flow:
 * 1. Format badge text (`1`..`9` or `9+`).
 * 2. Interpolate into the 32x32 LCSP SVG mark with a top-right `#ef4444` notification circle.
 * 3. Encode as `data:image/svg+xml;charset=utf-8,...`.
 *
 * Failure cases:
 * - Non-positive counts return the unbadged brand icon path.
 *
 * Side effects:
 * - Pure string generator; no DOM mutations.
 */
export function buildBadgedFaviconDataUrl(unreadCount: number): string {
  if (unreadCount <= 0) {
    return "/brand/lcsp-mark-light.svg";
  }

  const label = unreadCount > 9 ? "9+" : String(unreadCount);
  const fontSize = label.length > 1 ? "8" : "9.5";
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" fill="none">',
    '<path d="M11.5 9L6.5 16L11.5 23" stroke="#2D2D2A" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>',
    '<path d="M20.5 9L25.5 16L20.5 23" stroke="#2D2D2A" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>',
    '<path d="M12.8 16.3L15.5 19L19.5 13.5" stroke="#2D2D2A" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>',
    '<circle cx="24" cy="8" r="7.5" fill="#EF4444" stroke="#FFFFFF" stroke-width="1.5"/>',
    `<text x="24" y="8.5" text-anchor="middle" dominant-baseline="central" fill="#FFFFFF" font-family="Arial, sans-serif" font-size="${fontSize}" font-weight="700">${label}</text>`,
    "</svg>",
  ].join("");

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export type TabNotificationController = {
  show: (unreadCount: number, alertTitle: string) => void;
  clear: () => void;
  dispose: () => void;
};

/**
 * Business purpose: Manage Facebook-style browser tab title blinking and favicon unread badge when LCSP is inactive.
 *
 * Business rules:
 * - Preserves the original `document.title` and `<link rel="icon">` hrefs before applying alert state.
 * - Alternates the tab title periodically between the alert banner and original title while unread alerts remain active.
 * - Restores original title and favicon cleanly on `clear()` or `dispose()`.
 *
 * Execution flow:
 * 1. Capture original `document.title` and icon `<link>` href attributes on first `show()`.
 * 2. Update favicon(s) to the SVG badge and start/update the title blink interval.
 * 3. On `clear()`/`dispose()`, stop the interval and restore all original values.
 *
 * Failure cases:
 * - In SSR/non-DOM environments, all methods safely no-op.
 *
 * Side effects:
 * - Mutates `document.title`, `<link rel="icon">` elements, and manages a browser `setInterval` timer.
 */
export function createTabNotificationController(): TabNotificationController {
  let active = false;
  let originalTitle: string | null = null;
  let originalIcons: Array<{ link: HTMLLinkElement; href: string }> | null =
    null;
  let blinkTimer: ReturnType<typeof setInterval> | null = null;
  let showAlertTitle = true;
  let currentAlertTitle = "";

  /**
   * Business purpose: Cancel any active browser tab title blink timer.
   *
   * Business rules:
   * - Safe to call repeatedly even when no blink interval is running.
   *
   * Execution flow:
   * 1. Check whether `blinkTimer` is set, clear it, and reset reference to null.
   *
   * Failure cases:
   * - None: no-op when no timer is active.
   *
   * Side effects:
   * - Clears the browser `setInterval` timer handle.
   */
  function stopBlink() {
    if (blinkTimer !== null) {
      clearInterval(blinkTimer);
      blinkTimer = null;
    }
  }

  /**
   * Business purpose: Swap all document favicon `<link>` elements to the supplied badge icon href while preserving originals.
   *
   * Business rules:
   * - Capture original `<link rel~="icon">` href attributes once before the first badge override.
   *
   * Execution flow:
   * 1. Query `<link rel~="icon">` tags from `document`.
   * 2. Snapshot original hrefs if not yet saved, then write `href` to each icon element.
   *
   * Failure cases:
   * - No-ops safely in non-DOM environments or when no icon link tags exist.
   *
   * Side effects:
   * - Updates `href` attributes on matching `<link>` elements in `document.head`.
   */
  function applyIcons(href: string) {
    if (typeof document === "undefined") return;
    const iconLinks = Array.from(
      document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'),
    );
    if (originalIcons === null) {
      originalIcons = iconLinks.map((link) => ({
        link,
        href: link.getAttribute("href") ?? "/brand/lcsp-mark-light.svg",
      }));
    }
    for (const link of iconLinks) {
      link.setAttribute("href", href);
    }
  }

  /**
   * Business purpose: Restore original favicon `<link>` hrefs saved before tab alert badges were applied.
   *
   * Business rules:
   * - Only modifies elements if an original icon snapshot was previously captured.
   *
   * Execution flow:
   * 1. Iterate over saved `{ link, href }` entries and restore each `href` attribute.
   * 2. Clear the saved snapshot reference.
   *
   * Failure cases:
   * - No-ops cleanly when no override is active.
   *
   * Side effects:
   * - Restores `href` attributes on previously modified `<link>` elements.
   */
  function restoreIcons() {
    if (!originalIcons) return;
    for (const entry of originalIcons) {
      entry.link.setAttribute("href", entry.href);
    }
    originalIcons = null;
  }

  /**
   * Business purpose: Clear active browser tab notifications and restore original page title and favicon.
   *
   * Business rules:
   * - Must stop blinking, restore `document.title` when previously overridden, and reset internal alert flags.
   *
   * Execution flow:
   * 1. Stop any running blink timer.
   * 2. Restore original `document.title` and favicon `<link>` elements.
   * 3. Reset controller state flags.
   *
   * Failure cases:
   * - Safe no-op in non-DOM environments or when already cleared.
   *
   * Side effects:
   * - Restores `document.title`, favicon `<link>` hrefs, and clears timer resources.
   */
  function clear() {
    stopBlink();
    if (typeof document !== "undefined" && active && originalTitle !== null) {
      document.title = originalTitle;
    }
    restoreIcons();
    active = false;
    originalTitle = null;
    currentAlertTitle = "";
    showAlertTitle = true;
  }

  /**
   * Business purpose: Activate or update Facebook-style blinking tab title and red unread favicon badge.
   *
   * Business rules:
   * - Non-positive `unreadCount` clears active tab alerts instead of rendering zero badges.
   * - Preserves original `document.title` once on initial activation and alternates titles on `TAB_BLINK_INTERVAL_MS`.
   *
   * Execution flow:
   * 1. Delegate to `clear()` when `unreadCount <= 0`.
   * 2. Snapshot original title if inactive, apply `alertTitle` and badged favicon data URL.
   * 3. Restart the title blink interval.
   *
   * Failure cases:
   * - Safely no-ops in non-DOM environments.
   *
   * Side effects:
   * - Mutates `document.title`, favicon `<link>` hrefs, and starts an interval timer.
   */
  function show(unreadCount: number, alertTitle: string) {
    if (typeof document === "undefined") return;
    if (unreadCount <= 0) {
      clear();
      return;
    }

    if (!active) {
      originalTitle = document.title;
      active = true;
    }
    currentAlertTitle = alertTitle;
    showAlertTitle = true;
    document.title = currentAlertTitle;
    applyIcons(buildBadgedFaviconDataUrl(unreadCount));

    stopBlink();
    blinkTimer = setInterval(() => {
      if (!active || typeof document === "undefined") return;
      showAlertTitle = !showAlertTitle;
      document.title = showAlertTitle
        ? currentAlertTitle
        : (originalTitle ?? currentAlertTitle);
    }, TAB_BLINK_INTERVAL_MS);
  }

  return {
    show,
    clear,
    dispose: clear,
  };
}
