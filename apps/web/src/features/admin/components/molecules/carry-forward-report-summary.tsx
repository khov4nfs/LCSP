"use client";

import type { CarryForwardReport } from "@lcsp/contracts/legal-rule-catalog";
import { Badge } from "@/components/ui/badge";
import {
  carryForwardChangeKey,
  carryForwardOutcomeKey,
  carryForwardUnmatchedKey,
  rulesNeedingAttention,
} from "../../utils/carry-forward-report";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";

/**
 * Business purpose: Show an Admin what a carry-forward did or would do, and which rules still need preparation, in business wording.
 *
 * Business rules:
 * - Counts are shown per outcome; rules that were carried or are already up to date are only counted, so the rules that still need work stay visible.
 * - Reasons use localized wording only; no status code, locator or identifier is displayed.
 *
 * Execution flow:
 * 1. Show a badge per outcome that has rules.
 * 2. List each rule that needs attention with its outcome and the reasons.
 * 3. Show how many provisions the new source added.
 *
 * Failure cases:
 * - An empty report says there are no prepared rules to carry.
 *
 * Side effects:
 * - Presentation only; nothing is sent or stored.
 */
export function CarryForwardReportSummary({
  report,
}: {
  report: CarryForwardReport;
}) {
  const attention = rulesNeedingAttention(report);
  const counts = Object.entries(report.counts).filter(([, count]) => count > 0);
  return (
    <div className="grid gap-3" data-testid="carry-forward-report">
      {report.rules.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("carryForward.noRules")}
        </p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {counts.map(([outcome, count]) => (
            <li key={outcome}>
              <Badge variant="outline">
                {t(carryForwardOutcomeKey(outcome))}: {count}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      {attention.length > 0 ? (
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">
            {t("carryForward.resultsHeading")}
          </h3>
          <ul className="divide-y rounded-lg border px-3">
            {attention.map((rule) => {
              const reasons = rule.unmatchedReason
                ? [t(carryForwardUnmatchedKey(rule.unmatchedReason))]
                : [...new Set(rule.changes.map((item) => item.change))].map(
                    (change) => t(carryForwardChangeKey(change)),
                  );
              return (
                <li
                  key={rule.legalRuleId}
                  className="grid gap-0.5 py-2 text-sm"
                >
                  <span className="font-medium">{rule.title}</span>
                  <span className="text-muted-foreground">
                    {[t(carryForwardOutcomeKey(rule.outcome)), ...reasons].join(
                      " · ",
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {report.newProvisionCount > 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("carryForward.newProvisions")}: {report.newProvisionCount}
        </p>
      ) : null}
    </div>
  );
}
