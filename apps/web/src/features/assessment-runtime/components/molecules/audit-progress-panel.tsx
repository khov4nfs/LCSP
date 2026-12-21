"use client";

import { useState, type ReactNode } from "react";
import { ArrowRightIcon, LoaderCircleIcon, RotateCcwIcon } from "lucide-react";
import {
  RULE_AUDIT_DISPATCH_STATES,
  RULE_AUDIT_PROGRESS_STATES,
  RULE_AUDIT_STATUSES,
  type RuleAuditDispatchState,
  type RuleAuditStatus,
} from "@lcsp/contracts/assessment-domain";

import {
  STATUS_BADGE_TONES,
  StatusBadge,
  type StatusBadgeTone,
} from "@/components/atoms/status-badge";
import { Button } from "@/components/ui/button";
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";
import { cn } from "@/lib/utils";
import { TrackingPagination } from "@/features/tracking/components/molecules/tracking-pagination";

import {
  PREVIOUS_RESULT_LABEL_KEYS,
  PREVIOUS_RESULT_TONES,
  RUN_STATUS_BADGES,
} from "../../config/rule-selection.config";
import type {
  PreviousResultKind,
  RuleAuditProgressState,
} from "../../types/rule-selection.types";
import {
  AUDIT_RUN_STATES,
  deriveAuditRunState,
  type AuditRunState,
} from "../../utils/audit-run-state";
import { copy } from "../../utils/conversation-copy";

import { RuleLegalReferences } from "./rule-legal-references";
import type { LegalReferenceLink } from "../../types/selectable-rule-list.types";

export interface AuditProgressItem {
  assessmentRuleId: string;
  concept: string;
  legalReferences?: readonly LegalReferenceLink[];
  qualifiers?: readonly string[];
  investigationGoals?: readonly string[];
  progress: string;
  decisionId?: string | null;
  /** Verdict the rule held before this run; shown on the left of the Previous result → Current run pair. */
  previousResult: PreviousResultKind;
}

const RUN_STATE_TONES: Record<AuditRunState, StatusBadgeTone> = {
  [AUDIT_RUN_STATES.QUEUED]: STATUS_BADGE_TONES.muted,
  [AUDIT_RUN_STATES.PREPARING]: STATUS_BADGE_TONES.info,
  [AUDIT_RUN_STATES.RUNNING]: STATUS_BADGE_TONES.info,
  [AUDIT_RUN_STATES.WAITING]: STATUS_BADGE_TONES.warning,
  [AUDIT_RUN_STATES.ATTENTION]: STATUS_BADGE_TONES.danger,
  [AUDIT_RUN_STATES.PAUSED]: STATUS_BADGE_TONES.warning,
  [AUDIT_RUN_STATES.COMPLETE]: STATUS_BADGE_TONES.success,
};

const SELECTED_AUDIT = "pages.assessmentWorkspace.selectedAudit.";

/** Headline, detail and the "what happens next" copy keys per run state (Figma 77 Running, 77A Paused). */
const RUN_STATE_COPY: Record<
  AuditRunState,
  { title: string; detail: string; nextTitle: string; nextBody: string }
> = {
  [AUDIT_RUN_STATES.QUEUED]: {
    title: "runStateQueued",
    detail: "runDetailQueued",
    nextTitle: "nextTitleQueued",
    nextBody: "nextBodyQueued",
  },
  [AUDIT_RUN_STATES.PREPARING]: {
    title: "runStatePreparing",
    detail: "runDetailPreparing",
    nextTitle: "nextTitleRunning",
    nextBody: "nextBodyRunning",
  },
  [AUDIT_RUN_STATES.RUNNING]: {
    title: "runStateRunning",
    detail: "runDetailRunning",
    nextTitle: "nextTitleRunning",
    nextBody: "nextBodyRunning",
  },
  [AUDIT_RUN_STATES.WAITING]: {
    title: "runStateWaiting",
    detail: "runDetailWaiting",
    nextTitle: "nextTitleWaiting",
    nextBody: "nextBodyWaiting",
  },
  [AUDIT_RUN_STATES.ATTENTION]: {
    title: "runStateAttention",
    detail: "runDetailAttention",
    nextTitle: "nextTitleAttention",
    nextBody: "nextBodyAttention",
  },
  [AUDIT_RUN_STATES.PAUSED]: {
    title: "runStatePaused",
    detail: "runDetailPaused",
    nextTitle: "nextTitlePaused",
    nextBody: "nextBodyPaused",
  },
  [AUDIT_RUN_STATES.COMPLETE]: {
    title: "runStateComplete",
    detail: "runDetailComplete",
    nextTitle: "nextTitleDone",
    nextBody: "nextBodyDone",
  },
};

