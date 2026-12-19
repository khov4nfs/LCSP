"use client";

import {
  REASSESSMENT_RUN_TIMINGS,
  REASSESSMENT_STATUSES,
  type ReassessmentOutcomeDto,
  type ReassessmentPreviewResponse,
  type ReassessmentRunTiming,
} from "@lcsp/contracts/assessment-domain";
import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { PanelState, PANEL_STATES } from "@/components/molecules/panel-state";
import { useAppLocale } from "@/components/providers/locale-provider";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { useWorkspaceBreadcrumbTrail } from "@/features/workspace/hooks/use-workspace-breadcrumb-trail";
import {
  useConfirmReassessmentMutation,
  usePreviewReassessmentMutation,
  useReassessmentOptionsQuery,
} from "@/lib/api/reassessment-queries";

import {
  REASSESSMENT_STEPS,
  type ReassessmentStep,
} from "../../config/reassessment.config";
import type { ReassessmentFormValues } from "../../schemas/reassessment-form.schema";
import { reassessmentCopy } from "../../utils/reassessment-copy";
import {
  isBaseNotEligible,
  reassessmentErrorMessageKey,
  requiresNewPreview,
} from "../../utils/reassessment-problem";
import {
  buildReassessmentDefaults,
  toConfirmRequest,
  toPreviewRequest,
} from "../../utils/reassessment-request";
import { ReassessmentPageFrame } from "../molecules/reassessment-page-frame";
import { ReassessmentForm } from "./reassessment-form";
import { ReassessmentReview } from "./reassessment-review";

/**
 * Business purpose: Take a customer from a finished assessment to a new one built on the code and legal version they
 * choose, with one preview in between so nothing is created by surprise.
 * Business rules:
 * - Two steps: configure, then review. Going back keeps what was chosen; every preview gets its own confirmation key,
 *   so a repeated click or retry of the same plan creates only one assessment.
 * - An assessment that is not finished is explained, not offered a retry; a plan that can no longer be confirmed asks
 *   for a new preview.
 * - Starting succeeds into the new assessment's workspace; if the new assessment was created but its audit could not
 *   start, the customer is told and given a way to open it.
 * Execution flow:
 * 1. Load the options; show loading, "not finished" or a retryable error as needed.
 * 2. Configure and preview; review and confirm; navigate to the new assessment.
 * Failure cases:
 * - Refusals are shown in plain words next to the step that caused them; no technical codes are displayed.
 * Side effects:
 * - Reads options, stores a plan and (on confirm) creates an assessment through the BFF; navigates on success.
 */
