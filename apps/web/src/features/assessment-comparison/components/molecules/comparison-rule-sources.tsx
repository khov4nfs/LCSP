import type { ComparisonDecisionDetail } from "@lcsp/contracts/assessment-domain";
import { revealHiddenText } from "@lcsp/contracts/shared";
import { EvidenceLinkCard } from "@/features/assessment-runtime/components/molecules/evidence-link-card";
import {
  extractLegalDocumentNumber,
  formatHumanReadableLocator,
} from "@/features/assessment-runtime/utils/legal-rule-presentation";
import { resolveAppMessage } from "@/lib/i18n";
import type { ComparisonCopy } from "../../types/comparison.types";

// Use the assessment evidence card for each snapshot without adding a source action to summary-only data.
export function ComparisonEvidence({
  evidence,
  copy,
}: Pick<ComparisonDecisionDetail, "evidence"> & { copy: ComparisonCopy }) {
  if (!evidence.length) {
    return (
      <p className="text-muted-foreground">
        {copy("assessment.comparison.ruleDetails.noEvidence")}
      </p>
    );
  }
  return (
    <ul className="grid gap-2">
      {evidence.map(({ evidenceId, safeLocator, repository }, index) => (
        <li key={evidenceId} className="min-w-0">
          <EvidenceLinkCard
            index={index + 1}
            title={
              safeLocator
                ? revealHiddenText(safeLocator)
                : copy(
                    "assessment.comparison.ruleDetails.evidenceLocationUnavailable",
                  )
            }
            detail={repository ? revealHiddenText(repository) : null}
          />
        </li>
      ))}
    </ul>
  );
}

// Format the pinned address as in the result view. Internal document IDs are only used as keys.
export function ComparisonLegalBasis({
  legalReferences,
}: Pick<ComparisonDecisionDetail, "legalReferences">) {
  if (!legalReferences.length) return null;
  return (
    <ul className="grid gap-3">
      {legalReferences.map(({ documentId, documentTitle, locator }) => (
        <li
          key={JSON.stringify([documentId, locator])}
          className="border-l-2 border-brand pl-3"
        >
          <p className="text-xs font-medium text-brand-deep">
            {documentTitle
              ? revealHiddenText(documentTitle)
              : (extractLegalDocumentNumber(documentId) ??
                resolveAppMessage(
                  "pages.assessmentConversation.decision.missingLegalDocumentLabel",
                ))}
          </p>
          <p className="font-semibold">
            {revealHiddenText(formatHumanReadableLocator(locator))}
          </p>
        </li>
      ))}
    </ul>
  );
}
