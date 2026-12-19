"use client";

import { useState } from "react";
import { CircleHelpIcon } from "lucide-react";
import { HUMAN_RESOLUTION_REQUEST_STATUSES } from "@lcsp/contracts/assessment";
import {
  HUMAN_FACT_GUARD_FAILURES,
  HUMAN_FACT_PROPOSAL_STATUSES,
  type AssessmentHumanRequestView,
} from "@lcsp/contracts/assessment-domain";
import type { MessageKey } from "@lcsp/i18n";

import {
  STATUS_BADGE_TONES,
  StatusBadge,
} from "@/components/atoms/status-badge";
import { Button } from "@/components/ui/button";
import { ResponseForm } from "@/components/molecules/response-form";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";

import type { StructuredAnswer } from "../../types/structured-answer.types";
import { structuredAnswerMode } from "../../utils/structured-answer-mode";
import { HumanRequestLegalBasis } from "../molecules/human-request-legal-basis";
import { InformationRequestListItem } from "../molecules/information-request-list-item";
import { StructuredAnswerControl } from "../molecules/structured-answer-control";

const REQUESTS = "pages.assessmentWorkspace.requests.";
const t = (key: string) => resolveAppMessage(`${REQUESTS}${key}` as MessageKey);

/** Answer submission state shared with the conversation, so both surfaces report the same pending / failed state. */
export interface InformationRequestAnswerState {
  pending: boolean;
  failed: boolean;
  staleConflict?: boolean;
  submittingRequestId?: string | null;
  failedRequestId?: string | null;
  staleConflictRequestId?: string | null;
}

/**
 * Business purpose: Present the assessment's information requests as the Figma `83 Additional Information Request / Response` master-detail (`Information requests` list beside the `Information required` answer card), so the customer can see which business facts are missing and answer them without reading the whole conversation.
 * Business rules:
 * - Only the server's human requests are listed; open requests come first and a request is never marked answered before the server says so.
 * - An open question is not a compliance finding: the card says which rule it relates to and why it is asked, and the answer is recorded as customer-provided context through the same structured answer submission as the conversation.
 * - Answering is available only for an OPEN request; an answered request is shown read-only.
 * Execution flow:
 * 1. Order the requests (open first) and select the requested one, or the first open one.
 * 2. Render the list with each request's rule, legal reference and status plus the "How requests are used" note.
 * 3. Render the selected request's question, reason, assessment-pinned citations and structured answer form.
 * Failure cases:
 * - No requests renders the empty state; a failed or stale submission is reported by the answer form and keeps the draft.
 * Side effects:
 * - Local selection state; `onAnswer(answer, request)` records a customer answer through the caller.
 */
