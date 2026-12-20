"use client";

import { ChevronDownIcon } from "lucide-react";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
} from "@lcsp/contracts/assessment";
import {
  COMPLIANCE_RISK_LEVELS,
  RISK_ASSESSMENT_STATUSES,
  type AssessmentReportV3Presentation,
  type AssessmentReportV4Presentation,
  type ComplianceRiskLevel,
} from "@lcsp/contracts/assessment-report";
import { copy, formatReportEnum } from "../../utils/conversation-copy";
import { stripSerializedFindingReferences } from "../../utils/finding-narrative";
import {
  buildReportProvisionDetails,
  type CatalogRuleEntry,
  type ReportProvisionDetailItem,
} from "../../utils/report-rule-context";

type V3OrV4Model =
  AssessmentReportV3Presentation | AssessmentReportV4Presentation;

type FindingRiskRow = {
  nvCode: string;
  assessmentRuleId: string;
  title: string;
  riskSummary: string;
  provisionDetails: ReportProvisionDetailItem[];
  impactLevel: string | null;
  exposureLevel: string | null;
  riskLevel: ComplianceRiskLevel | null;
  riskLabel: string;
};

const SEVERITY_SORT_ORDER: Readonly<Record<string, number>> = {
  [COMPLIANCE_RISK_LEVELS.CRITICAL]: 0,
  [COMPLIANCE_RISK_LEVELS.HIGH]: 1,
  [COMPLIANCE_RISK_LEVELS.MEDIUM]: 2,
  [COMPLIANCE_RISK_LEVELS.LOW]: 3,
};

function riskBadgeClasses(level: string | null): string {
  if (level === COMPLIANCE_RISK_LEVELS.CRITICAL)
    return "border-rose-200 bg-rose-50 text-rose-800";
  if (level === COMPLIANCE_RISK_LEVELS.HIGH)
    return "border-orange-200 bg-orange-50 text-orange-800";
  if (level === COMPLIANCE_RISK_LEVELS.MEDIUM)
    return "border-amber-200 bg-amber-50 text-amber-800";
  if (level === COMPLIANCE_RISK_LEVELS.LOW)
    return "border-emerald-200 bg-emerald-50 text-emerald-800";
  return "border-border bg-muted/40 text-muted-foreground";
}

/**
 * Business purpose: Format localized compliance risk level or conservative assessment status for report badges and summary cells.
 *
 * Business rules:
 * - A compliant or inapplicable obligation displays its outcome without assigning a risk level.
 * - Explicit levels resolve via `risk.levels`; missing levels keep `risk.status` (`NOT_ASSESSED` / `UNKNOWN`) without inferring LOW risk.
 *
 * Execution flow:
 * 1. Resolve a compliant or inapplicable obligation from its recorded outcome.
 * 2. Otherwise return the localized severity or recorded risk status.
 *
 * Failure cases:
 * - Unrecognized codes safely pass through `formatReportEnum`.
 *
 * Side effects:
 * - None: pure read-only label lookup.
 */
export function formatObligationRiskLabel(
  obligation: { applicability: string; compliance: string | null },
  riskLevel: ComplianceRiskLevel | null | undefined,
  status: string | null | undefined,
): string {
  // Both report tables use the same labels for obligations that need no severity.
  if (
    obligation.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE
  ) {
    return formatReportEnum("risk.status", obligation.applicability);
  }
  if (
    obligation.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE &&
    obligation.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT
  ) {
    return copy("risk.noNonCompliance");
  }
  if (riskLevel) return formatReportEnum("risk.levels", riskLevel);
  return formatReportEnum(
    "risk.status",
    status ?? RISK_ASSESSMENT_STATUSES.NOT_ASSESSED,
  );
}

/**
 * Business purpose: Build normalized finding risk rows joining obligation titles/rationales with assessed Impact, Exposure, and resulting severity.
 *
 * Business rules:
 * - Assign deterministic `NV-01..NV-nn` cross-references matching `obligationDetails` order.
 * - Prefer `reviewedBasis.impact.rationale` / `exposure.rationale` to describe what the risk is, falling back to finding rationale when unassessed.
 * - Compliant and not-applicable obligations display their assessment outcome without assigning a severity.
 *
 * Execution flow:
 * 1. Index `model.riskAssessment.findings` by `assessmentRuleId`.
 * 2. Map each obligation detail into a display-ready `FindingRiskRow` preserving `NV-xx`.
 * 3. Sort highest-severity rows first while keeping unassessed entries deterministic by `NV` order.
 *
 * Failure cases:
 * - Missing risk scores on non-compliant or undetermined obligations keep the recorded status or default to `NOT_ASSESSED`.
 *
 * Side effects:
 * - None: pure in-memory projection.
 */
