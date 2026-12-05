"use client";
import { USAGE_ALERT_KINDS } from "@lcsp/contracts/billing";
import { usageWarnings } from "../../utils/admin-usage-alerts";
import { usageMessage as m } from "./admin-usage-chart";
import {
  formatUsageCount,
  formatUsageCredits,
} from "@/features/billing/utils/customer-usage";
import { getAppLocaleSnapshot } from "@/lib/locale";
import type { UsageWarningProps } from "../../types/admin-usage.types";

/**
 * Business purpose: Display dashboard warnings from a validated daily policy and usage summary.
 * Business rules:
 * - Production and local previews use the same thresholds and display; warnings never block calls or send notifications.
 * Execution flow: 1. Evaluate supplied thresholds. 2. Hide a healthy status. 3. Format each triggered warning.
 * Failure cases:
 * - Missing policy data is handled by the caller; inactive thresholds produce no warnings.
 * Side effects:
 * - Pure presentation with no network calls or billing writes.
 */
export function AdminUsageWarnings({ settings, today }: UsageWarningProps) {
  const locale = getAppLocaleSnapshot();
  const warnings = usageWarnings(settings, today);
  if (!warnings.length) return null;
  return (
    <aside
      aria-label={m("alertsTitle")}
      className="rounded-lg border border-border bg-muted/40 p-3 text-sm"
      role="status"
    >
      <p className="font-semibold">{m("alertsTitle")} · UTC</p>
      <ul className="mt-1 space-y-1">
        {warnings.map((key) => (
          <li key={key}>
            {m(`alert${key}`)}{" "}
            {key === USAGE_ALERT_KINDS.tokens
              ? formatUsageCount(today.tokens.totalTokens.known, locale)
              : key === USAGE_ALERT_KINDS.credits
                ? formatUsageCredits(today.debitedMicrocredits ?? "0", locale)
                : new Intl.NumberFormat(locale, {
                    style: "percent",
                    maximumFractionDigits: 1,
                  }).format(
                    today.calls ? today.failedAttempts / today.calls : 0,
                  )}
          </li>
        ))}
      </ul>
    </aside>
  );
}
