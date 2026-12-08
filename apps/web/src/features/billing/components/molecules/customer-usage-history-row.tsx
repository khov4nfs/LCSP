import { resolveMessage } from "@lcsp/i18n";

import { StatusBadge } from "@/components/atoms/status-badge";
import {
  CUSTOMER_USAGE_LABELS,
  CUSTOMER_USAGE_STATUS_LABELS,
  CUSTOMER_USAGE_STATUS_TONES,
  CUSTOMER_USAGE_VISIBLE_TOKENS,
} from "../../config/customer-usage.config";
import type { CustomerUsageHistoryRowProps } from "../../types/customer-usage.types";
import {
  formatUsageCredits,
  formatUsageCount,
  formatUsageDateTime,
} from "../../utils/customer-usage";

/**
 * Business purpose: Let customers identify a model call and inspect its actual debit and reported tokens.
 * Business rules:
 * - Format only confirmed per-call debits in credits. A missing debit remains distinct from a confirmed zero.
 * - Reported token totals are independent of the input and output values. Missing measurements stay unknown.
 * Execution flow:
 * 1. Format the receipt timestamp, outcome, debit and reported token values.
 * 2. Show a table row or compact record with exact token details available on demand.
 * Failure cases:
 * - Missing telemetry uses localized fallback labels without inventing a cost or token count.
 * Side effects:
 * - Pure presentation with native, local disclosure state.
 */
export function CustomerUsageHistoryRow({
  locale,
  item,
  tableRow = false,
}: CustomerUsageHistoryRowProps) {
  const unknown = resolveMessage(
    locale,
    "pages.workspace.settingsHub.usage.unknown",
  );
  // Usage receipts retain exact credit units; no cash conversion is applied.
  const charge =
    item.debitedMicrocredits === null
      ? resolveMessage(
          locale,
          "pages.workspace.settingsHub.usage.noRecordedCharge",
        )
      : formatUsageCredits(item.debitedMicrocredits, locale);
  const { attemptStatus } = item;
  const status = (
    <StatusBadge
      tone={
        attemptStatus ? CUSTOMER_USAGE_STATUS_TONES[attemptStatus] : undefined
      }
      label={
        attemptStatus
          ? resolveMessage(locale, CUSTOMER_USAGE_STATUS_LABELS[attemptStatus])
          : unknown
      }
      className="h-auto min-h-5.5 whitespace-normal"
      showDot
    />
  );
  const time = (
    <time dateTime={item.occurredAt}>
      {formatUsageDateTime(item.occurredAt, locale)}
    </time>
  );
  const total =
    item.tokens.totalTokens === null
      ? unknown
      : formatUsageCount(item.tokens.totalTokens, locale);
  // Both layouts expose the same provider measurements. The table already shows the reported total.
  const details = (
    <details className="mt-2 text-xs text-muted-foreground">
      <summary className="w-fit cursor-pointer rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-ring">
        {resolveMessage(
          locale,
          "pages.workspace.settingsHub.usage.tokenDetails",
        )}
      </summary>
      <dl className="mt-1 grid gap-2 rounded-lg bg-muted/50 p-2">
        {CUSTOMER_USAGE_VISIBLE_TOKENS.filter(
          (field) => !tableRow || field !== "totalTokens",
        ).map((field) => (
          <div
            key={field}
            className="flex flex-wrap justify-between gap-x-3 gap-y-1"
          >
            <dt>{resolveMessage(locale, CUSTOMER_USAGE_LABELS[field])}</dt>
            <dd className="font-medium wrap-anywhere text-foreground tabular-nums">
              {item.tokens[field] === null
                ? unknown
                : formatUsageCount(item.tokens[field], locale)}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );

  if (tableRow) {
    return (
      <tr className="align-top">
        <th
          scope="row"
          className="px-3 py-3 text-left font-medium wrap-anywhere"
        >
          {item.model}
        </th>
        <td className="px-3 py-3 text-muted-foreground">{time}</td>
        <td className="px-3 py-3">{status}</td>
        <td className="px-3 py-3 wrap-anywhere tabular-nums">
          {total}
          {details}
        </td>
        <td className="px-3 py-3 font-medium wrap-anywhere tabular-nums">
          {charge}
        </td>
      </tr>
    );
  }

  return (
    <li className="min-w-0 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm font-semibold wrap-anywhere">{item.model}</p>
          <p className="text-xs text-muted-foreground">{time}</p>
        </div>
        {status}
      </div>
      <dl className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <dt className="text-xs text-muted-foreground">
          {resolveMessage(
            locale,
            "pages.workspace.settingsHub.usage.actualChargeVnd",
          )}
        </dt>
        <dd className="min-w-0 text-sm font-medium wrap-anywhere tabular-nums">
          {charge}
        </dd>
      </dl>
      {details}
    </li>
  );
}
