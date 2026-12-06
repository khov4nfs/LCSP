"use client";
import {
  RECONCILIATION_CASE_STATES,
  type BillingReconciliationCaseDetailResponse,
  type ReconciliationCaseDecisionRequest,
  type CompensateBillingDebitRequest,
} from "@lcsp/contracts/billing";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { LoadingText } from "@/components/atoms/loading-text";
import { formatUsageDateTime } from "@/features/billing/utils/customer-usage";
import { formatAdminMoneyCredits } from "../../utils/admin-number-format";
import {
  MODEL_RECONCILIATION_STATE_LABEL_KEYS,
  MODEL_RECONCILIATION_DETAIL_TABS,
} from "../../config/admin-model-reconciliation.config";
import { reconciliationView } from "../../utils/admin-model-reconciliation-view";
import { AdminReconciliationImpact } from "./admin-reconciliation-impact";
import { AdminModelReconciliationDecisionForm } from "./admin-model-reconciliation-decision-form";
import { AdminModelReconciliationCompensationForm } from "./admin-model-reconciliation-compensation-form";
import type { ReactNode } from "react";
import { AdminReconciliationUsageEvidence } from "./admin-reconciliation-usage-evidence";
type Props = {
  settlementContent?: ReactNode;
  providerHistoryContent?: ReactNode;
  caseId: string | null;
  detail: BillingReconciliationCaseDetailResponse | undefined;
  isLoading: boolean;
  isError: boolean;
  onClose: () => void;
  onDecide: (payload: ReconciliationCaseDecisionRequest) => Promise<void>;
  isDeciding: boolean;
  decisionError: boolean;
  decisionSuccess: boolean;
  onCompensate: (payload: CompensateBillingDebitRequest) => Promise<void>;
  isCompensating: boolean;
  compensationError: boolean;
  compensationSuccess: boolean;
};

/**
 * Business purpose: Explain one case's customer impact, known usage and permitted operational actions.
 * Business rules:
 * - Details use the authoritative detail query, never stale queue evidence or exposure as a charge.
 * - Explain held execution as same-wallet AI waiting, not an account ban; show the exact recorded start time only when consumed.
 * - Decisions and compensation remain explicit forms guarded independently by the API.
 * Execution flow:
 * 1. Load the selected case. 2. Present business context and usage. 3. Reveal financial actions and technical evidence on demand.
 * Failure cases:
 * - Missing or failed detail reads display an error without enabling case actions.
 * Side effects:
 * - Read-only inspection until an explicit protected mutation is submitted.
 */
