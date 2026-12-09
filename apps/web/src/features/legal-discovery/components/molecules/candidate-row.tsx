"use client";

import {
  LEGAL_DISCOVERY_CANDIDATE_STATUSES as STATUS,
  type CandidateView,
} from "@lcsp/contracts/legal-discovery";

import { StatusBadge } from "@/components/atoms/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";

import {
  CANDIDATE_STATUS_MESSAGE_KEYS,
  CANDIDATE_STATUS_TONES,
  SOURCE_MESSAGE_KEYS,
} from "../../config/legal-discovery.config";
import {
  CANDIDATE_ACTIONS_KINDS,
  type CandidateActionKind,
} from "../../types/legal-discovery.types";
import {
  candidateActionsFor,
  failureCodeLabel,
  formatDiscoveryTimestamp,
  formatRelevance,
  isImportStalled,
  matchedReasonLabel,
} from "../../utils/legal-discovery-display";

const t = resolveAppMessage;

const ACTION_LABEL_KEYS = {
  [CANDIDATE_ACTIONS_KINDS.approve]: "pages.legalDiscovery.actions.approve",
  [CANDIDATE_ACTIONS_KINDS.retry]: "pages.legalDiscovery.actions.retry",
  [CANDIDATE_ACTIONS_KINDS.dismiss]: "pages.legalDiscovery.actions.dismiss",
  [CANDIDATE_ACTIONS_KINDS.promote]: "pages.legalDiscovery.actions.promote",
} as const;

type CandidateRowProps = {
  candidate: CandidateView;
  busy: boolean;
  onAction: (action: CandidateActionKind, candidate: CandidateView) => void;
};

/**
 * Business purpose: Show one law found by discovery so an administrator can decide whether it belongs in the
 * legal library.
 *
 * Business rules:
 * - Shows the law's title, number, type, where it was found, why it matched and how relevant it looks, in plain
 *   language; identifiers, enum values and web addresses are never printed.
 * - Offers only the decisions that apply to the candidate's status: an undecided one can be added or dismissed,
 *   a filtered-out one sent to review, a failed or stalled import retried or dismissed; a decided or running
 *   one has none.
 *
 * Execution flow:
 * 1. Render the title, status badge and the labelled facts.
 * 2. Render the explanation for an imported or failed candidate, then the permitted action buttons.
 *
 * Failure cases:
 * - A failed candidate shows the reason as localized copy, falling back to a generic sentence for an unknown code.
 *
 * Side effects:
 * - None; decisions are delegated to the `onAction` callback.
 */
export function CandidateRow({ candidate, busy, onAction }: CandidateRowProps) {
  const sources = [...new Set(candidate.sourceRefs.map((ref) => ref.source))];
  const actions = candidateActionsFor(candidate);
  return (
    <li
      className="flex flex-col gap-3 rounded-lg border bg-card p-4"
      data-component="CandidateRow"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="text-base font-semibold">{candidate.title}</h3>
        <StatusBadge
          tone={CANDIDATE_STATUS_TONES[candidate.status]}
          label={t(CANDIDATE_STATUS_MESSAGE_KEYS[candidate.status])}
        />
      </div>
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        {candidate.documentNumber ? (
          <div className="flex gap-2">
            <dt className="text-muted-foreground">{t("pages.legalDiscovery.candidates.numberLabel")}</dt>
            <dd>{candidate.documentNumber}</dd>
          </div>
        ) : null}
        {candidate.documentType ? (
          <div className="flex gap-2">
            <dt className="text-muted-foreground">{t("pages.legalDiscovery.candidates.typeLabel")}</dt>
            <dd>{candidate.documentType}</dd>
          </div>
        ) : null}
        <div className="flex gap-2">
          <dt className="text-muted-foreground">{t("pages.legalDiscovery.candidates.foundLabel")}</dt>
          <dd>{formatDiscoveryTimestamp(candidate.discoveredAt)}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-muted-foreground">{t("pages.legalDiscovery.candidates.relevanceLabel")}</dt>
          <dd>{formatRelevance(candidate.relevanceScore)}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">{t("pages.legalDiscovery.candidates.sourcesLabel")}</span>
        {sources.map((source) => (
          <Badge key={source} variant="outline">
            {t(SOURCE_MESSAGE_KEYS[source])}
          </Badge>
        ))}
        {candidate.matchedReasons.length > 0 ? (
          <span className="ms-2 text-muted-foreground">{t("pages.legalDiscovery.candidates.matchedLabel")}</span>
        ) : null}
        {candidate.matchedReasons.map((reason) => (
          <Badge key={reason} variant="secondary">
            {matchedReasonLabel(reason)}
          </Badge>
        ))}
      </div>
      {candidate.status === STATUS.importFailed ? (
        <p className="text-sm text-status-danger">
          {t("pages.legalDiscovery.candidates.failureLabel")}: {failureCodeLabel(candidate.failureCode)}
        </p>
      ) : null}
      {candidate.status === STATUS.approved ? (
        <p className="text-sm text-muted-foreground">
          {t(
            isImportStalled(candidate)
              ? "pages.legalDiscovery.candidates.importStalled"
              : "pages.legalDiscovery.candidates.importInProgress",
          )}
        </p>
      ) : null}
      {candidate.status === STATUS.imported ? (
        <p className="text-sm text-status-success">{t("pages.legalDiscovery.candidates.addedToDraft")}</p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {actions.map((action) => (
          <Button
            key={action}
            type="button"
            size="sm"
            variant={action === CANDIDATE_ACTIONS_KINDS.dismiss ? "outline" : "default"}
            disabled={busy}
            onClick={() => onAction(action, candidate)}
          >
            {t(ACTION_LABEL_KEYS[action])}
          </Button>
        ))}
        <a
          className="text-sm text-primary underline-offset-4 hover:underline"
          href={candidate.importUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t("pages.legalDiscovery.candidates.openSource")}
        </a>
      </div>
    </li>
  );
}
