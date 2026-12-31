"use client";

import {
  LEGAL_SOURCE_DOCUMENT_FAILURE_CODES,
  LEGAL_SOURCE_DOCUMENT_INGESTION_STATES,
  LEGAL_SOURCE_DOCUMENT_ORIGINS,
  type LegalSourceDocumentFailureCode,
  type LegalSourceDocumentView,
} from "@lcsp/contracts/legal-source";
import type { MessageKey } from "@lcsp/i18n";
import {
  DownloadIcon,
  EyeIcon,
  PencilIcon,
  RotateCwIcon,
  Trash2Icon,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  useRechunkLegalSourceDocumentMutation,
  useRemoveLegalSourceDocumentMutation,
  useRetryLegalSourceDocumentMutation,
} from "@/lib/api/legal-source-queries";
import { formatLegalEffectStatus } from "@/lib/legal-effect-status";
import { resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";
import {
  LEGAL_SOURCE_FAILURE_MESSAGE_KEYS,
  LEGAL_SOURCE_ORIGIN_MESSAGE_KEYS,
} from "../../config/legal-source-display.config";
import { legalSourceErrorMessageKey } from "../../lib/legal-source-errors";
import { LegalSourceIngestionBadge } from "../atoms/legal-source-ingestion-badge";
import { LegalSourceConfirmDialog } from "./legal-source-confirm-dialog";
import { LegalSourceDocumentProvenance } from "./legal-source-document-provenance";
import { LegalSourceEffectMetadataDialog } from "./legal-source-effect-metadata-dialog";

const t = (key: string) => resolveAppMessage(key as MessageKey);

export function LegalSourceDocumentRow({
  versionId,
  document,
  canEditEffect,
  onError,
}: {
  versionId: string;
  document: LegalSourceDocumentView;
  canEditEffect: boolean;
  onError: (key: string) => void;
}) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [editEffect, setEditEffect] = useState(false);
  const [confirmRechunk, setConfirmRechunk] = useState(false);
  const retry = useRetryLegalSourceDocumentMutation(versionId);
  const rechunk = useRechunkLegalSourceDocumentMutation(versionId);
  const remove = useRemoveLegalSourceDocumentMutation(versionId);
  // Keep one active badge through submission and queueing of this attempt. Only the display state is mapped.
  const rechunkQueued =
    document.ingestionState === LEGAL_SOURCE_DOCUMENT_INGESTION_STATES.PENDING &&
    rechunk.data?.attempt === document.attempt;
  const badgeState =
    rechunk.isPending || rechunkQueued
      ? LEGAL_SOURCE_DOCUMENT_INGESTION_STATES.PROCESSING
      : document.ingestionState;

  async function retryDocument() {
    try {
      await retry.mutateAsync(document.id);
    } catch (error) {
      onError(legalSourceErrorMessageKey(error));
    }
  }

  /**
   * Business purpose: Rebuild the chunks of an already ingested document from its stored original after the Admin confirmed the discard.
   *
   * Business rules:
   * - Offered only when the server marks the document canRechunk (READY, DRAFT version, stored original); the server re-validates eligibility.
   *
   * Execution flow:
   * 1. Close the confirmation as soon as the administrator submits it.
   * 2. Send the re-chunk request and show submission progress in the document row.
   *
   * Failure cases:
   * - A rejected request surfaces the localized problem via onError and restores the row's available action.
   *
   * Side effects:
   * - One re-chunk mutation; the server deletes the old chunks and queues re-ingestion.
   */
  async function rechunkDocument() {
    // Confirmation is complete. The row shows request progress until the server responds.
    setConfirmRechunk(false);
    try {
      await rechunk.mutateAsync(document.id);
    } catch (error) {
      onError(legalSourceErrorMessageKey(error));
    }
  }

  async function removeDocument() {
    try {
      await remove.mutateAsync(document.id);
      setConfirmRemove(false);
    } catch (error) {
      onError(legalSourceErrorMessageKey(error));
    }
  }

  const adminDocumentPath = `/api/admin/legal-source-versions/${encodeURIComponent(versionId)}/documents/${encodeURIComponent(document.id)}`;
  const failureKey = getFailureKey(document.failureCode);
  // Resolve canonical and historical effect tokens (e.g. NOT_STATED) to localized labels.
  const effectStatusLabel = formatLegalEffectStatus(document.sourceEffectStatus);
  const formattedEffectiveDate = formatEffectDate(document.effectiveDate);

  return (
    <tr className="group/row transition-colors hover:bg-muted/30">
      <td className="min-w-56 px-4 py-4 align-top">
        <div className="flex flex-col gap-2">
          <span className="font-medium">{document.title}</span>
          {/* Compact pill for legal effect status and effective date without redundant label prefix. */}
          <span className="inline-flex w-fit items-center gap-1.5 whitespace-nowrap rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              {effectStatusLabel}
            </span>
            {formattedEffectiveDate ? (
              <span>· {formattedEffectiveDate}</span>
            ) : null}
          </span>
        </div>
      </td>
      {/* Dedicated status column without processing attempt counter. */}
      <td className="whitespace-nowrap px-4 py-4 align-top">
        <div className="flex flex-col gap-1.5">
          {/* Keep the existing live region as the active badge gives way to the server's final state. */}
          <div role="status">
            <LegalSourceIngestionBadge state={badgeState} />
          </div>
          {failureKey ? (
            <span className="text-xs text-destructive">{t(failureKey)}</span>
          ) : null}
        </div>
      </td>
      <td className="px-4 py-4 align-top">
        {t(LEGAL_SOURCE_ORIGIN_MESSAGE_KEYS[document.origin] as MessageKey)}
        <LegalSourceDocumentProvenance document={document} />
        {document.origin === LEGAL_SOURCE_DOCUMENT_ORIGINS.URL_IMPORT ? (
          <LegalSourceProvenance document={document} />
        ) : null}
      </td>
      {/* Omit structureProfileUsedLabel line; keep media type only. */}
      <td className="px-4 py-4 align-top text-xs">
        <span>{document.mediaType ?? "—"}</span>
      </td>
      <td className="whitespace-nowrap px-4 py-4 align-top">
        {formatBytes(document.byteLength)}
      </td>
      <td className="px-4 py-4 align-top">{document.chunkCount}</td>
      <td className="px-4 py-4 align-top">
        {/* Icon-only row actions revealed on row hover/focus-within with accessible shadcn Tooltips. */}
        <TooltipProvider>
          <div className="flex items-center gap-1.5 opacity-100 transition-opacity md:opacity-0 md:group-hover/row:opacity-100 md:group-focus-within/row:opacity-100">
            {canEditEffect &&
            document.ingestionState ===
              LEGAL_SOURCE_DOCUMENT_INGESTION_STATES.READY ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      aria-label={t("pages.legalSources.editEffectStatus")}
                      onClick={() => setEditEffect(true)}
                    >
                      <PencilIcon aria-hidden="true" />
                    </Button>
                  }
                />
                <TooltipContent>
                  {t("pages.legalSources.editEffectStatus")}
                </TooltipContent>
              </Tooltip>
            ) : null}
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    aria-label={t("pages.legalSources.inspectChunks")}
                    nativeButton={false}
                    render={
                      <Link
                        href={`/admin/legal-source-versions/${encodeURIComponent(versionId)}/documents/${encodeURIComponent(document.id)}`}
                      />
                    }
                  >
                    <EyeIcon aria-hidden="true" />
                  </Button>
                }
              />
              <TooltipContent>
                {t("pages.legalSources.inspectChunks")}
              </TooltipContent>
            </Tooltip>
            {document.hasOriginal ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      aria-label={t("pages.legalSources.downloadOriginal")}
                      nativeButton={false}
                      render={
                        <a href={`${adminDocumentPath}/original`} download />
                      }
                    >
                      <DownloadIcon aria-hidden="true" />
                    </Button>
                  }
                />
                <TooltipContent>
                  {t("pages.legalSources.downloadOriginal")}
                </TooltipContent>
              </Tooltip>
            ) : null}
            {document.canRetry ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      aria-label={t(
                        retry.isPending
                          ? "pages.legalSources.retryingDocument"
                          : "pages.legalSources.retryDocument",
                      )}
                      disabled={retry.isPending}
                      onClick={() => void retryDocument()}
                    >
                      {retry.isPending ? (
                        <Spinner aria-hidden="true" />
                      ) : (
                        <RotateCwIcon aria-hidden="true" />
                      )}
                    </Button>
                  }
                />
                <TooltipContent>
                  {t(
                    retry.isPending
                      ? "pages.legalSources.retryingDocument"
                      : "pages.legalSources.retryDocument",
                  )}
                </TooltipContent>
              </Tooltip>
            ) : null}
            {document.canRechunk ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="outline"
                      size="icon-sm"
                      aria-label={t("pages.legalSources.rechunkDocument")}
                      disabled={rechunk.isPending}
                      onClick={() => setConfirmRechunk(true)}
                    >
                      {/* Submission progress is already visible in the status cell. */}
                      <RotateCwIcon aria-hidden="true" />
                    </Button>
                  }
                />
                <TooltipContent>
                  {t("pages.legalSources.rechunkDocument")}
                </TooltipContent>
              </Tooltip>
            ) : null}
            {document.canRemove ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      variant="destructive"
                      size="icon-sm"
                      aria-label={t("pages.legalSources.removeDocument")}
                      onClick={() => setConfirmRemove(true)}
                    >
                      <Trash2Icon aria-hidden="true" />
                    </Button>
                  }
                />
                <TooltipContent>
                  {t("pages.legalSources.removeDocument")}
                </TooltipContent>
              </Tooltip>
            ) : null}
          </div>
        </TooltipProvider>
        {/* Re-chunk can replace saved document effect. Reuse the processing label as the dialog closes. */}
        <LegalSourceConfirmDialog
          open={confirmRechunk}
          onOpenChange={setConfirmRechunk}
          titleKey="pages.legalSources.rechunkTitle"
          descriptionKey="pages.legalSources.rechunkDescription"
          confirmKey="pages.legalSources.confirmRechunk"
          pendingKey="pages.legalSources.ingestionStates.PROCESSING"
          pending={rechunk.isPending}
          onConfirm={() => void rechunkDocument()}
        />
        <LegalSourceConfirmDialog
          open={confirmRemove}
          onOpenChange={setConfirmRemove}
          titleKey="pages.legalSources.removeTitle"
          descriptionKey="pages.legalSources.removeDescription"
          confirmKey="pages.legalSources.confirmRemove"
          pendingKey="pages.legalSources.removingDocument"
          pending={remove.isPending}
          destructive
          onConfirm={() => void removeDocument()}
        />
        <LegalSourceEffectMetadataDialog
          versionId={versionId}
          document={document}
          open={editEffect}
          onOpenChange={setEditEffect}
          onError={onError}
        />
      </td>
    </tr>
  );
}

