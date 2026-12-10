import type { RuleDecisionGap } from "@lcsp/contracts/assessment";

import { copy } from "../../utils/conversation-copy";

/**
 * Business purpose: Show, under a criterion the auditor could not determine, exactly what could not be established
 * and what was checked, so the customer can judge the "insufficient evidence" result instead of trusting a bare label.
 * Business rules:
 * - The gap is the auditor's own recorded finding; it is shown as written and is never phrased as a question to the customer.
 * - The gap kind is always shown through localized business copy, never as a raw code.
 * Execution flow:
 * 1. Show the localized gap kind as the heading.
 * 2. Show the missing information, then the list of attempted checks.
 * Failure cases:
 * - None; every recorded gap has a kind, a missing-information text and at least one attempt.
 * Side effects:
 * - None; pure presentational molecule.
 */
export function CriterionGapNotice({ gap }: { gap: RuleDecisionGap }) {
  return (
    <div
      data-slot="criterion-gap-notice"
      className="mt-1 space-y-1.5 rounded-md border border-status-warning-border bg-status-warning-bg px-2.5 py-2 text-xs"
    >
      <p className="font-medium text-status-warning">
        {copy(`decision.gap.kinds.${gap.kind}`)}
      </p>
      <p className="text-foreground">
        <span className="font-medium">
          {copy("decision.gap.missingInformation")}:
        </span>{" "}
        {gap.missingInformation}
      </p>
      <div className="text-foreground">
        <p className="font-medium">{copy("decision.gap.attempts")}:</p>
        <ul className="list-disc pl-4">
          {gap.attempts.map((attempt, index) => (
            <li key={`${index}-${attempt}`}>{attempt}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
