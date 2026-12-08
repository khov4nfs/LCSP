"use client";

import { useState } from "react";
import type { MessageKey } from "@lcsp/i18n";
import { StatusBadge } from "@/components/atoms/status-badge";
import { Button } from "@/components/ui/button";
import { useComplianceRuleSetResultQuery } from "@/lib/api/compliance-rule-set-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { DIFF_KIND_TONES } from "../../config/rule-set-diff";
import type {
  RuleSetDiffRuleDetailsProps,
  RuleSetDiffRuleRowProps,
} from "../../types/rule-set-diff";
import { getAssessmentRuleLimits } from "../../utils/rule-set-group-view";
import {
  AssessmentRuleDisclosure,
  AssessmentRuleReviewFields,
} from "./assessment-rule-disclosure";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Show the stored assessment limits and investigation goals for an expanded comparison row.
 *
 * Business rules:
 * - Use the exact version and internal rule identity supplied by the comparison, and only the rule's linked qualifiers.
 *
 * Execution flow:
 * 1. Read the version result from the shared cache or API.
 * 2. Locate the rule and present its limits and goals using the grouped review fields.
 *
 * Failure cases:
 * - A failed read offers a retry. A version without the identified rule displays an unavailable message.
 *
 * Side effects:
 * - Reads the authenticated version result; no changes are persisted.
 */
function RuleSetDiffRuleDetails({
  versionId,
  assessmentRuleId,
}: RuleSetDiffRuleDetailsProps) {
  const result = useComplianceRuleSetResultQuery(versionId, {
    refetchOnMount: false,
  });
  if (result.isPending) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("common.ui.loading")}
      </p>
    );
  }
  if (result.isError && !result.data) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 text-sm"
      >
        <p>{t("pages.complianceRuleSets.diff.ruleDetailsUnavailable")}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void result.refetch()}
        >
          {t("pages.complianceRuleSets.result.retry")}
        </Button>
      </div>
    );
  }

  const ruleSet = result.data?.ruleSet;
  const rule = ruleSet?.assessmentRules.find(
    (item) => item.assessmentRuleId === assessmentRuleId,
  );
  if (!ruleSet || !rule) {
    return (
      <p className="text-sm text-muted-foreground">
        {t("pages.complianceRuleSets.diff.ruleDetailsUnavailable")}
      </p>
    );
  }
  // Historical rules must use historical requirements. Matching by title would make that ambiguous.
  const limitsByRequirement = new Map(
    ruleSet.legalRequirements.map(({ legalRequirementId, qualifiers }) => [
      legalRequirementId,
      qualifiers,
    ]),
  );
  return (
    <AssessmentRuleReviewFields
      limits={getAssessmentRuleLimits(
        rule.legalRequirementIds,
        limitsByRequirement,
      )}
      investigationGoals={rule.investigationGoals}
    />
  );
}

/**
 * Business purpose: Show one Assessment Rule difference so an Admin can see which rule was added, removed or changed.
 *
 * Business rules:
 * - The change kind drives the badge tone (added success, removed danger, changed warning).
 * - Use business-facing rule names. Rule identifiers and content digests remain internal to comparison and list identity.
 *
 * Execution flow:
 * 1. Render the collapsed rule title with its change badge.
 * 2. On expansion, show the selected version's assessment details.
 *
 * Failure cases:
 * - A change without a version link shows the unavailable state.
 *
 * Side effects:
 * - Expansion is local and mounts the read-only detail query when needed.
 */
export function RuleSetDiffRuleRow({
  entry,
  versionId,
}: RuleSetDiffRuleRowProps) {
  const [open, setOpen] = useState(false);
  return (
    <li data-testid="diff-rule-row">
      {/* Share the grouped review disclosure and mount details only while the row is open. */}
      <AssessmentRuleDisclosure
        concept={entry.concept}
        onOpenChange={setOpen}
        badge={
          <StatusBadge
            tone={DIFF_KIND_TONES[entry.kind]}
            label={t(`pages.complianceRuleSets.diff.kind.${entry.kind}`)}
          />
        }
      >
        {open &&
          (versionId ? (
            <RuleSetDiffRuleDetails
              versionId={versionId}
              assessmentRuleId={entry.assessmentRuleId}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("pages.complianceRuleSets.diff.ruleDetailsUnavailable")}
            </p>
          ))}
      </AssessmentRuleDisclosure>
    </li>
  );
}
