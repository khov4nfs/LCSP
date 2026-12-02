"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowLeftIcon } from "lucide-react";
import { FormProvider, useForm } from "react-hook-form";
import type { MessageKey } from "@lcsp/i18n";
import { PanelState, PANEL_STATES } from "@/components/molecules/panel-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { ApiRequestError } from "@/lib/api/api-request";
import {
  useAdminCapacityChangeMutation,
  useAdminCapacityQuery,
} from "@/lib/api/admin-capacity-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  CAPACITY_CHANGE_OUTCOMES,
  CAPACITY_ERROR_MESSAGE_KEYS,
  CAPACITY_FLOW_STEPS,
  CAPACITY_PAGE_TITLE_KEYS,
  CAPACITY_ROUTES,
} from "../../config/admin-capacity.config";
import {
  createCapacityFormSchema,
  type CapacityFormInput,
  type CapacityFormValues,
} from "../../schemas/admin-capacity.schema";
import type {
  CapacityChangeOutcome,
  CapacityChangeReceipt,
  CapacityFlowStep,
  CapacityStatus,
} from "../../types/admin-capacity.types";
import {
  buildCapacityControlInput,
  classifyCapacityProblem,
  projectCapacityImpact,
} from "../../utils/admin-capacity";
import { AdminPageHeader } from "../molecules/admin-page-header";
import { CapacityChangeConfirm } from "../molecules/capacity-change-confirm";
import { CapacityChangeRecorded } from "../molecules/capacity-change-recorded";
import { CapacityConfigForm } from "../molecules/capacity-config-form";
import { CapacityHistory } from "../molecules/capacity-history";
import { CapacitySummary } from "../molecules/capacity-summary";
import { ReservationTable } from "../molecules/reservation-table";

type ReviewedChange = { status: CapacityStatus; values: CapacityFormValues };

/**
 * Business purpose: Let an authorized Admin inspect assessment processing capacity and its live reservations, then change the capacity with a recorded reason after explicit confirmation.
 * Business rules:
 * - Displays only backend counts and limits; editing never cancels or releases reservations.
 * - A change is bound to the version the Admin reviewed; if anyone changes capacity meanwhile, confirmation is blocked until the latest values are loaded.
 * - Success is shown only after the API acknowledges the change; denials, invalid input and conflicts keep the Admin on the confirmation step with the reason.
 * - Reservation rows are a read-only table of the same status read, so they reconcile with the counts and offer no release or cancel action.
 * Execution flow:
 * 1. Load capacity status. 2. Admin enters capacity and reason (validated against policy bounds). 3. Admin reviews impact. 4. Confirm sends the control command. 5. The status is refetched and a receipt is shown.
 * Failure cases:
 * - Load failure renders a retryable error; stale metrics render a notice; 409 conflict, 403 and validation problems render distinct recoverable alerts.
 * Side effects:
 * - Reads capacity status; on confirm performs one audited mutation that updates the capacity policy and history.
 */
