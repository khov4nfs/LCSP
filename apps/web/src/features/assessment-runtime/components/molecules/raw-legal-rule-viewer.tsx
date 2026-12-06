"use client";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useLegalLibraryChunkPageQuery } from "@/lib/api/legal-source-queries";
import { cn } from "@/lib/utils";
import {
  CITATION_ROLES,
  type CitationRole,
  type HumanRequestLegalCitationParent,
} from "@lcsp/contracts/assessment-domain";
import {
  BookOpenIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ExternalLinkIcon,
  FileTextIcon,
  ShieldCheckIcon,
} from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { copy } from "../../utils/conversation-copy";
import { formatLegalEffectStatus } from "@/lib/legal-effect-status";
import {
  formatHumanReadableLocator,
  normalizeLegalExcerptForDisplay,
} from "../../utils/legal-rule-presentation";

export type RawLegalRuleViewerProps = {
  documentTitle: string;
  documentNumber: string | null;
  locator: string;
  documentRowId: string | null;
  assessmentId?: string | null;
  sourceUrl: string | null;
  effectiveStatus: string | null;
  effectiveDate: string | null;
  hasOriginal: boolean;
  rawContent?: string | null;
  parentContexts?: readonly HumanRequestLegalCitationParent[];
  contentSha256?: string | null;
  sourceSha256?: string | null;
  legalSourceVersionId?: string | null;
  provenanceVerified?: boolean;
  citationRole?: CitationRole;
  legalRequirementTitle?: string | null;
  legalRequirementTitles?: readonly string[];
  allowLibraryFallback?: boolean;
};

export const CITATION_VIEW_STATES = {
  LOADING: "LOADING",
  UNAVAILABLE: "UNAVAILABLE",
  UNVERIFIED: "UNVERIFIED",
  PINNED: "PINNED",
  PARTIAL: "PARTIAL",
  MISSING: "MISSING",
} as const;

export type CitationViewState =
  (typeof CITATION_VIEW_STATES)[keyof typeof CITATION_VIEW_STATES];

/**
 * Business purpose: Render a reusable pinned Vietnamese legal citation and verbatim passage without fabricating or substituting unverified sources.
 * Business rules:
 * - Uses unique per-instance IDs (`useId()`) for headings and `aria-controls`.
 * - Requires `provenanceVerified === true` plus `contentSha256` and `legalSourceVersionId` (or verified exact chunk match) to enter `PINNED`; unverified or hash-mismatched content fails closed to `UNAVAILABLE`/`PARTIAL`.
 * - Never performs fuzzy substring locator matching or exposes internal criterion IDs to customers.
 * - Normalizes PDF gazette headers for display via `normalizeLegalExcerptForDisplay` while keeping immutable hashes intact.
 * - Renders verified ancestor provisions (`Điều`, `Khoản`) above the cited `Điểm` when supplied so customers see full statutory hierarchy.
 * Execution flow:
 * 1. Query chunk page only when `rawContent` is absent, `documentRowId` is present, and `allowLibraryFallback` is true.
 * 2. Compute `citationState` across `LOADING`, `UNAVAILABLE`, `PINNED`, `PARTIAL`, and `MISSING`.
 * 3. Render compact human-readable header, verified passage (never cached on error), deep link with locator, and collapsible technical provenance.
 * Failure cases:
 * - Hash mismatch, query error, or missing provenance never displays `PINNED`.
 * Side effects:
 * - Queries `useLegalLibraryChunkPageQuery` only when fallback is enabled and `rawContent` is absent.
 */
