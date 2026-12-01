"use client";

import { Suspense, useState } from "react";
import { ARTIFACT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import { RULE_SET_PREPARATION_UNRESOLVED_STATES } from "@lcsp/contracts/compliance-rule-set";
import type { MessageKey } from "@lcsp/i18n";
import {
  COLLECTION_METRIC_TONES,
  COLLECTION_METRIC_VARIANTS,
  CollectionMetricCard,
} from "@/components/molecules/collection-metric-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { resolveAppMessage } from "@/lib/i18n";
import { useComplianceRuleSetHistoryQuery } from "@/lib/api/compliance-rule-set-queries";
import type { ComplianceRuleSetRow } from "../../types/compliance-rule-sets.types";
import { AdminPageHeader } from "../molecules/admin-page-header";
import { ComplianceRuleSetActiveCard } from "../molecules/compliance-rule-set-active-card";
import { ComplianceRuleSetHistoryTable } from "./compliance-rule-set-history-table";
import { RuleSetPreparationList } from "./rule-set-preparation-list";
import { PendingRuleGroupings } from "./pending-rule-groupings";
import { LocalizationOperationsQueue } from "./localization-operations-queue";
import { LegalRuleCatalogWorkflow } from "./legal-rule-catalog-workflow";
import { RuleSetReactivationDialog } from "./rule-set-reactivation-dialog";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Coordinate Admin compliance rule set governance across preparation catalog selection, run history/recovery, active version inspection, and historical version reactivation (Figma Frames 52, 94/97, 112–116).
 *
 * Business rules:
 * - Chunking does not start preparation; LegalRule selection is explicit and `DEVELOPMENT_ONLY` is the fixed canonical scope.
 * - Reactivating a superseded version requires an existing ACTIVE rule set and zero unresolved preparation runs; final admission stays server-enforced.
 *
 * Execution flow:
 * 1. Load rule set and preparation history from `useComplianceRuleSetHistoryQuery`.
 * 2. Present top KPI bento strip, header preparation CTA, active rule set summary, and historical version navigation.
 * 3. Host `LegalRuleCatalogWorkflow`, `RuleSetPreparationList`, grouping/localization queues, `ComplianceRuleSetHistoryTable`, and `RuleSetReactivationDialog`.
 *
 * Failure cases:
 * - Loading and API failures remain visible without fabricated run state.
 *
 * Side effects:
 * - Read subscriptions and explicit preparation, import, activation, recovery, and reactivation mutations.
 */
export function ComplianceRuleSetsPage() {
  const history = useComplianceRuleSetHistoryQuery();
  const [reactivateTarget, setReactivateTarget] =
    useState<ComplianceRuleSetRow | null>(null);

  if (history.isPending) return <Skeleton className="h-72 w-full" />;
  if (history.isError)
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {t("pages.agenticAssessment.requestFailed")}{" "}
          <Button variant="outline" onClick={() => void history.refetch()}>
            {t("pages.agenticAssessment.retry")}
          </Button>
        </AlertDescription>
      </Alert>
    );

  const active = history.data.ruleSets.find(
    (item) => item.lifecycleState === ARTIFACT_LIFECYCLE_STATES.ACTIVE,
  );
  const activeCount = history.data.ruleSets.filter(
    (item) => item.lifecycleState === ARTIFACT_LIFECYCLE_STATES.ACTIVE,
  ).length;
  const supersededCount = Math.max(0, history.data.ruleSets.length - activeCount);
  const hasUnresolvedPreparation = history.data.preparations.some((run) =>
    (RULE_SET_PREPARATION_UNRESOLVED_STATES as readonly string[]).includes(
      run.executionState,
    ),
  );
  const trailVersions = history.data.ruleSets.slice(0, 3);

  return (
    <div
      className="flex flex-col gap-6 pb-12"
      data-component="ComplianceRuleSetsPage"
    >
      <AdminPageHeader
        title={t("pages.complianceRuleSets.title")}
        description={t("pages.complianceRuleSets.description")}
        actionSlot={
          <Button
            type="button"
            onClick={() => {
              document
                .getElementById("prepare-compliance-rules")
                ?.scrollIntoView({ behavior: "smooth" });
            }}
          >
            {t("pages.complianceRuleSets.prepareRulesCta")}
          </Button>
        }
      />

      <section
        aria-label={t("pages.complianceRuleSets.history")}
        className="grid gap-3 md:grid-cols-2 xl:grid-cols-4"
      >
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.spotlight}
          label={t("pages.complianceRuleSets.title")}
          value={history.data.ruleSets.length}
          context={t("pages.complianceRuleSets.history")}
          segments={[
            {
              key: "active",
              count: activeCount,
              toneClassName: "bg-bento-accent",
            },
            {
              key: "superseded",
              count: supersededCount,
              toneClassName: "bg-muted-foreground/50",
            },
          ]}
        />
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.indicator}
          tone={COLLECTION_METRIC_TONES.success}
          label={t("pages.complianceRuleSets.states.ACTIVE")}
          value={active ? active.version : "—"}
          context={`${active?.assessmentRuleCount ?? 0} ${t("pages.complianceRuleSets.assessmentRules")}`}
        />
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.indicator}
          tone={COLLECTION_METRIC_TONES.primary}
          label={t("pages.complianceRuleSets.requirements")}
          value={active?.legalRequirementCount ?? 0}
          context={history.data.preparation.legalSourceVersion ?? "—"}
        />
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.indicator}
          tone={COLLECTION_METRIC_TONES.warning}
          label={t("pages.complianceRuleSets.preparations")}
          value={history.data.preparations.length}
          context={t("pages.complianceRuleSets.sourceVersion")}
        />
      </section>

      <div id="prepare-compliance-rules">
        <Suspense fallback={<Skeleton className="h-72 w-full" />}>
          <LegalRuleCatalogWorkflow
            sourceId={history.data.preparation.legalSourceVersionId}
          />
        </Suspense>
      </div>

      <ComplianceRuleSetActiveCard ruleSet={active} />

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            document
              .getElementById("preparation-history")
              ?.scrollIntoView({ behavior: "smooth" });
          }}
        >
          {t("pages.complianceRuleSets.jumpToPreparations")}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            document
              .getElementById("historical-versions")
              ?.scrollIntoView({ behavior: "smooth" });
          }}
        >
          {t("pages.complianceRuleSets.jumpToVersions")}
        </Button>
      </div>

      {trailVersions.length > 0 ? (
        <section className="space-y-1">
          <h2 className="text-sm font-semibold text-foreground">
            {t("pages.complianceRuleSets.versionFilters.breadcrumbTitle")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {trailVersions
              .map(
                (item) =>
                  `${item.version} · ${t(`pages.complianceRuleSets.states.${item.lifecycleState}`)}`,
              )
              .join(" / ")}
          </p>
        </section>
      ) : null}

      <section id="preparation-history" className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">
          {t("pages.complianceRuleSets.preparations")}
        </h2>
        <RuleSetPreparationList
          preparations={history.data.preparations}
          availability={history.data.preparation}
          ruleSets={history.data.ruleSets}
        />
      </section>

      <PendingRuleGroupings />
      <LocalizationOperationsQueue />

      <section id="historical-versions" className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">
          {t("pages.complianceRuleSets.history")}
        </h2>
        <ComplianceRuleSetHistoryTable
          ruleSets={history.data.ruleSets}
          activeRuleSetId={active?.ruleSetVersionId ?? null}
          hasUnresolvedPreparation={hasUnresolvedPreparation}
          onReactivate={setReactivateTarget}
        />
      </section>

      <RuleSetReactivationDialog
        open={reactivateTarget !== null}
        onOpenChange={(open) => {
          if (!open) setReactivateTarget(null);
        }}
        targetRuleSet={reactivateTarget}
        activeRuleSet={active}
        hasUnresolvedPreparation={hasUnresolvedPreparation}
      />
    </div>
  );
}
