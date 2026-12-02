"use client";

import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { isIdOrSha } from "../../utils/legal-rule-formatter";

type Requirement = { legalRequirementId: string; qualifiers?: readonly string[] };
type Rule = { assessmentRuleId?: string; legalRequirementIds?: readonly string[]; investigationGoals?: readonly string[] };

/**
 * Business purpose: Show only human-readable investigation context for an Assessment Rule.
 * Business rules:
 * - Qualifiers come exclusively from explicitly linked legal requirements.
 * - Investigation goals come from the rule itself; canonical action and criteria are not display fields.
 * Execution flow:
 * 1. Resolve linked requirements, filter technical metadata and deduplicate display text.
 * Failure cases:
 * - Missing historical bindings produce no qualifiers rather than guessing the parent.
 * Side effects:
 * - Read-only projection; canonical legal and assessment artifacts are unchanged.
 */
export function projectAssessmentRuleDetails(requirements: readonly Requirement[], rule: Rule) {
  const ids = [...requirements.map((item) => item.legalRequirementId), rule.assessmentRuleId ?? ""];
  const readable = (values: readonly string[]) => [...new Set(values.map((value) => value.trim()).filter((value) =>
    value && !isIdOrSha(value) &&
    !/(?:sha256|sha1|md5)\s*:|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{32,}\b|(?:LegalRequirement|AssessmentRule|Applicability mode|Applicability logic|Operative proposition\s*\d+|Operative source|Source binding|Content hash)\s*[:{]/i.test(value) &&
    !ids.some((id) => id && value.includes(id)),
  ))].map((value) => value.replace(/\p{L}/u, (letter) => letter.toLocaleUpperCase()));
  return {
    qualifiers: readable(requirements.filter((item) => rule.legalRequirementIds?.includes(item.legalRequirementId)).flatMap((item) => item.qualifiers ?? [])),
    investigationGoals: readable(rule.investigationGoals ?? []),
  };
}

export function AssessmentRuleDetails({ details }: { details: ReturnType<typeof projectAssessmentRuleDetails> }) {
  return (
    <div className="min-w-0 space-y-3 text-sm leading-relaxed" data-testid="assessment-rule-details">
      {(["qualifiers", "investigationGoals"] as const).map((key) => (
        <div key={key} className="space-y-1">
          <h4 className="font-medium text-foreground">{t(key)}</h4>
          {details[key].length ? (
            <ul className="list-disc space-y-1 pl-5 text-foreground/90">
              {details[key].map((item) => <li key={item} className="wrap-break-word">{item}</li>)}
            </ul>
          ) : <p className="text-muted-foreground">—</p>}
        </div>
      ))}
    </div>
  );
}
