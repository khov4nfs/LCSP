"use client";

import type { MessageKey } from "@lcsp/i18n";
import Link from "next/link";
import { useDeferredValue, useEffect, useState } from "react";
import { ExternalLinkIcon } from "lucide-react";

import { WorkspacePageContainer } from "@/components/atoms/workspace-page-container";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiRequestError } from "@/lib/api/api-request";
import {
  useActiveLegalLibraryQuery,
  useAssessmentPinnedLegalSourceChunksQuery,
  useLegalLibraryChunkPageQuery,
} from "@/lib/api/legal-source-queries";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";
import { LEGAL_SOURCE_EFFECT_STATUS_MESSAGE_KEYS } from "@/features/admin/config/legal-source-display.config";
import { LegalProvisionHeading } from "@/features/admin/components/molecules/legal-provision-heading";
import { LegalRuleReferencePreview } from "@/features/admin/components/molecules/legal-rule-reference-preview";
import { legalLibraryVersionLabel } from "@/features/admin/utils/legal-library-version-overview";
import { formatHumanReadableLocator } from "@/features/assessment-runtime/utils/legal-rule-presentation";
import { cn } from "@/lib/utils";
import { useWorkspaceBreadcrumbTrail } from "@/features/workspace/hooks/use-workspace-breadcrumb-trail";
import {
  LEGAL_SOURCE_ERROR_CODES,
  matchesLegalChunkSearch,
} from "@lcsp/contracts/legal-source";
import { LEGAL_LIBRARY_CHUNK_PAGE_SIZES } from "../../config/legal-library.config";
import { ProvisionSearch } from "../molecules/provision-search";

const t = (key: string) => resolveAppMessage(key as MessageKey);

export function LegalDocumentReaderPage(props: {
  documentRowId: string;
  initialLocator?: string;
  assessmentId?: string;
}) {
  return (
    <WorkspacePageContainer>
      <LegalDocumentReader {...props} />
    </WorkspacePageContainer>
  );
}

