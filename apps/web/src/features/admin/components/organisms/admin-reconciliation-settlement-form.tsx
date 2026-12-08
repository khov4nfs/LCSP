"use client";
import { AdminAiProviderHistory } from "./admin-ai-provider-history";
import { providerSettlementEvidence } from "../../utils/admin-provider-settlement-evidence";
import { useState } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { CalculatorIcon, CheckCircle2Icon } from "lucide-react";
import {
  ADMISSION_STATES,
  RECONCILIATION_CASE_STATES,
  reconciliationSettlementUsageSchema,
  RECONCILIATION_SETTLEMENT_TOKEN_FIELDS,
  type ReconciliationSettlementUsage,
} from "@lcsp/contracts/billing";
import type {
  ReconciliationSettlementFormProps,
  ReconciliationSettlementReviewState,
} from "../../types/admin-reconciliation-settlement.types";
import { Button } from "@/components/ui/button";
import { formatAdminMoneyCredits } from "../../utils/admin-number-format";
import { getAppLocaleSnapshot } from "@/lib/locale";
import {
  useAdminReconciliationSettlementPreview,
  useAdminReconciliationSettlementConfirm,
} from "@/lib/api/admin-reconciliation-settlement-queries";
import {
  settlementMessage as m,
  reconciliationSettlementDefaults,
  settlementErrorMessage,
} from "../../utils/admin-reconciliation-settlement";
import { AdminReconciliationUsageFields } from "../molecules/admin-reconciliation-usage-fields";
import { AdminReconciliationSettlementReview } from "../molecules/admin-reconciliation-settlement-review";
/**
 * Business purpose: Guide Admin through evidence entry, server price review and one explicit recovered-usage settlement.
 * Business rules:
 * - Only pending nonexecuting cases may start; form input cannot set rates or financial authority; confirmation sends exactly the reviewed evidence/token.
 * Execution flow: 1. Validate provider evidence. 2. Request a read-only quote. 3. Confirm it. 4. Display the server result and refresh case reads.
 * Failure cases:
 * - Invalid data stays in the form; missing price or stale quote remains visible; retry repeats the same reviewed financial request.
 * Side effects:
 * - Authenticated preview and explicit confirmation mutations; no provider calls or optimistic wallet writes.
 */
