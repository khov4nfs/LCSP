import type { Locale } from "@lcsp/contracts/shared";
import { resolveMessage } from "@lcsp/i18n";
import { WalletIcon } from "lucide-react";

type WalletBalanceCardProps = {
  locale: Locale;
  formattedAvailableBalance: string;
  formattedReservedBalance: string;
};

/**
 * Business purpose: Display the workspace's authoritative prepaid credit balance and reserved balance in the Figma Financial & usage metric card.
 * Business rules:
 * - Displays only server-returned available and reserved balances; never fabricates or optimistically mutates wallet credits.
 * - Uses the Frame 32 wallet colors and exposes each balance once to assistive technology.
 * Execution flow:
 * 1. Show the localized available credit balance, followed by the amount currently reserved.
 * 2. Render container with decorative wallet artwork and authoritative balance presentation.
 * Failure cases:
 * - Missing or unformatted amounts are handled by the parent formatter before reaching this card.
 * Side effects:
 * - Pure presentational component; no state or network calls.
 */
export function WalletBalanceCard({
  locale,
  formattedAvailableBalance,
  formattedReservedBalance,
}: WalletBalanceCardProps) {
  const reservedLabel = resolveMessage(
    locale,
    "pages.workspace.settingsHub.billing.reservedBalance",
  );

  return (
    <section
      aria-labelledby="billing-balance-heading"
      className="relative overflow-hidden rounded-xl bg-linear-to-r from-[#102A38] to-[#174950] p-4 text-white @md:p-5"
      data-component="WalletBalanceCard"
    >
      {/* Visual background decoration matching Figma Wallet artwork #1837:14035 */}
      <div
        className="pointer-events-none absolute top-3 right-4 flex items-center justify-center opacity-20"
        aria-hidden="true"
      >
        <WalletIcon className="size-12 text-[#C6DFE1]" />
      </div>

      {/* The available amount is the focal point; reservations remain visible as context. */}
      <div className="relative space-y-3">
        <div>
          <h3
            id="billing-balance-heading"
            className="text-xs font-semibold text-[#C6DFE1]"
          >
            {resolveMessage(
              locale,
              "pages.workspace.settingsHub.billing.availableBalance",
            )}
          </h3>

          <p className="mt-1.5 text-3xl font-semibold tracking-tight wrap-anywhere text-[#F7FBFC] tabular-nums">
            {formattedAvailableBalance}
          </p>
        </div>

        <div className="space-y-0.5 text-xs text-[#C6DFE1]">
          <p>
            {reservedLabel}: {formattedReservedBalance}
          </p>
        </div>
      </div>
    </section>
  );
}
