import { resolveMessage } from "@lcsp/i18n";

import { Button } from "@/components/ui/button";
import type { BillingHistoryOrderActionProps } from "../../types/transaction-history.types";
import { getBillingOrderPresentation } from "../../utils/billing-order-presentation";

/**
 * Business purpose: Let customers reopen an unresolved payment from either history layout.
 * Business rules: Only unresolved orders offer an action, and reconciliation cannot be resumed as a transfer.
 * Execution flow:
 * 1. Read the existing order presentation for the server status.
 * 2. Open the selected order for payment or review when the customer activates its control.
 * Failure cases: Terminal orders have no resume control.
 * Side effects: Selects an existing order in the parent without creating an order.
 */
export function BillingHistoryOrderAction({
  locale,
  order,
  onOpenOrder,
}: BillingHistoryOrderActionProps) {
  const presentation = getBillingOrderPresentation(order.status);
  if (presentation.isTerminal) return null;

  // Use an actual button so the same action works with keyboard and touch.
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => onOpenOrder(order.id)}
    >
      {resolveMessage(
        locale,
        presentation.showPendingPaymentHint
          ? "pages.workspace.settingsHub.billing.viewPayment"
          : "pages.workspace.settingsHub.billing.viewOrder",
      )}
    </Button>
  );
}
