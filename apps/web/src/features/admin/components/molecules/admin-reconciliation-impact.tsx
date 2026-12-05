import { CircleAlert, CircleCheck, CircleHelp } from "lucide-react";
import type { BillingReconciliationCaseItem } from "@lcsp/contracts/billing";
import { Badge } from "@/components/ui/badge";
import { resolveAppMessage } from "@/lib/i18n";
import {
  reconciliationView,
  RECONCILIATION_IMPACTS,
} from "../../utils/admin-model-reconciliation-view";

export function AdminReconciliationImpact({
  item,
}: {
  item: Pick<BillingReconciliationCaseItem, "admission" | "operational">;
}) {
  const view = reconciliationView(item);
  const held = view.impact === RECONCILIATION_IMPACTS.held;
  const released = view.impact === RECONCILIATION_IMPACTS.released;
  const Icon = held ? CircleAlert : released ? CircleCheck : CircleHelp;
  // Color encodes operational impact, not whether an unresolved bill is financially settled.
  return (
    <Badge
      variant="outline"
      data-slot-impact={held ? "held" : released ? "released" : "unknown"}
      className={`max-w-full whitespace-normal ${held ? "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300" : released ? "border-primary/20 bg-primary/5 text-primary" : "text-muted-foreground"}`}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {resolveAppMessage(view.impactKey)}
    </Badge>
  );
}
