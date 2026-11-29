"use client";

import Link from "next/link";
import { useState } from "react";
import type { DeleteLegalSourceResponse } from "@lcsp/contracts/legal-source";
import { LegalSourceDeletionResult } from "../molecules/legal-source-deletion-result";
import type { MessageKey } from "@lcsp/i18n";

import {
  COLLECTION_METRIC_TONES,
  COLLECTION_METRIC_VARIANTS,
  CollectionMetricCard,
} from "@/components/molecules/collection-metric-card";
import {
  PANEL_LOADING_LAYOUTS,
  PANEL_STATES,
  PanelState,
} from "@/components/molecules/panel-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useLegalSourceQuery } from "@/lib/api/legal-source-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { AdminPageHeader } from "../molecules/admin-page-header";
import { LegalSourceEditForm } from "../molecules/legal-source-edit-form";
import { LegalSourceStartVersionDialog } from "../molecules/legal-source-start-version-dialog";
import { LegalSourceDeleteDialog } from "../molecules/legal-source-delete-dialog";
import { LegalSourceVersionsTable } from "./legal-source-versions-table";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Display a legal source's metadata, lifecycle indicators, edit/delete controls, and version history.
 * Business rules:
 * - Displays authoritative active and draft version counts via CollectionMetricCard indicators.
 * - Preserves authorized draft creation vs existing draft navigation and source deletion rules.
 * Execution flow:
 * 1. Load source detail and version summaries via useLegalSourceQuery(sourceId).
 * 2. Render header, version summary indicators, metadata edit/delete card, and LegalSourceVersionsTable.
 * Failure cases:
 * - Loading and error states render skeleton or destructive alert with retry without fabricating versions.
 * Side effects:
 * - Executes read query and delegates mutations to child edit, start-version, and delete dialogs.
 */
export function LegalSourceDetailPage({ sourceId }: { sourceId: string }) {
  const sourceQuery = useLegalSourceQuery(sourceId);
  const [receipt, setReceipt] = useState<DeleteLegalSourceResponse | null>(
    null,
  );
  if (receipt) return <LegalSourceDeletionResult receipt={receipt} />;
  if (sourceQuery.isPending) {
    return (
      <PanelState
        state={PANEL_STATES.loading}
        loadingLayout={PANEL_LOADING_LAYOUTS.blocks}
        title={t("pages.legalSources.sourceLabel")}
      />
    );
  }
  if (sourceQuery.isError) {
    return (
      <PanelState
        state={PANEL_STATES.error}
        description={t("pages.legalSources.loadFailed")}
        actionLabel={t("pages.legalSources.tryAgain")}
        onAction={() => void sourceQuery.refetch()}
      />
    );
  }

  const source = sourceQuery.data;
  const openDraft = source.openDraftVersionId
    ? source.versions.find(
        (version) => version.id === source.openDraftVersionId,
      )
    : undefined;
  const activeVersion = source.activeVersion;

  return (
    <div
      className="flex flex-col gap-6 pb-12"
      data-component="LegalSourceDetailPage"
    >
      <Link
        href="/admin/legal-sources"
        className="w-fit text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        {t("pages.legalSources.listTitle")}
      </Link>
      <AdminPageHeader
        title={source.name}
        description={source.description ?? source.slug}
      />
      <section
        aria-label={t("pages.legalSources.versionsTitle")}
        className="grid gap-3 sm:grid-cols-3"
      >
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.indicator}
          tone={COLLECTION_METRIC_TONES.primary}
          label={t("pages.legalSources.versionsTitle")}
          value={source.versions.length}
          context={source.slug}
        />
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.indicator}
          tone={COLLECTION_METRIC_TONES.success}
          label={t("pages.legalSources.statuses.ACTIVE")}
          value={activeVersion ? `v${activeVersion.version}` : "—"}
          context={t("pages.legalLifecycle.activeVersion")}
        />
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.indicator}
          tone={
            openDraft
              ? COLLECTION_METRIC_TONES.warning
              : COLLECTION_METRIC_TONES.muted
          }
          label={t("pages.legalSources.statuses.DRAFT")}
          value={openDraft ? `v${openDraft.version}` : "—"}
          context={t("pages.legalSources.openDraftVersion")}
        />
      </section>
      <Card>
        <CardHeader>
          <CardTitle>{t("pages.legalSources.sourceLabel")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="font-mono text-sm text-muted-foreground">
            {t("pages.legalLifecycle.sourceId")}: {source.id}
            <span className="mt-1 block">{source.slug}</span>
          </p>
          <LegalSourceEditForm source={source} />
          <div className="flex justify-end border-t pt-4">
            <LegalSourceDeleteDialog source={source} onDeleted={setReceipt} />
          </div>
        </CardContent>
      </Card>
      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">
            {t("pages.legalSources.versionsTitle")}
          </h2>
          {source.canCreateVersion ? (
            <LegalSourceStartVersionDialog source={source} />
          ) : openDraft ? (
            <Button
              variant="outline"
              nativeButton={false}
              render={
                <Link
                  href={`/admin/legal-source-versions/${encodeURIComponent(openDraft.id)}`}
                />
              }
            >
              {t("pages.legalSources.openDraftVersion")}
            </Button>
          ) : null}
        </div>
        <LegalSourceVersionsTable versions={source.versions} />
      </section>
    </div>
  );
}
