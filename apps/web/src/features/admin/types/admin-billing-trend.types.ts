import type { BillingAdminSummary } from "@lcsp/contracts/billing";

export type AdminBillingTrendCardProps = {
  trend: BillingAdminSummary["settledTopUpTrend"];
};
