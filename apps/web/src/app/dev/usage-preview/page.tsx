import { notFound } from "next/navigation";
import {
  adminUsageAnalyticsSchema,
  usageAlertOverviewSchema,
} from "@lcsp/contracts/billing";
import { readMockJson } from "@/lib/server/fixtures/response";
import { AdminUsagePreview } from "@/features/admin/components/organisms/admin-usage-preview";

/**
 * Business purpose: Expose a safe local visual preview using explicit seeded mock reports.
 * Business rules:
 * - Production always returns not found; mock data never enters the analytics API or billing database.
 * Execution flow: 1. Check development mode. 2. Validate sample reports. 3. Render the shared production widgets.
 * Failure cases:
 * - Invalid assets fail validation; non-development environments have no preview surface.
 * Side effects:
 * - Reads local fixture files only; performs no external calls or database writes.
 */
export default async function UsagePreviewPage() {
  // Restrict the sample-only route to local development, independently of authentication/mock flags.
  if (process.env.NODE_ENV !== "development") notFound();
  const data = await readMockJson<unknown[]>("admin-usage-preview.json");
  const alerts = usageAlertOverviewSchema.parse(
    await readMockJson("admin-usage-alert-preview.json"),
  );
  const failures = adminUsageAnalyticsSchema.parse(
    await readMockJson("admin-usage-failure-preview.json"),
  );
  return (
    <AdminUsagePreview
      alerts={alerts}
      failures={failures.items}
      reports={data.map((row) => adminUsageAnalyticsSchema.parse(row))}
    />
  );
}
