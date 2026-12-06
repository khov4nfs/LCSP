"use client";
import {useMutation,useQueryClient} from "@tanstack/react-query";
import {BILLING_ERROR_CODES,reconciliationSettlementPreviewSchema,billableInvocationSettlementResponseSchema,type ReconciliationSettlementUsage,type ReconciliationSettlementConfirm} from "@lcsp/contracts/billing";
import {apiRequest} from "./api-request";
/**
 * Business purpose: Obtain a server-owned price review for one pending case without financial writes.
 * Business rules:
 * - Only provider usage and evidence are sent; no browser-calculated charge or price is authoritative.
 * Execution flow: 1. Bind selected case. 2. POST preview. 3. Validate the canonical quote.
 * Failure cases:
 * - Problems reject without inventing a preview or healthy financial state.
 * Side effects:
 * - One authenticated read-only POST; no optimistic wallet change.
 */
export function useAdminReconciliationSettlementPreview(caseId:string) {
  return useMutation({
    /**
     * Business purpose: Request a recovered-usage price preview.
     * Business rules:
 * - Case identity remains one encoded route segment.
     * Execution flow: 1. Send evidence. 2. Reject problem envelopes. 3. Parse the server quote.
     * Failure cases:
 * - Network, authorization, pricing and stale-case errors reject the request.
     * Side effects:
 * - Read-only authenticated API call.
     */
    mutationFn:async(payload:ReconciliationSettlementUsage)=>{
      const response=await apiRequest(`/api/admin/billing/reconciliation/cases/${encodeURIComponent(caseId)}/settlement/preview`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
      if(!response.ok) throw new Error(response.problemCode??BILLING_ERROR_CODES.validationFailed);
      return reconciliationSettlementPreviewSchema.parse(response.payload);
    },
  });
}
/**
 * Business purpose: Confirm exactly the usage and financial result reviewed by the Admin.
 * Business rules:
 * - The server rechecks the review fingerprint and original debit authority; no automatic financial retry is scheduled.
 * Execution flow: 1. Submit reviewed evidence/token. 2. Validate settlement. 3. Invalidate case, usage and wallet reads.
 * Failure cases:
 * - A stale quote or uncertain network response remains visible; an explicit repeat keeps the same payload for idempotent replay.
 * Side effects:
 * - May debit the original wallet once and close its case; refreshes query caches after success.
 */
export function useAdminReconciliationSettlementConfirm(caseId:string) {
  const client=useQueryClient();
  return useMutation({
    retry:false,
    /**
     * Business purpose: Submit one explicit reviewed settlement confirmation.
     * Business rules:
 * - Charges and funding are server-owned and bound to the preview token.
     * Execution flow: 1. POST the unchanged reviewed payload. 2. Validate success or reject the problem.
     * Failure cases:
 * - No optimistic success or wallet debit is shown on failure.
     * Side effects:
 * - One authenticated financial POST.
     */
    mutationFn:async(payload:ReconciliationSettlementConfirm)=>{
      const response=await apiRequest(`/api/admin/billing/reconciliation/cases/${encodeURIComponent(caseId)}/settlement/confirm`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
      if(!response.ok) throw new Error(response.problemCode??BILLING_ERROR_CODES.validationFailed);
      return billableInvocationSettlementResponseSchema.parse(response.payload);
    },
    /**
     * Business purpose: Refresh authoritative case and balance views after confirmed settlement.
     * Business rules:
 * - Invalidation follows validated success only; no projected balance is written into the cache.
     * Execution flow: 1. Refresh case queue/details. 2. Refresh usage and wallet read families.
     * Failure cases:
 * - Read errors remain in query state and never repeat the financial mutation.
     * Side effects:
 * - TanStack Query cache invalidation only.
     */
    onSuccess:async()=>{await Promise.all([["admin","billing","model-reconciliation","cases"],["admin","usage"],["billing","wallet"],["billing","usage"]].map(queryKey=>client.invalidateQueries({queryKey})));},
  });
}