const DISPATCH_COPY: Record<
  RuleAuditDispatchState,
  { title: string; detail: string }
> = {
  [RULE_AUDIT_DISPATCH_STATES.WAITING_FOR_DISPATCH]: {
    title: "runStateQueued",
    detail: "dispatchWaiting",
  },
  [RULE_AUDIT_DISPATCH_STATES.WAITING_FOR_WORKER]: {
    title: "runStateQueued",
    detail: "dispatchWorker",
  },
  [RULE_AUDIT_DISPATCH_STATES.WAITING_FOR_CAPACITY]: {
    title: "runStateQueued",
    detail: "dispatchCapacity",
  },
  [RULE_AUDIT_DISPATCH_STATES.STARTING]: {
    title: "dispatchStartingTitle",
    detail: "dispatchStarting",
  },
  [RULE_AUDIT_DISPATCH_STATES.BLOCKED]: {
    title: "dispatchBlockedTitle",
    detail: "dispatchBlocked",
  },
  [RULE_AUDIT_DISPATCH_STATES.UNAVAILABLE]: {
    title: "runStateQueued",
    detail: "dispatchUnavailable",
  },
};

/** Accent rail colour of a rule card: teal when a result is ready, indigo while the rule is still in flight, danger or warning otherwise. */
function accentClass(progress: string): string {
  switch (progress) {
    case RULE_AUDIT_PROGRESS_STATES.RESULT_READY:
      return "bg-brand";
    case RULE_AUDIT_PROGRESS_STATES.FAILED:
    case RULE_AUDIT_PROGRESS_STATES.INTERRUPTED:
      return "bg-status-danger";
    case RULE_AUDIT_PROGRESS_STATES.WAITING_FOR_CUSTOMER:
      return "bg-status-warning";
    default:
      return "bg-status-info";
  }
}

/**
 * Business purpose: Display the durable progress of an active, paused or finished selected-rule audit as the Figma `77 Request & Progress` / `77A` surface: a count banner, one `Previous result → Current run` card per requested rule and the next-step guidance.
 * Business rules:
 * - A cancelled request preserves completed results and rule context, labels unfinished work as cancelled and suppresses its live actions.
 * - Progress is shown only from persisted per-rule state; no simulated or estimated progress is ever drawn.
 * - Completed rules (`RESULT_READY`) expose `Review result` immediately without waiting for remaining rules to finish.
 * - Rules still in flight expose `View progress` when a destination is supplied; failed or interrupted rules expose `Retry` without auto-retrying or discarding completed findings, and retry is disabled while a retry is pending so it cannot be submitted twice.
 * - Pausing keeps completed results visible; the Pause / Resume control is supplied by the page header and is not hosted here.
 * - The workspace progress tab shows only the current run with its actions. Other rules keep their existing results.
 * Execution flow:
 * 1. Count ready rules and derive the run state (running, paused, waiting, attention, complete) from the per-rule progress.
 * 2. Render the banner with `ready / total`, the state headline and detail, the work indicator and a progress bar.
 * 3. Show next-step guidance above the current run and render each rule with its previous result, current status and available action.
 * Failure cases:
 * - Empty `items` renders nothing.
 * Side effects:
 * - Invokes `onReviewResult(assessmentRuleId)`, `onViewProgress()`, `onRetryRule(assessmentRuleId)`, `onViewFindings()`.
 */
