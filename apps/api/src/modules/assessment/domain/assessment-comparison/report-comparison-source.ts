import { RULE_DECISION_APPLICABILITIES } from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION,
  ASSESSMENT_FINAL_REPORT_V4_SCHEMA_VERSION,
  RULE_COMPARISON_VERDICTS,
} from "@lcsp/contracts/assessment-domain";
import type { AssessmentFinalReportArtifactVersioned } from "@lcsp/contracts/assessment-report";
import { canonicalJson, sha256Hex } from "../domain-ids.js";
import { reportPrimaryPin } from "../final-report-repository-pins.js";

/**
 * Business purpose: Extract the comparison inputs from a verified immutable final report.
 * Business rules:
 * - V3 and V4 contain accepted verdicts and comparable business facts. Fact identifiers and revision numbers do not define fact meaning.
 * Execution flow:
 * 1. Check the report version.
 * 2. Normalize accepted verdicts.
 * 3. Hash the sorted semantic facts and copy the pins.
 * Failure cases:
 * - Legacy V1/V2 reports return null because they lack the same comparison authority.
 * Side effects:
 * - Pure projection. The comparison never receives fact statements or original report bytes.
 */
export function projectReportComparisonSource(
  report: AssessmentFinalReportArtifactVersioned,
) {
  if (
    report.schemaVersion !== ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION &&
    report.schemaVersion !== ASSESSMENT_FINAL_REPORT_V4_SCHEMA_VERSION
  )
    return null;
  const facts = report.factIndex.map(({ kind, authority, statement }) => ({
    kind,
    authority,
    statement,
  }));
  const verdicts = new Map(
    report.ruleDetails.map(({ assessmentRuleId, decision }) => [
      assessmentRuleId,
      decision.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE
        ? RULE_COMPARISON_VERDICTS.NOT_APPLICABLE
        : decision.compliance,
    ]),
  );
  return {
    ruleSetVersionId: report.pins.ruleSetVersionId,
    ruleSetVersion: report.pins.ruleSetVersion,
    ruleSetDigest: report.pins.ruleSetDigest,
    legalSourceVersionId: report.pins.legalSourceVersionId,
    repositoryCommit: reportPrimaryPin(report).repositoryCommit,
    businessFactsDigest: sha256Hex(
      canonicalJson(facts.map(canonicalJson).sort()),
    ),
    verdicts,
  };
}
