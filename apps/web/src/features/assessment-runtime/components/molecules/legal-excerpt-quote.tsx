"use client";

import { Skeleton } from "@/components/ui/skeleton";
import { useLegalLibraryChunkPageQuery } from "@/lib/api/legal-source-queries";
import { resolveAppMessage } from "@/lib/i18n";

/**
 * Business purpose: Show the authentic verbatim legal text behind a finding as the lilac citation quote of Figma `78` (`1691:4605`), so the customer reads the original requirement rather than a paraphrase.
 * Business rules:
 * - The text is the legal-library chunk whose locator matches the rule's locator; it is never summarised or invented.
 * - Without a document row or a matching chunk the quote states that the original text is unavailable.
 * Execution flow:
 * 1. Query the first chunk page of the legal document when a document row is known.
 * 2. Pick the chunk whose locator contains, or is contained in, the rule's locator.
 * 3. Render the text with the citation rail, a skeleton while loading, or the unavailable notice.
 * Failure cases:
 * - A failed or empty chunk page renders the unavailable notice; no legal text is fabricated.
 * Side effects:
 * - Reads the cached legal-library chunk query; no mutation.
 */
export function LegalExcerptQuote({
  documentRowId,
  locator,
}: {
  documentRowId: string | null;
  locator: string;
}) {
  const chunks = useLegalLibraryChunkPageQuery({
    documentRowId: documentRowId ?? "",
    page: 1,
    pageSize: 50,
    enabled: Boolean(documentRowId),
  });
  const target = locator.toLowerCase();
  const matched = chunks.data?.items?.find((item) => {
    const itemLocator = item.locator.toLowerCase();
    return itemLocator.includes(target) || target.includes(itemLocator);
  });

  return (
    <blockquote
      data-slot="legal-excerpt-quote"
      className="relative rounded-lg bg-status-info-bg px-3 py-2.5 pl-4 text-sm text-foreground"
    >
      <span
        aria-hidden="true"
        className="absolute top-2 left-0 h-[calc(100%-1rem)] w-0.75 rounded-xs bg-status-info"
      />
      {documentRowId && chunks.isPending ? (
        <div className="space-y-2" role="status">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
        </div>
      ) : matched?.content ? (
        <p className="whitespace-pre-wrap">{matched.content}</p>
      ) : (
        <p className="text-muted-foreground italic">
          {resolveAppMessage(
            "pages.assessmentWorkspace.findings.detailExcerptUnavailable",
          )}
        </p>
      )}
    </blockquote>
  );
}
