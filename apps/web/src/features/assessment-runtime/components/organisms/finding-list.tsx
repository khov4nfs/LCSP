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
import { groupFindingProvisions } from "../../utils/finding-provision-groups";
import { FindingNavigatorFilters } from "../molecules/finding-navigator-filters";
import { FindingNavigatorRow } from "../molecules/finding-navigator-row";
import { FindingDetailPanel } from "./finding-detail-panel";

/** Outcome key used for a decision whose compliance is missing or not one of the recorded outcomes. */
const NOT_APPLICABLE = RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE;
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
 * - Findings group recorded decisions by the exact primary provision in the pinned rule catalog.
 * - A matching rule name or outcome displays the entire provision, with each decision's own result.
 * - The Source & evidence caller keeps its individual rule selection.
 * Execution flow:
 * 1. Group current decisions and filter the provision rows by search and recorded outcome.
 * 2. Resolve selection by member rule ID and render all decisions under the selected provision.
 * Failure cases:
 * - Empty findings renders a clean `Empty` state; a filter without a match renders an empty list while the detail keeps the last valid finding.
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
  const [selectedRuleId, setSelectedRuleId] = useState<string | null>(
    initialRuleId ?? null,
  );
  const [search, setSearch] = useState("");
  const [outcome, setOutcome] = useState(RULE_FILTER_ALL);
  const assessmentId = turns[0]?.record.assessmentId ?? "";
  const catalog = useRuleAuditCatalogQuery(assessmentId);
  // Only Findings combines rules; Source & evidence still opens a single rule's technical detail.
  const groupByProvision = !renderDetail;
  const groups = useMemo(
    () => groupFindingProvisions(turns, catalog.data, groupByProvision),
    [turns, catalog.data, groupByProvision],
  );

  if (turns.length === 0) {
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
    turn.record.decision.applicability === NOT_APPLICABLE ? NOT_APPLICABLE :
    turn.record.decision.compliance &&
    COMPLIANCE_OUTCOME_TONES[turn.record.decision.compliance]
      ? turn.record.decision.compliance
      : UNDETERMINED;
  // Customer-facing findings name the business rule, never an internal id; the rationale is the reasoning, not a title.
  const labelOf = (turn: DecisionTurn) =>
    turn.concept?.trim() ||
    resolveAppMessage("pages.assessmentConversation.decision.missingRuleTitle");
  const term = search.trim().toLocaleLowerCase();
  const visibleGroups = groups.filter((group) => {
    if (
      outcome !== RULE_FILTER_ALL &&
      !group.turns.some((turn) => outcomeOf(turn) === outcome)
    ) {
      return false;
    }
    if (!term) return true;
    return [
      ...group.turns.map(labelOf),
      group.reference ?? "",
    ].some((value) => value.toLocaleLowerCase().includes(term));
  });
  const outcomeOptions = [...new Set(turns.map(outcomeOf))].map(
    (value) => ({ value, label: copy(`decision.outcomes.${value}`) }),
  );
  const activeGroup =
    groups.find(
      (group) =>
        group.turns.some((turn) => turn.assessmentRuleId === selectedRuleId),
    ) ??
    visibleGroups[0] ??
    groups[0];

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
                groupByProvision
                  ? "pages.assessmentWorkspace.findings.provisionsWithResultsTitle"
                  : "pages.assessmentWorkspace.findings.applicableRulesTitle",
              )}
            </h2>
            <p className="text-xs text-muted-foreground">
              {resolveAppMessage(
                groupByProvision
                  ? "pages.assessmentWorkspace.findings.filterProvisionsHint"
                  : "pages.assessmentWorkspace.findings.filterFindingsHint",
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
          {visibleGroups.map((group) => {
            const firstTurn = group.turns[0]!;
            // Evidence shared by several rules belongs to the provision only once.
            const evidenceCount = new Set(
              group.turns.flatMap((turn) =>
                turn.record.decision.references.flatMap((ref) =>
                  "evidenceId" in ref ? [ref.evidenceId] : [],
                ),
              ),
            ).size;
            const outcomes = [...new Set(group.turns.map(outcomeOf))];
            const outcomeKey = outcomes[0]!;
            const names = [...new Set(group.turns.map(labelOf))].join(" · ");
            return (
              <li key={group.key}>
                <FindingNavigatorRow
                  ruleId={firstTurn.assessmentRuleId}
                  name={group.locator ?? names}
                  reference={
                    group.locator
                      ? [group.reference, names].filter(Boolean).join(" · ")
                      : group.reference
                  }
                  evidenceCount={evidenceCount}
                  outcomeLabel={
                    outcomes.length === 1
                      ? copy(`decision.outcomes.${outcomeKey}`)
                      : undefined
                  }
                  outcomeTone={
                    COMPLIANCE_OUTCOME_TONES[outcomeKey] ??
                    UNDETERMINED_OUTCOME_TONE
                  }
                  selected={group.key === activeGroup?.key}
                  onSelect={() => setSelectedRuleId(firstTurn.assessmentRuleId)}
                />
              </li>
            );
          })}
        </ul>
        {/* Count the same provision rows the customer can select. */}
        <p
          data-slot="finding-list-count"
          className="border-t border-border px-3.5 py-3 text-xs text-muted-foreground"
        >
          {formatAppMessage("pages.assessmentWorkspace.findings.shownOfTotal", {
            shown: visibleGroups.length.toLocaleString(appLocale),
            total: groups.length.toLocaleString(appLocale),
          })}
        </p>
      </section>

      {renderDetail && activeGroup ? (
        renderDetail(activeGroup.turns[0]!)
      ) : (
        <div className="min-w-0 space-y-4">
          {activeGroup?.turns.map((turn) => (
            <RuleOutputMessage key={turn.decisionId} turn={turn} />
          ))}
        </div>
      )}
    </div>
  );
}
