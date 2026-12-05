"use client";
import { useUsageAlertOverview } from "@/lib/api/admin-usage-alert-queries";
import { usageMessage as m } from "./admin-usage-chart";
import { AdminUsageWarnings } from "./admin-usage-warnings";

/**
 * Business purpose: Load current server-owned daily warnings for the Admin usage dashboard.
 * Business rules:
 * - Daily warnings remain independent of report filters and never block calls or dispatch notifications.
 * Execution flow: 1. Fetch the authenticated daily overview. 2. Show unavailable status on failure. 3. Render shared warnings.
 * Failure cases:
 * - Read failures show a localized unavailable state rather than fabricated healthy usage.
 * Side effects:
 * - Uses the existing periodically refreshed read query; never modifies policy or wallet state.
 */
export function AdminUsageAlerts() {
  const { data, isError } = useUsageAlertOverview();
  if (isError)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {m("alertsUnavailable")}
      </p>
    );
  if (!data) return null;
  return <AdminUsageWarnings settings={data.settings} today={data.today} />;
}
