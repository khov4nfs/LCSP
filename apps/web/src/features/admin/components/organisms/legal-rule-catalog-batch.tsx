"use client";

import { StatusBadge } from "@/components/atoms/status-badge";
import {
  COLLECTION_METRIC_TONES,
  COLLECTION_METRIC_VARIANTS,
  CollectionMetricCard,
} from "@/components/molecules/collection-metric-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingText } from "@/components/atoms/loading-text";
import { Spinner } from "@/components/ui/spinner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { canonicalExecutionLabel } from "@/features/workspace/utils/assessment-runtime-formatter";
import {
  useCancelSelectedRulePreparationRun,
  useLegalRuleCommand,
  usePreparationRuleBatch,
} from "@/lib/api/legal-rule-catalog-queries";
import { AGENT_EXECUTION_STATES as A } from "@lcsp/contracts/assessment";
import { preparationRuleBatchSchema } from "@lcsp/contracts/legal-rule-catalog";
import { useRef, useState } from "react";
import { EXECUTION_STATUS_TONES } from "../../config/rule-set-lifecycle.config";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import {
  formatLocator,
  resolvePreparationFailureDetails,
} from "../../utils/legal-rule-formatter";

/**
 * Business purpose: Present the selected Preparation Rule Set batch with independent per-rule execution states, safe failed-item retries, and confirmed live run cancellation (Figma Frames 112 & 113).
 *
 * Business rules:
 * - Server counts and item states stay authoritative; retrying a batch only touches failed/interrupted items while preserving succeeded results.
 * - Live (`QUEUED` / `RUNNING`) items require explicit operator confirmation before calling the run cancellation endpoint.
 * - Keeps semantic listitem structure so item-level status and recovery controls remain accessible and unambiguous.
 * - Per LCSP-424 (`DEVELOPMENT_ONLY` fixed scope), routine standalone Scope Review action buttons are not exposed in batch items.
 *
 * Execution flow:
 * 1. Poll the batch state via `usePreparationRuleBatch`.
 * 2. Display selected/prepared/failed/skipped metrics via shared `CollectionMetricCard`.
 * 3. Render per-rule status and row actions (`View result`, confirmed `Cancel run`).
 * 4. Expose explicit batch retry for failed/interrupted items with stable idempotency key.
 *
 * Failure cases:
 * - Batch load, retry, and cancel failures render visible alerts without altering persisted run states locally.
 *
 * Side effects:
 * - Read polling and explicit retry/cancel commands via BFF proxy.
 */
