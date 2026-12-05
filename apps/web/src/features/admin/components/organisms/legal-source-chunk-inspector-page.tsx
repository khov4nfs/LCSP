"use client";

import { useState } from "react";
import type { MessageKey } from "@lcsp/i18n";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useLegalSourceChunkPageQuery,
  useLegalSourceVersionQuery,
} from "@/lib/api/legal-source-queries";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { LEGAL_SOURCE_LIFECYCLE_STATUSES } from "@lcsp/contracts/legal-source";
import { LEGAL_SOURCE_CHUNK_PAGE_SIZES } from "../../config/legal-source-display.config";
import { useAdminBreadcrumbTrail } from "../../hooks/use-admin-breadcrumb-trail";
import { legalLibraryVersionLabel } from "../../utils/legal-library-version-overview";
import { LegalProvisionHeading } from "../molecules/legal-provision-heading";
import { LegalRuleReferencePreview } from "../molecules/legal-rule-reference-preview";
import { LegalRelationsPanel } from "./legal-relations-panel";

const t = (key: string) => resolveAppMessage(key as MessageKey);

export function LegalSourceChunkInspectorPage({
  versionId,
  documentRowId,
}: {
  versionId: string;
  documentRowId: string;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(25);
  const query = useLegalSourceChunkPageQuery({
    versionId,
    documentRowId,
    page,
    pageSize,
  });
  // The version detail names this document's stable id, which scopes the relations shown below the provisions.
  const version = useLegalSourceVersionQuery(versionId);
  const document = version.data?.documents.find(
    (item) => item.id === documentRowId,
  );

  // Why: this screen is two levels below the version list (version > chunk inspector), but the
  // header trail only knew the outer section. How: contributes "Version vX" as a link back to the
  // version page and the inspector title as the current page; nothing is registered until the
  // version label is known. Invariant: the back target is the same route as the in-page back link.
  useAdminBreadcrumbTrail(
    10,
    version.data
      ? [
          {
            key: "version",
            label: `${t("pages.legalSources.versionLabel")} ${legalLibraryVersionLabel(version.data.version)}`,
            href: `/admin/legal-source-versions/${encodeURIComponent(versionId)}`,
          },
          { key: "inspector", label: t("pages.legalSources.chunkInspectorTitle") },
        ]
      : null,
  );

  if (query.isPending) return <Skeleton className="h-72 w-full" />;
  if (query.isError) {
    return (
      <Alert variant="destructive">
        <AlertDescription className="flex items-center justify-between gap-3">
          <span>{t("pages.legalSources.loadFailed")}</span>
          <Button variant="outline" onClick={() => void query.refetch()}>
            {t("pages.legalSources.tryAgain")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const chunks = query.data;
  const totalPages = Math.max(1, Math.ceil(chunks.total / chunks.pageSize));
  return (
    <div className="flex flex-col gap-6 pb-12">
      {/* Why: the "back to version" link was removed; the breadcrumb (… > Phiên bản vX > Kiểm tra điều khoản) links to the version page. */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">
            {t("pages.legalSources.chunkInspectorTitle")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {formatAppMessage(
              "pages.legalSources.chunkCountForPage" as MessageKey,
              {
                count: chunks.items.length,
              },
            )}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="chunk-page-size">
            {t("pages.legalSources.pageSizeLabel")}
          </Label>
          <select
            id="chunk-page-size"
            value={pageSize}
            onChange={(event) => {
              setPageSize(Number(event.currentTarget.value));
              setPage(1);
            }}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm"
          >
            {LEGAL_SOURCE_CHUNK_PAGE_SIZES.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </div>
      </div>
      {chunks.items.length > 0 ? (
        <div className="flex flex-col gap-4">
          {chunks.items.map((chunk) => (
            <Card key={chunk.id}>
              {/* Split each provision card into a 2-column grid: hierarchical provision text on the left and resolved cross-references on the right. */}
              <CardContent className="grid min-w-0 gap-4 md:grid-cols-2">
                <div className="min-w-0">
                  <LegalProvisionHeading
                    versionId={versionId}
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
          ))}
        </div>
      ) : (
        <p className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">
          {t("pages.legalSources.emptyChunks")}
        </p>
      )}
      <nav
        aria-label={t("pages.legalSources.chunkInspectorTitle")}
        className="flex items-center justify-between gap-3"
      >
        <Button
          type="button"
          variant="outline"
          disabled={page <= 1}
          onClick={() => setPage((current) => Math.max(1, current - 1))}
        >
          {t("pages.legalSources.previousPage")}
        </Button>
        <span className="text-sm text-muted-foreground">
          {formatAppMessage("pages.legalSources.pageLabel" as MessageKey, {
            page: chunks.page,
            totalPages,
          })}
        </span>
        <Button
          type="button"
          variant="outline"
          disabled={page >= totalPages}
          onClick={() =>
            setPage((current) => Math.min(totalPages, current + 1))
          }
        >
          {t("pages.legalSources.nextPage")}
        </Button>
      </nav>
      {document && version.data ? (
        <LegalRelationsPanel
          versionId={versionId}
          documentId={document.documentId}
          canReview={
            version.data.status === LEGAL_SOURCE_LIFECYCLE_STATUSES.draft
          }
        />
      ) : null}
    </div>
  );
}
