"use client";

import { Skeleton } from "@/components/ui/skeleton";
import { useLegalLibraryChunkPageQuery } from "@/lib/api/legal-source-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { normalizeLegalExcerptForDisplay } from "../../utils/legal-rule-presentation";

/**
 * Business purpose: Show the authentic verbatim legal text behind a finding as the lilac citation quote of Figma `78` (`1691:4605`), so the customer reads the original requirement rather than a paraphrase.
 * Business rules:
 * - Prefer verified text supplied by the caller. Otherwise use the legal-library chunk whose locator matches the caller's reference.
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
  verifiedText,
}: {
  documentRowId: string | null;
  locator: string;
  verifiedText?: string | null;
}) {
  const trimmedLocator = locator.trim();
  // Why: Pass the locator as `search` when falling back to library chunks so documents with >50 chunks
  // still return the target article/clause instead of missing everything past page 1.
  const chunks = useLegalLibraryChunkPageQuery({
    documentRowId: documentRowId ?? "",
    page: 1,
    pageSize: 50,
    ...(trimmedLocator ? { search: trimmedLocator } : {}),
    enabled: Boolean(documentRowId) && !verifiedText,
  });
  const target = trimmedLocator.toLowerCase();
  const compact = (value: string) =>
    value.toLowerCase().replace(/[^a-z0-9\p{L}]+/gu, "");
  const compactTarget = compact(trimmedLocator);
  const matched = chunks.data?.items?.find((item) => {
    const itemLocator = item.locator.toLowerCase();
    if (itemLocator.includes(target) || target.includes(itemLocator)) {
      return true;
    }
    const compactItem = compact(item.locator);
    return (
      Boolean(compactTarget) &&
      Boolean(compactItem) &&
      (compactItem.includes(compactTarget) || compactTarget.includes(compactItem))
    );
  });
  // Prefer API-verified bytes and normalize only the presentation of their PDF formatting.
  const text = verifiedText
    ? normalizeLegalExcerptForDisplay(verifiedText)
    : matched?.content;

  return (
    <blockquote
      data-slot="legal-excerpt-quote"
      className="relative rounded-lg bg-status-info-bg px-3 py-2.5 pl-4 text-sm text-foreground"
    >
      <span
        aria-hidden="true"
        className="absolute top-2 left-0 h-[calc(100%-1rem)] w-0.75 rounded-xs bg-status-info"
      />
      {!verifiedText && documentRowId && chunks.isPending ? (
        <div className="space-y-2" role="status">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
        </div>
      ) : text ? (
        <p className="whitespace-pre-wrap">{text}</p>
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
