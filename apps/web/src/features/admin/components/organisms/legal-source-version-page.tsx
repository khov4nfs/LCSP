"use client";

import { Suspense, useState } from "react";
import { ArrowLeftIcon, RefreshCwIcon } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  LEGAL_RETRIEVAL_INDEX_STATUSES,
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
} from "@lcsp/contracts/legal-source";
import type { MessageKey } from "@lcsp/i18n";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useLegalSourceQuery,
  useActivateLegalSourceVersionMutation,
  useDiscardLegalSourceVersionMutation,
  useLegalSourceVersionQuery,
} from "@/lib/api/legal-source-queries";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";
import { LegalSourceLifecycleBadge } from "../atoms/legal-source-lifecycle-badge";
import { LegalSourceAddDocumentPanel } from "../molecules/legal-source-add-document-panel";
import { LegalSourceBlockerList } from "../molecules/legal-source-blocker-list";
import { LegalSourceConfirmDialog } from "../molecules/legal-source-confirm-dialog";
import { legalSourceErrorMessageKey } from "../../lib/legal-source-errors";
import { LegalSourceActivationDialog } from "../molecules/legal-source-activation-dialog";
import { LegalSourceDocumentTable } from "./legal-source-document-table";
import { LegalRuleCatalogWorkflow } from "./legal-rule-catalog-workflow";
import { LegalSourceResults } from "./legal-source-results";
import { LegalSourceActiveRules } from "./legal-source-active-rules";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Present one immutable version identity with documents, lineage and guarded lifecycle review.
 * Business rules: Use server capability flags for document, activation and discard operations; active and historical versions are read-only. Activation is offered only when the server reports no blockers, including the official-corpus admission blocker.
 * Execution flow:
 * 1. Load the selected version and its parent source lineage.
 * 2. Present documents and technical status, then delegate draft mutations and explicit confirmations.
 * 3. Show errors without fabricating successful lifecycle transitions.
 * Failure cases: Failed loading renders retry; stale requests cannot confirm discard; a version with any server blocker keeps activation disabled.
 * Side effects: Reads cached API data and delegates audited mutations to domain query hooks.
 */
export function LegalSourceVersionPage({ versionId }: { versionId: string }) {
  return <Suspense fallback={<Skeleton className="h-72 w-full" />}><LegalSourceVersionWorkspace key={versionId} versionId={versionId} /></Suspense>;
}

