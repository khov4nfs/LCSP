import type { RuleComparison } from "@lcsp/contracts/assessment-domain";
import type { Locale } from "@lcsp/contracts/shared";
import type { MessageKey } from "@lcsp/i18n";

export type ComparisonCopy = (
  key: Extract<MessageKey, `assessment.comparison.${string}`>,
  values?: Record<string, string | number>,
) => string;

export interface ComparisonPresentation {
  copy: ComparisonCopy;
  locale: Locale;
}

export interface ComparisonLineageGroup {
  groupId: string;
  rules: RuleComparison[];
}

export interface ComparisonSelectableAssessment {
  assessmentId: string;
  name: string;
}