// Why: Users opening the Report tab need a clear statement of what each compliance risk is and how severe it is.
// How: Join `model.obligationDetails` with `model.riskAssessment.findings` while keeping deterministic `NV-xx` report links.
// Invariant: Missing scores never imply a low severity, and legal sources remain linked independently of prose.
function buildFindingRiskRows(
  model: V3OrV4Model,
  catalogRuleById: ReadonlyMap<string, CatalogRuleEntry>,
): FindingRiskRow[] {
  const findingByRuleId = new Map(
    model.riskAssessment.findings.map((finding) => [
      finding.assessmentRuleId,
      finding,
    ]),
  );

  const rows = model.obligationDetails.map((detail, idx) => {
    const nvCode = `NV-${String(idx + 1).padStart(2, "0")}`;
    const compliant =
      detail.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE &&
      detail.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT;
    const notApplicable =
      detail.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE;
    // Only obligations with a potential finding need risk dimensions or scoring.
    const finding =
      compliant || notApplicable
        ? undefined
        : findingByRuleId.get(detail.assessmentRuleId);
    const catalogRule = catalogRuleById.get(detail.assessmentRuleId);
    const title =
      detail.legalRequirements.map((req) => req.title).join("; ") ||
      detail.concept;
    const riskSummary =
      finding?.reviewedBasis?.impact.rationale ||
      finding?.reviewedBasis?.exposure.rationale ||
      detail.rationale ||
      detail.legalIntent;

    return {
      nvCode,
      assessmentRuleId: detail.assessmentRuleId,
      title,
      // Older reports may carry serialized citations or a closing agent tag in the rationale.
      riskSummary: stripSerializedFindingReferences(riskSummary)
        .replace(/\s*<\/rationale>\s*$/iu, "")
        .trimEnd(),
      provisionDetails: buildReportProvisionDetails(detail, catalogRule),
      impactLevel: finding?.reviewedBasis?.impact.level ?? null,
      exposureLevel: finding?.reviewedBasis?.exposure.level ?? null,
      riskLevel: finding?.riskLevel ?? null,
      riskLabel: formatObligationRiskLabel(
        detail,
        finding?.riskLevel,
        finding?.status,
      ),
    };
  });

  return [...rows].sort((a, b) => {
    const rankA = a.riskLevel ? (SEVERITY_SORT_ORDER[a.riskLevel] ?? 4) : 5;
    const rankB = b.riskLevel ? (SEVERITY_SORT_ORDER[b.riskLevel] ?? 4) : 5;
    return rankA - rankB;
  });
}

/**
 * Business purpose: Render Statutory AI Risk Predicates and the per-finding Compliance Risk Register directly in the Web Report tab without an opaque 3×3 formula grid.
 *
 * Business rules:
 * - Statutory predicates display accurate classification criteria headers and include high-risk catalogue matches when recorded.
 * - The risk register states clearly what each risk is (`title` + `riskSummary`), its Impact, Exposure, and resulting Risk severity badge.
 * - Omit the 3×3 rubric grid (`#report-risk-rubric`) from the Web Report tab so users only read concrete, actionable risk items.
 *
 * Execution flow:
 * 1. Render `#report-statutory-predicates` if `model.statutoryRiskClassification` is present.
 * 2. Build normalized `FindingRiskRow` entries and render `#report-risk-findings`.
 *
 * Failure cases:
 * - Historical or unassessed reports render conservative unassessed badges rather than failing or implying `LOW` risk.
 *
 * Side effects:
 * - None: pure presentational React component.
 */