export function AuditProgressPanel({
  items,
  retrying = false,
  paused = false,
  requestStatus,
  dispatchState,
  onReviewResult,
  onViewProgress,
  onRetryRule,
  onViewFindings,
  extraActions,
  currentRunOnly = false,
}: {
  items: readonly AuditProgressItem[];
  retrying?: boolean;
  paused?: boolean;
  requestStatus?: RuleAuditStatus;
  dispatchState?: RuleAuditDispatchState;
  onReviewResult?: (assessmentRuleId: string) => void;
  onViewProgress?: () => void;
  onRetryRule?: (assessmentRuleId: string) => void;
  onViewFindings?: () => void;
  /** Further run-level actions (retry the request, download the partial result) shown beside the next-step buttons. */
  extraActions?: ReactNode;
  currentRunOnly?: boolean;
}) {
  const [offset, setOffset] = useState(0);
  // Cancellation controls presentation while the persisted rule rows remain reviewable.
  const cancelled = requestStatus === RULE_AUDIT_STATUSES.CANCELLED;
  if (items.length === 0) return null;

  const pageSize = 10;
  const effectiveOffset = offset >= items.length ? 0 : offset;
  const pagedItems = items.slice(effectiveOffset, effectiveOffset + pageSize);

  const readyCount = items.filter(
    (item) => item.progress === RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
  ).length;
  const runState = deriveAuditRunState(items, paused, requestStatus);
  const dispatchCopy =
    runState === AUDIT_RUN_STATES.QUEUED && dispatchState
      ? DISPATCH_COPY[dispatchState]
      : undefined;
  const blockedDispatch =
    runState === AUDIT_RUN_STATES.QUEUED &&
    dispatchState === RULE_AUDIT_DISPATCH_STATES.BLOCKED;
  const stateCopy = {
    ...RUN_STATE_COPY[runState],
    ...dispatchCopy,
    ...(blockedDispatch
      ? { nextTitle: "dispatchBlockedTitle", nextBody: "dispatchBlockedNext" }
      : {}),
  };
  // The indicator reflects real work only: some rule is still queued or investigating and the run is neither paused nor finished.
  const isWorking =
    !cancelled &&
    runState !== AUDIT_RUN_STATES.PAUSED &&
    runState !== AUDIT_RUN_STATES.COMPLETE &&
    runState !== AUDIT_RUN_STATES.QUEUED &&
    items.some(
      (item) =>
        item.progress === RULE_AUDIT_PROGRESS_STATES.QUEUED ||
        item.progress === RULE_AUDIT_PROGRESS_STATES.INVESTIGATING,
    );
  const message = (key: string) =>
    resolveAppMessage(`${SELECTED_AUDIT}${key}` as MessageKey);

  const investigatingCount = cancelled ? 0 : items.filter(
    (item) => item.progress === RULE_AUDIT_PROGRESS_STATES.INVESTIGATING,
  ).length;
  const queuedCount = cancelled ? 0 : items.filter(
    (item) => item.progress === RULE_AUDIT_PROGRESS_STATES.QUEUED,
  ).length;
  const failedCount = cancelled ? 0 : items.filter(
    (item) =>
      item.progress === RULE_AUDIT_PROGRESS_STATES.FAILED ||
      item.progress === RULE_AUDIT_PROGRESS_STATES.INTERRUPTED,
  ).length;
  const totalCount = Math.max(items.length, 1);
  const statusSummaryItems = [
    {
      key: "ready",
      count: readyCount,
      tone: STATUS_BADGE_TONES.success,
      label: message(RUN_STATUS_BADGES[RULE_AUDIT_PROGRESS_STATES.RESULT_READY].labelKey),
    },
    {
      key: "running",
      count: investigatingCount,
      tone: STATUS_BADGE_TONES.info,
      label: message(RUN_STATUS_BADGES[RULE_AUDIT_PROGRESS_STATES.INVESTIGATING].labelKey),
    },
    {
      key: "queued",
      count: queuedCount,
      tone: STATUS_BADGE_TONES.muted,
      label: message(RUN_STATUS_BADGES[RULE_AUDIT_PROGRESS_STATES.QUEUED].labelKey),
    },
    {
      key: "failed",
      count: failedCount,
      tone: STATUS_BADGE_TONES.danger,
      label: message(RUN_STATUS_BADGES[RULE_AUDIT_PROGRESS_STATES.FAILED].labelKey),
    },
  ] as const;

  const currentRun = (
    <div className="rounded-xl border border-border bg-card p-4 shadow-md">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-lg font-semibold text-foreground">
          {message("currentRunTitle")}
        </h3>
        {currentRunOnly ? (
          <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
            <div
              className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-1.5"
              role="status"
            >
              {/* Render active run spinner to the right of the StatusBadge label. */}
              <StatusBadge
                tone={cancelled ? STATUS_BADGE_TONES.muted : RUN_STATE_TONES[runState]}
                className="h-auto py-0.5"
                label={cancelled ? copy("state.CANCELLED") : message(stateCopy.title)}
              />
              {isWorking ? (
                <LoaderCircleIcon
                  aria-hidden="true"
                  className="size-3.5 animate-spin text-primary motion-reduce:animate-none"
                />
              ) : null}
              <div
                aria-hidden="true"
                className="flex h-2 w-24 overflow-hidden rounded-full bg-muted"
              >
                {readyCount > 0 ? (
                  <span
                    className="h-full bg-status-success transition-all"
                    style={{ width: `${(readyCount / totalCount) * 100}%` }}
                  />
                ) : null}
                {investigatingCount > 0 ? (
                  <span
                    className="h-full animate-pulse bg-primary transition-all"
                    style={{
                      width: `${(investigatingCount / totalCount) * 100}%`,
                    }}
                  />
                ) : null}
                {queuedCount > 0 ? (
                  <span
                    className="h-full bg-muted-foreground/35 transition-all"
                    style={{ width: `${(queuedCount / totalCount) * 100}%` }}
                  />
                ) : null}
                {failedCount > 0 ? (
                  <span
                    className="h-full bg-status-danger transition-all"
                    style={{ width: `${(failedCount / totalCount) * 100}%` }}
                  />
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {(cancelled ? statusSummaryItems.slice(0, 1) : statusSummaryItems).map((entry) => (
                  <StatusBadge
                    key={entry.key}
                    tone={entry.tone}
                    className="h-auto py-0.5 tabular-nums"
                    label={`${entry.label}: ${entry.count}`}
                  />
                ))}
              </div>
            </div>
            {extraActions ? (
              <div className="flex flex-wrap items-center gap-2">
                {extraActions}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <ul className="mt-3 grid gap-4 md:grid-cols-2">
        {pagedItems.map((item) => {
          const progress = item.progress as RuleAuditProgressState;
          const isReady = progress === RULE_AUDIT_PROGRESS_STATES.RESULT_READY;
          const isCancelledRule = cancelled && !isReady;
          const isFailed =
            progress === RULE_AUDIT_PROGRESS_STATES.FAILED ||
            progress === RULE_AUDIT_PROGRESS_STATES.INTERRUPTED;
          // While the assessment is paused, work that was queued or investigating is stopped, so it is labelled Paused rather than Running.
          const isStopped =
            paused &&
            (progress === RULE_AUDIT_PROGRESS_STATES.QUEUED ||
              progress === RULE_AUDIT_PROGRESS_STATES.INVESTIGATING);
          const runBadge = RUN_STATUS_BADGES[progress];
          const pendingRule =
            progress === RULE_AUDIT_PROGRESS_STATES.QUEUED &&
            requestStatus === RULE_AUDIT_STATUSES.RUNNING;

          return (
            <li
              key={item.assessmentRuleId}
              className={cn(
                "relative flex min-w-0 flex-col gap-4 rounded-xl border p-4 pl-5",
                isReady
                  ? "border-brand/25 bg-brand-mint/40"
                  : "border-status-info-border bg-status-info-bg/60",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "absolute top-4 left-0 h-8 w-0.75 rounded-xs",
                  accentClass(item.progress),
                )}
              />
              <p className="text-lg leading-snug font-semibold wrap-break-word text-foreground">
                {item.concept}
              </p>
              {/* Context is available before the first result so the user can inspect what is being assessed. */}
              <dl className="space-y-2 text-sm">
                <div>
                  <dt className="font-medium">{message("colReference")}</dt>
                  <dd><RuleLegalReferences references={item.legalReferences} fallback="—" /></dd>
                </div>
                {(["qualifiers", "investigationGoals"] as const).map((key) => (
                  <div key={key}>
                    <dt className="font-medium">{message(key)}</dt>
                    <dd>{item[key]?.length ? (
                      <ul className="list-disc space-y-1 pl-5">
                        {item[key].map((value, index) => <li key={index}>{value}</li>)}
                      </ul>
                    ) : "—"}</dd>
                  </div>
                ))}
              </dl>
              <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 text-xs font-medium text-muted-foreground">
                <span>{message("priorResult")}</span>
                <span aria-hidden="true" />
                <span>{message("currentRunLabel")}</span>
                <StatusBadge
                  tone={PREVIOUS_RESULT_TONES[item.previousResult]}
                  className="w-fit"
                >
                  {message(PREVIOUS_RESULT_LABEL_KEYS[item.previousResult])}
                </StatusBadge>
                <ArrowRightIcon
                  className="size-5 text-muted-foreground"
                  aria-hidden="true"
                />
                <StatusBadge
                  tone={
                    isCancelledRule
                      ? STATUS_BADGE_TONES.muted
                      : isStopped
                      ? STATUS_BADGE_TONES.warning
                      : pendingRule
                        ? STATUS_BADGE_TONES.muted
                        : runBadge.tone
                  }
                  className="w-fit"
                >
                  {isCancelledRule
                    ? copy("state.CANCELLED")
                    : isStopped
                    ? copy("state.PAUSED")
                    : message(
                        pendingRule
                          ? "runStatusPendingInvestigation"
                          : runBadge.labelKey,
                      )}
                </StatusBadge>
              </div>
              <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                {isReady && item.decisionId && onReviewResult ? (
                  <Button
                    type="button"
                    onClick={() => onReviewResult(item.assessmentRuleId)}
                  >
                    {message("reviewResult")}
                  </Button>
                ) : !cancelled && isFailed && onRetryRule ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={retrying}
                    onClick={() => onRetryRule(item.assessmentRuleId)}
                  >
                    <RotateCcwIcon
                      className="mr-1.5 size-3.5"
                      aria-hidden="true"
                    />
                    {copy("ruleAudit.retry")}
                  </Button>
                ) : !cancelled && !isReady && onViewProgress ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={onViewProgress}
                  >
                    {message("viewProgress")}
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-4 border-t border-border/70 pt-3">
        <TrackingPagination
          total={items.length}
          limit={pageSize}
          offset={effectiveOffset}
          hasMore={effectiveOffset + pagedItems.length < items.length}
          onOffsetChange={setOffset}
          showTotal
          alwaysShow
        />
      </div>
      <p className="mt-3 text-sm text-muted-foreground">
        {message("otherRulesRetained")}
      </p>
    </div>
  );

  return (
    <section
      aria-label={message("progressTitle")}
      className="space-y-4"
      data-component="AuditProgressPanel"
      data-run-state={cancelled ? RULE_AUDIT_STATUSES.CANCELLED : runState}
    >
      {!currentRunOnly ? (
        <>
          <div className="rounded-2xl bg-linear-to-r from-bento-from to-bento-to p-5 text-bento-foreground shadow-md">
            <div className="relative flex flex-wrap items-start gap-x-16 gap-y-4 pr-12">
              <div className="min-w-40 shrink-0">
                <p className="text-4xl leading-tight font-semibold text-bento-heading">
                  {readyCount.toLocaleString(appLocale)} /{" "}
                  {items.length.toLocaleString(appLocale)}
                </p>
                <p className="text-sm">{message("resultsReadyLabel")}</p>
              </div>
              <div className="min-w-0 flex-1 basis-64 space-y-1">
                <h3 className="text-xl font-semibold text-bento-foreground">
                  {cancelled ? copy("state.CANCELLED") : message(stateCopy.title)}
                </h3>
                {!cancelled ? <p className="text-sm">{message(stateCopy.detail)}</p> : null}
              </div>
              {isWorking ? (
                <LoaderCircleIcon
                  data-slot="audit-run-spinner"
                  className="absolute top-0 right-0 size-9 animate-spin text-bento-accent motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : null}
            </div>
            <div
              role="progressbar"
              aria-label={message("progressTitle")}
              aria-valuemin={0}
              aria-valuemax={items.length}
              aria-valuenow={readyCount}
              aria-valuetext={message("resultsReadySummary")
                .replace("{ready}", readyCount.toLocaleString(appLocale))
                .replace("{total}", items.length.toLocaleString(appLocale))}
              className="mt-5 h-2.5 overflow-hidden rounded-full bg-bento-border"
            >
              <div
                className="h-full rounded-full bg-bento-accent transition-[width] motion-reduce:transition-none"
                style={{ width: `${(readyCount / items.length) * 100}%` }}
              />
            </div>
          </div>

          {!cancelled ? <div className="space-y-2 rounded-2xl border border-border bg-brand-mint/50 p-5">
            <h3 className="text-lg font-semibold text-foreground">
              {message(stateCopy.nextTitle)}
            </h3>
            <p className="text-sm text-muted-foreground">
              {message(stateCopy.nextBody)}
            </p>
            {onViewFindings || extraActions ? (
              <div className="flex flex-wrap items-center gap-3 pt-2">
                {onViewFindings ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={onViewFindings}
                  >
                    {message("backToFindings")}
                  </Button>
                ) : null}
                {extraActions}
              </div>
            ) : null}
          </div> : null}
        </>
      ) : null}

      {/* Always keep the persisted rule cards visible. */}
      {currentRun}
    </section>
  );
}
