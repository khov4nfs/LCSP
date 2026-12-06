"use client";
import {useId} from "react";
import {useFormContext} from "react-hook-form";
import type {ReconciliationSettlementUsage} from "@lcsp/contracts/billing";
import type {ReconciliationUsageFieldsProps} from "../../types/admin-reconciliation-settlement.types";
import {Input} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";
import {RECONCILIATION_SETTLEMENT_PRIMARY_FIELDS,RECONCILIATION_SETTLEMENT_EXTRA_FIELDS} from "../../config/admin-reconciliation-settlement.config";
import {settlementMessage as m,isRecordedSettlementBucket} from "../../utils/admin-reconciliation-settlement";
/**
 * Business purpose: Collect evidence-backed token counts and the provider reference for one unresolved physical invocation.
 * Business rules:
 * - Recorded pricing-pending buckets stay read-only; unknown optional buckets stay blank; all validation uses the shared strict schema.
 * Execution flow: 1. Bind primary fields through form context. 2. Offer optional cache/reasoning evidence. 3. Require a provider reference and rationale.
 * Failure cases:
 * - Invalid or inconsistent fields are marked before preview; no financial request is made here.
 * Side effects:
 * - React Hook Form field updates only.
 */
export function AdminReconciliationUsageFields({detail}:ReconciliationUsageFieldsProps) {
  const form=useFormContext<ReconciliationSettlementUsage>();const prefix=useId();
  const field=(name:typeof RECONCILIATION_SETTLEMENT_PRIMARY_FIELDS[number]|typeof RECONCILIATION_SETTLEMENT_EXTRA_FIELDS[number])=><label key={name} htmlFor={`${prefix}-${name}`} className="block space-y-1.5 text-sm"><span className="font-medium">{m(name)}</span><Input id={`${prefix}-${name}`} type="number" min={0} step={1} readOnly={isRecordedSettlementBucket(detail,name)} aria-invalid={Boolean(form.formState.errors[name])} {...form.register(name,{setValueAs:value=>value===""?undefined:Number(value)})} /></label>;
  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-3">{RECONCILIATION_SETTLEMENT_PRIMARY_FIELDS.map(field)}</div>
    <details className="rounded-lg border border-border px-3 py-2"><summary className="cursor-pointer text-sm font-medium">{m("extraTokens")}</summary><div className="mt-3 grid gap-3 sm:grid-cols-2">{RECONCILIATION_SETTLEMENT_EXTRA_FIELDS.map(field)}</div></details>
    <label htmlFor={`${prefix}-provider`} className="block space-y-1.5 text-sm"><span className="font-medium">{m("providerResponseId")}</span><Input id={`${prefix}-provider`} readOnly={Boolean(detail.conflictingPayload?.providerResponseId)} aria-invalid={Boolean(form.formState.errors.providerResponseId)} {...form.register("providerResponseId")} /></label>
    <label htmlFor={`${prefix}-reason`} className="block space-y-1.5 text-sm"><span className="font-medium">{m("auditRationale")}</span><Textarea id={`${prefix}-reason`} className="min-h-20" aria-invalid={Boolean(form.formState.errors.auditRationale)} {...form.register("auditRationale")} /></label>
    {Object.keys(form.formState.errors).length ? <p role="alert" className="text-sm text-destructive">{m("validationError")}</p>:null}
  </div>;
}
