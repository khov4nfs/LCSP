"use client";

import { useRef } from "react";
import { AGENT_EXECUTION_STATES as A } from "@lcsp/contracts/assessment";
import { preparationRuleBatchSchema } from "@lcsp/contracts/legal-rule-catalog";
import { StatusBadge } from "@/components/atoms/status-badge";
import {
  COLLECTION_METRIC_TONES,
  COLLECTION_METRIC_VARIANTS,
  CollectionMetricCard,
} from "@/components/molecules/collection-metric-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  useCancelSelectedRulePreparationRun,
  useLegalRuleCommand,
  usePreparationRuleBatch,
} from "@/lib/api/legal-rule-catalog-queries";
import { canonicalExecutionLabel } from "@/features/workspace/utils/assessment-runtime-formatter";
import { EXECUTION_STATUS_TONES } from "../../config/rule-set-lifecycle.config";
import { getRuleDisplayTitle } from "../../utils/legal-rule-formatter";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";

/**
 * Business purpose: Present the selected Preparation Rule Set batch with independent per-rule execution states, safe failed-item retries, live run cancellation, and scope-review jump points (Figma Frames 112 & 113).
 *
 * Business rules:
 * - Server counts and item states stay authoritative; retrying a batch only touches failed/interrupted items while preserving succeeded results.
 * - Live (`QUEUED` / `RUNNING`) items can be cancelled cleanly through the authenticated run cancellation endpoint.
 * - Keeps semantic listitem structure so item-level status and recovery controls remain accessible and unambiguous.
 *
 * Execution flow:
 * 1. Poll the batch state via `usePreparationRuleBatch`.
 * 2. Display selected/prepared/failed/skipped metrics via shared `CollectionMetricCard`.
 * 3. Render per-rule status and row actions (`View result`, `Cancel run`, `Scope Review`).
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
  onInspect,
  onBatch,
  onReviewScope,
}: {
  batchId: string;
  onInspect: (id: string) => void;
  onBatch: (id: string) => void;
  onReviewScope?: (ruleId: string) => void;
}) {
  const query = usePreparationRuleBatch(batchId);
  const retry = useLegalRuleCommand(
    `/preparations/${batchId}/retries`,
    preparationRuleBatchSchema,
  );
  const retryKey = useRef(crypto.randomUUID());

  if (query.isPending) return <p role="status">{t("loading")}</p>;
  if (query.isError)
    return (
      <Alert variant="destructive">
        <AlertDescription>{t("error")}</AlertDescription>
      </Alert>
    );

  const batch = query.data;
  return (
    <section
      className="space-y-4 rounded-xl border border-border bg-card p-5 shadow-xs"
      aria-label={t("batch")}
      data-component="LegalRuleCatalogBatch"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-foreground">{t("batch")}</h3>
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
        {batch.items.map((item) => {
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
                  {getRuleDisplayTitle(item)}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge
                    tone={EXECUTION_STATUS_TONES[item.executionState]}
                    label={canonicalExecutionLabel(item.executionState)}
                  />
                  {item.failureCode ? (
                    <span className="font-mono text-xs text-destructive">
                      {item.failureCode}
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onInspect(item.ruleId)}
                >
                  {t("viewResult")}
                </Button>
                {onReviewScope && item.failureCode ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onReviewScope(item.ruleId)}
                  >
                    {t("scopeAuthAction")}
                  </Button>
                ) : null}
                {live ? (
                  <CancelRuleButton runId={item.preparationRunId} />
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap gap-4 text-sm text-muted-foreground">
        <span>
          {t("requirements")}: {batch.ruleSet.legalRequirements.length}
        </span>
        <span>
          {t("assessmentRules")}: {batch.ruleSet.assessmentRules.length}
        </span>
      </div>

      {retry.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{t("error")}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
}

/**
 * Business purpose: Cancel one live selected-rule preparation run cleanly inside the batch list.
 * Business rules: Sends an empty strict body; server owns terminal transition and audit attribution.
 * Execution flow: 1. Click cancel. 2. Trigger `useCancelSelectedRulePreparationRun`.
 * Failure cases: Shows a localized cancellation error line inline if rejected.
 * Side effects: Dispatches cancellation command and invalidates batch queries.
 */
function CancelRuleButton({ runId }: { runId: string }) {
  const cancel = useCancelSelectedRulePreparationRun();
  return (
    <div className="flex flex-col gap-1">
      <Button
        variant="destructive"
        size="sm"
        disabled={cancel.isPending}
        onClick={() => cancel.mutate(runId)}
      >
        {cancel.isPending ? t("batchCancellingRun") : t("batchCancelRun")}
      </Button>
      {cancel.isError ? (
        <p role="alert" className="text-xs text-destructive">
          {t("batchCancelError")}
        </p>
      ) : null}
    </div>
  );
}