// Why: Product feedback flagged the 3x3 rubric grid in the Report tab as confusing for end users; readers need concrete risk descriptions and severity per finding instead.
// How: Render corrected statutory predicate columns alongside `#report-risk-findings`, linking each `NV-xx` item to its detailed finding section.
// Invariant: Conservative unassessed semantics and deterministic `NV-xx` cross-references remain identical to the backend report model.
export function ReportRiskSection({
  model,
  catalogRules = [],
}: {
  model: V3OrV4Model;
  catalogRules?: ReadonlyArray<CatalogRuleEntry>;
}) {
  const statutory = model.statutoryRiskClassification;
  const catalogRuleById = new Map(
    catalogRules.map((rule) => [rule.assessmentRuleId, rule]),
  );
  const findingRows = buildFindingRiskRows(model, catalogRuleById);

  return (
    <div className="flex flex-col gap-4">
      {statutory ? (
        <div
          id="report-statutory-predicates"
          className="overflow-x-auto rounded-xl border border-border bg-card shadow-xs"
        >
          <div className="border-b border-border bg-card px-4 py-3 text-sm font-medium text-foreground">
            {copy("risk.predicatesTitle")}
          </div>
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-background text-xs font-medium text-muted-foreground">
              <tr>
                <th className="p-3">{copy("risk.predicateColumnCriterion")}</th>
                <th className="p-3">{copy("risk.predicateColumnFinding")}</th>
                <th className="p-3">{copy("risk.predicateColumnRationale")}</th>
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
              {(statutory.predicates.catalogueRows ?? []).map((row) => (
                <tr key={row.rowId} className="border-t">
                  <td className="p-3 font-medium">
                    {copy("risk.predicates.catalogueMembership")} ({row.rowId})
                  </td>
                  <td className="p-3">
                    {formatReportEnum(
                      "risk.predicateFindings",
                      row.predicate.finding,
                    )}
                  </td>
                  <td className="p-3 text-muted-foreground">
                    {row.predicate.rationale}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <div
        id="report-risk-findings"
        className="overflow-x-auto rounded-xl border border-border bg-card shadow-xs"
      >
        <div className="border-b border-border bg-card px-4 py-3 text-sm font-medium text-foreground">
          {copy("risk.findingsTableTitle")}
        </div>
        {findingRows.length > 0 ? (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-background text-xs font-medium text-muted-foreground">
              <tr>
                <th className="w-20 p-3">{copy("risk.findingsColumnCode")}</th>
                <th className="p-3">{copy("risk.findingsColumnRisk")}</th>
                <th className="w-28 p-3">
                  {copy("risk.findingsColumnImpact")}
                </th>
                <th className="w-28 p-3">
                  {copy("risk.findingsColumnExposure")}
                </th>
                <th className="w-36 p-3">{copy("risk.findingsColumnLevel")}</th>
              </tr>
            </thead>
            <tbody>
              {findingRows.map((row) => (
                <tr key={row.assessmentRuleId} className="border-t align-top">
                  <td className="p-3">
                    <a
                      href={`#finding-${row.nvCode}`}
                      className="inline-block rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-semibold hover:underline"
                    >
                      {row.nvCode}
                    </a>
                  </td>
                  <td className="p-3">
                    <div className="font-medium">{row.title}</div>
                    {row.riskSummary ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        {row.riskSummary}
                      </p>
                    ) : null}
                    {/* Render a compact "Legal source" dropdown toggle so users see what expands without stretching across the whole cell. */}
                    <details className="group/provision mt-2">
                      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring">
                        <span>{copy("risk.viewProvisionContent")}</span>
                        <ChevronDownIcon
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open/provision:rotate-180"
                        />
                      </summary>
                      <div className="mt-2 space-y-2.5 rounded-lg border border-border bg-background/60 p-3 text-xs leading-relaxed">
                        {row.provisionDetails.length > 0 ? (
                          row.provisionDetails.map((item, itemIdx) => (
                            <div
                              key={`${row.assessmentRuleId}-prov-${itemIdx}`}
                              className="space-y-1.5 border-t border-border pt-2 first:border-t-0 first:pt-0"
                            >
                              {item.documentLabel ? (
                                <p className="font-medium text-muted-foreground">
                                  {item.documentLabel}
                                </p>
                              ) : null}
                              {item.articleHeader ? (
                                <p className="font-semibold text-foreground">
                                  {item.articleHeader}
                                </p>
                              ) : null}
                              {item.clauses.map((clause, clauseIdx) => (
                                <p
                                  key={`${row.assessmentRuleId}-prov-${itemIdx}-clause-${clauseIdx}`}
                                  className="whitespace-pre-wrap text-foreground/90"
                                >
                                  {clause.label ? (
                                    <>
                                      <span className="font-medium text-foreground">
                                        {clause.label} -{" "}
                                      </span>
                                      <span>{clause.content}</span>
                                    </>
                                  ) : (
                                    <span>{clause.content}</span>
                                  )}
                                </p>
                              ))}
                            </div>
                          ))
                        ) : (
                          <p className="text-muted-foreground">
                            {copy("risk.provisionContentUnavailable")}
                          </p>
                        )}
                      </div>
                    </details>
                  </td>
                  <td className="p-3 text-xs">
                    {row.impactLevel
                      ? formatReportEnum(
                          "risk.rubricDimensions",
                          row.impactLevel,
                        )
                      : "—"}
                  </td>
                  <td className="p-3 text-xs">
                    {row.exposureLevel
                      ? formatReportEnum(
                          "risk.rubricDimensions",
                          row.exposureLevel,
                        )
                      : "—"}
                  </td>
                  <td className="p-3">
                    <span
                      className={`inline-flex rounded border px-2 py-0.5 text-xs font-semibold ${riskBadgeClasses(row.riskLevel)}`}
                    >
                      {row.riskLabel}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="p-3 text-sm text-muted-foreground">
            {copy("risk.findingsEmpty")}
          </p>
        )}
      </div>
    </div>
  );
}