function LegalDocumentReader({
  documentRowId,
  initialLocator,
  assessmentId,
}: {
  documentRowId: string;
  initialLocator?: string;
  assessmentId?: string;
}) {
  const [pageOverride, setPageOverride] = useState<number | null>(null);
  const [pageSize, setPageSize] = useState<number>(25);
  const [provisionQuery, setProvisionQuery] = useState("");
  const [browseAnyway, setBrowseAnyway] = useState(false);

  // Defer server search query slightly while keeping controlled input state immediate;
  // resetting pageOverride to 1 while searching ensures matches outside page 1 start from page 1.
  const deferredSearch = useDeferredValue(provisionQuery.trim());
  const activeSearch = deferredSearch || undefined;
  const handleProvisionQueryChange = (value: string) => {
    setProvisionQuery(value);
    setPageOverride(value.trim() ? 1 : null);
  };

  const isPinnedAssessmentMode = Boolean(assessmentId);
  const requestedPage = pageOverride ?? 1;
  const pinnedQuery = useAssessmentPinnedLegalSourceChunksQuery({
    assessmentId: assessmentId ?? "",
    documentRowId,
    page: requestedPage,
    pageSize,
    // Skip deep-link locator page-jumping while an explicit search filter is active.
    locator: !activeSearch && pageOverride === null ? initialLocator : undefined,
    search: activeSearch,
    enabled: isPinnedAssessmentMode,
  });
  const library = useActiveLegalLibraryQuery();
  const activeDocument = !isPinnedAssessmentMode
    ? library.data?.documents.find((item) => item.id === documentRowId)
    : undefined;
  const activeChunks = useLegalLibraryChunkPageQuery({
    documentRowId,
    page: requestedPage,
    pageSize,
    search: activeSearch,
    enabled: !isPinnedAssessmentMode && Boolean(activeDocument),
  });

  const page =
    pageOverride ??
    (isPinnedAssessmentMode ? pinnedQuery.data?.chunks.page : undefined) ??
    1;

  const activeItems = isPinnedAssessmentMode
    ? pinnedQuery.data?.chunks.items
    : activeChunks.data?.items;

  useEffect(() => {
    if (activeSearch || !initialLocator || !activeItems) return;
    const match = activeItems.find((item) => item.locator === initialLocator);
    if (!match) return;
    const el = globalThis.document?.getElementById(
      `chunk-${encodeURIComponent(match.id)}`,
    );
    el?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }, [activeSearch, initialLocator, activeItems]);

  const documentTitle = isPinnedAssessmentMode
    ? pinnedQuery.data?.document.title
    : activeDocument?.title;
  useWorkspaceBreadcrumbTrail(
    10,
    documentTitle ? [{ key: "document", label: documentTitle }] : null,
  );

  if (isPinnedAssessmentMode) {
    // Only show full-page skeleton before first data arrives so search input keeps focus across refetches.
    if (pinnedQuery.isPending && !pinnedQuery.data) {
      return <Skeleton className="h-72 w-full" />;
    }
    if (pinnedQuery.isError && !pinnedQuery.data) {
      if (
        pinnedQuery.error instanceof ApiRequestError &&
        pinnedQuery.error.problem?.status === 404
      ) {
        return <LegalDocumentUnavailable />;
      }
      return (
        <LegalLibraryLoadFailure onRetry={() => void pinnedQuery.refetch()} />
      );
    }
  } else {
    if (library.isPending) return <Skeleton className="h-72 w-full" />;
    if (library.isError) {
      if (
        library.error instanceof ApiRequestError &&
        library.error.problemCode ===
          LEGAL_SOURCE_ERROR_CODES.activeLegalSourceNotFound
      ) {
        return <LegalDocumentUnavailable />;
      }
      return <LegalLibraryLoadFailure onRetry={() => void library.refetch()} />;
    }
    if (!activeDocument) return <LegalDocumentUnavailable />;
    if (activeChunks.isPending && !activeChunks.data) {
      return <Skeleton className="h-72 w-full" />;
    }
    if (activeChunks.isError && !activeChunks.data) {
      return (
        <LegalLibraryLoadFailure onRetry={() => void activeChunks.refetch()} />
      );
    }
  }

  const document = isPinnedAssessmentMode
    ? pinnedQuery.data!.document
    : activeDocument!;
  const sourceVersion = isPinnedAssessmentMode
    ? pinnedQuery.data!.version
    : library.data!.version;
  const chunksData = isPinnedAssessmentMode
    ? pinnedQuery.data!.chunks
    : activeChunks.data!;

  const totalPages = Math.max(
    1,
    Math.ceil(chunksData.total / chunksData.pageSize),
  );
  const requestedLocatorMissing =
    Boolean(initialLocator) &&
    !activeSearch &&
    pageOverride === null &&
    !browseAnyway &&
    (isPinnedAssessmentMode
      ? pinnedQuery.data!.matchedLocator === null
      : !chunksData.items.some((chunk) => chunk.locator === initialLocator));
  const originalPath = isPinnedAssessmentMode
    ? `/api/assessments/${encodeURIComponent(assessmentId!)}/legal-sources/${encodeURIComponent(document.id)}/original`
    : `/laws/${encodeURIComponent(document.id)}/file`;
  const effectStatusKey =
    LEGAL_SOURCE_EFFECT_STATUS_MESSAGE_KEYS[
      document.sourceEffectStatus as keyof typeof LEGAL_SOURCE_EFFECT_STATUS_MESSAGE_KEYS
    ];
  const effectStatusLabel = effectStatusKey
    ? t(effectStatusKey)
    : document.sourceEffectStatus;
  const formattedEffectiveDate = (() => {
    if (!document.effectiveDate) return "—";
    const parsed = new Date(document.effectiveDate);
    return Number.isNaN(parsed.getTime())
      ? document.effectiveDate
      : new Intl.DateTimeFormat(appLocale, { dateStyle: "medium" }).format(
          parsed,
        );
  })();
  return (
    <div className="flex flex-col gap-6">
      {/* Why: the redundant "Thư viện pháp lý" back link was removed; the shell header breadcrumb
          (Workspace > Thư viện pháp lý > <document title>) already links back to /laws. */}
      <header className="flex flex-col gap-4">
        <div className="space-y-1.5">
          <p className="text-sm text-muted-foreground">
            {formatAppMessage("pages.legalLibrary.versionEyebrow" as MessageKey, {
              version: legalLibraryVersionLabel(sourceVersion),
            })}
          </p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            {document.title}
          </h1>
        </div>
        {/* Why: replace raw enum/ISO metadata and auto-mounted iframe with a clean metadata bar
            and explicit "Open original" button that opens /laws/:id/file in a new tab on demand. */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border/80 bg-card px-4 py-3.5">
          <dl className="flex flex-wrap items-center gap-x-8 gap-y-3 text-sm">
            <div className="space-y-1">
              <dt className="text-xs text-muted-foreground">
                {t("pages.legalLibrary.sourceEffectStatusLabel")}
              </dt>
              <dd>
                <Badge variant="secondary">{effectStatusLabel}</Badge>
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-xs text-muted-foreground">
                {t("pages.legalLibrary.effectiveDateLabel")}
              </dt>
              <dd className="font-medium text-foreground">
                {formattedEffectiveDate}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-xs text-muted-foreground">
                {t("pages.legalLibrary.chunkCountLabel")}
              </dt>
              <dd className="font-medium text-foreground tabular-nums">
                {document.chunkCount.toLocaleString(appLocale)}
              </dd>
            </div>
          </dl>
          {document.hasOriginal ? (
            <Button
              variant="outline"
              size="sm"
              nativeButton={false}
              render={
                <a href={originalPath} target="_blank" rel="noreferrer" />
              }
            >
              <ExternalLinkIcon data-icon="inline-start" aria-hidden="true" />
              {t("pages.legalLibrary.openOriginal")}
            </Button>
          ) : null}
        </div>
      </header>
      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 className="text-lg font-semibold">
            {t("pages.legalLibrary.readDocument")}
          </h2>
          <div className="flex flex-col gap-2">
            <Label htmlFor="library-page-size">
              {t("pages.legalLibrary.pageSizeLabel")}
            </Label>
            <select
              id="library-page-size"
              value={pageSize}
              onChange={(event) => {
                setPageSize(Number(event.currentTarget.value));
                setPageOverride(1);
              }}
              className="h-9 rounded-md border border-input bg-background px-3 text-sm"
            >
              {LEGAL_LIBRARY_CHUNK_PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </div>
        </div>
        {requestedLocatorMissing ? (
          <Alert data-locator-status="MISSING" variant="destructive">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              <span>
                {formatAppMessage(
                  "pages.assessmentConversation.decision.locatorTargetMissing",
                  { locator: formatHumanReadableLocator(initialLocator!) },
                )}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setBrowseAnyway(true)}
              >
                {t(
                  "pages.assessmentConversation.decision.browseDocumentAnyway",
                )}
              </Button>
            </AlertDescription>
          </Alert>
        ) : chunksData.items.length > 0 || Boolean(activeSearch) ? (
          <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
            <ProvisionSearch
              query={provisionQuery}
              onQueryChange={handleProvisionQueryChange}
              items={chunksData.items.filter((chunk) =>
                matchesLegalChunkSearch(chunk, provisionQuery),
              )}
            />
            <div className="flex min-w-0 flex-col gap-4">
              {chunksData.items.length === 0 ? (
                <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
                  {t("pages.legalLibrary.noMatchingProvisions")}
                </p>
              ) : (
                chunksData.items.map((chunk) => {
                  const isHighlighted =
                    Boolean(initialLocator) && chunk.locator === initialLocator;
                  return (
                    <Card
                      key={chunk.id}
                      id={`chunk-${encodeURIComponent(chunk.id)}`}
                      data-locator={chunk.locator}
                      data-highlighted-locator={
                        isHighlighted ? "true" : undefined
                      }
                      className={cn(
                        isHighlighted && "border-primary ring-2 ring-primary/20",
                      )}
                    >
                      <CardContent className="grid min-w-0 gap-4 md:grid-cols-2">
                        {/* Why: LegalProvisionHeading already renders the full Vietnamese hierarchy
                            ("Điều / Khoản / Điểm") directly from chunk.hierarchy and chunk.content.
                            Removing the legacy PinnedProvisionContext block eliminates both the
                            false "Không thể tải nguồn" fallback for leaf-only ingestions and
                            duplicate parent headings above the highlighted chunk. */}
                        <div className="min-w-0">
                          <LegalProvisionHeading
                            versionId=""
                            documentRowId={documentRowId}
                            locator={chunk.locator}
                            digest={chunk.contentSha256}
                            hierarchy={chunk.hierarchy}
                            content={chunk.content}
                          />
                        </div>
                        <div className="min-w-0">
                          <LegalRuleReferencePreview
                            defaultOpen
                            provision={{
                              documentTitle: "",
                              description: chunk.content,
                              referenceContext: chunk.referenceContext,
                            }}
                          />
                        </div>
                      </CardContent>
                    </Card>
                  );
                })
              )}
            </div>
          </div>
        ) : (
          <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
            {t("pages.legalLibrary.emptyChunks")}
          </p>
        )}
        <nav
          aria-label={t("pages.legalLibrary.readDocument")}
          className="flex items-center justify-between gap-3"
        >
          <Button
            type="button"
            variant="outline"
            disabled={page <= 1}
            onClick={() => setPageOverride(Math.max(1, page - 1))}
          >
            {t("pages.legalLibrary.previousPage")}
          </Button>
          <span className="text-sm text-muted-foreground">
            {formatAppMessage("pages.legalLibrary.pageLabel" as MessageKey, {
              page: chunksData.page,
              totalPages,
            })}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={page >= totalPages}
            onClick={() => setPageOverride(Math.min(totalPages, page + 1))}
          >
            {t("pages.legalLibrary.nextPage")}
          </Button>
        </nav>
      </section>
    </div>
  );
}

function LegalLibraryLoadFailure({ onRetry }: { onRetry: () => void }) {
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex items-center justify-between gap-3">
        <span>{t("pages.legalLibrary.loadFailed")}</span>
        <Button variant="outline" onClick={onRetry}>
          {t("pages.legalLibrary.tryAgain")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

function LegalDocumentUnavailable() {
  return (
    <section className="rounded-xl border border-dashed p-8 text-center">
      <h1 className="text-xl font-semibold">
        {t("pages.legalLibrary.documentUnavailableTitle")}
      </h1>
      <p className="mx-auto mt-2 max-w-2xl text-sm text-muted-foreground">
        {t("pages.legalLibrary.documentUnavailableDescription")}
      </p>
      <Link
        href="/laws"
        className="mt-4 inline-flex text-sm text-primary underline-offset-4 hover:underline"
      >
        {t("pages.legalLibrary.pageTitle")}
      </Link>
    </section>
  );
}