export function AdminReconciliationSettlementForm({
  detail,
  onDone,
}: ReconciliationSettlementFormProps) {
  const form = useForm<ReconciliationSettlementUsage>({
    resolver: zodResolver(reconciliationSettlementUsageSchema),
    defaultValues: reconciliationSettlementDefaults(detail),
  });
  const previewMutation = useAdminReconciliationSettlementPreview(
    detail.caseId,
  );
  const confirmMutation = useAdminReconciliationSettlementConfirm(
    detail.caseId,
  );
  const [evidenceError, setEvidenceError] = useState(false);
  const [review, setReview] =
    useState<ReconciliationSettlementReviewState | null>(null);
  const eligible =
    [
      ADMISSION_STATES.USAGE_PENDING,
      ADMISSION_STATES.PRICING_PENDING,
      ADMISSION_STATES.OUTCOME_UNKNOWN,
      ADMISSION_STATES.DISPATCH_UNKNOWN,
    ].some((state) => state === detail.admission.state) &&
    ![
      RECONCILIATION_CASE_STATES.CLOSED,
      RECONCILIATION_CASE_STATES.CONFIRMED_NO_USAGE,
      RECONCILIATION_CASE_STATES.SETTLED_WITH_USAGE,
    ].some((state) => state === detail.state);
  /**
   * Business purpose: Freeze validated evidence with its server quote before exposing financial confirmation.
   * Business rules:
   * - A failed preview never supplies a confirmation token or writes a charge.
   * Execution flow: 1. Clear prior mutation feedback. 2. Fetch quote. 3. Store the exact reviewed input and quote together.
   * Failure cases:
   * - API failures remain in mutation state; the entry step stays available.
   * Side effects:
   * - One read-only preview request and local workflow state update.
   */
  async function preview(usage: ReconciliationSettlementUsage) {
    confirmMutation.reset();
    try {
      setReview({ usage, quote: await previewMutation.mutateAsync(usage) });
    } catch {
      /* Mutation state owns the localized error; no success is synthesized. */
    }
  }
  /**
   * Business purpose: Confirm exactly the quote visible to the Admin, without resampling provider usage.
   * Business rules:
   * - Keep the same reviewed payload on retry; server guards enforce stale-quote and duplicate-debit protection.
   * Execution flow: 1. Require a stored review. 2. Submit its evidence and token. 3. Show the authoritative result.
   * Failure cases:
   * - Rejected or uncertain confirmation remains retryable with the same identity.
   * Side effects:
   * - May atomically debit once and close the case through the API.
   */
  async function confirm() {
    if (!review) return;
    try {
      await confirmMutation.mutateAsync({
        ...review.usage,
        previewToken: review.quote.previewToken,
      });
    } catch {
      /* Preserve the exact review for a safe explicit retry. */
    }
  }
  /**
   * Business purpose: Fill reviewed provider evidence without changing a previously recorded pricing-pending bucket.
   * Business rules:
   * - Case and physical invocation must match, and request ids cannot replace provider message ids.
   * Execution flow:
   * 1. Collect immutable known buckets. 2. Validate and project evidence. 3. Update the draft for explicit preview.
   * Failure cases:
   * - Conflicting, incomplete or unsafe evidence leaves the form untouched and displays an error.
   * Side effects:
   * - Local form update only; no quote confirmation or wallet mutation.
   */
  function applyProviderEvidence(
    evidence: import("@lcsp/contracts/shared").AiProviderEvidence,
  ) {
    try {
      const recorded: Partial<ReconciliationSettlementUsage> = {};
      if (detail.admission.state === ADMISSION_STATES.PRICING_PENDING)
        for (const field of RECONCILIATION_SETTLEMENT_TOKEN_FIELDS) {
          const value = detail.conflictingPayload?.[field];
          if (
            typeof value === "number" &&
            Number.isSafeInteger(value) &&
            value >= 0
          )
            recorded[field] = value;
        }
      const next = providerSettlementEvidence(
        evidence,
        detail.caseId,
        detail.invocationId,
        form.getValues(),
        recorded,
      );
      form.reset(next, { keepDefaultValues: true });
      setEvidenceError(false);
    } catch {
      setEvidenceError(true);
    }
  }
  // A resolved financial receipt remains visible after reloading the case; success is not only transient mutation state.
  const confirmed = confirmMutation.data?.settled
    ? confirmMutation.data
    : detail.admission.state === ADMISSION_STATES.SETTLED &&
        detail.state === RECONCILIATION_CASE_STATES.SETTLED_WITH_USAGE &&
        detail.operational?.debitedMicrocredits != null
      ? {
          calculatedMicrocredits:
            detail.operational.calculatedMicrocredits ?? null,
          debitedMicrocredits: detail.operational.debitedMicrocredits,
        }
      : null;
  if (confirmed)
    return (
      <section
        className="space-y-4 rounded-lg border border-primary/20 bg-primary/5 p-5"
        aria-label={m("success")}
      >
        <div className="flex items-center gap-2 font-semibold text-primary">
          <CheckCircle2Icon className="size-5" aria-hidden="true" />
          {m("success")}
        </div>
        <p className="text-sm text-muted-foreground">
          {m("successDescription")}
        </p>
        <dl className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <dt className="text-muted-foreground">{m("calculated")}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums">
              {confirmed.calculatedMicrocredits === null
                ? "—"
                : formatAdminMoneyCredits(
                    confirmed.calculatedMicrocredits,
                    getAppLocaleSnapshot(),
                  )}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{m("debited")}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums">
              {formatAdminMoneyCredits(
                confirmed.debitedMicrocredits,
                getAppLocaleSnapshot(),
              )}
            </dd>
          </div>
        </dl>
        <Button type="button" onClick={onDone}>
          {m("done")}
        </Button>
      </section>
    );
  if (!eligible) return null;
  return (
    <section className="space-y-4" aria-label={m("title")}>
      <div>
        <h3 className="text-base font-semibold">
          {m(review ? "reviewTitle" : "title")}
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">{m("description")}</p>
      </div>
      {!review ? (
        <AdminAiProviderHistory
          caseId={detail.caseId}
          onApply={applyProviderEvidence}
        />
      ) : null}
      {review ? (
        <AdminReconciliationSettlementReview
          preview={review.quote}
          usage={review.usage}
          pending={confirmMutation.isPending}
          onBack={() => {
            setReview(null);
            confirmMutation.reset();
          }}
          onConfirm={() => void confirm()}
        />
      ) : (
        <FormProvider {...form}>
          <form onSubmit={form.handleSubmit(preview)} className="space-y-4">
            <AdminReconciliationUsageFields detail={detail} />
            <div className="flex justify-end border-t border-border pt-4">
              <Button type="submit" disabled={previewMutation.isPending}>
                <CalculatorIcon className="size-4" aria-hidden="true" />
                {m(previewMutation.isPending ? "previewing" : "preview")}
              </Button>
            </div>
          </form>
        </FormProvider>
      )}
      {evidenceError ? (
        <p role="alert" className="text-sm text-destructive">
          {m("error")}
        </p>
      ) : null}
      {previewMutation.error || confirmMutation.error ? (
        <p role="alert" className="text-sm text-destructive">
          {settlementErrorMessage(
            confirmMutation.error ?? previewMutation.error,
          )}
        </p>
      ) : null}
    </section>
  );
}
