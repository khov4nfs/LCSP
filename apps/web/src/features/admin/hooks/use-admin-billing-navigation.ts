"use client";
import { useEffect, useState } from "react";
import {
  parseBillingNavigation,
  billingNavigationParams,
} from "../utils/admin-billing-navigation";
import type { BillingNavigation } from "../types/admin-billing-navigation.types";

/**
 * Business purpose: Keep Admin report tabs, filters and pagination synchronized with reload and history.
 * Business rules:
 * - URL state is presentation only; backend Admin authorization remains authoritative.
 * - Preserve browser router metadata and restore validated state on back/forward navigation.
 * Execution flow:
 * 1. Restore the current URL after hydration and register a history listener.
 * 2. Push one history entry per explicit user selection and update component state.
 * Failure cases:
 * - Invalid URL fields normalize safely; no API request runs before initial restoration.
 * Side effects:
 * - Local state and browser history changes only; cleans up its listener on unmount.
 */
export function useAdminBillingNavigation() {
  const [selection, setSelection] = useState(() => parseBillingNavigation(""));
  const [ready, setReady] = useState(false);
  useEffect(() => {
    /**
     * Business purpose: Restore one valid report selection from browser navigation.
     * Business rules:
     * - Normalize fields independently and retain router metadata while canonicalizing the current URL.
     * Execution flow:
     * 1. Parse the browser query, restore selection and enable read-only loading.
     * Failure cases:
     * - Invalid fields select safe defaults instead of being forwarded to the API.
     * Side effects:
     * - Updates local state and replaces only the current history entry.
     */
    const restore = () => {
      const next = parseBillingNavigation(window.location.search);
      setSelection(next);
      const url = new URL(window.location.href);
      url.search = billingNavigationParams(next, url.search);
      window.history.replaceState(window.history.state, "", url);
      setReady(true);
    };
    restore();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  /**
   * Business purpose: Navigate to one validated Admin report selection without losing filter history.
   * Business rules:
   * - Callers explicitly reset pagination for changed filters; serialization preserves unrelated URL fields.
   * Execution flow:
   * 1. Merge the selection patch, validate it, and push the resulting URL if it changed.
   * Failure cases:
   * - Invalid patches normalize using the shared feature schema before any query update.
   * Side effects:
   * - Updates local state and browser history; no payment mutations.
   */
  function navigate(patch: Partial<BillingNavigation>) {
    const next = parseBillingNavigation(
      new URLSearchParams(
        Object.entries({ ...selection, ...patch }).map(([key, value]) => [
          key,
          String(value),
        ]),
      ).toString(),
    );
    const url = new URL(window.location.href);
    url.search = billingNavigationParams(next, url.search);
    if (url.href !== window.location.href)
      window.history.pushState(window.history.state, "", url);
    setSelection(next);
  }
  return { selection, navigate, ready };
}
