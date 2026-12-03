"use client";

import Link from "next/link";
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
import { useLegalLibraryVersionsQuery } from "@/lib/api/legal-library-version-queries";
import { resolveAppMessage } from "@/lib/i18n";
import {
  legalLibraryVersionLabel,
  projectLegalLibraryVersions,
} from "../../utils/legal-library-version-overview";
import { AdminPageHeader } from "../molecules/admin-page-header";
import { LegalSourceStartVersionDialog } from "../molecules/legal-source-start-version-dialog";
import { LegalSourceVersionsTable } from "./legal-source-versions-table";

const t = (key: string) => resolveAppMessage(key as MessageKey);
const NO_VALUE = "—";

/**
 * Business purpose: Be the Admin entry point of the single legal library: list its Legal Source Versions and start the next draft.
 * Business rules:
 * - Shows only version data (label, status, document and provision counts, dates); no Legal Source name or slug.
 * - Starting a version follows the server's canCreateVersion; while a draft is open the start action is disabled and the open draft is linked instead.
 * Execution flow:
 * 1. Load the version list via useLegalLibraryVersionsQuery and project it newest first.
 * 2. Render the header actions, version indicators and the versions table, or an empty state offering the first draft.
 * Failure cases:
 * - Loading and error states render a skeleton or an alert with retry without fabricating versions.
 * Side effects:
 * - Executes the read-only list query and delegates draft creation to LegalSourceStartVersionDialog.
 */
export function LegalLibraryVersionsPage() {
  const list = useLegalLibraryVersionsQuery();

  if (list.isPending) {
    return (
      <PanelState
        state={PANEL_STATES.loading}
        loadingLayout={PANEL_LOADING_LAYOUTS.blocks}
        title={t("pages.legalSources.versionListTitle")}
      />
    );
  }
  if (list.isError) {
    return (
      <PanelState
        state={PANEL_STATES.error}
        description={t("pages.legalSources.versionListLoadFailed")}
        actionLabel={t("pages.legalSources.tryAgain")}
        onAction={() => void list.refetch()}
      />
    );
  }

  const overview = projectLegalLibraryVersions(list.data);
  const hasVersions = overview.versions.length > 0;

  return (
    <div
      className="flex flex-col gap-6 pb-12"
      data-component="LegalLibraryVersionsPage"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <AdminPageHeader
          title={t("pages.legalSources.versionListTitle")}
          description={t("pages.legalSources.versionListDescription")}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            nativeButton={false}
            render={<Link href="/admin/compliance-rule-sets" />}
          >
            {t("pages.complianceRuleSets.views.ruleSets")}
          </Button>
          {overview.openDraftHref ? (
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link href={overview.openDraftHref} />}
            >
              {t("pages.legalSources.openDraftVersion")}
            </Button>
          ) : null}
          {hasVersions ? (
            <LegalSourceStartVersionDialog
              versions={overview.versions}
              canCreateVersion={overview.canStartVersion}
            />
          ) : null}
        </div>
      </div>

      {overview.openDraftHref ? (
        <p className="text-sm text-muted-foreground">
          {t("pages.legalSources.draftAlreadyOpen")}
        </p>
      ) : null}

      {hasVersions ? (
        <>
          <section
            aria-label={t("pages.legalSources.versionsTitle")}
            className="grid gap-3 sm:grid-cols-3"
          >
            <CollectionMetricCard
              variant={COLLECTION_METRIC_VARIANTS.indicator}
              tone={COLLECTION_METRIC_TONES.primary}
              label={t("pages.legalSources.versionsTitle")}
              value={overview.versions.length}
              context={t("pages.legalSources.versionListTitle")}
            />
            <CollectionMetricCard
              variant={COLLECTION_METRIC_VARIANTS.indicator}
              tone={COLLECTION_METRIC_TONES.success}
              label={t("pages.legalSources.statuses.ACTIVE")}
              value={
                overview.activeVersion
                  ? legalLibraryVersionLabel(overview.activeVersion.version)
                  : NO_VALUE
              }
              context={t("pages.legalLifecycle.activeVersion")}
            />
            <CollectionMetricCard
              variant={COLLECTION_METRIC_VARIANTS.indicator}
              tone={
                overview.openDraftVersion
                  ? COLLECTION_METRIC_TONES.warning
                  : COLLECTION_METRIC_TONES.muted
              }
              label={t("pages.legalSources.statuses.DRAFT")}
              value={
                overview.openDraftVersion
                  ? legalLibraryVersionLabel(overview.openDraftVersion.version)
                  : NO_VALUE
              }
              context={t("pages.legalSources.openDraftVersion")}
            />
          </section>
          <section className="flex flex-col gap-4">
            <h2 className="text-lg font-semibold">
              {t("pages.legalSources.versionsTitle")}
            </h2>
            <LegalSourceVersionsTable versions={overview.versions} />
          </section>
        </>
      ) : (
        <section className="flex flex-col items-center gap-4 rounded-xl border border-dashed p-8 text-center">
          <div className="flex flex-col gap-2">
            <h2 className="text-lg font-semibold">
              {t("pages.legalSources.versionListEmptyTitle")}
            </h2>
            <p className="mx-auto max-w-xl text-sm text-muted-foreground">
              {t("pages.legalSources.versionListEmptyDescription")}
            </p>
          </div>
          <LegalSourceStartVersionDialog
            versions={overview.versions}
            canCreateVersion={overview.canStartVersion}
            triggerLabelKey="pages.legalSources.startFirstVersion"
          />
        </section>
      )}
    </div>
  );
}
