import type { NextRequest } from "next/server";
import { submitAdminReconciliationSettlement } from "@/lib/server/admin-reconciliation-settlement-upstream";
/**
 * Business purpose: Relay the Admin recovered-usage confirm request to the billing authority.
 * Business rules:
 * - Case identity and payload pass shared validation; no financial authority is accepted from the browser.
 * Execution flow: 1. Resolve the route segment. 2. Delegate to the shared authenticated proxy.
 * Failure cases:
 * - Session, validation and upstream failures preserve their standard problem envelopes.
 * Side effects:
 * - One explicit upstream financial confirmation; no local ledger write.
 */
export async function POST(request:NextRequest,context:{params:Promise<{caseId:string}>}) {
  // The route owns the operation; a JSON field cannot turn preview into confirmation.
  const {caseId}=await context.params;
  return submitAdminReconciliationSettlement(request,caseId,true);
}
