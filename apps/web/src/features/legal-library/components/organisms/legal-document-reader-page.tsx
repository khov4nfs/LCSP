"use client";

import type { MessageKey } from "@lcsp/i18n";
import Link from "next/link";
import { useEffect, useState } from "react";

import { WorkspacePageContainer } from "@/components/atoms/workspace-page-container";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { formatLegalEffectStatus } from "@/lib/legal-effect-status";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { legalLibraryVersionLabel } from "@/features/admin/utils/legal-library-version-overview";
import {
  formatHumanReadableLocator,
  normalizeLegalExcerptForDisplay,
} from "@/features/assessment-runtime/utils/legal-rule-presentation";
import { cn } from "@/lib/utils";
import { LEGAL_SOURCE_ERROR_CODES } from "@lcsp/contracts/legal-source";
import { LEGAL_LIBRARY_CHUNK_PAGE_SIZES } from "../../config/legal-library.config";
import { ProvisionSearch } from "../molecules/provision-search";

import { PinnedProvisionContext } from "../molecules/pinned-provision-context";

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

  const isPinnedAssessmentMode = Boolean(assessmentId);
  const requestedPage = pageOverride ?? 1;
  const pinnedQuery = useAssessmentPinnedLegalSourceChunksQuery({
    assessmentId: assessmentId ?? "",
    documentRowId,
    page: requestedPage,
    pageSize,
    locator: pageOverride === null ? initialLocator : undefined,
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
    if (!initialLocator || !activeItems) return;
    const match = activeItems.find((item) => item.locator === initialLocator);
    if (!match) return;
    const el = globalThis.document?.getElementById(
      `chunk-${encodeURIComponent(match.id)}`,
    );
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [initialLocator, activeItems]);

  if (isPinnedAssessmentMode) {
    if (pinnedQuery.isPending) return <Skeleton className="h-72 w-full" />;
    if (pinnedQuery.isError) {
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
    if (activeChunks.isPending) return <Skeleton className="h-72 w-full" />;
    if (activeChunks.isError) {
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
    pageOverride === null &&
    !browseAnyway &&
    (isPinnedAssessmentMode
      ? pinnedQuery.data!.matchedLocator === null
      : !chunksData.items.some((chunk) => chunk.locator === initialLocator));
  const originalPath = isPinnedAssessmentMode
    ? `/api/assessments/${encodeURIComponent(assessmentId!)}/legal-sources/${encodeURIComponent(document.id)}/original`
    : `/laws/${encodeURIComponent(document.id)}/file`;
  return (
    <div className="flex flex-col gap-6">
      <Link
        href="/laws"
        className="w-fit text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        {t("pages.legalLibrary.pageTitle")}
      </Link>
      <header className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          {formatAppMessage("pages.legalLibrary.versionEyebrow" as MessageKey, {
            version: legalLibraryVersionLabel(sourceVersion),
          })}
        </p>
        <h1 className="text-3xl font-semibold">{document.title}</h1>
        <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <div>
            <dt className="text-muted-foreground">
              {t("pages.legalLibrary.sourceEffectStatusLabel")}
            </dt>
            <dd>{formatLegalEffectStatus(document.sourceEffectStatus)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {t("pages.legalLibrary.effectiveDateLabel")}
            </dt>
            <dd>{document.effectiveDate ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {t("pages.legalLibrary.chunkCountLabel")}
            </dt>
            <dd>{document.chunkCount}</dd>
          </div>
        </dl>
        {document.hasOriginal ? (
          <div className="flex gap-2">
            <Button
              variant="outline"
              nativeButton={false}
              render={
                <a href={originalPath} target="_blank" rel="noreferrer" />
              }
            >
              {t("pages.legalLibrary.openOriginal")}
            </Button>
          </div>
        ) : null}
      </header>
      {document.hasOriginal ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">
            {t("pages.legalLibrary.originalViewerTitle")}
          </h2>
          <iframe
            src={originalPath}
            title={t("pages.legalLibrary.originalViewerTitle")}
            className="h-dvh min-h-96 w-full rounded-lg border bg-background"
          />
        </section>
      ) : null}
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
        ) : chunksData.items.length > 0 ? (
          <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
            <ProvisionSearch
              query={provisionQuery}
              onQueryChange={setProvisionQuery}
              items={chunksData.items.filter((chunk) => {
                const term = provisionQuery.trim().toLowerCase();
                if (!term) return true;
                return (
                  chunk.locator.toLowerCase().includes(term) ||
                  JSON.stringify(chunk.hierarchy)
                    .toLowerCase()
                    .includes(term) ||
                  chunk.content.toLowerCase().includes(term)
                );
              })}
            />
            <div className="flex min-w-0 flex-col gap-4">
              {chunksData.items.map((chunk) => {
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
                    <CardContent className="flex flex-col gap-4">
                      {/* Rationale ("Why"): Hide redundant Provision/Page range metadata row from reader cards while keeping hierarchy or a safe semantic locator fallback when hierarchy is empty. */}
                      {isHighlighted && assessmentId ? (
                        <>
                          <PinnedProvisionContext assessmentId={assessmentId} documentRowId={documentRowId} locator={chunk.locator} />
                          <h3 className="font-semibold">{formatHumanReadableLocator(chunk.locator.split("::").at(-1) ?? chunk.locator)}</h3>
                        </>
                      ) : Object.values(chunk.hierarchy).some(isDisplayValue) ? (
                        <div>
                          <p className="text-sm text-muted-foreground">
                            {t("pages.legalLibrary.hierarchyLabel")}
                          </p>
                          <p className="text-sm">
                            {Object.values(chunk.hierarchy)
                              .filter(isDisplayValue)
                              .join(" › ")}
                          </p>
                        </div>
                      ) : (
                        <p className="text-sm font-medium text-foreground">
                          {formatHumanReadableLocator(chunk.locator)}
                        </p>
                      )}
                      <pre className="whitespace-pre-wrap rounded-lg bg-muted/50 p-4 font-sans text-sm leading-6">
                        {normalizeLegalExcerptForDisplay(chunk.content)}
                      </pre>
                    </CardContent>
                  </Card>
                );
              })}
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

function isDisplayValue(value: unknown): value is string | number {
  return typeof value === "string" || typeof value === "number";
}
