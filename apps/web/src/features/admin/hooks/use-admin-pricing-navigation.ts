"use client";
import { useEffect, useState } from "react";
import {
  PRICING_VIEW_IDS,
  PRICING_VIEW_OPTIONS,
} from "../config/admin-pricing.config";

/**
 * Business purpose: Keep the pricing workbench on the selected tab after reload or browser navigation.
 * Business rules:
 * - Only the two configured presentation tabs may be restored; query state never grants pricing authority.
 * Execution flow: 1. Hydrate validated URL state. 2. Observe history navigation. 3. Replace the tab parameter after restoration.
 * Failure cases:
 * - Missing or invalid tab parameters select current prices without changing other URL parameters.
 * Side effects:
 * - Updates local state and browser URL, preserving router history metadata; registers one cleaned-up popstate listener.
 */
export function useAdminPricingNavigation() {
  const [activeView, setActiveView] = useState<string>(
    PRICING_VIEW_IDS.coverage,
  );
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    /**
     * Business purpose: Restore a supported pricing tab from browser history.
     * Business rules:
     * - URL values are matched against configured tab IDs and never passed to APIs.
     * Execution flow: 1. Read pricingView. 2. Validate membership. 3. Restore the tab and enable persistence.
     * Failure cases:
     * - Legacy period bookmarks open unified history; other unknown tab IDs fall back to current prices.
     * Side effects:
     * - Updates only local presentation state.
     */
    const restore = () => {
      const requested = new URLSearchParams(window.location.search).get(
        "pricingView",
      );
      // Old period links now open the unified history rather than silently returning to current prices.
      const destination =
        requested === "ASSIGNMENTS" ? PRICING_VIEW_IDS.snapshots : requested;
      setActiveView(
        PRICING_VIEW_OPTIONS.some((view) => view.value === destination)
          ? destination!
          : PRICING_VIEW_IDS.coverage,
      );
      setRestored(true);
    };
    restore();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  useEffect(() => {
    if (!restored) return;
    const url = new URL(window.location.href);
    if (activeView === PRICING_VIEW_IDS.coverage)
      url.searchParams.delete("pricingView");
    else url.searchParams.set("pricingView", activeView);
    if (url.href !== window.location.href)
      window.history.replaceState(window.history.state, "", url);
  }, [activeView, restored]);
  return { activeView, setActiveView };
}
