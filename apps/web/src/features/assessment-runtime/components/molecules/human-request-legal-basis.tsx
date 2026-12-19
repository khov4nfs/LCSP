"use client";

import { useId, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import type { AssessmentHumanRequestView } from "@lcsp/contracts/assessment-domain";
import { Badge } from "@/components/ui/badge";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { appLocale } from "@/lib/locale";
import { cn } from "@/lib/utils";
import { copy } from "../../utils/conversation-copy";
import { OriginalLegalExcerpt } from "./original-legal-excerpt";

const INLINE_CITATION_LIMIT = 2;

/**
 * Business purpose: Show the legal basis for a customer information request in both assessment views without burying the answer form under dozens of multi-rule citations.
 * Business rules: Preserve the request's authoritative citations and exact assessment pin. Never fall back to a different library version. Collapse large citation sets (> 2) by default so customer-facing forms remain immediately accessible.
 * Execution flow:
 * 1. Check whether the request has verified citations; render the localized missing-source state when empty.
 * 2. When 2 or fewer citations exist, display them inline via the shared citation viewer.
 * 3. When more than 2 citations exist, collapse them behind an accessible toggle with the total count and render inside a bounded scroll container when expanded.
 * Failure cases: Missing or unverified provenance leaves source content unavailable in the citation viewer.
 * Side effects: Local expand/collapse UI state and read-only navigation. Does not change request state.
 */
export function HumanRequestLegalBasis({
  request,
  assessmentId,
}: {
  request: AssessmentHumanRequestView;
  assessmentId?: string | null;
}) {
  const headingId = useId();
  const [expanded, setExpanded] = useState(false);
  const citations = request.legalCitations ?? [];
  const shouldCollapse = citations.length > INLINE_CITATION_LIMIT;

  // Why: Multi-rule dynamic intake questions attach 15-40 legal citations; rendering them all expanded
  // pushes the answer input thousands of pixels below the fold.
  // How: Keep <=2 citations inline, and collapse >2 citations behind a shadcn Collapsible with a bounded scroll list.
  // Invariant: Every authoritative pinned citation remains inspectable with zero provenance loss.
  const citationList = (
    <div
      className={cn(
        "flex flex-col gap-2.5",
        shouldCollapse && "max-h-96 overflow-y-auto pr-1",
      )}
    >
      {citations.map((citation) => (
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
  );

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-2 border-t border-border pt-3"
    >
      {citations.length === 0 ? (
        <>
          <h3
            id={headingId}
            className="text-xs font-semibold text-foreground/85"
          >
            {copy("question.legalBasisTitle")}
          </h3>
          <p
            data-citation-status="MISSING"
            className="rounded-lg border border-dashed border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground"
          >
            {copy("question.missingLegalBasis")}
          </p>
        </>
      ) : shouldCollapse ? (
        <Collapsible open={expanded} onOpenChange={setExpanded}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3
                id={headingId}
                className="text-xs font-semibold text-foreground/85"
              >
                {copy("question.legalBasisTitle")}
              </h3>
              <Badge variant="secondary">
                {citations.length.toLocaleString(appLocale)}
              </Badge>
            </div>
            <CollapsibleTrigger className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted">
              <span>
                {expanded
                  ? copy("question.hideLegalBasis")
                  : copy("question.showLegalBasis").replace(
                      "{count}",
                      citations.length.toLocaleString(appLocale),
                    )}
              </span>
              <ChevronDownIcon
                aria-hidden="true"
                className={cn(
                  "size-3.5 transition-transform",
                  expanded && "rotate-180",
                )}
              />
            </CollapsibleTrigger>
          </div>
          <CollapsiblePanel className="pt-2.5">
            {citationList}
          </CollapsiblePanel>
        </Collapsible>
      ) : (
        <>
          <h3
            id={headingId}
            className="text-xs font-semibold text-foreground/85"
          >
            {copy("question.legalBasisTitle")}
          </h3>
          {citationList}
        </>
      )}
    </section>
  );
}
