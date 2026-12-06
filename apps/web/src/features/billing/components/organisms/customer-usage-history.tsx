import { resolveMessage } from "@lcsp/i18n";

import { Button } from "@/components/ui/button";

import { CUSTOMER_USAGE_HISTORY_COLUMNS } from "../../config/customer-usage.config";
import type { CustomerUsageHistoryProps } from "../../types/customer-usage.types";
import { formatUsageCount } from "../../utils/customer-usage";
import { CustomerUsageHistoryRow } from "../molecules/customer-usage-history-row";

/**
 * Business purpose: Present the customer's paginated model calls at a usable density in the Settings pane.
 * Business rules:
 * - Both layouts display the same authoritative page and keep pagination inside server-reported bounds.
 * Execution flow:
 * 1. Render compact table columns in a wide pane or labeled records in a narrow pane.
 * 2. Expose the current page and enable navigation only when a neighboring page is available.
 * Failure cases:
 * - Controls stay disabled while the page is being fetched.
 * Side effects:
 * - Requests another page through the parent when the customer moves forward or backward.
 */
export function CustomerUsageHistory({
  locale,
  report,
  disabled,
  onPageChange,
}: CustomerUsageHistoryProps) {
  const pages = Math.max(1, Math.ceil(report.totalCount / report.pageSize));
  const title = resolveMessage(
    locale,
    "pages.workspace.settingsHub.usage.history",
  );
  return (
    <section
      className="space-y-3 rounded-xl border border-border bg-card p-4 @md:p-5"
      aria-labelledby="customer-usage-history-heading"
    >
      <h3 id="customer-usage-history-heading" className="font-semibold">
        {title}
      </h3>
      {/* Choose the layout based on available pane width, even inside a desktop modal with a sidebar. */}
      <ul
        className="divide-y divide-border rounded-lg border border-border @2xl:hidden"
        role="list"
      >
        {report.items.map((item) => (
          <CustomerUsageHistoryRow key={item.id} locale={locale} item={item} />
        ))}
      </ul>
      <div className="hidden overflow-x-auto rounded-lg border border-border @2xl:block">
        <table className="w-full table-fixed text-left text-sm">
          <caption className="sr-only">{title}</caption>
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>
              {CUSTOMER_USAGE_HISTORY_COLUMNS.map((key) => (
                <th key={key} scope="col" className="px-3 py-3 font-semibold">
                  {resolveMessage(locale, key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {report.items.map((item) => (
              <CustomerUsageHistoryRow
                key={item.id}
                locale={locale}
                item={item}
                tableRow
              />
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {resolveMessage(locale, "pages.workspace.settingsHub.usage.page")
            .replace("{page}", String(report.page))
            .replace("{pages}", String(pages))
            .replace("{count}", formatUsageCount(report.totalCount, locale))}
        </p>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={disabled || report.page <= 1}
            onClick={() => onPageChange(report.page - 1)}
          >
            {resolveMessage(
              locale,
              "pages.workspace.settingsHub.usage.previous",
            )}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={disabled || report.page >= pages}
            onClick={() => onPageChange(report.page + 1)}
          >
            {resolveMessage(locale, "pages.workspace.settingsHub.usage.next")}
          </Button>
        </div>
      </div>
    </section>
  );
}
