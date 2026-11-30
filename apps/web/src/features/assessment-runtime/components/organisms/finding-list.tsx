"use client";

import { useMemo, useState, type ReactNode } from "react";
import { RULE_DECISION_APPLICABILITIES } from "@lcsp/contracts/assessment";

import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { useRuleAuditCatalogQuery } from "@/lib/api/rule-audit-queries";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";

import {
  COMPLIANCE_OUTCOME_TONES,
  UNDETERMINED_OUTCOME_TONE,
} from "../../config/finding-outcome.config";
import { RULE_FILTER_ALL } from "../../config/rule-selection.config";
import type { DecisionTurn } from "../../types/conversation.types";
import { copy } from "../../utils/conversation-copy";
import { legalReferenceLabels } from "../../utils/rule-selection";
import { FindingNavigatorFilters } from "../molecules/finding-navigator-filters";
import { FindingNavigatorRow } from "../molecules/finding-navigator-row";
import { FindingDetailPanel } from "./finding-detail-panel";

/** Outcome key used for a decision whose compliance is missing or not one of the recorded outcomes. */
const UNDETERMINED = "UNDETERMINED";

/**
 * Business purpose: Render a single selected finding's outcome, rationale, legal citation, and evidence as the Figma `78` detail panel.
 * Business rules:
 * - Preserves authentic legal citations, outcome rationale, and missing-evidence indicators without inventing content.
 * Execution flow:
 * 1. Render `FindingDetailPanel` for the active `DecisionTurn`.
 * Failure cases:
 * - Missing `turn` renders the localized selection hint.
 * Side effects:
 * - Pure composition around `FindingDetailPanel`.
 */
export function RuleOutputMessage({
  turn,
}: {
  turn: DecisionTurn | null | undefined;
}) {
  if (!turn) {
    return (
      <div className="flex h-full min-h-48 items-center justify-center rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
        {resolveAppMessage(
          "pages.assessmentWorkspace.findings.selectFindingHint",
        )}
      </div>
    );
  }

  return <FindingDetailPanel turn={turn} />;
}

/**
 * Business purpose: Render the master-detail Findings view of Figma `78` (`Findings navigator` `1691:4545` and `Selected finding` `1691:4597`).
 * Business rules:
 * - Filters to `APPLICABLE` decision turns so non-applicable internal decisions are excluded from customer findings.
 * - Search and outcome filters only change which findings are listed; the legal reference comes from the pinned rule catalog and is never taken from the rationale.
 * - Shows missing evidence distinctly on each row when there are no evidence references.
 * - Shows a "shown of total" count only when some decisions are hidden because they are not applicable.
 * Execution flow:
 * 1. Filter `turns` to `APPLICABLE` rules, then by the search text and outcome.
 * 2. Track the selected finding (optionally preselected by `initialRuleId`) and render the navigator beside `RuleOutputMessage`, or beside the caller's own detail (Source & evidence).
 * Failure cases:
 * - Empty applicable findings renders a clean `Empty` state; a filter without a match renders an empty list while the detail keeps the last valid finding.
 * Side effects:
 * - Local selection and filter state only; reads the cached rule catalog.
 */
