import type {
  AssessmentComparison,
  RuleComparison,
} from "@lcsp/contracts/assessment-domain";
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

// Carry the exact artifact pins through the disclosure so both columns use the same sources as the summary.
export type ComparisonReportPair = Pick<
  AssessmentComparison,
  "base" | "target"
>;

// Navigation stays independent of the report queries so switching rules preserves the open groups.
export interface ComparisonRuleSelection {
  selectedRuleKey: string | null;
  onSelectRule: (key: string | null) => void;
}

export interface ComparisonCatalogBucket {
  group: string | null;
  rows: RuleComparison[];
  lineageGroups: ComparisonLineageGroup[];
}

export interface ComparisonSelectableAssessment {
  assessmentId: string;
  name: string;
}
