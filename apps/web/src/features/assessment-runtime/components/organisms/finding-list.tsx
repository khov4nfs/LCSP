"use client";

import { useState } from "react";
import { RULE_DECISION_APPLICABILITIES } from "@lcsp/contracts/assessment";
import { StatusBadge } from "@/components/atoms/status-badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";
import { cn } from "@/lib/utils";

import {
  COMPLIANCE_OUTCOME_TONES,
  UNDETERMINED_OUTCOME_TONE,
} from "../../config/finding-outcome.config";
import type { DecisionTurn } from "../../types/conversation.types";
import { copy } from "../../utils/conversation-copy";
import { EvidenceCountText } from "../molecules/evidence-count-text";
import { LegalRuleOutput } from "./legal-rule-output";

/**
 * Business purpose: Render a single selected finding's outcome, rationale, legal citation, and evidence via M07/M09 `LegalRuleOutput`.
 * Business rules:
 * - Preserves authentic legal citations, outcome rationale, and missing-evidence indicators without inventing content.
 * Execution flow:
 * 1. Render `LegalRuleOutput` for the active `DecisionTurn`.
 * Failure cases:
 * - Missing `turn` renders the localized selection hint.
 * Side effects:
 * - Pure composition around `LegalRuleOutput`.
 */
export function RuleOutputMessage({
  turn,
}: {
  turn: DecisionTurn | null | undefined;
}) {
  if (!turn) {
    return (
      <div className="flex h-full min-h-48 items-center justify-center rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
        {resolveAppMessage("pages.assessmentWorkspace.findings.selectFindingHint")}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <LegalRuleOutput turn={turn} />
    </div>
  );
}

/**
 * Business purpose: Render the master-detail Findings view matching Figma `LCSP Data / Finding list row` (`1691:4079`) and Frame 21/40.
 * Business rules:
 * - Filters to `APPLICABLE` decision turns so non-applicable internal decisions are excluded from customer findings.
 * - Shows missing evidence distinctly on each row when `evidenceItems.length === 0`.
 * - Shows a "shown of total" count only when some decisions are hidden because they are not applicable.
 * Execution flow:
 * 1. Filter `turns` to `APPLICABLE` rules.
 * 2. Track active finding selection and render the left list + right `RuleOutputMessage`.
 * Failure cases:
 * - Empty applicable findings renders a clean `Empty` state.
 * Side effects:
 * - Local selection state only.
 */
export function FindingList({
  turns,
}: {
  turns: readonly DecisionTurn[];
}) {
  const applicableTurns = turns.filter(
    (turn) =>
      turn.record.decision.applicability ===
      RULE_DECISION_APPLICABILITIES.APPLICABLE,
  );
  const [selectedRuleId, setSelectedRuleId] = useState<string | null>(null);

  if (applicableTurns.length === 0) {
    return (
      <Empty className="rounded-xl border border-border bg-card p-8">
        <EmptyHeader>
          <EmptyTitle>
            {resolveAppMessage("pages.assessmentWorkspace.findings.emptyTitle")}
          </EmptyTitle>
          <EmptyDescription>
            {resolveAppMessage("pages.assessmentWorkspace.findings.emptyBody")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const activeTurn =
    applicableTurns.find(
      (turn) => turn.record.assessmentRuleId === selectedRuleId,
    ) ?? applicableTurns[0];

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
      <section
        aria-label={resolveAppMessage(
          "pages.assessmentWorkspace.findings.listTitle",
        )}
        className="overflow-hidden rounded-xl border border-border bg-card shadow-xs"
      >
        <div className="border-b border-border px-4 py-3">
          <h2 className="text-lg font-semibold text-foreground">
            {resolveAppMessage(
              "pages.assessmentWorkspace.findings.applicableRulesTitle",
            )}
          </h2>
        </div>

        <ul className="divide-y divide-border">
          {applicableTurns.map((turn) => {
            const isSelected =
              turn.record.assessmentRuleId ===
              activeTurn.record.assessmentRuleId;
            const evidenceCount = turn.record.decision.references.filter(
              (ref) => ref.type.toLowerCase().includes("evidence"),
            ).length;
            // Customer-facing findings list must display business rule titles, never internal ids (develop #644 invariant).
            const label =
              turn.concept?.trim() ||
              turn.record.decision.rationale ||
              resolveAppMessage(
                "pages.assessmentConversation.decision.missingRuleTitle",
              );
            const reference = turn.record.decision.rationale;
            // Only a recorded outcome is shown as one; anything else is reported as undetermined.
            const outcome =
              turn.record.decision.compliance &&
              COMPLIANCE_OUTCOME_TONES[turn.record.decision.compliance]
                ? turn.record.decision.compliance
                : null;
            const outcomeTone = outcome
              ? COMPLIANCE_OUTCOME_TONES[outcome]
              : UNDETERMINED_OUTCOME_TONE;

            return (
              <li key={turn.record.assessmentRuleId}>
                <button
                  type="button"
                  data-rule-id={turn.record.assessmentRuleId}
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() =>
                    setSelectedRuleId(turn.record.assessmentRuleId)
                  }
                  className={cn(
                    "flex w-full items-center justify-between gap-3 px-3.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                    isSelected
                      ? "bg-brand-mint/45"
                      : "hover:bg-muted/40",
                  )}
                >
                  {/* Figma row: name, legal reference, then evidence as plain text lines, with the outcome badge beside them. */}
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="line-clamp-1 text-sm font-semibold text-foreground">
                      {label}
                    </span>
                    {reference ? (
                      <span className="truncate text-[11px] text-muted-foreground">
                        {reference}
                      </span>
                    ) : null}
                    <EvidenceCountText
                      evidenceCount={evidenceCount}
                      className="text-[11px]"
                    />
                  </span>
                  <StatusBadge tone={outcomeTone} className="shrink-0">
                    {copy(`decision.outcomes.${outcome ?? "UNDETERMINED"}`)}
                  </StatusBadge>
                </button>
              </li>
            );
          })}
        </ul>
        {/* The count is shown only when non-applicable decisions are hidden from the list; otherwise it would just repeat the list length. */}
        {applicableTurns.length < turns.length ? (
          <p
            data-slot="finding-list-count"
            className="border-t border-border px-4 py-3 text-xs text-muted-foreground"
          >
            {formatAppMessage("pages.assessmentWorkspace.findings.shownOfTotal", {
              shown: applicableTurns.length.toLocaleString(appLocale),
              total: turns.length.toLocaleString(appLocale),
            })}
          </p>
        ) : null}
      </section>

      <RuleOutputMessage turn={activeTurn} />
    </div>
  );
}
