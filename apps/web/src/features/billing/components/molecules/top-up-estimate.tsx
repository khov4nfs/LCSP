import type { BillingPrepaidEstimate } from "@lcsp/contracts/billing";
import type { Locale } from "@lcsp/contracts/shared";
import { resolveMessage } from "@lcsp/i18n";
import type { UseQueryResult } from "@tanstack/react-query";

type TopUpEstimateProps = {
  locale: Locale;
  query: UseQueryResult<BillingPrepaidEstimate, Error>;
  formatVnd: (value: string, locale: Locale) => string;
};

/**
 * Business purpose: Render live authoritative top-up credit estimate alongside top-up input matching Figma Frame 32 (node 1969:15104/15105).
 * Business rules:
 * - Derives estimate strictly from authoritative server response; never calculates client-side synthetic tokens or credit conversion.
 * - Displays loading, error, prompt, or computed estimate values without UI regression.
 * Execution flow:
 * 1. Evaluate query loading, error, data or empty states.
 * 2. Render localized estimate title and formatted credit/VND conversion metrics.
 * Failure cases:
 * - Query error displays localized alert text without disrupting input focus.
 * Side effects:
 * - Pure presentational component; reads query state passed from container.
 */
export function TopUpEstimate({
  locale,
  query,
  formatVnd,
}: TopUpEstimateProps) {
  return (
    <div
      aria-live="polite"
      className="flex min-w-36 flex-col justify-center py-0.5 sm:min-w-40"
      data-component="TopUpEstimate"
    >
      <span className="text-[11px] font-medium text-muted-foreground">
        {resolveMessage(
          locale,
          "pages.workspace.settingsHub.billing.estimateTitle",
        )}
      </span>

      {query.isFetching ? (
        <span role="status" className="mt-1 text-xs text-muted-foreground">
          {resolveMessage(
            locale,
            "pages.workspace.settingsHub.billing.estimateLoading",
          )}
        </span>
      ) : query.isError ? (
        <span role="alert" className="mt-1 text-xs text-destructive">
          {resolveMessage(
            locale,
            "pages.workspace.settingsHub.billing.estimateError",
          )}
        </span>
      ) : query.data ? (
        <div className="mt-1">
          <span className="text-base font-semibold text-foreground tabular-nums">
            {formatVnd(query.data.amountVnd, locale)}
          </span>
        </div>
      ) : (
        <span className="mt-1 text-base font-semibold text-muted-foreground tabular-nums">
          — VND
        </span>
      )}
    </div>
  );
}