export function ReassessmentWorkspace({
  assessmentId,
  prefillLatestCode = false,
}: {
  assessmentId: string;
  /** Start each repository on the newest commit of its branch (the "new commit detected" entry point). */
  prefillLatestCode?: boolean;
}) {
  const locale = useAppLocale();
  const router = useRouter();
  const optionsQuery = useReassessmentOptionsQuery(assessmentId);
  const previewMutation = usePreviewReassessmentMutation(assessmentId);
  const confirmMutation = useConfirmReassessmentMutation(assessmentId);

  const [step, setStep] = useState<ReassessmentStep>(REASSESSMENT_STEPS.configure);
  const [values, setValues] = useState<ReassessmentFormValues | null>(null);
  const [plan, setPlan] = useState<ReassessmentPreviewResponse | null>(null);
  const [confirmationKey, setConfirmationKey] = useState<string | null>(null);
  const [notStarted, setNotStarted] = useState<ReassessmentOutcomeDto | null>(null);

  const title = reassessmentCopy(locale, "assessment.reassessment.page.title");
  useWorkspaceBreadcrumbTrail(30, [{ key: "reassessment", label: title }]);

  const options = optionsQuery.data;
  // The assessment workspace, not /report: a failed or cancelled base has no report to go back to.
  const backHref = `/assessments/${encodeURIComponent(assessmentId)}`;
  const back = (
    <Link href={backHref} className={buttonVariants({ variant: "ghost", size: "sm" })}>
      <ArrowLeftIcon aria-hidden="true" />
      {reassessmentCopy(locale, "assessment.reassessment.page.back")}
    </Link>
  );

  if (optionsQuery.isPending) {
    return (
      <ReassessmentPageFrame>
        <PanelState
          state={PANEL_STATES.loading}
          title={reassessmentCopy(locale, "assessment.reassessment.page.loading")}
        />
      </ReassessmentPageFrame>
    );
  }

  if (optionsQuery.isError || !options) {
    const notEligible = isBaseNotEligible(optionsQuery.error);
    return (
      <ReassessmentPageFrame>
        <div>{back}</div>
        <PanelState
          state={PANEL_STATES.error}
          title={reassessmentCopy(
            locale,
            notEligible
              ? "assessment.reassessment.page.notEligibleTitle"
              : "assessment.reassessment.page.loadFailed",
          )}
          description={
            notEligible
              ? reassessmentCopy(locale, "assessment.reassessment.page.notEligibleBody")
              : undefined
          }
          actionLabel={
            notEligible
              ? undefined
              : reassessmentCopy(locale, "assessment.reassessment.page.retry")
          }
          onAction={notEligible ? undefined : () => void optionsQuery.refetch()}
        />
      </ReassessmentPageFrame>
    );
  }

  /** Resolve the customer's choices into a plan and move to the review screen. */
  async function handlePreview(next: ReassessmentFormValues) {
    if (!options) return;
    setValues(next);
    confirmMutation.reset();
    try {
      const response = await previewMutation.mutateAsync(
        toPreviewRequest(next, options),
      );
      setPlan(response);
      // One key per reviewed plan: retrying this plan can never create a second assessment.
      setConfirmationKey(crypto.randomUUID());
      setStep(REASSESSMENT_STEPS.review);
    } catch {
      // The refusal is shown from the mutation state; the customer stays on the current screen.
    }
  }

  /** Create the reassessment from the reviewed plan and open it, or explain why it could not start. */
  async function handleConfirm(
    acknowledged: boolean,
    runTiming: ReassessmentRunTiming = REASSESSMENT_RUN_TIMINGS.DEFERRED,
  ) {
    if (!plan || !confirmationKey) return;
    try {
      const outcome = await confirmMutation.mutateAsync(
        toConfirmRequest({
          planId: plan.planId,
          planDigest: plan.planDigest,
          idempotencyKey: confirmationKey,
          acknowledged,
          runTiming,
          plan: plan.plan,
        }),
      );
      if (outcome.status === REASSESSMENT_STATUSES.FAILED) {
        setNotStarted(outcome);
        return;
      }
      router.push(`/assessments/${encodeURIComponent(outcome.targetAssessmentId)}`);
    } catch {
      // The refusal is shown from the mutation state; the plan stays on screen.
    }
  }

  async function handlePreviewAgain() {
    if (values) await handlePreview(values);
  }

  if (notStarted) {
    return (
      <ReassessmentPageFrame>
        <Alert variant="destructive">
          <AlertTitle>
            {reassessmentCopy(locale, "assessment.reassessment.result.failedTitle")}
          </AlertTitle>
          <AlertDescription>
            {reassessmentCopy(locale, "assessment.reassessment.result.failedBody")}
          </AlertDescription>
        </Alert>
        <div>
          <Link
            href={`/assessments/${encodeURIComponent(notStarted.targetAssessmentId)}`}
            className={buttonVariants({ size: "lg" })}
          >
            {reassessmentCopy(locale, "assessment.reassessment.actions.openAssessment")}
          </Link>
        </div>
      </ReassessmentPageFrame>
    );
  }

  return (
    <ReassessmentPageFrame>
      <div className="space-y-3">
        <div>{back}</div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-sm text-muted-foreground">
          {reassessmentCopy(locale, "assessment.reassessment.page.subtitle", {
            name: options.assessmentName,
          })}
        </p>
      </div>

      {step === REASSESSMENT_STEPS.review && plan ? (
        <ReassessmentReview
          response={plan}
          options={options}
          errorKey={
            confirmMutation.error
              ? reassessmentErrorMessageKey(confirmMutation.error)
              : previewMutation.error
                ? reassessmentErrorMessageKey(previewMutation.error)
                : null
          }
          planUnusable={requiresNewPreview(confirmMutation.error)}
          onEdit={() => {
            confirmMutation.reset();
            setStep(REASSESSMENT_STEPS.configure);
          }}
          onPreviewAgain={handlePreviewAgain}
          onConfirm={handleConfirm}
        />
      ) : (
        <ReassessmentForm
          options={options}
          defaultValues={
            values ??
            buildReassessmentDefaults(options, { latestCode: prefillLatestCode })
          }
          errorKey={
            previewMutation.error
              ? reassessmentErrorMessageKey(previewMutation.error)
              : null
          }
          onPreview={handlePreview}
        />
      )}
    </ReassessmentPageFrame>
  );
}
