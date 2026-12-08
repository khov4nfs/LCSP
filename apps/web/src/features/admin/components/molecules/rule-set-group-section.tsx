import type { MessageKey } from "@lcsp/i18n";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import type { RuleSetGroupSectionProps } from "../../types/compliance-rule-set-groups.types";
import {
  getAssessmentRuleLimits,
  ruleSetGroupAnchorId,
  ruleSetGroupText,
} from "../../utils/rule-set-group-view";
import { ComplianceRuleSetResultAssessmentRule } from "./compliance-rule-set-result-assessment-rule";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Show one main group of a Rule Set with its rules so an admin can check what customers will find under that group.
 *
 * Business rules:
 * - Group labels come from the shared taxonomy in the Admin's language. Ungrouped rules get guidance on assigning a group.
 * - The panel shows the group's read-only assessment rules.
 * - A rule shows limits only from its linked legal requirements, with repeated qualifiers shown once.
 *
 * Execution flow:
 * 1. Resolve the group's labels, or the ungrouped copy.
 * 2. Resolve the linked qualifiers from the stored requirement index and populate each rule row.
 *
 * Failure cases:
 * - An absent requirement contributes no limit. The row shows an empty-state label when no linked qualifiers are stated.
 *
 * Side effects:
 * - Rendering does not fetch or change the version.
 */
export function RuleSetGroupSection({
  groupId,
  rules,
  locale,
  limitsByRequirement,
}: RuleSetGroupSectionProps) {
  const text = ruleSetGroupText(groupId, locale);
  return (
    <Card
      id={ruleSetGroupAnchorId(groupId)}
      data-rule-group={groupId ?? "UNGROUPED"}
    >
      <CardHeader>
        <CardTitle>
          {text?.name ?? t("pages.complianceRuleSets.groups.ungrouped")}
        </CardTitle>
        <CardDescription>
          {text?.description ??
            t("pages.complianceRuleSets.groups.ungroupedHelp")}
        </CardDescription>
        <div>
          <Badge variant="secondary">
            {formatAppMessage("pages.complianceRuleSets.groups.ruleCount", {
              count: rules.length,
            })}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {/* Read limits through each rule's own requirement links to keep unrelated text out. */}
        {rules.map((rule) => (
          <ComplianceRuleSetResultAssessmentRule
            key={rule.assessmentRuleId}
            rule={rule}
            limits={getAssessmentRuleLimits(
              rule.legalRequirementIds,
              limitsByRequirement,
            )}
          />
        ))}
      </CardContent>
    </Card>
  );
}
