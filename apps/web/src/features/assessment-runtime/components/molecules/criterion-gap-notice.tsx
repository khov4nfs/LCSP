import type { RuleDecisionGap } from "@lcsp/contracts/assessment";

import { copy } from "../../utils/conversation-copy";
import type { FindingNarrativeContext } from "../../utils/finding-narrative";
import { FindingNarrativeText } from "./finding-narrative-text";

/**
 * Business purpose: Show, under a criterion the auditor could not determine, exactly what could not be established
 * and what was checked, so the customer can judge the "insufficient evidence" result instead of trusting a bare label.
 * Business rules:
 * - The gap is the auditor's own recorded finding; it is shown as readable customer prose and never phrased as a question to the customer.
 * - The gap kind is always shown through localized business copy, never as a raw code.
 * - When narrativeContext is provided, inline evidence citations link directly to pinned source files.
 * Execution flow:
 * 1. Show the localized gap kind as the heading.
 * 2. Show the missing information, then the list of attempted checks, hyperlinking cited evidence when provenance permits.
 * Failure cases:
 * - None; every recorded gap has a kind, a missing-information text and at least one attempt.
 * Side effects:
 * - None; pure presentational molecule.
 */
export function CriterionGapNotice({
  gap,
  narrativeContext,
  onSelectEvidence,
}: {
  gap: RuleDecisionGap;
  narrativeContext?: FindingNarrativeContext;
  onSelectEvidence?: (evidenceId: string) => void;
}) {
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
        {narrativeContext ? (
          <FindingNarrativeText
            text={gap.missingInformation}
            context={narrativeContext}
            onSelectEvidence={onSelectEvidence}
          />
        ) : (
          gap.missingInformation
        )}
      </p>
      <div className="text-foreground">
        <p className="font-medium">{copy("decision.gap.attempts")}:</p>
        <ul className="list-disc pl-4">
          {gap.attempts.map((attempt, index) => (
            <li key={`${index}-${attempt}`}>
              {narrativeContext ? (
                <FindingNarrativeText
                  text={attempt}
                  context={narrativeContext}
                  onSelectEvidence={onSelectEvidence}
                />
              ) : (
                attempt
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