export function AdminCapacityPage() {
  const query = useAdminCapacityQuery();
  const mutation = useAdminCapacityChangeMutation();
  const [step, setStep] = useState<CapacityFlowStep>(CAPACITY_FLOW_STEPS.edit);
  const [reviewed, setReviewed] = useState<ReviewedChange | null>(null);
  const [receipt, setReceipt] = useState<CapacityChangeReceipt | null>(null);
  const [failure, setFailure] = useState<CapacityChangeOutcome | null>(null);
  const status = query.data;

  const schema = useMemo(
    () =>
      createCapacityFormSchema(
        {
          minimum: status?.policy.minimum ?? 1,
          maximum: status?.policy.maximum ?? 1,
        },
        status?.desired ?? -1,
      ),
    [status?.policy.minimum, status?.policy.maximum, status?.desired],
  );
  const form = useForm<CapacityFormInput, unknown, CapacityFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { capacity: "", reason: "" },
  });

  function reviewChange(values: CapacityFormValues) {
    if (!status) return;
    setFailure(null);
    setReviewed({ status, values });
    setStep(CAPACITY_FLOW_STEPS.confirm);
  }

  /**
   * Business purpose: Record the confirmed capacity change using exactly what the Admin reviewed.
   * Business rules:
   * - The command carries the reviewed version, so a concurrent change is rejected by the API instead of being overwritten.
   * Execution flow:
   * 1. Send the control command. 2. On acceptance, store a receipt and show the recorded step. 3. On rejection, classify the problem and stay on confirmation.
   * Failure cases:
   * - Conflict, denial, invalid input or transport failure leave capacity unchanged and show an alert.
   * Side effects:
   * - One audited mutation; the status is refetched by the mutation hook.
   */
  async function confirmChange() {
    if (!reviewed) return;
    setFailure(null);
    try {
      await mutation.mutateAsync(
        buildCapacityControlInput(
          reviewed.status,
          reviewed.values.capacity,
          reviewed.values.reason,
        ),
      );
      setReceipt({
        previous: reviewed.status.desired,
        next: reviewed.values.capacity,
        active: reviewed.status.active,
      });
      form.reset({ capacity: "", reason: "" });
      setStep(CAPACITY_FLOW_STEPS.recorded);
    } catch (error) {
      setFailure(
        classifyCapacityProblem(
          error instanceof ApiRequestError ? error.problemCode : undefined,
        ),
      );
    }
  }

  function backToEdit() {
    setFailure(null);
    setReviewed(null);
    setStep(CAPACITY_FLOW_STEPS.edit);
  }

  const superseded =
    reviewed !== null &&
    status !== undefined &&
    reviewed.status.version !== status.version;
  const conflict =
    step === CAPACITY_FLOW_STEPS.confirm &&
    (superseded || failure === CAPACITY_CHANGE_OUTCOMES.conflict);
  const failureMessageKey =
    failure && failure !== CAPACITY_CHANGE_OUTCOMES.conflict
      ? CAPACITY_ERROR_MESSAGE_KEYS[failure]
      : null;
  const t = (key: string) => resolveAppMessage(key as MessageKey);

  return (
    <div className="space-y-6" data-component="AdminCapacityPage">
      <Link
        href={CAPACITY_ROUTES.operations}
        className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "-ml-2")}
      >
        <ArrowLeftIcon aria-hidden="true" />
        {t("pages.admin.capacity.backToOperations")}
      </Link>
      <AdminPageHeader
        title={t(CAPACITY_PAGE_TITLE_KEYS[step])}
        description={t("pages.admin.capacity.description")}
      />

      {query.isPending ? (
        <PanelState
          state={PANEL_STATES.loading}
          title={t("pages.admin.capacity.states.loading")}
          loadingLayout="blocks"
        />
      ) : null}
      {query.isError && !status ? (
        <PanelState
          state={PANEL_STATES.error}
          title={t("pages.admin.capacity.states.errorTitle")}
          description={t("pages.admin.capacity.states.errorDescription")}
          actionLabel={t("pages.admin.capacity.states.retry")}
          onAction={() => void query.refetch()}
        />
      ) : null}

      {status ? (
        <>
          {!status.controllerHealthy ? (
            <Alert data-testid="capacity-stale-alert">
              <AlertTitle>{t("pages.admin.capacity.states.staleTitle")}</AlertTitle>
              <AlertDescription>
                {t("pages.admin.capacity.states.staleDescription")}
              </AlertDescription>
            </Alert>
          ) : null}
          {query.isError ? (
            <Alert variant="destructive">
              <AlertTitle>
                {t("pages.admin.capacity.states.errorTitle")}
              </AlertTitle>
              <div className="pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void query.refetch()}
                >
                  {t("pages.admin.capacity.states.retry")}
                </Button>
              </div>
            </Alert>
          ) : null}

          <div className="grid gap-4 lg:grid-cols-5">
            <CapacitySummary
              className="lg:col-span-2"
              capacity={status.desired}
              active={status.active}
              available={status.available}
              draining={status.drainingSlots}
              minimum={status.policy.minimum}
              maximum={status.policy.maximum}
              controllerHealthy={status.controllerHealthy}
            />
            <section
              aria-labelledby="capacity-config-title"
              className="space-y-4 rounded-xl border border-border bg-card p-5 lg:col-span-3"
            >
              {step === CAPACITY_FLOW_STEPS.edit ? (
                <>
                  <div className="space-y-1">
                    <h2
                      id="capacity-config-title"
                      className="text-xl font-semibold"
                    >
                      {t("pages.admin.capacity.config.title")}
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      {t("pages.admin.capacity.config.description")}
                    </p>
                  </div>
                  <FormProvider {...form}>
                    <CapacityConfigForm
                      minimum={status.policy.minimum}
                      maximum={status.policy.maximum}
                      onReview={(values) =>
                        reviewChange(values as unknown as CapacityFormValues)
                      }
                    />
                  </FormProvider>
                </>
              ) : null}
              {step === CAPACITY_FLOW_STEPS.confirm && reviewed ? (
                <>
                  {conflict ? (
                    <Alert variant="destructive" data-testid="capacity-conflict">
                      <AlertTitle>
                        {t("pages.admin.capacity.conflict.title")}
                      </AlertTitle>
                      <AlertDescription>
                        {t("pages.admin.capacity.conflict.description")}
                      </AlertDescription>
                      <div className="pt-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            backToEdit();
                            void query.refetch();
                          }}
                        >
                          {t("pages.admin.capacity.conflict.refresh")}
                        </Button>
                      </div>
                    </Alert>
                  ) : null}
                  {failureMessageKey ? (
                    <Alert variant="destructive">
                      <AlertDescription>{t(failureMessageKey)}</AlertDescription>
                    </Alert>
                  ) : null}
                  <CapacityChangeConfirm
                    proposedCapacity={reviewed.values.capacity}
                    reason={reviewed.values.reason}
                    impact={projectCapacityImpact(
                      reviewed.status,
                      reviewed.values.capacity,
                    )}
                    pending={mutation.isPending}
                    blocked={conflict}
                    onConfirm={() => void confirmChange()}
                    onCancel={backToEdit}
                  />
                </>
              ) : null}
              {step === CAPACITY_FLOW_STEPS.recorded && receipt ? (
                <CapacityChangeRecorded receipt={receipt} onBack={backToEdit} />
              ) : null}
            </section>
          </div>

          <ReservationTable
            reservations={status.reservations}
            total={status.active}
            truncated={status.reservationsTruncated}
          />

          <CapacityHistory entries={status.history} />
        </>
      ) : null}
    </div>
  );
}
