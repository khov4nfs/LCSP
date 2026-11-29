import type { ReactNode } from "react";
import { LoaderCircleIcon, RotateCcwIcon } from "lucide-react";
import { RULE_AUDIT_PROGRESS_STATES } from "@lcsp/contracts/assessment-domain";

import { STATUS_BADGE_TONES, StatusBadge } from "@/components/atoms/status-badge";
import { Button } from "@/components/ui/button";
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";
import { cn } from "@/lib/utils";

import { RULE_PROGRESS_BADGE_TONES } from "../../config/rule-selection.config";
import type { RuleAuditProgressState } from "../../types/rule-selection.types";
import {
  AUDIT_RUN_STATES,
  deriveAuditRunState,
  type AuditRunState,
} from "../../utils/audit-run-state";
import { copy } from "../../utils/conversation-copy";

export interface AuditProgressItem {
  assessmentRuleId: string;
  concept: string;
  progress: string;
  decisionId?: string | null;
}

const SELECTED_AUDIT = "pages.assessmentWorkspace.selectedAudit.";

/** Headline, detail and the "what happens next" copy keys per run state (Figma 77 Running, 77A Paused). */
const RUN_STATE_COPY: Record<
  AuditRunState,
  { title: string; detail: string; nextTitle: string; nextBody: string }