export function RawLegalRuleViewer({
  documentTitle,
  documentNumber,
  locator,
  documentRowId,
  assessmentId,
  sourceUrl,
  effectiveStatus,
  effectiveDate,
  hasOriginal,
  rawContent,
  parentContexts = [],
  contentSha256,
  sourceSha256,
  legalSourceVersionId,
  provenanceVerified,
  citationRole,
  legalRequirementTitle,
  legalRequirementTitles = [],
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
      ? ((matchedChunk as { contentSha256?: string | null }).contentSha256 ??
        null)
      : null;
  const hasHashMismatch =
    provenanceVerified === false ||
    Boolean(
      !rawContent &&
      matchedChunk &&
      contentSha256 &&
      chunkDigest &&
      chunkDigest !== contentSha256,
    );

  const hasVerifiedApiExcerpt =
    provenanceVerified === true &&
    Boolean(rawContent && rawContent.length > 0) &&
    Boolean(contentSha256) &&
    Boolean(legalSourceVersionId);

  const hasVerifiedChunkExcerpt =
    Boolean(matchedChunk?.content) &&
    !hasHashMismatch &&
    Boolean(legalSourceVersionId) &&
    Boolean(contentSha256 && chunkDigest && chunkDigest === contentSha256);

  const isLoading = shouldQueryChunks && chunksQuery.isLoading;
  const isQueryError = shouldQueryChunks && chunksQuery.isError;

  const citationState: CitationViewState = isLoading
    ? CITATION_VIEW_STATES.LOADING
    : hasHashMismatch
      ? CITATION_VIEW_STATES.UNVERIFIED
      : isQueryError
        ? CITATION_VIEW_STATES.UNAVAILABLE
        : hasVerifiedApiExcerpt || hasVerifiedChunkExcerpt
          ? CITATION_VIEW_STATES.PINNED
          : documentRowId || rawContent
            ? CITATION_VIEW_STATES.PARTIAL
            : CITATION_VIEW_STATES.MISSING;

  // Never render cached content when UNAVAILABLE or UNVERIFIED.
  const displayContent =
    citationState === CITATION_VIEW_STATES.PINNED
      ? normalizeLegalExcerptForDisplay(
          hasVerifiedApiExcerpt
            ? (rawContent as string)
            : (matchedChunk?.content as string),
        )
      : null;

  // Why: Display verified parent statutory provisions (Điều, Khoản) above the cited leaf provision (Điểm) when available.
  // How: Restrict parent rendering strictly to PINNED state and compute leaf heading via formatHumanReadableLocator on the trailing locator segment.
  // Invariant: Unverified or unavailable citations fail closed and never display unverified parent text.
  const verifiedParentContexts =
    citationState === CITATION_VIEW_STATES.PINNED
      ? parentContexts
          .map((parent) => ({
            locator: parent.locator,
            label: formatHumanReadableLocator(
              parent.locator.split("::").at(-1) ?? parent.locator,
            ),
            content: normalizeLegalExcerptForDisplay(parent.content),
          }))
          .filter((parent) => parent.content.length > 0)
      : [];
  const leafLocatorSegment = locator.split("::").at(-1) ?? locator;
  const leafLabel = formatHumanReadableLocator(leafLocatorSegment);

  const isLong = (displayContent?.length ?? 0) > 280;
  const requirementLabels =
    legalRequirementTitles.length > 0
      ? legalRequirementTitles
      : legalRequirementTitle
        ? [legalRequirementTitle]
        : [];
  const hasTechnicalDetails = Boolean(
    contentSha256 ||
    sourceSha256 ||
    legalSourceVersionId ||
    requirementLabels.length > 0,
  );

  const statusBadgeClass =
    citationState === CITATION_VIEW_STATES.PINNED
      ? "border-status-success-border bg-status-success-bg text-status-success"
      : citationState === CITATION_VIEW_STATES.UNAVAILABLE ||
          citationState === CITATION_VIEW_STATES.UNVERIFIED
        ? "border-status-danger-border bg-status-danger-bg text-status-danger"
        : citationState === CITATION_VIEW_STATES.LOADING
          ? "border-status-info-border bg-status-info-bg text-status-info"
          : "border-status-warning-border bg-status-warning-bg text-status-warning";

  const statusLabelKey =
    citationState === CITATION_VIEW_STATES.PINNED
      ? "decision.citationPinnedStatus"
      : citationState === CITATION_VIEW_STATES.PARTIAL
        ? "decision.citationPartialStatus"
        : citationState === CITATION_VIEW_STATES.LOADING
          ? "decision.citationLoadingStatus"
          : citationState === CITATION_VIEW_STATES.UNVERIFIED
            ? "decision.citationUnverifiedStatus"
            : citationState === CITATION_VIEW_STATES.UNAVAILABLE
              ? "decision.citationUnavailableStatus"
              : "decision.citationMissingStatus";

  const humanLocator = formatHumanReadableLocator(locator);
  // Map both canonical legal-source statuses (EFFECTIVE/FUTURE/NOT_STATED) and historical citation statuses cleanly.
  const localizedEffect =
    effectiveStatus === "EFFECTIVE" || effectiveStatus === "IN_FORCE"
      ? copy("decision.effectiveStatusActive")
      : effectiveStatus === "AMENDED"
        ? copy("decision.effectiveStatusAmended")
        : effectiveStatus === "REPEALED"
          ? copy("decision.effectiveStatusRepealed")
          : effectiveStatus === "EXPIRED"
            ? copy("decision.effectiveStatusExpired")
            : effectiveStatus === "NOT_YET_EFFECTIVE" ||
                effectiveStatus === "FUTURE"
              ? copy("decision.effectiveStatusNotYetEffective")
              : effectiveStatus === "NOT_STATED"
                ? formatLegalEffectStatus(effectiveStatus)
                : effectiveStatus
                  ? copy("decision.effectiveStatusUnknown")
                  : null;
  const deepLinkHref = documentRowId
    ? `/laws/${encodeURIComponent(documentRowId)}?locator=${encodeURIComponent(locator)}${assessmentId ? `&assessmentId=${encodeURIComponent(assessmentId)}` : ""}`
    : null;
  const originalFileHref = documentRowId
    ? assessmentId
      ? `/api/assessments/${encodeURIComponent(assessmentId)}/legal-sources/${encodeURIComponent(documentRowId)}/original`
      : `/laws/${encodeURIComponent(documentRowId)}/file`
    : null;

  return (
    <section
      data-slot="raw-legal-rule-viewer"
      data-citation-status={citationState}
      aria-labelledby={headingId}
      className="flex flex-col gap-2.5 rounded-lg border border-border/80 bg-muted/20 p-3.5"
    >
      {/* Compact Header with Title, Statutory Number, Human-Readable Locator, and Status */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge
            variant="outline"
            className="flex h-auto max-w-full items-center gap-1.5 py-1 whitespace-normal text-left font-medium"
          >
            <BookOpenIcon
              className="size-3.5 shrink-0 text-primary"
              aria-hidden="true"
            />
            <span className="wrap-break-word">{documentTitle}</span>
          </Badge>
          {documentNumber && (
            <Badge variant="secondary" className="font-mono text-xs">
              {documentNumber}
            </Badge>
          )}
          <Badge variant="default" className="font-semibold text-xs">
            {humanLocator}
          </Badge>
          <Badge variant="outline" className={cn("text-xs", statusBadgeClass)}>
            {copy(statusLabelKey)}
          </Badge>
          {citationRole && (
            <Badge variant="outline" className="text-xs text-muted-foreground">
              {copy(
                citationRole === CITATION_ROLES.RULE_CONTEXT
                  ? "question.citationRoleContext"
                  : "question.citationRolePrimary",
              )}
            </Badge>
          )}
        </div>

        {/* Legal Effect Status */}
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {localizedEffect && (
            <span className="flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
              <ShieldCheckIcon className="size-3.5" aria-hidden="true" />
              {localizedEffect}
            </span>
          )}
          {effectiveDate && <span>· {effectiveDate}</span>}
        </div>
      </div>

      {/* Verbatim Content Box */}
      <div className="relative rounded-md border-l-4 border-primary bg-card/80 p-3 text-sm leading-relaxed text-foreground shadow-xs">
        <h4 id={headingId} className="sr-only">
          {copy("decision.rawLegalRule")}
        </h4>

        {citationState === CITATION_VIEW_STATES.LOADING ? (
          <div
            className="space-y-2"
            role="status"
            aria-label={copy("decision.citationLoadingBody")}
          >
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-4/6" />
          </div>
        ) : displayContent ? (
          verifiedParentContexts.length > 0 ? (
            <div className="space-y-2.5">
              {verifiedParentContexts.map((parent) => (
                <div
                  key={parent.locator}
                  data-parent-locator={parent.locator}
                  className="space-y-0.5 border-b border-border/50 pb-2 text-xs text-muted-foreground"
                >
                  <p className="font-semibold text-foreground/85">
                    {parent.label}
                  </p>
                  <p className="whitespace-pre-wrap leading-relaxed">
                    {parent.content}
                  </p>
                </div>
              ))}
              <div className="space-y-1 border-l-2 border-primary/70 pl-2.5">
                <p className="text-xs font-semibold text-primary">
                  {leafLabel}
                </p>
                <div
                  id={contentId}
                  className={cn(
                    "whitespace-pre-wrap font-sans text-sm text-foreground",
                    !isExpanded && isLong && "line-clamp-3 overflow-hidden",
                  )}
                >
                  {displayContent}
                </div>
              </div>
            </div>
          ) : (
            <div
              id={contentId}
              className={cn(
                "whitespace-pre-wrap font-sans text-sm",
                !isExpanded && isLong && "line-clamp-3 overflow-hidden",
              )}
            >
              {displayContent}
            </div>
          )
        ) : (
          <p className="font-sans text-xs italic text-muted-foreground">
            {copy(
              citationState === CITATION_VIEW_STATES.PARTIAL
                ? "decision.partialLegalCitationBody"
                : citationState === CITATION_VIEW_STATES.UNVERIFIED
                  ? "decision.unverifiedLegalCitationBody"
                  : citationState === CITATION_VIEW_STATES.UNAVAILABLE
                    ? "decision.citationUnavailableStatus"
                    : "decision.missingLegalCitationBody",
            )}
          </p>
        )}

        {isLong && displayContent && (
          <div className="mt-1.5 flex justify-end">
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
                  <ChevronDownIcon
                    className="mr-1 size-3.5"
                    aria-hidden="true"
                  />
                  {copy("decision.rawLegalRuleExpand")}
                </>
              )}
            </Button>
          </div>
        )}
      </div>

      {/* Customer-Readable Source Verification & Safe Pinned Links */}
      <div className="flex flex-col gap-2 text-xs">
        {hasTechnicalDetails ? (
          <details className="rounded-md border border-border/60 bg-background/60 px-3 py-1.5 text-muted-foreground">
            <summary className="cursor-pointer font-medium text-foreground/80 select-none">
              {copy("decision.technicalProvenanceLabel")}
            </summary>
            <div className="mt-1.5 space-y-1 text-[11px] wrap-break-word">
              {requirementLabels.map((title) => (
                <div key={title} className="font-sans text-foreground/85">
                  {title}
                </div>
              ))}
              {documentNumber ? (
                <div>
                  {copy("decision.officialDocumentNumberLabel")}:{" "}
                  <span className="font-medium text-foreground/85">
                    {documentNumber}
                  </span>
                </div>
              ) : null}
              <div>
                {humanLocator} ·{" "}
                <span className="font-medium text-foreground/85">
                  {copy(statusLabelKey)}
                </span>
              </div>
            </div>
          </details>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          {deepLinkHref &&
            citationState !== CITATION_VIEW_STATES.UNAVAILABLE &&
            citationState !== CITATION_VIEW_STATES.UNVERIFIED && (
              <Link
                href={deepLinkHref}
                className={cn(
                  buttonVariants({ variant: "outline", size: "sm" }),
                  "h-8 gap-1.5 text-xs",
                )}
              >
                <BookOpenIcon className="size-3.5" aria-hidden="true" />
                <span>{copy("decision.viewOriginalDocument")}</span>
              </Link>
            )}
          {originalFileHref &&
            hasOriginal &&
            citationState !== CITATION_VIEW_STATES.UNAVAILABLE &&
            citationState !== CITATION_VIEW_STATES.UNVERIFIED && (
              <a
                href={originalFileHref}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(
                  buttonVariants({ variant: "ghost", size: "sm" }),
                  "h-8 gap-1.5 text-xs text-muted-foreground hover:text-foreground",
                )}
              >
                <FileTextIcon className="size-3.5" aria-hidden="true" />
                <span>{copy("decision.viewOriginalFile")}</span>
              </a>
            )}
          {sourceUrl &&
            citationState !== CITATION_VIEW_STATES.UNAVAILABLE &&
            citationState !== CITATION_VIEW_STATES.UNVERIFIED && (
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