export function FindingList({
  turns,
  initialRuleId,
  renderDetail,
}: {
  turns: readonly DecisionTurn[];
  initialRuleId?: string | null;
  /** Detail card shown beside the navigator; defaults to the finding result detail (Figma 78), Source & evidence passes its own (Figma 22). */
  renderDetail?: (turn: DecisionTurn) => ReactNode;
}) {
  const applicableTurns = turns.filter(
    (turn) =>
      turn.record.decision.applicability ===
      RULE_DECISION_APPLICABILITIES.APPLICABLE,
  );
  const [selectedRuleId, setSelectedRuleId] = useState<string | null>(
    initialRuleId ?? null,
  );
  const [search, setSearch] = useState("");
  const [outcome, setOutcome] = useState(RULE_FILTER_ALL);
  const assessmentId = applicableTurns[0]?.record.assessmentId ?? "";
  const catalog = useRuleAuditCatalogQuery(assessmentId);
  const referenceByRule = useMemo(
    () =>
      new Map(
        (catalog.data?.rules ?? []).map((rule) => [
          rule.assessmentRuleId,
          legalReferenceLabels(rule).join("; "),
        ]),
      ),
    [catalog.data],
  );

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

  /** Only a recorded outcome is shown as one; anything else is reported as undetermined. */
  const outcomeOf = (turn: DecisionTurn): string =>
    turn.record.decision.compliance &&
    COMPLIANCE_OUTCOME_TONES[turn.record.decision.compliance]
      ? turn.record.decision.compliance
      : UNDETERMINED;
  // Customer-facing findings name the business rule, never an internal id; the rationale is the reasoning, not a title.
  const labelOf = (turn: DecisionTurn) =>
    turn.concept?.trim() ||
    resolveAppMessage("pages.assessmentConversation.decision.missingRuleTitle");
  const term = search.trim().toLocaleLowerCase();
  const visibleTurns = applicableTurns.filter((turn) => {
    if (outcome !== RULE_FILTER_ALL && outcomeOf(turn) !== outcome)
      return false;
    if (!term) return true;
    return [
      labelOf(turn),
      referenceByRule.get(turn.record.assessmentRuleId) ?? "",
    ].some((value) => value.toLocaleLowerCase().includes(term));
  });
  const outcomeOptions = [...new Set(applicableTurns.map(outcomeOf))].map(
    (value) => ({ value, label: copy(`decision.outcomes.${value}`) }),
  );
  const activeTurn =
    applicableTurns.find(
      (turn) => turn.record.assessmentRuleId === selectedRuleId,
    ) ??
    visibleTurns[0] ??
    applicableTurns[0];

  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,394px)_minmax(0,1fr)]">
      <section
        aria-label={resolveAppMessage(
          "pages.assessmentWorkspace.findings.listTitle",
        )}
        className="overflow-hidden rounded-xl border border-border bg-card shadow-xs"
      >
        <div className="space-y-3 px-3.5 pt-3.5 pb-3">
          <div>
            <h2 className="text-lg font-semibold text-foreground">
              {resolveAppMessage(
                "pages.assessmentWorkspace.findings.applicableRulesTitle",
              )}
            </h2>
            <p className="text-xs text-muted-foreground">
              {resolveAppMessage(
                "pages.assessmentWorkspace.findings.filterFindingsHint",
              )}
            </p>
          </div>
          <FindingNavigatorFilters
            search={search}
            outcome={outcome}
            outcomeOptions={outcomeOptions}
            onSearchChange={setSearch}
            onOutcomeChange={setOutcome}
          />
        </div>

        <ul className="divide-y divide-border border-t border-border">
          {visibleTurns.map((turn) => {
            const evidenceCount = turn.record.decision.references.filter(
              (ref) => ref.type.toLowerCase().includes("evidence"),
            ).length;
            const outcomeKey = outcomeOf(turn);
            return (
              <li key={turn.record.assessmentRuleId}>
                <FindingNavigatorRow
                  ruleId={turn.record.assessmentRuleId}
                  name={labelOf(turn)}
                  reference={referenceByRule.get(turn.record.assessmentRuleId)}
                  evidenceCount={evidenceCount}
                  outcomeLabel={copy(`decision.outcomes.${outcomeKey}`)}
                  outcomeTone={
                    COMPLIANCE_OUTCOME_TONES[outcomeKey] ??
                    UNDETERMINED_OUTCOME_TONE
                  }
                  selected={
                    turn.record.assessmentRuleId ===
                    activeTurn.record.assessmentRuleId
                  }
                  onSelect={() =>
                    setSelectedRuleId(turn.record.assessmentRuleId)
                  }
                />
              </li>
            );
          })}
        </ul>
        {/* The footer reports how many findings the list shows out of all recorded decisions. */}
        <p
          data-slot="finding-list-count"
          className="border-t border-border px-3.5 py-3 text-xs text-muted-foreground"
        >
          {formatAppMessage("pages.assessmentWorkspace.findings.shownOfTotal", {
            shown: visibleTurns.length.toLocaleString(appLocale),
            total: applicableTurns.length.toLocaleString(appLocale),
          })}
        </p>
      </section>

      {renderDetail ? (
        renderDetail(activeTurn)
      ) : (
        <RuleOutputMessage turn={activeTurn} />
      )}
    </div>
  );
}
