"use client";

import { useMemo, useState } from "react";
import {
  LEGAL_SOURCE_ERROR_CODES,
  type ActiveLegalLibrary,
} from "@lcsp/contracts/legal-source";
import type { MessageKey } from "@lcsp/i18n";

import { WorkspacePageContainer } from "@/components/atoms/workspace-page-container";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiRequestError } from "@/lib/api/api-request";
import { useActiveLegalLibraryQuery } from "@/lib/api/legal-source-queries";
import { formatLegalEffectStatus } from "@/lib/legal-effect-status";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";

import { LegalDocumentCard } from "../molecules/legal-document-card";
import {
  LEGAL_STATUS_FILTER_ALL,
  LegalLibraryFilters,
} from "../molecules/legal-library-filters";
import { LegalSourceBanner } from "../molecules/legal-source-banner";

const t = (key: string) => resolveAppMessage(key as MessageKey);

export function LegalLibraryPage() {
  return (
    <WorkspacePageContainer>
      <LegalLibraryStates />
    </WorkspacePageContainer>
  );
}

function LegalLibraryStates() {
  const library = useActiveLegalLibraryQuery();
  if (library.isPending) return <Skeleton className="h-72 w-full" />;
  if (library.isError) {
    if (
      library.error instanceof ApiRequestError &&
      library.error.problemCode ===
        LEGAL_SOURCE_ERROR_CODES.activeLegalSourceNotFound
    ) {
      return <LegalLibraryEmptyState />;
    }
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex items-center justify-between gap-3">
          <span>{t("pages.legalLibrary.loadFailed")}</span>
          <Button variant="outline" onClick={() => void library.refetch()}>
            {t("pages.legalLibrary.tryAgain")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  return <LegalLibraryContent library={library.data} />;
}

function LegalLibraryContent({ library }: { library: ActiveLegalLibrary }) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState(LEGAL_STATUS_FILTER_ALL);
  const statusOptions = useMemo(
    () => [...new Set(library.documents.map((doc) => doc.sourceEffectStatus))],
    [library.documents],
  );
  const filteredDocuments = useMemo(() => {
    const query = search.trim().toLowerCase();
    return library.documents.filter(
      (doc) =>
        (status === LEGAL_STATUS_FILTER_ALL ||
          doc.sourceEffectStatus === status) &&
        (!query ||
          doc.title.toLowerCase().includes(query) ||
          doc.documentId.toLowerCase().includes(query) ||
          doc.sourceEffectStatus.toLowerCase().includes(query) ||
          formatLegalEffectStatus(doc.sourceEffectStatus)
            .toLowerCase()
            .includes(query)),
    );
  }, [library.documents, search, status]);

  if (library.documents.length === 0) return <LegalLibraryEmptyState />;
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="font-heading text-3xl font-semibold tracking-tight">
          {t("pages.legalLibrary.pageTitle")}
        </h1>
        <p className="max-w-3xl text-sm text-muted-foreground">
          {t("pages.legalLibrary.pageDescription")}
        </p>
      </header>

      <LegalSourceBanner version={library.version} />

      <LegalLibraryFilters
        search={search}
        status={status}
        statusOptions={statusOptions}
        onSearchChange={setSearch}
        onStatusChange={setStatus}
      />

      {filteredDocuments.length === 0 ? (
        <section className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
          {t("pages.legalLibrary.noMatchingDocuments")}
        </section>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {filteredDocuments.map((document) => (
            <LegalDocumentCard key={document.id} document={document} />
          ))}
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        {formatAppMessage("pages.legalLibrary.showingCount" as MessageKey, {
          shown: filteredDocuments.length.toLocaleString(appLocale),
          total: library.documents.length.toLocaleString(appLocale),
        })}
      </p>
    </div>
  );
}

function LegalLibraryEmptyState() {
  return (
    <section className="rounded-xl border border-dashed p-8 text-center">
      <h1 className="text-xl font-semibold">
        {t("pages.legalLibrary.emptyTitle")}
      </h1>
      <p className="mx-auto mt-2 max-w-2xl text-sm text-muted-foreground">
        {t("pages.legalLibrary.emptyDescription")}
      </p>
    </section>
  );
}
