/**
 * Prints the static HTML of `SelectableRuleList` for the LCSP-426 isolated capture (matrix row R150).
 * The component is not mounted by any production page, so the Playwright spec injects this markup into a
 * page that already loads the app stylesheets. Run: node --import tsx tests/support/render-selectable-rule-list.tsx
 */
import { renderToStaticMarkup } from "react-dom/server";
import { RULE_AUDIT_PROGRESS_STATES } from "@lcsp/contracts/assessment-domain";

import { PREVIOUS_RESULT_KINDS } from "../../src/features/assessment-runtime/config/rule-selection.config.ts";
import { SelectableRuleList } from "../../src/features/assessment-runtime/components/organisms/selectable-rule-list.tsx";
import { setAppLocale } from "../../src/lib/locale.ts";

setAppLocale("en");
process.stdout.write(
  renderToStaticMarkup(
    <SelectableRuleList
      rules={[
        {
          assessmentRuleId: "rule-1",
          concept: "Account-log retention",
          legalReference: "Decree 147 · Art. 27(2)(b)",
          progress: RULE_AUDIT_PROGRESS_STATES.NOT_SELECTED,
          previousResult: PREVIOUS_RESULT_KINDS.NOT_REQUESTED,
          evidenceCount: 2,
        },
        {
          assessmentRuleId: "rule-2",
          concept: "Account verification",
          legalReference: "Decree 147 · Art. 27(3)(b)",
          progress: RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
          previousResult: PREVIOUS_RESULT_KINDS.NON_COMPLIANT,
          evidenceCount: 0,
          decisionId: "dec-2",
        },
        {
          assessmentRuleId: "rule-3",
          concept: "Removal requests",
          legalReference: "Decree 147 · Art. 27(4)",
          progress: RULE_AUDIT_PROGRESS_STATES.WAITING_FOR_CUSTOMER,
          previousResult: PREVIOUS_RESULT_KINDS.NEEDS_INFORMATION,
          evidenceCount: 3,
        },
      ]}
      selectedIds={["rule-1"]}
      onToggleRule={() => {}}
    />,
  ),
);
