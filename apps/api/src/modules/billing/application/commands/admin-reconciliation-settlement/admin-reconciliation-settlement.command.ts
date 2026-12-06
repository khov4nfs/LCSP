import type {
  ReconciliationSettlementConfirm,
  ReconciliationSettlementUsage,
} from "@lcsp/contracts/billing";
import type { RbacRequestContext } from "../../../../../platform/rbac/interfaces/rbac-request.interface.js";
// No client-supplied wallet, model, tariff or debit authority crosses this command boundary.
export class AdminReconciliationSettlementCommand {
  constructor(
    public readonly caseId: string,
    public readonly payload: ReconciliationSettlementUsage &
      Partial<Pick<ReconciliationSettlementConfirm, "previewToken">>,
    public readonly preview: boolean,
    public readonly rbacContext: RbacRequestContext,
    public readonly correlationId: string,
  ) {}
}
