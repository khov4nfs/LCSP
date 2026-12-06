import type { BillingReconciliationCaseDetailResponse } from "@lcsp/contracts/billing";
import { resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { formatUsageCount } from "@/features/billing/utils/customer-usage";
import { MODEL_RECONCILIATION_TOKEN_FIELDS } from "../../config/admin-model-reconciliation.config";

/**
 * Business purpose: Show only explicit provider token evidence saved with this reconciliation case.
 * Business rules:
 * - Missing buckets are unknown; do not fill zeros, sum overlapping totals or infer usage from exposure.
 * Execution flow: 1. Read allowlisted numeric buckets. 2. Format valid counts using the interface locale.
 * Failure cases:
 * - Invalid/missing evidence displays an unavailable marker.
 * Side effects:
 * - Pure rendering without model calls or persistence.
 */
export function AdminReconciliationUsageEvidence({
  detail,
}: {
  detail: BillingReconciliationCaseDetailResponse;
}) {
  const locale = getAppLocaleSnapshot();
  const none = resolveAppMessage("pages.admin.modelReconciliation.none");
  // Optional buckets appear only when explicitly recorded; explicit zero is retained.
  const fields = MODEL_RECONCILIATION_TOKEN_FIELDS.filter(({field}) => {
    const value = detail.conflictingPayload?.[field];
    return (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) || (field === "totalTokens" && detail.operational?.totalTokens != null);
  });
  return (
    <section className="rounded-lg border p-4">
      <h3 className="mb-3 text-sm font-medium">
        {resolveAppMessage("pages.admin.modelReconciliation.workspace.tokens")}
      </h3>
      {fields.length === 0 ? <p className="text-sm text-muted-foreground">{none}</p> : null}
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        {fields.map(({ field, label }) => {
          const value = detail.conflictingPayload?.[field];
          const count =
            typeof value === "number" &&
            Number.isSafeInteger(value) &&
            value >= 0
              ? String(value)
              : field === "totalTokens"
                ? detail.operational?.totalTokens
                : null;
          return (
            <div key={field}>
              <dt className="text-xs text-muted-foreground">
                {resolveAppMessage(label)}
              </dt>
              <dd className="mt-1 text-sm font-medium tabular-nums">
                {count != null ? formatUsageCount(count, locale) : none}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
