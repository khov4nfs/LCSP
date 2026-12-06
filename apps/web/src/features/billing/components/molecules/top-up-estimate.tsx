import type { BillingPrepaidEstimate } from "@lcsp/contracts/billing";
import type { Locale } from "@lcsp/contracts/shared";
import { resolveMessage } from "@lcsp/i18n";
import type { UseQueryResult } from "@tanstack/react-query";

type TopUpEstimateProps = {
  locale: Locale;
  query: UseQueryResult<BillingPrepaidEstimate, Error>;
  formatVnd: (value: string, locale: Locale) => string;
  formatCredits: (value: string, locale: Locale) => string;
};

/**
 * Business purpose: Render live authoritative top-up credit estimate alongside top-up input matching Figma Frame 32 (node 1969:15104/15105).
 * Business rules:
 * - Derives estimate strictly from authoritative server response; never calculates client-side synthetic tokens or credit conversion.
 * - Displays loading, error, prompt, or computed estimate values without UI regression.
 * Execution flow:
 * 1. Evaluate query loading, error, data or empty states.
 * 2. Show payable VND and the returned credit estimate with separate labels.
 * Failure cases:
 * - Query error displays localized alert text without disrupting input focus.
 * Side effects:
 * - Pure presentational component; reads query state passed from container.
 */
export function TopUpEstimate({
  locale,
  query,
  formatVnd,
  formatCredits,
}: TopUpEstimateProps) {
  return (
    <div
      aria-live="polite"
      className="min-w-0 space-y-2 rounded-lg bg-muted/50 p-3"
      data-component="TopUpEstimate"
    >
      <p className="text-xs font-medium text-foreground">
        {resolveMessage(
          locale,
          "pages.workspace.settingsHub.billing.estimateTitle",
        )}
      </p>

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
        // Separate currency and credit units, using only the authoritative quote.
        <dl className="grid grid-cols-2 gap-3 text-xs text-muted-foreground">
          <div className="min-w-0">
            <dt>
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.billing.estimateAmount",
              )}
            </dt>
            <dd className="mt-1 text-sm font-semibold wrap-anywhere text-foreground tabular-nums">
              {formatVnd(query.data.amountVnd, locale)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt>
              {resolveMessage(
                locale,
                "pages.workspace.settingsHub.billing.estimateCredits",
              )}
            </dt>
            <dd className="mt-1 text-sm font-semibold wrap-anywhere text-foreground tabular-nums">
              {formatCredits(query.data.creditUnits, locale)}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-xs text-muted-foreground">
          {resolveMessage(
            locale,
            "pages.workspace.settingsHub.billing.estimatePrompt",
          )}
        </p>
      )}
    </div>
  );
}
