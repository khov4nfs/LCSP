import { resolveMessage } from "@lcsp/i18n";

import {
  CUSTOMER_USAGE_STATUS_LABELS,
  CUSTOMER_USAGE_VISIBLE_TOKENS,
  CUSTOMER_USAGE_LABELS,
} from "../../config/customer-usage.config";
import type { CustomerUsageHistoryRowProps } from "../../types/customer-usage.types";
import {
  formatUsageCount,
  formatUsageDateTime,
  formatUsageChargeVnd,
} from "../../utils/customer-usage";

export function CustomerUsageHistoryRow({
  locale,
  item,
}: CustomerUsageHistoryRowProps) {
  return (
    // Repeated calls read as compact records, with consistent columns and separators rather than a tall card per invocation.
    <div className="min-w-0 px-4 py-4 sm:px-5">
      <dl className="grid grid-cols-2 gap-x-5 gap-y-3 text-sm lg:grid-cols-4">
        <div>
          <dt className="mb-1 text-xs text-muted-foreground">
            {resolveMessage(
              locale,
              "pages.workspace.settingsHub.usage.occurredAt",
            )}
          </dt>
          <dd>
            <time dateTime={item.occurredAt}>
              {formatUsageDateTime(item.occurredAt, locale)}
            </time>
          </dd>
        </div>
        <div>
          <dt className="mb-1 text-xs text-muted-foreground">
            {resolveMessage(locale, "pages.workspace.settingsHub.usage.status")}
          </dt>
          <dd>
            {resolveMessage(
              locale,
              item.attemptStatus
                ? CUSTOMER_USAGE_STATUS_LABELS[item.attemptStatus]
                : "pages.workspace.settingsHub.usage.unknown",
            )}
          </dd>
        </div>
        <div>
          <dt className="mb-1 text-xs text-muted-foreground">
            {resolveMessage(locale, "pages.workspace.settingsHub.usage.model")}
          </dt>
          <dd className="wrap-anywhere font-medium">{item.model}</dd>
        </div>
        {CUSTOMER_USAGE_VISIBLE_TOKENS.map((field) => (
          <div key={field}>
            <dt className="mb-1 text-xs text-muted-foreground">
              {resolveMessage(locale, CUSTOMER_USAGE_LABELS[field])}
            </dt>
            <dd className="wrap-anywhere tabular-nums">
              {item.tokens[field] === null
                ? resolveMessage(
                    locale,
                    "pages.workspace.settingsHub.usage.unknown",
                  )
                : formatUsageCount(item.tokens[field], locale)}
            </dd>
          </div>
        ))}
        <div>
          <dt className="mb-1 text-xs text-muted-foreground">
            {resolveMessage(
              locale,
              "pages.workspace.settingsHub.usage.actualChargeVnd",
            )}
          </dt>
          <dd className="wrap-anywhere tabular-nums">
            {/* Only the owner-scoped settlement supplies this amount; missing reference pricing is irrelevant. */}
            {item.debitedMicrocredits === null
              ? resolveMessage(
                  locale,
                  "pages.workspace.settingsHub.usage.noRecordedCharge",
                )
              : formatUsageChargeVnd(item.debitedMicrocredits, locale)}
          </dd>
        </div>
      </dl>
    </div>
  );
}
