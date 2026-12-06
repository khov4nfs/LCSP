import {ADMISSION_STATES,BILLING_ERROR_CODES,RECONCILIATION_SETTLEMENT_TOKEN_FIELDS,type BillingReconciliationCaseDetailResponse,type ReconciliationSettlementUsage} from "@lcsp/contracts/billing";
import {resolveAppMessage} from "@/lib/i18n";
import type {MessageKey} from "@lcsp/i18n";
/**
 * Business purpose: Resolve the Admin manual-settlement labels consistently across entry and review.
 * Business rules:
 * - Labels come from the active application locale; no server error text is exposed as copy.
 * Execution flow: 1. Prefix the local settlement key. 2. Resolve the shared translation.
 * Failure cases:
 * - Invalid translation keys are handled by the shared message resolver.
 * Side effects:
 * - Pure localized text lookup without financial state changes.
 */
export const settlementMessage=(key:string)=>resolveAppMessage(`pages.admin.modelReconciliation.settlement.${key}` as MessageKey);
/**
 * Business purpose: Prefill only recorded provider evidence, preserving absent token counts as unknown.
 * Business rules:
 * - A zero is prefilled only if actually saved; no usage, provider reference or price is guessed.
 * Execution flow: 1. Inspect case evidence. 2. Copy bounded numeric buckets and provider response identity.
 * Failure cases:
 * - Malformed saved values stay blank for explicit Admin input.
 * Side effects:
 * - Pure form-default projection without API or wallet writes.
 */
export function reconciliationSettlementDefaults(detail:BillingReconciliationCaseDetailResponse):Partial<ReconciliationSettlementUsage> {
  const source=detail.conflictingPayload??{};
  const result:Partial<ReconciliationSettlementUsage>={providerResponseId:typeof source.providerResponseId==="string"?source.providerResponseId:"",auditRationale:""};
  // Only previously verified counts in a pricing-pending case are locked; missing buckets remain editable.
  for(const field of RECONCILIATION_SETTLEMENT_TOKEN_FIELDS) if(typeof source[field]==="number" && Number.isSafeInteger(source[field]) && source[field]>=0) result[field]=source[field];
  return result;
}
/**
 * Business purpose: Explain financial preview failures without leaking server exceptions.
 * Business rules:
 * - Missing original prices cannot fall back to today's rates; stale evidence requires a fresh review.
 * Execution flow: 1. Match a canonical problem code. 2. Select the localized corrective message.
 * Failure cases:
 * - Network errors and denied operations display a retry message without claiming a completed settlement.
 * Side effects:
 * - Pure error-to-copy projection.
 */
export function settlementErrorMessage(error:Error|null):string {
  return settlementMessage(error?.message===BILLING_ERROR_CODES.modelPricingIncompleteRates?"priceError":error?.message===BILLING_ERROR_CODES.idempotencyConflict?"staleError":"error");
}
/**
 * Business purpose: Decide whether a recorded bucket is read-only in the Admin usage form.
 * Business rules:
 * - Verified pricing-pending counts cannot be overwritten to reduce charges; missing counts remain fillable.
 * Execution flow: 1. Check original admission state. 2. Require a saved nonnegative integer bucket.
 * Failure cases:
 * - Negative, fractional or nonnumeric stored counts remain editable and must pass request validation before preview.
 * Side effects:
 * - Pure presentation classification; the API independently enforces the same rule under lock.
 */
export function isRecordedSettlementBucket(detail:BillingReconciliationCaseDetailResponse,field:string):boolean {
  const value=detail.conflictingPayload?.[field];
  return detail.admission.state===ADMISSION_STATES.PRICING_PENDING && typeof value==="number" && Number.isSafeInteger(value) && value>=0;
}
