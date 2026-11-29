"use client";

import { useId, useState } from "react";
import Link from "next/link";
import {
  BookOpenIcon,
  ExternalLinkIcon,
  FileTextIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useLegalLibraryChunkPageQuery } from "@/lib/api/legal-source-queries";
import { copy } from "../../utils/conversation-copy";

export type RawLegalRuleViewerProps = {
  documentTitle: string;
  documentNumber: string | null;
  locator: string;
  documentRowId: string | null;
  sourceUrl: string | null;
  effectiveStatus: string | null;
  effectiveDate: string | null;
  hasOriginal: boolean;
  rawContent?: string | null;
  contentSha256?: string | null;
  sourceSha256?: string | null;
  legalSourceVersionId?: string | null;
  legalRequirementTitle?: string | null;
  criterionIds?: readonly string[];
  allowLibraryFallback?: boolean;
};

export const CITATION_VIEW_STATES = {
  LOADING: "LOADING",
  UNAVAILABLE: "UNAVAILABLE",
  PINNED: "PINNED",
  PARTIAL: "PARTIAL",
  MISSING: "MISSING",
} as const;

export type CitationViewState =
  (typeof CITATION_VIEW_STATES)[keyof typeof CITATION_VIEW_STATES];

/**
 * Business purpose: Render a reusable pinned Vietnamese legal citation and verbatim passage without fabricating or substituting sources.
 * Business rules:
 * - Uses unique per-instance IDs (`useId()`) for headings and `aria-controls` so multiple citations remain accessible.
 * - Never performs fuzzy substring locator matching (`art-20::cl-1` never matches `art-20::cl-10` or `art-20`).
 * - Prefers pinned API `rawContent` exclusively and disables active-library fallback when `rawContent` is present or `allowLibraryFallback` is false.
 * - Distinguishes `LOADING`, `UNAVAILABLE`, `PINNED`, `PARTIAL`, and `MISSING` states honestly.
 * Execution flow:
 * 1. Query chunk page only when `rawContent` is absent, `documentRowId` is present, and `allowLibraryFallback` is true.
 * 2. Match strictly by exact `item.locator === locator` and verify `contentSha256` if both are present.
 * 3. Render status badge, human-readable locator/effective metadata, verbatim passage (or honest fallback), and collapsible technical provenance.
 * Failure cases:
 * - Hash mismatch, query error, or missing excerpt never displays `PINNED`.
 * Side effects:
 * - Queries `useLegalLibraryChunkPageQuery` only when fallback is enabled and `rawContent` is absent.
 */