export function InformationRequestsPanel({
  assessmentId,
  requests,
  ruleNames,
  ruleReferences,
  preselectedRequestId,
  answerState,
  onAnswer,
  onViewFindings,
  onViewProgress,
}: {
  assessmentId: string;
  requests: readonly AssessmentHumanRequestView[];
  ruleNames: ReadonlyMap<string, string>;
  ruleReferences: ReadonlyMap<string, string>;
  preselectedRequestId?: string | null;
  answerState: InformationRequestAnswerState;
  onAnswer: (
    answer: StructuredAnswer,
    request: AssessmentHumanRequestView,
  ) => void;
  /** Where an answered request leads next: the findings, and (while a run is active) the run progress. */
  onViewFindings?: () => void;
  onViewProgress?: () => void;
}) {
  const isOpen = (request: AssessmentHumanRequestView) =>
    request.status === HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN;
  const ordered = [...requests].sort(
    (a, b) => Number(isOpen(b)) - Number(isOpen(a)),
  );
  const openCount = ordered.filter(isOpen).length;
  const [selectedId, setSelectedId] = useState<string | null>(
    preselectedRequestId ?? null,
  );

  if (ordered.length === 0) {
    return (
      <Empty className="rounded-xl border border-border bg-card p-8">
        <EmptyHeader>
          <EmptyTitle>{t("emptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("emptyBody")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const selected =
    ordered.find((request) => request.requestId === selectedId) ??
    ordered.find(isOpen) ??
    ordered[0];
  const selectedOpen = isOpen(selected);
  const mode = structuredAnswerMode(selected);
  // A successful submission may save a proposal while leaving the question open.
  const latestAnswer = selected.answers.at(-1);
  const pendingReview =
    latestAnswer?.proposalStatus === HUMAN_FACT_PROPOSAL_STATUSES.pendingReview;
  // During catalog loading or for a missing row, use customer-facing copy instead of exposing a rule ID.
  const ruleName =
    ruleNames.get(selected.assessmentRuleId) ?? t("untitledObligation");
  const why =
    selected.unresolvedFact ?? (selected.decisionImpact ?? []).join(" ") ?? "";
  const count = (openCount || 0).toLocaleString(appLocale);
  const completed = ordered.length - openCount;
  // Pending / failed state is per request when the submission hook reports which request it concerns.
  const pending = answerState.submittingRequestId
    ? answerState.submittingRequestId === selected.requestId
    : answerState.pending;
  const failed = answerState.failedRequestId
    ? answerState.failedRequestId === selected.requestId
    : answerState.failed;
  const staleConflict = answerState.staleConflictRequestId
    ? answerState.staleConflictRequestId === selected.requestId
    : answerState.staleConflict;

  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,394px)_minmax(0,1fr)]">
      <section
        aria-label={t("listTitle")}
        data-slot="information-requests-list"
        className="flex min-h-96 flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-xs"
      >
        <div>
          <h2 className="text-lg font-semibold text-foreground">
            {t("listTitle")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t(openCount === 1 ? "openCountOne" : "openCountMany").replace(
              "{count}",
              count,
            )}
          </p>
        </div>
        <ul className="flex flex-col gap-1">
          {ordered.map((request) => (
            <li key={request.requestId}>
              <InformationRequestListItem
                title={
                  ruleNames.get(request.assessmentRuleId) ??
                  t("untitledObligation")
                }
                preview={request.question}
                reference={ruleReferences.get(request.assessmentRuleId)}
                statusLabel={
                  isOpen(request)
                    ? resolveAppMessage(
                        "pages.assessmentWorkspace.selectedAudit.previousNeedsInformation",
                      )
                    : t("statusAnswered")
                }
                statusTone={
                  isOpen(request)
                    ? STATUS_BADGE_TONES.warning
                    : STATUS_BADGE_TONES.success
                }
                selected={request.requestId === selected.requestId}
                onSelect={() => setSelectedId(request.requestId)}
              />
            </li>
          ))}
        </ul>
        <div className="space-y-1 border-t border-border pt-3">
          <h3 className="text-base font-semibold text-foreground">
            {t("howUsedTitle")}
          </h3>
          <p className="text-sm text-muted-foreground">{t("howUsedBody")}</p>
        </div>
        <p className="mt-auto pt-6 text-xs text-muted-foreground">
          {completed === 0
            ? t("noCompleted")
            : t("completedCount").replace(
                "{count}",
                completed.toLocaleString(appLocale),
              )}
        </p>
      </section>

      <section
        aria-label={t("requiredTitle")}
        data-slot="information-request-detail"
        data-human-request={selected.requestId}
        data-request-state={selectedOpen ? "OPEN" : "CLOSED"}
        tabIndex={-1}
        className="flex min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card p-5 shadow-xs lg:sticky lg:top-4"
      >
        <header className="space-y-2">
          <h2 className="text-2xl font-semibold text-foreground">
            {t("requiredTitle")}
          </h2>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b border-border pb-3">
            <StatusBadge
              tone={
                selectedOpen
                  ? STATUS_BADGE_TONES.warning
                  : STATUS_BADGE_TONES.success
              }
            >
              {selectedOpen
                ? resolveAppMessage(
                    "pages.assessmentWorkspace.selectedAudit.previousNeedsInformation",
                  )
                : t("statusAnswered")}
            </StatusBadge>
            <span className="text-xs text-muted-foreground">
              {t("relatedObligation").replace("{rule}", ruleName)}
            </span>
          </div>
        </header>

        <div
          id={`question-${selected.requestId}`}
          className="flex items-start gap-3 rounded-xl border border-status-warning-border bg-status-warning-bg px-4 py-3"
        >
          <CircleHelpIcon
            className="mt-0.5 size-5 shrink-0 text-status-info"
            aria-hidden="true"
          />
          <p className="text-lg font-semibold whitespace-pre-wrap text-foreground">
            {selected.question}
          </p>
        </div>

        {why ? (
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-foreground">
              {t("whyWeAsk")}
            </h3>
            <p className="text-sm text-muted-foreground">{why}</p>
          </div>
        ) : null}

        {/* Why: Place the answer input directly below the question so customers can reply without scrolling past long legal citation stacks.
            How: Render the open answer form (or answered summary) before HumanRequestLegalBasis, which collapses >2 citations by default.
            Invariant: All authoritative legal citations remain accessible on the same card immediately below the response area. */}
        {selectedOpen ? (
          <div
            role="group"
            aria-labelledby={`question-${selected.requestId}`}
            className="space-y-2"
          >
            <h3 className="text-sm font-semibold text-foreground">
              {t("yourAnswer")}
            </h3>
            {pendingReview ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t(
                  latestAnswer.guardFailure ===
                    HUMAN_FACT_GUARD_FAILURES.UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW
                    ? "answerNeedsClarification"
                    : "answerPendingReview",
                )}
              </p>
            ) : null}
            <ResponseForm failed={failed} staleConflict={staleConflict}>
              <StructuredAnswerControl
                mode={mode}
                choices={selected.choices}
                idBase={`answer-${selected.requestId}`}
                pending={pending}
                onSubmit={(answer) => onAnswer(answer, selected)}
              />
            </ResponseForm>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {t("answeredNote").replace("{rule}", ruleName)}
            </p>
            {onViewFindings || onViewProgress ? (
              <div className="flex flex-wrap gap-2">
                {onViewFindings ? (
                  <Button type="button" onClick={onViewFindings}>
                    {t("reviewFindings")}
                  </Button>
                ) : null}
                {onViewProgress ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={onViewProgress}
                  >
                    {t("viewProgress")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        )}

        <HumanRequestLegalBasis
          key={selected.requestId}
          request={selected}
          assessmentId={assessmentId}
        />
      </section>
    </div>
  );
}