function LegalSourceProvenance({
  document,
}: {
  document: LegalSourceDocumentView;
}) {
  const provenance = document.provenance;
  if (!provenance) return null;
  const requested = valueOf(provenance, "requestedUrl");
  const finalUrl = valueOf(provenance, "finalUrl");
  const retrievedAt = valueOf(provenance, "retrievedAt");
  const httpStatus = valueOf(provenance, "httpStatus");
  const redirects = valueOf(provenance, "redirects");
  return (
    <details className="mt-2 max-w-64 text-xs">
      <summary className="cursor-pointer text-primary underline-offset-4 hover:underline">
        {t("pages.legalSources.provenanceTitle")}
      </summary>
      <dl className="mt-2 flex flex-col gap-1 text-muted-foreground">
        {/* Administrators can compare an unrecognized upload with the Gazette original. */}
        <LegalSourceProvenanceValue
          labelKey="pages.legalSources.sha256Label"
          value={document.sourceSha256}
        />
        {requested ? (
          <LegalSourceProvenanceValue
            labelKey="pages.legalSources.requestedUrlLabel"
            value={requested}
          />
        ) : null}
        {finalUrl ? (
          <LegalSourceProvenanceValue
            labelKey="pages.legalSources.finalUrlLabel"
            value={finalUrl}
          />
        ) : null}
        {retrievedAt ? (
          <LegalSourceProvenanceValue
            labelKey="pages.legalSources.retrievedAtLabel"
            value={retrievedAt}
          />
        ) : null}
        {httpStatus ? (
          <LegalSourceProvenanceValue
            labelKey="pages.legalSources.httpStatusLabel"
            value={httpStatus}
          />
        ) : null}
        {redirects ? (
          <LegalSourceProvenanceValue
            labelKey="pages.legalSources.redirectsLabel"
            value={redirects}
          />
        ) : null}
      </dl>
    </details>
  );
}

function LegalSourceProvenanceValue({
  labelKey,
  value,
}: {
  labelKey: string;
  value: string;
}) {
  return (
    <div className="wrap-break-word">
      <dt className="font-medium text-foreground">{t(labelKey)}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function valueOf(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key];
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : undefined;
}

function getFailureKey(code: string | null): string | undefined {
  const knownCode = Object.values(LEGAL_SOURCE_DOCUMENT_FAILURE_CODES).find(
    (value) => value === code,
  ) as LegalSourceDocumentFailureCode | undefined;
  return knownCode ? LEGAL_SOURCE_FAILURE_MESSAGE_KEYS[knownCode] : undefined;
}

function formatBytes(bytes: number | null) {
  if (bytes === null) return "—";
  const megabytes = bytes / (1024 * 1024);
  return new Intl.NumberFormat(appLocale, {
    style: "unit",
    unit: "megabyte",
    unitDisplay: "short",
    maximumFractionDigits: 2,
  }).format(megabytes);
}

function formatEffectDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat(appLocale, {
    dateStyle: "medium",
  }).format(parsed);
}
