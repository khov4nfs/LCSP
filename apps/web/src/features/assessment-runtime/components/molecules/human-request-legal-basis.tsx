import { useId } from "react";
import type { AssessmentHumanRequestView } from "@lcsp/contracts/assessment-domain";
import { copy } from "../../utils/conversation-copy";
import { OriginalLegalExcerpt } from "./original-legal-excerpt";

/**
 * Business purpose: Show the legal basis for a customer information request in both assessment views.
 * Business rules: Preserve the request's authoritative citations and exact assessment pin. Never fall back to a different library version.
 * Execution flow:
 * 1. Display the request's verified passages and links through the shared citation viewer.
 * 2. Display the localized missing-source state when the request has no citations.
 * Failure cases: Missing or unverified provenance leaves source content unavailable in the citation viewer.
 * Side effects: Renders evidence and read-only navigation. Does not change request state.
 */
export function HumanRequestLegalBasis({
  request,
  assessmentId,
}: {
  request: AssessmentHumanRequestView;
  assessmentId?: string | null;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-2"
    >
      <h3
        id={headingId}
        className="text-xs font-semibold text-foreground/85"
      >
        {copy("question.legalBasisTitle")}
      </h3>
      {request.legalCitations && request.legalCitations.length > 0 ? (
        <div className="flex flex-col gap-2.5">
          {request.legalCitations.map((citation) => (
            <OriginalLegalExcerpt
              key={`${citation.legalSourceVersionId ?? ""}::${citation.documentId}::${citation.locator}::${citation.contentSha256 ?? ""}`}
              documentTitle={citation.documentTitle}
              documentNumber={citation.documentNumber}
              locator={citation.locator}
              documentRowId={citation.documentRowId}
              assessmentId={assessmentId}
              sourceUrl={citation.sourceUrl}
              effectiveStatus={citation.effectiveStatus}
              effectiveDate={citation.effectiveDate}
              hasOriginal={citation.hasOriginal}
              rawContent={citation.rawContent}
              parentContexts={citation.parentContexts}
              contentSha256={citation.contentSha256}
              sourceSha256={citation.sourceSha256}
              legalSourceVersionId={citation.legalSourceVersionId}
              provenanceVerified={citation.provenanceVerified}
              citationRole={citation.citationRole}
              legalRequirementTitle={citation.legalRequirementTitle}
              legalRequirementTitles={citation.legalRequirementTitles}
              allowLibraryFallback={false}
            />
          ))}
        </div>
      ) : (
        <p
          data-citation-status="MISSING"
          className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground"
        >
          {copy("question.missingLegalBasis")}
        </p>
      )}
    </section>
  );
}
