"use client";
import { useEffect, useState } from "react";
import {
  readUsageNavigation,
  usageNavigationUrl,
} from "../utils/admin-usage-navigation";

/**
 * Business purpose: Preserve the selected usage tab, grouping and metric through reload and browser navigation.
 * Business rules:
 * - Server rendering uses safe defaults; browser URL state is restored before any URL write, with existing router history state retained.
 * Execution flow: 1. Restore validated parameters after hydration. 2. Listen for browser history changes. 3. Replace only UI parameters when selections change.
 * Failure cases:
 * - Invalid parameters use validated defaults; history restoration never triggers a provider call or changes ownership scope.
 * Side effects:
 * - Updates local state and the current URL; registers and cleans up one popstate listener.
 */
export function useAdminUsageNavigation() {
  const defaults = readUsageNavigation("");
  const [tab, setTab] = useState(defaults.tab);
  const [metric, setMetric] = useState(defaults.metric);
  const [modelGroup, setModelGroup] = useState(defaults.modelGroup);
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    // Hydration must read the existing selection before the persistence effect can replace it.
    /**
     * Business purpose: Reapply validated usage selections after refresh or browser history movement.
     * Business rules:
     * - Restored values only control presentation and never alter authentication or API ownership.
     * Execution flow: 1. Read validated URL state. 2. Update all three selections. 3. Enable URL synchronization.
     * Failure cases:
     * - Invalid navigation values use the canonical defaults from the parser.
     * Side effects:
     * - Updates local React state only; the separate persistence effect owns URL replacement.
     */
    const restore = () => {
      const state = readUsageNavigation(window.location.search);
      setTab(state.tab);
      setMetric(state.metric);
      setModelGroup(state.modelGroup);
      setRestored(true);
    };
    restore();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  useEffect(() => {
    if (!restored) return;
    const url = usageNavigationUrl(window.location.href, {
      tab,
      metric,
      modelGroup,
    });
    if (url.href !== window.location.href)
      window.history.replaceState(window.history.state, "", url);
  }, [restored, tab, metric, modelGroup]);
  return { tab, setTab, metric, setMetric, modelGroup, setModelGroup };
}