export function LegalRuleCatalogBatch({
  batchId,
  expectedCatalogId,
  onInspect,
  onBatch,
}: {
  batchId: string;
  expectedCatalogId?: string;
  onInspect: (ruleId: string, resultId: string) => void;
  onBatch: (id: string) => void;
}) {
  const query = usePreparationRuleBatch(batchId);
  const retry = useLegalRuleCommand(
    `/preparations/${batchId}/retries`,
    preparationRuleBatchSchema,
  );
  const retryKey = useRef(crypto.randomUUID());
  const [page, setPage] = useState(1);
  const batchPageSize = 10;

  if (query.isPending)
    return (
      <p role="status">
        <LoadingText text={t("loading")} />
      </p>
    );
  if (query.isError)
    return (
      <Alert variant="destructive">
        <AlertDescription>{t("error")}</AlertDescription>
      </Alert>
    );

  const batch = query.data;
  if (expectedCatalogId && batch.scope.catalogVersionId !== expectedCatalogId) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t("error")}</AlertDescription>
      </Alert>
    );
  }
  const totalPages = Math.max(1, Math.ceil(batch.items.length / batchPageSize));
  const safePage = Math.min(page, totalPages);
  const visibleItems = batch.items.slice(
    (safePage - 1) * batchPageSize,
    safePage * batchPageSize,
  );
  return (
    <section
      className="space-y-4 rounded-xl border border-border bg-card p-5 shadow-xs"
      aria-label={t("batch")}
      data-component="LegalRuleCatalogBatch"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-foreground">
            {t("batch")}
          </h3>
          <p role="status" className="text-xs text-muted-foreground">
            {batch.complete ? t("complete") : t("partial")}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={!batch.failed || retry.isPending}
          onClick={async () => {
            const result = await retry
              .mutateAsync({ idempotencyKey: retryKey.current })
              .catch(() => null);
            if (result) onBatch(result.id);
          }}
        >
          {retry.isPending ? t("loading") : t("retryFailed")}
          {retry.isPending ? (
            <Spinner data-icon="inline-end" aria-hidden="true" />
          ) : null}
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.indicator}
          tone={COLLECTION_METRIC_TONES.primary}
          label={t("selectedCount")}
          value={batch.selected}
          context={t("batch")}
        />
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.indicator}
          tone={COLLECTION_METRIC_TONES.success}
          label={t("preparedCount")}
          value={batch.prepared}
          context={t("batch")}
        />
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.indicator}
          tone={
            batch.failed > 0
              ? COLLECTION_METRIC_TONES.danger
              : COLLECTION_METRIC_TONES.muted
          }
          label={t("failedCount")}
          value={batch.failed}
          context={t("batch")}
        />
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.indicator}
          tone={COLLECTION_METRIC_TONES.muted}
          label={t("skippedCount")}
          value={batch.skipped}
          context={t("batch")}
        />
      </div>

      <p className="text-sm text-muted-foreground">{t("outcomeNotice")}</p>

      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background">
        {visibleItems.map((item) => {
          const live =
            item.executionState === A.RUNNING ||
            item.executionState === A.QUEUED;
          return (
            <li
              className="flex flex-wrap items-center gap-3 px-4 py-3"
              key={item.ruleId}
            >
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-medium text-foreground">
                  {formatLocator(item.title)}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge
                    tone={EXECUTION_STATUS_TONES[item.executionState]}
                    label={canonicalExecutionLabel(item.executionState)}
                  />
                  {item.failureCode ? (
                    // Resolve raw preparation failure codes (e.g. CITATION_INVALID) into human-readable localized titles.
                    <span className="text-xs text-destructive">
                      {resolvePreparationFailureDetails({
                        failureCode: item.failureCode,
                        executionState: item.executionState,
                        t,
                      })?.title ?? item.failureCode}
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  // The batch row links to its exact attempt, including failed and cancelled revisions.
                  onClick={() => onInspect(item.ruleId, item.resultId)}
                >
                  {t("viewResult")}
                </Button>
                {live ? (
                  <CancelRuleButton runId={item.preparationRunId} />
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      {totalPages > 1 ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Button
            variant="outline"
            size="sm"
            disabled={safePage === 1}
            onClick={() => setPage((value) => Math.max(1, value - 1))}
          >
            {t("previous")}
          </Button>
          <span className="text-muted-foreground">
            {t("page")} {safePage}/{totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={safePage >= totalPages}
            onClick={() => setPage((value) => Math.min(totalPages, value + 1))}
          >
            {t("next")}
          </Button>
        </div>
      ) : null}

      {retry.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{t("error")}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
}

/**
 * Business purpose: Cancel one live selected-rule preparation run cleanly after explicit confirmation inside the batch list.
 * Business rules:
 * - Requires explicit operator confirmation in a dialog before sending the cancel command so live runs cannot be aborted accidentally by one click.
 * - Sends an empty strict body; server owns terminal transition and audit attribution.
 * Execution flow:
 * 1. Click Cancel run -> open confirmation dialog.
 * 2. Confirm -> trigger `useCancelSelectedRulePreparationRun`.
 * Failure cases: Shows a localized cancellation error alert if rejected.
 * Side effects: Dispatches cancellation command and invalidates batch queries.
 */
function CancelRuleButton({ runId }: { runId: string }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const cancel = useCancelSelectedRulePreparationRun();
  return (
    <div className="flex flex-col gap-1">
      <Button
        variant="destructive"
        size="sm"
        disabled={cancel.isPending}
        onClick={() => setConfirmOpen(true)}
      >
        {cancel.isPending ? t("batchCancellingRun") : t("batchCancelRun")}
        {cancel.isPending ? (
          <Spinner data-icon="inline-end" aria-hidden="true" />
        ) : null}
      </Button>
      {cancel.isError ? (
        <p role="alert" className="text-xs text-destructive">
          {t("batchCancelError")}
        </p>
      ) : null}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="flex flex-col gap-1.5 border-b border-border/70 pb-4">
            <DialogTitle>{t("batchCancelConfirmTitle")}</DialogTitle>
            <DialogDescription>
              {t("batchCancelConfirmDescription")}
            </DialogDescription>
          </DialogHeader>
          {cancel.isError ? (
            <Alert variant="destructive">
              <AlertDescription>{t("batchCancelError")}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              disabled={cancel.isPending}
              onClick={() => setConfirmOpen(false)}
            >
              {t("batchCancelDismissAction")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={cancel.isPending}
              onClick={async () => {
                const cancelled = await cancel
                  .mutateAsync(runId)
                  .then(() => true)
                  .catch(() => false);
                if (cancelled) {
                  setConfirmOpen(false);
                }
              }}
            >
              {cancel.isPending
                ? t("batchCancellingRun")
                : t("batchCancelConfirmAction")}
              {cancel.isPending ? (
                <Spinner data-icon="inline-end" aria-hidden="true" />
              ) : null}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
