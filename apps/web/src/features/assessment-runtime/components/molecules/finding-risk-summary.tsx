import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  type RuleDecision,
} from "@lcsp/contracts/assessment";
import {
  COMPLIANCE_RISK_LEVELS,
  LCSP_AUTOMATIC_RISK_RUBRIC,
} from "@lcsp/contracts/assessment-report";
import { revealHiddenText } from "@lcsp/contracts/shared";

import {
  StatusBadge,
  STATUS_BADGE_TONES,
  type StatusBadgeTone,
} from "@/components/atoms/status-badge";

import { copy } from "../../utils/conversation-copy";
import type { FindingNarrativeContext } from "../../utils/finding-narrative";
import { FindingNarrativeText } from "./finding-narrative-text";

/**
 * Business purpose: Map a canonical risk severity level to a semantic StatusBadge tone.
 * Business rules:
 * - High/Critical risks map to danger, Medium to warning, Low to success, and unassessed/unknown to muted.
 * Execution flow:
 * 1. Match level against known severity tokens.
 * 2. Return the corresponding StatusBadge tone.
 * Failure cases:
 * - Unknown or missing levels default to muted so no severity is misrepresented as safe.
 * Side effects:
 * - None; pure mapping helper.
 */
function riskLevelTone(level: string | null | undefined): StatusBadgeTone {
  switch (level) {
    case COMPLIANCE_RISK_LEVELS.CRITICAL:
    case COMPLIANCE_RISK_LEVELS.HIGH:
      return STATUS_BADGE_TONES.danger;
    case COMPLIANCE_RISK_LEVELS.MEDIUM:
      return STATUS_BADGE_TONES.warning;
    case COMPLIANCE_RISK_LEVELS.LOW:
      return STATUS_BADGE_TONES.success;
    default:
      return STATUS_BADGE_TONES.muted;
  }
}

/**
 * Business purpose: Show how severe a confirmed non-compliance is, with separated impact and exposure header badges and line-broken reasoning.
 * Business rules:
 * - Only a non-compliant decision has a risk level; other outcomes show nothing.
 * - The level comes from the fixed rubric, never from the model; a decision recorded without a basis shows "not assessed".
 * - Impact and exposure labels with their severity badges are visually separated from their rationale paragraph on the line below for scannability.
 * Execution flow:
 * 1. Skip decisions that are not non-compliant.
 * 2. Resolve the overall rubric level and render it with a semantic StatusBadge.
 * 3. Render each dimension (impact, exposure) as a distinct sub-card with its header badge above its rationale paragraph.
 * Failure cases:
 * - Historical decisions without a risk basis are labelled as not assessed rather than as low risk.
 * Side effects:
 * - None; pure presentational molecule.
 */
export function FindingRiskSummary({
  decision,
  formatRationale,
  narrativeContext,
  onSelectEvidence,
}: {
  decision: RuleDecision;
  formatRationale?: (text: string) => string;
  narrativeContext?: FindingNarrativeContext;
  onSelectEvidence?: (evidenceId: string) => void;
}) {
  if (
    decision.applicability !== RULE_DECISION_APPLICABILITIES.APPLICABLE ||
    decision.compliance !== RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT
  ) {
    return null;
  }
  const basis = decision.riskBasis;
  const overallLevel = basis
    ? LCSP_AUTOMATIC_RISK_RUBRIC.matrix[basis.impact.level][
        basis.exposure.level
      ]
    : null;
  const overallLabel = overallLevel
    ? copy(`report.risk.levels.${overallLevel}`)
    : copy("report.risk.status.NOT_ASSESSED");

  return (
    <div
      data-slot="finding-risk-summary"
      className="space-y-2.5 rounded-lg border border-border bg-muted/60 p-3 text-xs"
    >
      {/* Rationale: Separate overall risk severity badge cleanly from dimension cards below. */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 pb-2">
        <span className="text-sm font-semibold text-foreground">
          {copy("report.risk.findingLevel")}:
        </span>
        <StatusBadge tone={riskLevelTone(overallLevel)} showDot>
          {overallLabel}
        </StatusBadge>
      </div>
      {basis ? (
        <div className="grid gap-2">
          {(["impact", "exposure"] as const).map((dimension) => {
            const rawRationale = basis[dimension].rationale;
            const displayRationale = formatRationale
              ? formatRationale(rawRationale)
              : rawRationale;
            return (
              <div
                key={dimension}
                className="space-y-1.5 rounded-md border border-border/60 bg-background/85 px-3 py-2.5"
              >
                {/* Rationale: Keep dimension name and level badge on its own top row above the rationale text. */}
                <div
                  data-slot="finding-risk-dimension"
                  data-dimension={dimension}
                  className="flex flex-wrap items-center gap-2"
                >
                  <span className="text-xs font-semibold text-foreground">
                    {copy(`report.risk.${dimension}`)}:
                  </span>
                  <StatusBadge
                    tone={riskLevelTone(basis[dimension].level)}
                    showDot
                  >
                    {copy(`report.risk.levels.${basis[dimension].level}`)}
                  </StatusBadge>
                </div>
                <p className="text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
                  {narrativeContext ? (
                    <FindingNarrativeText
                      text={rawRationale}
                      context={narrativeContext}
                      onSelectEvidence={onSelectEvidence}
                    />
                  ) : (
                    revealHiddenText(displayRationale)
                  )}
                </p>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
