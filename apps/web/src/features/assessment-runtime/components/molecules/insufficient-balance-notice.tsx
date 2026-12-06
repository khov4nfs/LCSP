"use client";

import { WalletIcon } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

import { copy } from "../../utils/conversation-copy";

export const INSUFFICIENT_BALANCE_MODES = {
  DISCOVERY: "DISCOVERY",
  RULE_AUDIT: "RULE_AUDIT",
} as const;

export type InsufficientBalanceMode =
  (typeof INSUFFICIENT_BALANCE_MODES)[keyof typeof INSUFFICIENT_BALANCE_MODES];

type InsufficientBalanceNoticeProps = {
  mode: InsufficientBalanceMode;
  onTopUp: () => void;
};

/**
 * Business purpose: Present a clear replacement notice and direct top-up modal CTA when customer token/credit balance is empty.
 *
 * Business rules:
 * - Shows localized title and reason tailored to either Discovery or selected-rule audit.
 * - Provides a primary CTA button that opens the shared billing top-up modal without navigating away.
 *
 * Execution flow:
 * 1. Resolve the localized title, mode-specific explanation, and CTA label from `@lcsp/i18n`.
 * 2. Render an accessible alert block containing the explanation and top-up button.
 *
 * Failure cases:
 * - None: pure presentational molecule backed by caller-provided `onTopUp` callback.
 *
 * Side effects:
 * - Invokes `onTopUp` when the customer clicks the top-up button.
 */
export function InsufficientBalanceNotice({
  mode,
  onTopUp,
}: InsufficientBalanceNoticeProps) {
  const descriptionKey =
    mode === INSUFFICIENT_BALANCE_MODES.DISCOVERY
      ? "ruleAudit.insufficientBalanceDiscoveryDescription"
      : "ruleAudit.insufficientBalanceAuditDescription";

  return (
    <Alert
      role="status"
      data-slot="insufficient-balance-notice"
      data-mode={mode}
      className="border-amber-500/40 bg-amber-500/5 text-foreground"
    >
      <WalletIcon aria-hidden="true" className="size-4 text-amber-600" />
      <AlertTitle>{copy("ruleAudit.insufficientBalanceTitle")}</AlertTitle>
      <AlertDescription className="space-y-3">
        <p>{copy(descriptionKey)}</p>
        <div>
          <Button type="button" size="sm" onClick={onTopUp}>
            {copy("ruleAudit.topUpCta")}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}