function LegalSourceVersionWorkspace({ versionId }: { versionId: string }) {
  const hasBatchLink = Boolean(useSearchParams()?.get("preparationBatchId"));
  const query = useLegalSourceVersionQuery(versionId);
  const sourceQuery = useLegalSourceQuery(query.data?.source.id ?? "");
  const discard = useDiscardLegalSourceVersionMutation(versionId);
  const activate = useActivateLegalSourceVersionMutation(versionId);
  const [activateErrorKey, setActivateErrorKey] = useState<string | null>(null);
  const [activateOpen, setActivateOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [discarded, setDiscarded] = useState(false);
  const [tab, setTab] = useState<"documents" | "build" | "results">(hasBatchLink ? "build" : "documents");
  const [buildVisited, setBuildVisited] = useState(hasBatchLink);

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

  const version = query.data;
  const versionLabel = shortVersionLabel(version.version, version.source.slug);
  if (discarded) {
    return (
      <div className="flex flex-col gap-4">
        <Alert>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{t("pages.legalSources.draftDiscarded")}</span>
            <Link
              href={`/admin/legal-sources/${encodeURIComponent(version.source.id)}`}
              className="text-primary underline-offset-4 hover:underline"
            >
              {t("pages.legalSources.sourceLink")}
            </Link>
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  const indexValid =
    version.index?.status === LEGAL_RETRIEVAL_INDEX_STATUSES.VALID;

  /**
   * Business purpose: Discard the selected unused draft only after explicit confirmation.
   * Business rules: Require current server canDiscard eligibility; the server rechecks references and authorization.
   * Execution flow:
   * 1. Refuse stale or ineligible client state.
   * 2. Submit discard and show the source return link only after server success.
   * Failure cases: Server rejection preserves the draft view and exposes the canonical error.
   * Side effects: Calls the audited discard endpoint and updates local confirmation/result state.
   */
  async function discardVersion() {
    if (!version.canDiscard || query.isFetching || query.isError) return;
    try {
      await discard.mutateAsync();
      setDiscardOpen(false);
      setDiscarded(true);
    } catch (error) {
      setErrorKey(legalSourceErrorMessageKey(error));
      void query.refetch();
    }
  }

  /**
   * Business purpose: Make a ready draft the active Legal Source Version only after the Admin confirms the replacement.
   * Business rules: Require the server's current canActivate flag; the server rechecks readiness, official-corpus admission and authorization, so the client never decides legal eligibility.
   * Execution flow:
   * 1. Refuse stale or blocked client state.
   * 2. Submit activation and close the review only after server success.
   * Failure cases: A server rejection keeps the review open with the canonical error and refreshes the version so new blockers appear.
   * Side effects: Calls the audited activation endpoint and refreshes cached version and source data.
   */
  async function activateVersion() {
    if (!version.canActivate || query.isFetching || activate.isPending) return;
    setActivateErrorKey(null);
    try {
      await activate.mutateAsync();
      setActivateOpen(false);
    } catch (error) {
      setActivateErrorKey(legalSourceErrorMessageKey(error));
      void query.refetch();
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-5 pb-12" data-figma-node="1968:14407" data-testid="legal-source-version-workspace">
      <header className="space-y-3">
        <Link href={`/admin/legal-sources/${encodeURIComponent(version.source.id)}`} className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon className="size-4" aria-hidden="true" />
          {t("pages.admin.sidebar.navLegalSources")}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-2">
            <h1 className="text-[30px] leading-9 font-semibold tracking-tight wrap-break-word">{version.source.name}</h1>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span>{t("pages.legalSources.versionLabel")} {versionLabel}</span>
              <LegalSourceLifecycleBadge status={version.status} />
              <span aria-hidden="true">·</span>
              <span>{version.readyDocumentCount}/{version.documentCount} {t("pages.legalSources.documentsTitle")}</span>
              <span aria-hidden="true">·</span>
              <span>{version.chunkCount} {t("pages.legalSources.chunkCountLabel")}</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {version.status === LEGAL_SOURCE_LIFECYCLE_STATUSES.draft ? (
              <Button type="button" size="sm" variant="outline" onClick={() => setActivateOpen(true)}>{t("pages.legalLifecycle.reviewActivation")}</Button>
            ) : null}
            <Button type="button" size="icon-sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()} aria-label={t("pages.legalLifecycle.refresh")} title={t("pages.legalLifecycle.refresh")}>
              <RefreshCwIcon className={query.isFetching ? "animate-spin" : undefined} aria-hidden="true" />
            </Button>
            {version.canDiscard ? <Button type="button" size="sm" variant="destructive" disabled={query.isFetching || discard.isPending} onClick={() => setDiscardOpen(true)}>{t("pages.legalSources.discardDraft")}</Button> : null}
          </div>
        </div>
      </header>
      {errorKey ? (
        <Alert variant="destructive">
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>{t(errorKey)}</span>
            <Button
              variant="ghost"
              onClick={() => setErrorKey(null)}
              aria-label={t("pages.legalSources.cancel")}
            >
              {t("pages.legalSources.cancel")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {version.status === LEGAL_SOURCE_LIFECYCLE_STATUSES.draft && version.blockers.length > 0 ? (
        <LegalSourceBlockerList blockers={version.blockers} />
      ) : null}
      <div className="flex flex-wrap gap-2 border-b border-border" role="group" aria-label={t("pages.legalSources.versionDetails")}>
        {([
          ["documents", "pages.legalSources.documentsTitle"],
          ["build", "pages.legalSources.buildRulesTab"],
          ["results", "pages.legalSources.resultsTab"],
        ] as const).map(([value, label]) => (
          <button key={value} type="button" aria-pressed={tab === value} aria-controls={`source-version-${value}`} onClick={() => {
            if (value === "build") setBuildVisited(true);
            setTab(value);
          }} className={`-mb-px inline-flex h-10 items-center justify-center border-b-2 bg-transparent px-4 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${tab === value ? "border-b-primary font-semibold text-primary" : "border-b-transparent text-muted-foreground hover:text-foreground"}`}>
            {t(label)}
          </button>
        ))}
      </div>
      <section id="source-version-documents" hidden={tab !== "documents"} className="space-y-4">
        {version.status !== LEGAL_SOURCE_LIFECYCLE_STATUSES.draft ? (
          <p className="text-xs text-muted-foreground">{t("pages.legalSources.immutableNotice")}</p>
        ) : null}
        <section className="space-y-3 rounded-xl border bg-card p-4">
          <h2 className="text-lg font-semibold">{t("pages.legalSources.documentsTitle")}</h2>
          <LegalSourceDocumentTable versionId={version.id} documents={version.documents} canEditEffect={version.status === LEGAL_SOURCE_LIFECYCLE_STATUSES.draft} onError={setErrorKey} />
        </section>
        {version.canAddDocuments ? <LegalSourceAddDocumentPanel versionId={version.id} /> : null}
        {tab === "documents" && version.status === LEGAL_SOURCE_LIFECYCLE_STATUSES.active ? (
          <LegalSourceActiveRules versionId={version.id} documents={version.documents} />
        ) : null}
      </section>
      <section id="source-version-build" hidden={tab !== "build"}>
        {buildVisited ? (
          <Suspense fallback={<Skeleton className="h-72 w-full" />}>
            <LegalRuleCatalogWorkflow key={version.id} sourceId={version.id} sourceVersionName={`${version.source.name} · ${versionLabel}`} />
          </Suspense>
        ) : null}
      </section>
      <section id="source-version-results" hidden={tab !== "results"}>
        {tab === "results" ? <LegalSourceResults key={version.id} versionId={version.id} documents={version.documents} /> : null}
      </section>
      <details className="rounded-lg border bg-card p-4">
        <summary className="cursor-pointer font-medium">
          {t("pages.legalSources.versionDetails")}
        </summary>
        <Card>
          <CardHeader>
            <CardTitle className="sr-only">{t("pages.legalSources.versionDetails")}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
            <SummaryValue labelKey="pages.legalSources.createdAtLabel" value={formatDate(version.createdAt)} />
            {version.basedOnVersionId && sourceQuery.data?.versions.find((v) => v.id === version.basedOnVersionId) ? (
              <SummaryValue labelKey="pages.legalLifecycle.basedOn" value={shortVersionLabel(sourceQuery.data.versions.find((v) => v.id === version.basedOnVersionId)!.version, version.source.slug)} />
            ) : null}
            <div className="flex flex-col gap-1">
              <span className="text-sm text-muted-foreground">
                {t("pages.legalSources.indexLabel")}
              </span>
              <span
                className={
                  indexValid
                    ? "text-sm font-medium text-emerald-700 dark:text-emerald-300"
                    : "text-sm font-medium text-destructive"
                }
              >
                {t(
                  indexValid
                    ? "pages.legalSources.indexValid"
                    : "pages.legalSources.indexInvalid",
                )}
              </span>
            </div>
            {version.index?.validatedAt ? (
              <SummaryValue
                labelKey="pages.legalSources.validatedAtLabel"
                value={formatDate(version.index.validatedAt)}
              />
            ) : null}
            {version.activatedAt ? (
              <SummaryValue
                labelKey="pages.legalSources.activatedAtLabel"
                value={formatDate(version.activatedAt)}
              />
            ) : null}
            {version.ruleSetCount > 0 ? (
              <p className="text-sm text-muted-foreground md:col-span-2 xl:col-span-3">
                {formatAppMessage(
                  "pages.legalSources.ruleSetReferenceCount" as MessageKey,
                  {
                    count: version.ruleSetCount,
                  },
                )}
              </p>
            ) : null}
          </CardContent>
        </Card>
      </details>
      <LegalSourceActivationDialog
        open={activateOpen}
        onOpenChange={(open) => {
          setActivateOpen(open);
          if (!open) setActivateErrorKey(null);
        }}
        version={version}
        activeVersion={sourceQuery.data?.activeVersion?.version}
        pending={activate.isPending || query.isFetching}
        errorKey={activateErrorKey}
        onConfirm={() => void activateVersion()}
      />
      <LegalSourceConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        titleKey="pages.legalSources.discardTitle"
        descriptionKey="pages.legalSources.discardDescription"
        confirmKey="pages.legalSources.confirmDiscard"
        pendingKey="pages.legalSources.discarding"
        pending={discard.isPending}
        disabled={!version.canDiscard || query.isFetching || query.isError}
        context={`${version.source.name} · ${versionLabel}`}
        destructive
        onConfirm={() => void discardVersion()}
      />
    </div>
  );
}

function SummaryValue({
  labelKey,
  value,
}: {
  labelKey: string;
  value: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm text-muted-foreground">{t(labelKey)}</span>
      <span className="break-words text-sm font-medium">{value}</span>
    </div>
  );
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(appLocale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}


/** Strip a duplicated source slug from the display label, not from the stored identity. */
export function shortVersionLabel(version: string, sourceSlug: string): string {
  const suffix = version.slice(sourceSlug.length);
  if (sourceSlug && version.toLowerCase().startsWith(sourceSlug.toLowerCase()) && /^[.\\-_]/.test(suffix)) {
    return suffix.replace(/^[.\\-_]+/, "") || version;
  }
  const numericSuffix = version.match(/(?:^|[.\\-_])(v\\d+(?:[.\\-_]\\d+)*)$/i);
  return numericSuffix?.[1] ?? version;
}
