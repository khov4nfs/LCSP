import "server-only";
import type { NextRequest } from "next/server";
import { BILLING_ERROR_CODES, reconciliationSettlementUsageSchema, reconciliationSettlementConfirmSchema, reconciliationSettlementPreviewSchema, billableInvocationSettlementResponseSchema } from "@lcsp/contracts/billing";
import { mutateAdminModelReconciliation } from "./admin-model-reconciliation-upstream";
import { problemJson } from "./problem-json";
/**
 * Business purpose: Forward validated Admin usage preview or confirmation through the authenticated billing boundary.
 * Business rules:
 * - An opaque case segment cannot redirect the request; NestJS retains all financial permission and pin checks.
 * Execution flow: 1. Validate case identity. 2. Choose the route-owned request/response contracts. 3. Use the shared authenticated mutation proxy.
 * Failure cases:
 * - Invalid IDs return 400; denied sessions, malformed bodies and upstream failures retain standardized problems.
 * Side effects:
 * - Preview is read-only upstream; confirm may settle one case. No BFF database write occurs.
 */
export function submitAdminReconciliationSettlement(request:NextRequest,caseId:string,confirm:boolean) {
  // One helper owns route binding so browser input never chooses an upstream path or settlement authority.
  if(!caseId || caseId.length>200 || !/^[A-Za-z0-9_-]+$/.test(caseId)) return problemJson(BILLING_ERROR_CODES.validationFailed,{status:400,correlationId:request.headers.get("x-correlation-id")?.trim()||crypto.randomUUID()});
  const path=`/admin/billing/reconciliation/cases/${encodeURIComponent(caseId)}/settlement`;
  return confirm ? mutateAdminModelReconciliation(request,`${path}/confirm`,reconciliationSettlementConfirmSchema,billableInvocationSettlementResponseSchema) : mutateAdminModelReconciliation(request,`${path}/preview`,reconciliationSettlementUsageSchema,reconciliationSettlementPreviewSchema);
}
