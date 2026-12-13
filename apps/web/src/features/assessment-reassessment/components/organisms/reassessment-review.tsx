"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import type {
  ReassessmentOptions,
  ReassessmentPreviewResponse,
} from "@lcsp/contracts/assessment-domain";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import { useMemo } from "react";
import { FormProvider, useForm } from "react-hook-form";

import { useAppLocale } from "@/components/providers/locale-provider";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

import {
  buildReassessmentReviewSchema,
  type ReassessmentReviewFormValues,
} from "../../schemas/reassessment-form.schema";
import { reassessmentCopy } from "../../utils/reassessment-copy";
import { ReassessmentPlanSummary } from "../molecules/reassessment-plan-summary";
import { ReassessmentUnmappedRules } from "../molecules/reassessment-unmapped-rules";

/**
 * Business purpose: Let the customer approve exactly the plan they reviewed, or go back and change it.
 * Business rules:
 * - Shows the whole plan before the only irreversible step; rules that will not be assessed must be acknowledged first.
 * - If the plan can no longer be confirmed (expired, changed, already used) the confirm button is replaced by a
 *   "preview again" action, because repeating the same click cannot succeed.
 * - The acknowledgement is react-hook-form state validated by a schema that requires it only when such rules exist.
 * Execution flow:
 * 1. Show the plan and any rules that need acknowledging.
 * 2. On submit, validate the acknowledgement and hand it to the caller to confirm.
 * 3. Offer "change selection" at any time.
 * Failure cases:
 * - A missing acknowledgement is explained under the checkbox; a refused confirmation is shown above the buttons.
 * Side effects:
 * - None here; the caller sends the confirmation, which creates the assessment.
 */
export function ReassessmentReview({
  response,
  options,
  errorKey,
  planUnusable,
  onEdit,
  onPreviewAgain,
  onConfirm,
}: {
  response: ReassessmentPreviewResponse;
  options: ReassessmentOptions;
  errorKey: MessageKey | null;
  /** True when the last refusal means this plan can never be confirmed. */
  planUnusable: boolean;
  onEdit: () => void;
  onPreviewAgain: () => Promise<void>;
  onConfirm: (acknowledged: boolean) => Promise<void>;
}) {
  const locale = useAppLocale();
  const requiresAcknowledgement = response.plan.unmappedRules.length > 0;
  const schema = useMemo(
    () => buildReassessmentReviewSchema(requiresAcknowledgement),
    [requiresAcknowledgement],
  );
  const form = useForm<ReassessmentReviewFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { acknowledged: false },
  });
  const busy = form.formState.isSubmitting;

  return (
    <FormProvider {...form}>
      <form
        noValidate
        onSubmit={(event) =>
          void form.handleSubmit((values) => onConfirm(values.acknowledged))(event)
        }
        className="space-y-5"
      >
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">
            {reassessmentCopy(locale, "assessment.reassessment.review.heading")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {reassessmentCopy(locale, "assessment.reassessment.review.description")}
          </p>
        </div>

        <ReassessmentPlanSummary response={response} options={options} />
        <ReassessmentUnmappedRules plan={response.plan} options={options} />

        {errorKey ? (
          <Alert variant="destructive">
            <AlertDescription>{resolveMessage(locale, errorKey)}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" size="lg" disabled={busy} onClick={onEdit}>
            {reassessmentCopy(locale, "assessment.reassessment.actions.edit")}
          </Button>
          {planUnusable ? (
            <Button
              type="button"
              size="lg"
              disabled={busy}
              onClick={() => void onPreviewAgain()}
            >
              {reassessmentCopy(locale, "assessment.reassessment.actions.preview")}
            </Button>
          ) : (
            <Button type="submit" size="lg" disabled={busy} aria-busy={busy}>
              {reassessmentCopy(
                locale,
                busy
                  ? "assessment.reassessment.actions.confirming"
                  : "assessment.reassessment.actions.confirm",
              )}
            </Button>
          )}
        </div>
      </form>
    </FormProvider>
  );
}
