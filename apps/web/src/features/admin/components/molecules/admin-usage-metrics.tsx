import { resolveAppMessage } from "@/lib/i18n";
import type { MessageKey } from "@lcsp/i18n";

import {
  USAGE_SUMMARY_FIELDS,
  USAGE_PRIMARY_TOKEN_FIELDS,
  USAGE_TOKEN_FIELDS,
} from "../../config/admin-usage.config";
import type { UsageMetricsProps } from "../../types/admin-usage.types";

/**
 * Business purpose: Display admin AI token usage summary metrics, token composition bar, and estimated reference costs.
 * Business rules:
 * - Exact token totals and unknown counters remain readable without truncating either value.
 * - Unknown token counts and incomplete costs remain explicitly visible without fabricating missing telemetry or wallet debits.
 * Execution flow:
 * 1. Render compact token totals (total, input, output) as definition records.
 * 2. Compute input/output share bar when known input + output > 0.
 * 3. Render call-summary indicators and reference cost; keep full token buckets available on demand.
 * Failure cases:
 * - Zero or non-numeric token strings safely skip the composition percentage bar without division-by-zero errors.
 * Side effects:
 * - Pure presentational component.
 */
export function AdminUsageMetrics({ summary }: UsageMetricsProps) {
  const m = (key: string) =>
    resolveAppMessage(`pages.admin.usage.${key}` as MessageKey);

  const inputKnown = safeBigInt(summary.tokens.inputTokens?.known);
  const outputKnown = safeBigInt(summary.tokens.outputTokens?.known);
  const ioTotal = inputKnown + outputKnown;
  const inputPct =
    ioTotal > BigInt(0)
      ? Number((inputKnown * BigInt(1000)) / ioTotal) / 10
      : 0;
  const outputPct =
    ioTotal > BigInt(0) ? Math.max(0, Number((100 - inputPct).toFixed(1))) : 0;

  return (
    <section
      className="space-y-4"
      aria-label={m("overview")}
      data-component="AdminUsageMetrics"
    >
      {/* Explicit zero-minimum tracks prevent long metric context from widening the mobile viewport. */}
      <dl className="grid min-w-0 grid-cols-1 gap-4 rounded-lg border border-border bg-card p-4 md:grid-cols-3">
        {USAGE_PRIMARY_TOKEN_FIELDS.map((field) => (
          <div key={field} data-usage-total className="min-w-0 space-y-2">
            <dt className="text-sm text-muted-foreground">{m(field)}</dt>
            <dd className="break-all text-2xl font-semibold tabular-nums">
              {summary.tokens[field].known}
            </dd>
            <dd className="text-xs text-muted-foreground">
              {m("unknownInvocations")}:{" "}
              {summary.tokens[field].unknownInvocations}
            </dd>
          </div>
        ))}
      </dl>

      {ioTotal > BigInt(0) ? (
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="font-medium text-foreground">
              {m("inputTokens")}:{" "}
              <span className="tabular-nums text-primary">{inputPct}%</span>
            </span>
            <span className="font-medium text-foreground">
              {m("outputTokens")}:{" "}
              <span className="tabular-nums text-status-info">
                {outputPct}%
              </span>
            </span>
          </div>
          <div
            className="mt-2 flex h-3 w-full overflow-hidden rounded-sm bg-muted"
            aria-hidden="true"
          >
            <div
              className="h-full bg-primary"
              style={{ width: `${inputPct}%` }}
            />
            <div
              className="h-full bg-status-info"
              style={{ width: `${outputPct}%` }}
            />
          </div>
        </div>
      ) : null}

      {/* Compact counters keep operational exceptions visible without a second row of large cards. */}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-y border-border py-4 sm:grid-cols-3 lg:grid-cols-6">
        {USAGE_SUMMARY_FIELDS.map((field) => (
          <div className="min-w-0" key={field}>
            <dt className="text-sm text-muted-foreground">{m(field)}</dt>
            <dd className="text-lg font-semibold tabular-nums">
              {summary[field]}
            </dd>
          </div>
        ))}
      </dl>

      <div className="rounded-xl border border-border bg-card p-4">
        <h2 className="font-medium">{m("estimatedCost")}</h2>
        <p className="text-sm text-muted-foreground">
          {resolveAppMessage("pages.admin.actions.referenceCostHint")}
        </p>
        <p className="text-2xl font-semibold tabular-nums">
          {summary.estimatedCostUsd === null
            ? m("incomplete")
            : `$${summary.estimatedCostUsd}`}
        </p>
        <p className="text-sm text-muted-foreground">
          {m("knownSubtotal")}: ${summary.knownEstimatedCostUsd} ·{" "}
          {m("incompleteCostInvocations")}: {summary.incompleteCostInvocations}
        </p>
      </div>

      {/* Native disclosure preserves keyboard interaction and all unknown-usage evidence while reducing initial page length. */}
      <details className="rounded-lg border border-border bg-card">
        <summary className="cursor-pointer rounded-lg px-4 py-3 text-sm font-medium hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring">
          {resolveAppMessage("pages.admin.actions.tokenDetails")}
        </summary>
        <dl className="grid gap-3 border-t border-border p-4 sm:grid-cols-2 lg:grid-cols-5">
          {USAGE_TOKEN_FIELDS.map((field) => (
            <div
              key={field}
              className="rounded-lg border border-border bg-card p-3"
            >
              <dt className="text-sm text-muted-foreground">{m(field)}</dt>
              <dd className="font-medium tabular-nums">
                {summary.tokens[field].known}
              </dd>
              <dd className="text-xs text-muted-foreground">
                {m("unknownInvocations")}:{" "}
                {summary.tokens[field].unknownInvocations}
              </dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
}

function safeBigInt(value: string | undefined): bigint {
  if (!value) return BigInt(0);
  try {
    return BigInt(value);
  } catch {
    return BigInt(0);
  }
}
