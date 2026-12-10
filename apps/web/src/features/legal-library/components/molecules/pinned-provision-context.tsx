"use client";

import { useAssessmentPinnedLegalSourceChunksQuery } from "@/lib/api/legal-source-queries";
import { LoadingText } from "@/components/atoms/loading-text";
import { resolveAppMessage } from "@/lib/i18n";
import {
  formatHumanReadableLocator,
  normalizeLegalExcerptForDisplay,
} from "@/features/assessment-runtime/utils/legal-rule-presentation";

/**
 * Business purpose: Show the parent provisions that give a cited clause or point its context.
 * Business rules:
 * - Read exact ancestors from the same assessment-pinned document. Structural metadata may fill a missing parent only from the exact cited chunk and digest.
 * Execution flow:
 * 1. Resolve the cited leaf metadata when a verified digest is available.
 * 2. Render each parent in document order, preferring its own text.
 * Failure cases:
 * - Missing parents and metadata show only their headings with an unavailable message.
 * Side effects:
 * - Read-only source queries, with no changes to the assessment.
 */
export function PinnedProvisionContext({
  assessmentId,
  documentRowId,
  locator,
  contentSha256,
}: {
  assessmentId: string;
  documentRowId: string;
  locator: string;
  contentSha256?: string;
}) {
  const parts = locator.split("::");
  const leaf = useAssessmentPinnedLegalSourceChunksQuery({
    assessmentId,
    documentRowId,
    locator,
    page: 1,
    pageSize: 1,
    enabled: parts.length > 1 && Boolean(contentSha256),
  });
  // Some ingestions persist only the points. Restore structural context from the verified leaf.
  const hierarchy = contentSha256 && leaf.isSuccess
    ? leaf.data.chunks.items.find((item) =>
        item.locator === locator && item.contentSha256 === contentSha256,
      )?.hierarchy
    : undefined;
  return parts.slice(0, -1).map((part, index) => {
    const parent = parts.slice(0, index + 1).join("::");
    // Fall back to clauseHeading when clauseLeadIn is absent in point-level metadata.
    const context = part.startsWith("art-") ? hierarchy?.articleTitle
      : part.startsWith("cl-") ? (hierarchy?.clauseLeadIn || hierarchy?.clauseHeading)
      : undefined;
    return (
      <PinnedParent
        key={parent}
        assessmentId={assessmentId}
        documentRowId={documentRowId}
        locator={parent}
        label={formatHumanReadableLocator(part)}
        fallback={typeof context === "string" ? context : undefined}
        loadingContext={Boolean(contentSha256) && leaf.isPending}
      />
    );
  });
}

function PinnedParent({ assessmentId, documentRowId, locator, label, fallback, loadingContext }: {
  assessmentId: string;
  documentRowId: string;
  locator: string;
  label: string;
  fallback?: string;
  loadingContext: boolean;
}) {
  const query = useAssessmentPinnedLegalSourceChunksQuery({ assessmentId, documentRowId, locator, page: 1, pageSize: 1 });
  // The pinned endpoint can return a page even when an exact ancestor is missing.
  const chunk = query.isSuccess ? query.data.chunks.items.find((item) => item.locator === locator) : undefined;
  const content = chunk?.content || fallback;
  return (
    <section className="space-y-1 border-b pb-3">
      <p className="font-semibold">{label}</p>
      {content ? (
        <p className="whitespace-pre-wrap leading-relaxed">
          {normalizeLegalExcerptForDisplay(content)}
        </p>
      ) : query.isPending || loadingContext ? (
        <p className="text-sm text-muted-foreground" role="status">
          <LoadingText
            text={resolveAppMessage(
              "pages.assessmentConversation.decision.citationLoadingStatus",
            )}
          />
        </p>
      ) : (
        <p className="text-sm text-muted-foreground" role="status">
          {resolveAppMessage(
            "pages.assessmentConversation.decision.citationUnavailableStatus",
          )}
        </p>
      )}
    </section>
  );
}