export function RawLegalRuleViewer({
  documentTitle,
  documentNumber,
  locator,
  documentRowId,
  sourceUrl,
  effectiveStatus,
  effectiveDate,
  hasOriginal,
  rawContent,
  contentSha256,
  sourceSha256,
  legalSourceVersionId,
  legalRequirementTitle,
  criterionIds = [],
  allowLibraryFallback = false,
}: RawLegalRuleViewerProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const headingId = useId();
  const contentId = useId();

  const shouldQueryChunks =
    Boolean(documentRowId) && !rawContent && allowLibraryFallback;

  const chunksQuery = useLegalLibraryChunkPageQuery({
    documentRowId: documentRowId ?? "",
    page: 1,
    pageSize: 50,
    enabled: shouldQueryChunks,
  });

  // Exact locator match only — never fuzzy substring match (art-20::cl-1 must not match art-20::cl-10).
  const matchedChunk = shouldQueryChunks
    ? chunksQuery.data?.items?.find((item) => item.locator === locator)
    : undefined;

  const chunkDigest =
    matchedChunk && "contentSha256" in matchedChunk
      ? (matchedChunk as { contentSha256?: string | null }).contentSha256 ?? null
      : null;
  const hasHashMismatch = Boolean(
    !rawContent &&
      matchedChunk &&
      contentSha256 &&
      chunkDigest &&
      chunkDigest !== contentSha256,
  );

  const verifiedContent =
    rawContent && rawContent.length > 0
      ? rawContent
      : !hasHashMismatch && matchedChunk?.content
        ? matchedChunk.content
        : null;

  const citationState: CitationViewState =
    shouldQueryChunks && chunksQuery.isLoading
      ? CITATION_VIEW_STATES.LOADING
      : (shouldQueryChunks && chunksQuery.isError) || hasHashMismatch
        ? CITATION_VIEW_STATES.UNAVAILABLE
        : verifiedContent
          ? CITATION_VIEW_STATES.PINNED
          : documentRowId
            ? CITATION_VIEW_STATES.PARTIAL
            : CITATION_VIEW_STATES.MISSING;

  const isLong = (verifiedContent?.length ?? 0) > 300;
  const hasTechnicalDetails = Boolean(
    contentSha256 ||
      sourceSha256 ||
      legalSourceVersionId ||
      legalRequirementTitle ||
      criterionIds.length > 0,
  );

  const statusBadgeClass =
    citationState === CITATION_VIEW_STATES.PINNED
      ? "border-status-success-border bg-status-success-bg text-status-success"
      : citationState === CITATION_VIEW_STATES.UNAVAILABLE
        ? "border-status-danger-border bg-status-danger-bg text-status-danger"
        : "border-status-warning-border bg-status-warning-bg text-status-warning";

  const statusLabelKey =
    citationState === CITATION_VIEW_STATES.PINNED
      ? "decision.citationPinnedStatus"
      : citationState === CITATION_VIEW_STATES.PARTIAL
        ? "decision.citationPartialStatus"
        : citationState === CITATION_VIEW_STATES.UNAVAILABLE
          ? "decision.citationUnavailableStatus"
          : "decision.citationMissingStatus";

  return (
    <section
      data-slot="raw-legal-rule-viewer"
      data-citation-status={citationState}
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-lg border border-border/80 bg-muted/20 p-4"
    >
      {/* Header with Title, Statutory Number, Locator, and Status */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant="outline"
            className="flex h-auto max-w-full items-center gap-1.5 py-1 whitespace-normal text-left font-medium"
          >
            <BookOpenIcon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span className="break-words">{documentTitle}</span>
          </Badge>
          {documentNumber && (
            <Badge variant="secondary" className="font-mono text-xs">
              {documentNumber}
            </Badge>
          )}
          <Badge variant="default" className="font-semibold text-xs">
            {locator}
          </Badge>
          <Badge variant="outline" className={cn("text-xs", statusBadgeClass)}>
            {copy(statusLabelKey)}
          </Badge>
        </div>

        {/* Legal Effect Status */}
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {effectiveStatus && (
            <span className="flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
              <ShieldCheckIcon className="size-3.5" aria-hidden="true" />
              {effectiveStatus}
            </span>
          )}
          {effectiveDate && <span>· {effectiveDate}</span>}
        </div>
      </div>

      {/* Verbatim Content Box */}
      <div className="relative rounded-md border-l-4 border-primary bg-card/80 p-3.5 font-serif text-sm leading-relaxed text-foreground shadow-xs">
        <h4 id={headingId} className="sr-only">
          {copy("decision.rawLegalRule")}
        </h4>

        {citationState === CITATION_VIEW_STATES.LOADING ? (
          <div className="space-y-2" role="status" aria-label={copy("decision.citationLoadingBody")}>
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-4/6" />
          </div>
        ) : verifiedContent ? (
          <div
            id={contentId}
            className={cn(
              "whitespace-pre-wrap font-sans text-sm",
              !isExpanded && isLong && "line-clamp-4 overflow-hidden",
            )}
          >
            {verifiedContent}
          </div>
        ) : (
          <p className="font-sans text-sm italic text-muted-foreground">
            {copy(
              citationState === CITATION_VIEW_STATES.PARTIAL
                ? "decision.partialLegalCitationBody"
                : citationState === CITATION_VIEW_STATES.UNAVAILABLE
                  ? "decision.citationUnavailableStatus"
                  : "decision.missingLegalCitationBody",
            )}
          </p>
        )}

        {isLong && verifiedContent && (
          <div className="mt-2 flex justify-end">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={isExpanded}
              aria-controls={contentId}
              onClick={() => setIsExpanded((prev) => !prev)}
              className="h-7 text-xs font-medium text-primary hover:text-primary/80"
            >
              {isExpanded ? (
                <>
                  <ChevronUpIcon className="mr-1 size-3.5" aria-hidden="true" />
                  {copy("decision.rawLegalRuleCollapse")}
                </>
              ) : (
                <>
                  <ChevronDownIcon className="mr-1 size-3.5" aria-hidden="true" />
                  {copy("decision.rawLegalRuleExpand")}
                </>
              )}
            </Button>
          </div>
        )}
      </div>

      {/* Technical Provenance & External Actions */}
      <div className="flex flex-col gap-2 pt-1 text-xs">
        {hasTechnicalDetails ? (
          <details className="rounded-md border border-border/60 bg-background/60 px-3 py-1.5 text-muted-foreground">
            <summary className="cursor-pointer font-medium text-foreground/80 select-none">
              {copy("decision.technicalProvenanceLabel")}
            </summary>
            <div className="mt-1.5 space-y-1 font-mono text-[11px] break-all">
              {legalRequirementTitle ? <div>{legalRequirementTitle}</div> : null}
              {criterionIds.length > 0 ? (
                <div>criteria: {criterionIds.join(", ")}</div>
              ) : null}
              {legalSourceVersionId ? (
                <div>versionId: {legalSourceVersionId}</div>
              ) : null}
              {contentSha256 ? <div>contentSha256: {contentSha256}</div> : null}
              {sourceSha256 ? <div>sourceSha256: {sourceSha256}</div> : null}
            </div>
          </details>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          {documentRowId && (
            <Link
              href={`/laws/${encodeURIComponent(documentRowId)}`}
              className={cn(
                buttonVariants({ variant: "outline", size: "sm" }),
                "h-8 gap-1.5 text-xs",
              )}
            >
              <BookOpenIcon className="size-3.5" aria-hidden="true" />
              <span>{copy("decision.viewOriginalDocument")}</span>
            </Link>
          )}
          {documentRowId && hasOriginal && (
            <Link
              href={`/laws/${encodeURIComponent(documentRowId)}/file`}
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "h-8 gap-1.5 text-xs text-muted-foreground hover:text-foreground",
              )}
            >
              <FileTextIcon className="size-3.5" aria-hidden="true" />
              <span>{copy("decision.viewOriginalFile")}</span>
            </Link>
          )}
          {sourceUrl && (
            <a
              href={sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "h-8 gap-1.5 text-xs text-muted-foreground hover:text-foreground",
              )}
            >
              <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
              <span>{copy("decision.viewInLegalLibrary")}</span>
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