> = {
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

/** Accent rail colour of a rule card: the card state is readable without relying on colour alone (the badge carries the label). */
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
 * Business purpose: Display the durable progress of an active, paused or finished selected-rule audit as the Figma `77 Request & Progress` / `77A` paused surface: a count banner, one card per requested rule and the next-step guidance.
 * Business rules:
 * - Progress is shown only from persisted per-rule state; no simulated or estimated progress is ever drawn.
 * - Completed rules (`RESULT_READY`) expose `View result` immediately without waiting for remaining rules to finish.
 * - Failed or interrupted rules expose `Retry` without auto-retrying or discarding completed findings; retry is disabled while a retry is pending so it cannot be submitted twice.
 * - Pausing keeps completed results visible; the Stop / Continue assessment control is supplied by the runtime-control owner and is only hosted here.
 * - Other rules outside this run keep their existing results.
 * Execution flow:
 * 1. Count ready rules and derive the run state (running, paused, waiting, attention, complete) from the per-rule progress.
 * 2. Render the banner with `ready / total`, the state headline and detail, the supplied runtime control and a progress bar.
 * 3. Render one card per rule with its status and its result or retry action, then the next-step guidance with an optional `Back to findings` action.
 * Failure cases:
 * - Empty `items` renders nothing.
 * Side effects:
 * - Invokes `onViewResult(decisionId)`, `onRetryRule(assessmentRuleId)` or `onViewFindings()`; otherwise presentational.
 */
export function AuditProgressPanel({
  items,
  retrying = false,
  paused = false,
  runtimeControls,
  onViewResult,
  onRetryRule,
  onViewFindings,
}: {
  items: readonly AuditProgressItem[];
  retrying?: boolean;
  paused?: boolean;
  runtimeControls?: ReactNode;
  onViewResult?: (decisionId: string) => void;
  onRetryRule?: (assessmentRuleId: string) => void;
  onViewFindings?: () => void;
}) {
  if (items.length === 0) return null;

  const readyCount = items.filter(
    (item) => item.progress === RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
  ).length;
  const runState = deriveAuditRunState(items, paused);
  const stateCopy = RUN_STATE_COPY[runState];
  // The indicator reflects real work only: some rule is still queued or investigating and the run is neither paused nor finished.
  const isWorking =
    runState !== AUDIT_RUN_STATES.PAUSED &&
    runState !== AUDIT_RUN_STATES.COMPLETE &&
    items.some(
      (item) =>
        item.progress === RULE_AUDIT_PROGRESS_STATES.QUEUED ||
        item.progress === RULE_AUDIT_PROGRESS_STATES.INVESTIGATING,
    );
  const message = (key: string) => resolveAppMessage(`${SELECTED_AUDIT}${key}` as MessageKey);

  return (
    <section
      aria-label={message("progressTitle")}
      className="space-y-4"
      data-component="AuditProgressPanel"
      data-run-state={runState}
    >
      <div className="rounded-2xl bg-linear-to-r from-bento-from to-bento-to p-5 text-bento-foreground shadow-md">
        <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
          <div className="min-w-40 shrink-0">
            <p className="text-4xl leading-tight font-semibold text-bento-heading">
              {readyCount.toLocaleString(appLocale)} /{" "}
              {items.length.toLocaleString(appLocale)}
            </p>
            <p className="text-sm">{message("resultsReadyLabel")}</p>
          </div>
          <div className="min-w-0 flex-1 basis-64 space-y-1">
            <h3 className="flex items-center gap-2 text-xl font-semibold text-bento-foreground">
              {message(stateCopy.title)}
              {isWorking ? (
                <LoaderCircleIcon
                  data-slot="audit-run-spinner"
                  className="size-5 animate-spin text-bento-accent motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : null}
            </h3>
            <p className="text-sm">{message(stateCopy.detail)}</p>
          </div>
          {runtimeControls ? (
            <div className="shrink-0 [&_button]:bg-card [&_button]:text-foreground">
              {runtimeControls}
            </div>
          ) : null}
        </div>
        <div
          role="progressbar"
          aria-label={message("progressTitle")}
          aria-valuemin={0}
          aria-valuemax={items.length}
          aria-valuenow={readyCount}
          aria-valuetext={resolveAppMessage(
            "pages.assessmentWorkspace.selectedAudit.resultsReadySummary",
          )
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

      <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
        <h3 className="text-lg font-semibold text-foreground">
          {message("currentRunTitle")}
        </h3>
        <ul className="mt-3 grid gap-4 md:grid-cols-2">
          {items.map((item) => {
            const isReady =
              item.progress === RULE_AUDIT_PROGRESS_STATES.RESULT_READY;
            const isFailed =
              item.progress === RULE_AUDIT_PROGRESS_STATES.FAILED ||
              item.progress === RULE_AUDIT_PROGRESS_STATES.INTERRUPTED;
            // While the assessment is paused, work that was queued or investigating is stopped, so it is labelled Paused rather than Investigating.
            const isStopped =
              paused &&
              (item.progress === RULE_AUDIT_PROGRESS_STATES.QUEUED ||
                item.progress === RULE_AUDIT_PROGRESS_STATES.INVESTIGATING);
            const tone = isStopped
              ? STATUS_BADGE_TONES.warning
              : RULE_PROGRESS_BADGE_TONES[item.progress as RuleAuditProgressState];

            return (
              <li
                key={item.assessmentRuleId}
                className={cn(
                  "relative flex min-w-0 flex-col gap-3 rounded-xl border p-4 pl-5",
                  isReady
                    ? "border-brand/25 bg-brand-mint/40"
                    : "border-border bg-muted/40",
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
                <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
                  <span>{message("currentRunLabel")}</span>
                  <StatusBadge tone={tone}>
                    {isStopped
                      ? copy("state.PAUSED")
                      : copy(`ruleAudit.progress.${item.progress}`)}
                  </StatusBadge>
                </div>
                {(isReady && item.decisionId && onViewResult) ||
                (isFailed && onRetryRule) ? (
                  <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                    {isReady && item.decisionId && onViewResult ? (
                      <Button
                        type="button"
                        onClick={() => onViewResult(item.decisionId!)}
                      >
                        {copy("ruleAudit.viewResult")}
                      </Button>
                    ) : null}
                    {isFailed && onRetryRule ? (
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
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
        <p className="mt-3 text-sm text-muted-foreground">
          {message("otherRulesRetained")}
        </p>
      </div>

      <div className="space-y-2 rounded-2xl border border-border bg-brand-mint/50 p-5">
        <h3 className="text-lg font-semibold text-foreground">
          {message(stateCopy.nextTitle)}
        </h3>
        <p className="text-sm text-muted-foreground">
          {message(stateCopy.nextBody)}
        </p>
        {onViewFindings ? (
          <div className="pt-2">
            <Button type="button" variant="outline" onClick={onViewFindings}>
              {message("backToFindings")}
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