export function AdminModelReconciliationDetailDialog(props: Props) {
  const {
    caseId,
    detail,
    isLoading,
    isError,
    onClose,
    onDecide,
    isDeciding,
    decisionError,
    decisionSuccess,
    onCompensate,
    isCompensating,
    compensationError,
    compensationSuccess,
  } = props;
  const locale = getAppLocaleSnapshot();
  const none = resolveAppMessage("pages.admin.modelReconciliation.none");
  const view = detail ? reconciliationView(detail) : null;
  const canDecide =
    detail &&
    [
      RECONCILIATION_CASE_STATES.OPEN,
      RECONCILIATION_CASE_STATES.EVIDENCE_PENDING,
      RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW,
    ].some((state) => state === detail.state);
  const canCompensate =
    detail?.compensationPreview &&
    BigInt(detail.compensationPreview.remainingUncompensatedMicrocredits) >
      BigInt(0);
  return (
    <Dialog
      open={caseId !== null}
      onOpenChange={(open) => {
        if (!open && !isDeciding && !isCompensating) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] sm:max-w-3xl"
        showCloseButton={!isDeciding && !isCompensating}
      >
        {/* Business identity stacks vertically; a long assessment name must not squeeze the customer title. */}
        <DialogHeader className="shrink-0 flex-col gap-1">
          <DialogTitle>
            {view?.customer ??
              resolveAppMessage("pages.admin.modelReconciliation.detailTitle")}
          </DialogTitle>
          <DialogDescription>
            {view?.assessment ??
              resolveAppMessage(
                "pages.admin.modelReconciliation.detailDescription",
              )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="min-h-0 overflow-y-auto">
          {isLoading ? (
            <p role="status">
              <LoadingText
                text={resolveAppMessage(
                  "pages.admin.modelReconciliation.detailLoading",
                )}
              />
            </p>
          ) : null}
          {isError ? (
            <p role="alert" className="text-destructive">
              {resolveAppMessage("pages.admin.modelReconciliation.detailError")}
            </p>
          ) : null}
          {detail && view && !isError ? (
            <div
              data-testid="model-reconciliation-detail"
              className="space-y-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg bg-muted/40 p-4">
                <div className="min-w-0 space-y-1">
                  <p className="font-medium">
                    {resolveAppMessage(view.statusKey)}
                  </p>
                  <p className="max-w-md text-sm text-muted-foreground">
                    {resolveAppMessage(view.hintKey)}
                  </p>
                </div>
                <AdminReconciliationImpact item={detail} />
              </div>
              <Tabs
                defaultValue={MODEL_RECONCILIATION_DETAIL_TABS.overview}
                key={detail.caseId}
              >
                <TabsList>
                  <TabsTrigger
                    value={MODEL_RECONCILIATION_DETAIL_TABS.overview}
                  >
                    {resolveAppMessage(
                      "pages.admin.modelReconciliation.workspace.detailsTab",
                    )}
                  </TabsTrigger>
                  <TabsTrigger
                    value={MODEL_RECONCILIATION_DETAIL_TABS.actions}
                    // Keep the settlement result reachable after the case closes, including zero-debit receipts.
                    disabled={
                      !canDecide && !canCompensate && !props.settlementContent
                    }
                  >
                    {resolveAppMessage(
                      "pages.admin.modelReconciliation.workspace.actionsTab",
                    )}
                  </TabsTrigger>
                </TabsList>
                <TabsContent
                  value={MODEL_RECONCILIATION_DETAIL_TABS.overview}
                  className="space-y-5"
                >
                  <dl className="grid grid-cols-2 gap-x-6 gap-y-4 text-sm">
                    <div>
                      <dt className="text-xs text-muted-foreground">
                        {resolveAppMessage(
                          "pages.admin.modelReconciliation.workspace.model",
                        )}
                      </dt>
                      <dd className="mt-1 break-words font-medium">
                        {view.model}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">
                        {resolveAppMessage(
                          "pages.admin.modelReconciliation.workspace.debited",
                        )}
                      </dt>
                      <dd className="mt-1 font-medium tabular-nums">
                        {detail.operational?.debitedMicrocredits != null
                          ? formatAdminMoneyCredits(
                              detail.operational.debitedMicrocredits,
                              locale,
                            )
                          : resolveAppMessage(
                              `pages.admin.modelReconciliation.workspace.${view.pricingPending ? "noDebit" : "pendingAmount"}`,
                            )}
                      </dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-xs text-muted-foreground">
                        {resolveAppMessage(
                          "pages.admin.modelReconciliation.workspace.readReason",
                        )}
                      </dt>
                      <dd className="mt-1">
                        {resolveAppMessage(view.reasonKey)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">
                        {resolveAppMessage(
                          "pages.admin.modelReconciliation.workspace.started",
                        )}
                      </dt>
                      <dd className="mt-1">
                        {detail.admission.consumedAt
                          ? formatUsageDateTime(
                              detail.admission.consumedAt,
                              locale,
                            )
                          : none}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">
                        {resolveAppMessage(
                          "pages.admin.modelReconciliation.workspace.updated",
                        )}
                      </dt>
                      <dd className="mt-1">
                        {formatUsageDateTime(detail.updatedAt, locale)}
                      </dd>
                    </div>
                  </dl>
                  <AdminReconciliationUsageEvidence detail={detail} />
                  {props.providerHistoryContent}
                  <details className="border-t pt-3">
                    <summary className="cursor-pointer text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      {resolveAppMessage(
                        "pages.admin.modelReconciliation.workspace.technical",
                      )}
                    </summary>
                    <dl className="mt-3 space-y-3 text-xs">
                      {[
                        [
                          "pages.admin.modelReconciliation.columns.state",
                          resolveAppMessage(
                            MODEL_RECONCILIATION_STATE_LABEL_KEYS[
                              detail.state
                            ] ?? "pages.admin.modelReconciliation.none",
                          ),
                        ],
                        [
                          "pages.admin.modelReconciliation.columns.caseId",
                          detail.caseId,
                        ],
                        [
                          "pages.admin.modelReconciliation.columns.invocationId",
                          detail.invocationId,
                        ],
                        [
                          "pages.admin.modelReconciliation.fields.correlationId",
                          detail.providerCorrelationId,
                        ],
                        [
                          "pages.admin.modelReconciliation.fields.admissionId",
                          detail.admissionId,
                        ],
                        [
                          "pages.admin.modelReconciliation.fields.walletId",
                          detail.admission.walletId,
                        ],
                        [
                          "pages.admin.modelReconciliation.fields.userId",
                          detail.admission.userId,
                        ],
                        [
                          "pages.admin.modelReconciliation.columns.exposure",
                          detail.admission.maximumExposureMicrocredits,
                        ],
                        [
                          "pages.admin.modelReconciliation.fields.auditRationale",
                          detail.auditRationale,
                        ],
                      ].map(([key, value]) => (
                        <div key={key}>
                          <dt className="text-muted-foreground">
                            {resolveAppMessage(
                              key as Parameters<typeof resolveAppMessage>[0],
                            )}
                          </dt>
                          <dd className="mt-1 break-all font-mono">
                            {value ?? none}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                </TabsContent>
                <TabsContent
                  value={MODEL_RECONCILIATION_DETAIL_TABS.actions}
                  className="space-y-5"
                >
                  {props.settlementContent}
                  {canDecide ? (
                    <details className="rounded-lg border border-border p-3">
                      <summary className="cursor-pointer text-sm font-medium">
                        {resolveAppMessage(
                          "pages.admin.modelReconciliation.settlement.otherActions",
                        )}
                      </summary>
                      <div className="mt-3">
                        <AdminModelReconciliationDecisionForm
                          key={detail.caseId}
                          detail={detail}
                          onSubmit={onDecide}
                          isSubmitting={isDeciding}
                        />
                      </div>
                    </details>
                  ) : null}
                  {decisionError ? (
                    <p role="alert" className="text-sm text-destructive">
                      {resolveAppMessage(
                        "pages.admin.modelReconciliation.decision.error",
                      )}
                    </p>
                  ) : null}
                  {decisionSuccess ? (
                    <p role="status" className="text-sm text-primary">
                      {resolveAppMessage(
                        "pages.admin.modelReconciliation.decision.success",
                      )}
                    </p>
                  ) : null}
                  {canCompensate && detail.compensationPreview ? (
                    <details className="rounded-lg border border-border p-3">
                      <summary className="cursor-pointer text-sm font-medium">
                        {resolveAppMessage(
                          "pages.admin.modelReconciliation.settlement.compensate",
                        )}
                      </summary>
                      <div className="mt-3">
                        <AdminModelReconciliationCompensationForm
                          preview={detail.compensationPreview}
                          onSubmit={onCompensate}
                          isSubmitting={isCompensating}
                        />
                      </div>
                    </details>
                  ) : null}
                  {compensationError ? (
                    <p role="alert" className="text-destructive">
                      {resolveAppMessage(
                        "pages.admin.modelReconciliation.compensation.error",
                      )}
                    </p>
                  ) : null}
                  {compensationSuccess ? (
                    <p role="status">
                      {resolveAppMessage(
                        "pages.admin.modelReconciliation.compensation.success",
                      )}
                    </p>
                  ) : null}
                </TabsContent>
              </Tabs>
            </div>
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
