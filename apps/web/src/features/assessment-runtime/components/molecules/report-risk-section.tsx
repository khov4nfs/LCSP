"use client";

import {
  COMPLIANCE_RISK_LEVELS,
  LCSP_AUTOMATIC_RISK_RUBRIC,
  RISK_DIMENSION_LEVELS,
  type AssessmentReportV3Presentation,
  type AssessmentReportV4Presentation,
} from "@lcsp/contracts/assessment-report";
import { copy, formatReportEnum } from "../../utils/conversation-copy";

type V3OrV4Model =
  | AssessmentReportV3Presentation
  | AssessmentReportV4Presentation;

function riskCellClasses(level: string): string {
  if (level === COMPLIANCE_RISK_LEVELS.CRITICAL)
    return "bg-rose-50 font-semibold text-rose-800";
  if (level === COMPLIANCE_RISK_LEVELS.HIGH)
    return "bg-orange-50 font-semibold text-orange-800";
  if (level === COMPLIANCE_RISK_LEVELS.MEDIUM)
    return "bg-amber-50 font-semibold text-amber-800";
  return "bg-emerald-50 font-semibold text-emerald-800";
}

/**
 * Business purpose: Render the dynamic template's Statutory AI Risk Predicates and LCSP 3x3 Compliance Risk Rubric alongside executive risk totals.
 *
 * Business rules:
 * - Preserve conservative unknown/not-assessed labeling and never imply LOW risk when assessments are incomplete.
 * - Display Statutory AI Predicates (`isAiSystem`, `mediumRiskCondition`, `mediumRiskExclusion`) and matched catalogue items when recorded.
 * - Render the canonical 3x3 Impact x Exposure rubric table directly from `@lcsp/contracts` constants.
 *
 * Execution flow:
 * 1. Render statutory classification predicates table if `model.statutoryRiskClassification` is present.
 * 2. Render the LCSP 3x3 matrix mapping Exposure rows against Impact columns using localized contract labels.
 *
 * Failure cases:
 * - Omitted statutory snapshots safely skip only the predicates breakdown while preserving the executive rubric reference.
 *
 * Side effects:
 * - None: pure presentational React component.
 */
// Why: Align Web V3/V4 report tab with the PDF Dynamic Legal Report Template sections IV and V so web and PDF views convey identical methodology and statutory predicate determinations.
// How: Derive rows directly from LCSP_AUTOMATIC_RISK_RUBRIC.matrix and validated statutoryRiskClassification predicates, using formatReportEnum for locale safety.
// Invariant: No raw enum constants or unescaped HTML appear in visible report copy.
export function ReportRiskSection({ model }: { model: V3OrV4Model }) {
  const statutory = model.statutoryRiskClassification;
  const exposures = [
    RISK_DIMENSION_LEVELS.HIGH,
    RISK_DIMENSION_LEVELS.MEDIUM,
    RISK_DIMENSION_LEVELS.LOW,
  ] as const;
  const impacts = [
    RISK_DIMENSION_LEVELS.LOW,
    RISK_DIMENSION_LEVELS.MEDIUM,
    RISK_DIMENSION_LEVELS.HIGH,
  ] as const;

  return (
    <div className="flex flex-col gap-4">
      {statutory ? (
        <div
          id="report-statutory-predicates"
          className="overflow-x-auto rounded-md border"
        >
          <div className="border-b bg-muted/30 px-3 py-2 text-sm font-medium">
            {copy("risk.predicatesTitle")}
          </div>
          <table className="w-full text-left text-sm">
            <thead className="bg-muted/20">
              <tr>
                <th className="p-3">{copy("labels.obligations")}</th>
                <th className="p-3">{copy("labels.compliance")}</th>
                <th className="p-3">{copy("labels.rationale")}</th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ["isAiSystem", statutory.predicates.isAiSystem],
                  [
                    "mediumRiskCondition",
                    statutory.predicates.mediumRiskCondition,
                  ],
                  [
                    "mediumRiskExclusion",
                    statutory.predicates.mediumRiskExclusion,
                  ],
                ] as const
              ).map(([key, predicate]) => (
                <tr key={key} className="border-t">
                  <td className="p-3 font-medium">
                    {copy(`risk.predicates.${key}`)}
                  </td>
                  <td className="p-3">
                    {formatReportEnum(
                      "risk.predicateFindings",
                      predicate.finding,
                    )}
                  </td>
                  <td className="p-3 text-muted-foreground">
                    {predicate.rationale}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <div id="report-risk-rubric" className="overflow-x-auto rounded-md border">
        <div className="border-b bg-muted/30 px-3 py-2">
          <div className="text-sm font-medium">{copy("risk.rubricTitle")}</div>
          <p className="text-xs text-muted-foreground">
            {copy("risk.rubricIntro")}
          </p>
        </div>
        <table className="w-full text-center text-xs">
          <thead className="bg-muted/20">
            <tr>
              <th className="p-2 text-left">
                {copy("risk.rubricExposure")} \ {copy("risk.rubricImpact")}
              </th>
              {impacts.map((imp) => (
                <th key={imp} className="p-2">
                  {formatReportEnum("risk.rubricDimensions", imp)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {exposures.map((exp) => (
              <tr key={exp} className="border-t">
                <td className="bg-muted/10 p-2 text-left font-medium">
                  {formatReportEnum("risk.rubricDimensions", exp)}
                </td>
                {impacts.map((imp) => {
                  const cellLevel = LCSP_AUTOMATIC_RISK_RUBRIC.matrix[imp][exp];
                  return (
                    <td key={imp} className={`p-2 ${riskCellClasses(cellLevel)}`}>
                      {formatReportEnum("risk.levels", cellLevel)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
