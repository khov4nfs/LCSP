"use client";

import type { ReassessmentOptions } from "@lcsp/contracts/assessment-domain";

import { FormRadioField } from "@/components/molecules/form-radio-field";
import { FormSelectField } from "@/components/molecules/form-select-field";
import { useAppLocale } from "@/components/providers/locale-provider";

import {
  REASSESSMENT_FIELDS,
  REASSESSMENT_LEGAL_VALUES,
} from "../../config/reassessment.config";
import type { ReassessmentFormValues } from "../../schemas/reassessment-form.schema";
import {
  formatReassessmentDay,
  reassessmentCopy,
} from "../../utils/reassessment-copy";

/**
 * Business purpose: Let the customer choose which version of the legal rules the new assessment is measured against.
 * Business rules:
 * - Only legal versions the server will accept are offered: the previous one, the current one (when there is one)
 *   and earlier ones that passed admission. A choice that cannot be used is shown disabled with the reason.
 * - Choosing an earlier version requires naming it, and the screen says the report will not describe today's position.
 * Execution flow:
 * 1. Build the three choices with the version names the customer recognises.
 * 2. Reveal the version picker only under the earlier-version choice.
 * Failure cases:
 * - A missing version choice is reported under the picker by the form's validation.
 * Side effects:
 * - Updates the form; nothing is sent until the customer previews.
 */
export function ReassessmentLegalField({
  options,
}: {
  options: ReassessmentOptions;
}) {
  const locale = useAppLocale();
  const hasEarlier = options.historicalRuleSets.length > 0;
  const earlierVersions = options.historicalRuleSets.map((ruleSet) => ({
    value: ruleSet.id,
    label: ruleSet.supersededAt
      ? reassessmentCopy(locale, "assessment.reassessment.legal.supersededOn", {
          version: ruleSet.version,
          date: formatReassessmentDay(locale, ruleSet.supersededAt),
        })
      : ruleSet.version,
  }));

  return (
    <FormRadioField<ReassessmentFormValues>
      name={REASSESSMENT_FIELDS.legalMode}
      id="reassessment-legal-mode"
      legendKey="assessment.reassessment.legal.heading"
      descriptionKey="assessment.reassessment.legal.description"
      options={[
        {
          value: REASSESSMENT_LEGAL_VALUES.same,
          labelKey: "assessment.reassessment.legal.same",
          description: reassessmentCopy(
            locale,
            "assessment.reassessment.legal.sameHint",
            { version: options.baseRuleSet.version },
          ),
        },
        {
          value: REASSESSMENT_LEGAL_VALUES.latest,
          labelKey: "assessment.reassessment.legal.latest",
          disabled: !options.currentRuleSet,
          description: options.currentRuleSet
            ? reassessmentCopy(
                locale,
                "assessment.reassessment.legal.latestHint",
                { version: options.currentRuleSet.version },
              )
            : reassessmentCopy(locale, "assessment.reassessment.legal.latestNone"),
        },
        {
          value: REASSESSMENT_LEGAL_VALUES.specific,
          labelKey: "assessment.reassessment.legal.specific",
          disabled: !hasEarlier,
          description: reassessmentCopy(
            locale,
            hasEarlier
              ? "assessment.reassessment.legal.specificHint"
              : "assessment.reassessment.legal.specificNone",
          ),
          content: hasEarlier ? (
            <FormSelectField<ReassessmentFormValues>
              name={REASSESSMENT_FIELDS.ruleSetVersionId}
              id="reassessment-legal-version"
              labelKey="assessment.reassessment.legal.specificLabel"
              placeholderKey="assessment.reassessment.legal.specificPlaceholder"
              options={earlierVersions}
            />
          ) : undefined,
        },
      ]}
    />
  );
}
