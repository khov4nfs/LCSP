"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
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
import {
  COMPLIANCE_RULE_SET_VIEWS,
  type ComplianceRuleSetView,
} from "../../config/rule-set-lifecycle.config";
import { AdminPageHeader } from "../molecules/admin-page-header";
import { ComplianceRuleSetActiveCard } from "../molecules/compliance-rule-set-active-card";
import { ComplianceRuleSetHistoryTable } from "./compliance-rule-set-history-table";
import { RuleSetPreparationList } from "./rule-set-preparation-list";
import { PendingRuleGroupings } from "./pending-rule-groupings";
import { LocalizationOperationsQueue } from "./localization-operations-queue";
import { LegalRuleCatalogWorkflow } from "./legal-rule-catalog-workflow";
import { RuleSetReactivationDialog } from "./rule-set-reactivation-dialog";

const t = (key: string) => resolveAppMessage(key as MessageKey);

const VIEW_QUERY_MAP: Record<string, ComplianceRuleSetView> = {
  prepare: COMPLIANCE_RULE_SET_VIEWS.PREPARE_RULES,
  recovery: COMPLIANCE_RULE_SET_VIEWS.RECOVERY_HISTORY,
  governance: COMPLIANCE_RULE_SET_VIEWS.GOVERNANCE,
};

/**
 * Business purpose: Coordinate Admin compliance rule set governance across separated sub-views: Rule Set management (Figma Frame 52), Selected-Rule Preparation & Import (Frames 94/97/114/116), Recovery & Run History (Frames 112–113), and Governance queues.
 *
 * Business rules:
 * - Overview & Rule Set Management view loads by default on `/admin/compliance-rule-sets` without mutating the canonical URL unless a `preparationBatchId` query pin explicitly targets a batch.
 * - Chunking does not start preparation; LegalRule selection is explicit and `DEVELOPMENT_ONLY` is the fixed canonical business scope (LCSP-424).
 * - Reactivating a superseded version requires an existing ACTIVE rule set and zero unresolved preparation runs; final admission stays server-enforced.
 *
 * Execution flow:
 * 1. Resolve optional initial query context inside `<Suspense>`.
 * 2. Load rule set and preparation history from `useComplianceRuleSetHistoryQuery`.
 * 3. Present KPI spotlight cards, accessible navigation tabs separating workflows cleanly, and the active sub-view panel.
 *
 * Failure cases:
 * - Loading and API failures remain visible without fabricated run state.
 *
 * Side effects:
 * - Read subscriptions and explicit preparation, import, activation, recovery, and reactivation mutations.
 */
export function ComplianceRuleSetsPage({
  initialView,
}: {
  initialView?: ComplianceRuleSetView;
}) {
  return (
    <Suspense fallback={<Skeleton className="h-72 w-full" />}>
      <ComplianceRuleSetsContent initialView={initialView} />
    </Suspense>
  );
}

/**
 * Business purpose: Read search params inside Suspense and render the separated Rule Set governance workspace views without stacking unrelated workflows together.
 *
 * Business rules:
 * - Explicit user tab clicks override query-derived initial view cleanly without rewriting `/admin/compliance-rule-sets`.
 *
 * Execution flow:
 * 1. Read optional `preparationBatchId` or `view` query hints.
 * 2. Compute current active tab view.
 * 3. Render KPI header strip, tab bar, active tab panel, and controlled reactivation dialog.
 *
 * Failure cases:
 * - Query fetch errors display retry action cleanly.
 *
 * Side effects:
 * - Subscribes to compliance rule set history queries.
 */
function ComplianceRuleSetsContent({
  initialView,
}: {
  initialView?: ComplianceRuleSetView;
}) {
  const searchParams = useSearchParams();
  const batchParam = searchParams?.get("preparationBatchId");
  const viewParam = searchParams?.get("view");
  const queryDerivedView = batchParam
    ? COMPLIANCE_RULE_SET_VIEWS.PREPARE_RULES
    : viewParam && VIEW_QUERY_MAP[viewParam]
      ? VIEW_QUERY_MAP[viewParam]
      : COMPLIANCE_RULE_SET_VIEWS.RULE_SETS;

  const [selectedView, setSelectedView] =
    useState<ComplianceRuleSetView | null>(initialView ?? null);
  const activeView = selectedView ?? queryDerivedView;

  const history = useComplianceRuleSetHistoryQuery();
  const [reactivateTargetId, setReactivateTargetId] = useState<string | null>(
    null,
  );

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
  const reactivateTarget = reactivateTargetId
    ? (history.data.ruleSets.find(
        (item) => item.ruleSetVersionId === reactivateTargetId,
      ) ?? null)
    : null;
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

  const viewTabs: Array<{
    id: ComplianceRuleSetView;
    labelKey: string;
    testId: string;
  }> = [
    {
      id: COMPLIANCE_RULE_SET_VIEWS.RULE_SETS,
      labelKey: "pages.complianceRuleSets.views.ruleSets",
      testId: "compliance-view-tab-rule-sets",
    },
    {
      id: COMPLIANCE_RULE_SET_VIEWS.PREPARE_RULES,
      labelKey: "pages.complianceRuleSets.views.prepareRules",
      testId: "compliance-view-tab-prepare",
    },
    {
      id: COMPLIANCE_RULE_SET_VIEWS.RECOVERY_HISTORY,
      labelKey: "pages.complianceRuleSets.views.recoveryHistory",
      testId: "compliance-view-tab-recovery",
    },
    {
      id: COMPLIANCE_RULE_SET_VIEWS.GOVERNANCE,
      labelKey: "pages.complianceRuleSets.views.governance",
      testId: "compliance-view-tab-governance",
    },
  ];

  return (
    <div
      className="flex min-w-0 max-w-full flex-col gap-6 pb-12"
      data-component="ComplianceRuleSetsPage"
      data-figma-node="1662:4788"
    >
      <AdminPageHeader
        title={t("pages.complianceRuleSets.title")}
        description={t("pages.complianceRuleSets.description")}
        actionSlot={
          <Button
            type="button"
            onClick={() =>
              setSelectedView(COMPLIANCE_RULE_SET_VIEWS.PREPARE_RULES)
            }
          >
            {t("pages.complianceRuleSets.prepareRulesCta")}
          </Button>
        }
      />

      <section
        aria-label={t("pages.complianceRuleSets.history")}
        className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4"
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

      <nav
        aria-label={t("pages.complianceRuleSets.title")}
        role="tablist"
        className="flex min-w-0 flex-wrap gap-2 border-b border-border pb-3"
      >
        {viewTabs.map((tab) => {
          const isCurrent = activeView === tab.id;
          return (
            <Button
              key={tab.id}
              type="button"
              role="tab"
              size="sm"
              aria-selected={isCurrent}
              data-testid={tab.testId}
              variant={isCurrent ? "secondary" : "outline"}
              onClick={() => setSelectedView(tab.id)}
            >
              {t(tab.labelKey)}
            </Button>
          );
        })}
      </nav>

      {activeView === COMPLIANCE_RULE_SET_VIEWS.PREPARE_RULES ? (
        <div
          id="prepare-compliance-rules"
          role="tabpanel"
          className="min-w-0 max-w-full space-y-4"
        >
          <LegalRuleCatalogWorkflow
            sourceId={history.data.preparation.legalSourceVersionId}
          />
        </div>
      ) : activeView === COMPLIANCE_RULE_SET_VIEWS.RECOVERY_HISTORY ? (
        <section
          id="preparation-history"
          role="tabpanel"
          className="flex min-w-0 max-w-full flex-col gap-4"
        >
          <h2 className="text-base font-semibold">
            {t("pages.complianceRuleSets.preparations")}
          </h2>
          <RuleSetPreparationList
            preparations={history.data.preparations}
            availability={history.data.preparation}
            ruleSets={history.data.ruleSets}
          />
        </section>
      ) : activeView === COMPLIANCE_RULE_SET_VIEWS.GOVERNANCE ? (
        <div role="tabpanel" className="min-w-0 max-w-full space-y-6">
          <PendingRuleGroupings />
          <LocalizationOperationsQueue />
        </div>
      ) : (
        <div role="tabpanel" className="min-w-0 max-w-full space-y-6">
          <ComplianceRuleSetActiveCard ruleSet={active} />

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                setSelectedView(COMPLIANCE_RULE_SET_VIEWS.RECOVERY_HISTORY)
              }
            >
              {t("pages.complianceRuleSets.jumpToPreparations")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                setSelectedView(COMPLIANCE_RULE_SET_VIEWS.PREPARE_RULES)
              }
            >
              {t("pages.complianceRuleSets.prepareRulesCta")}
            </Button>
          </div>

          {trailVersions.length > 0 ? (
            <section className="min-w-0 space-y-1">
              <h2 className="text-sm font-semibold text-foreground">
                {t("pages.complianceRuleSets.versionFilters.breadcrumbTitle")}
              </h2>
              <p className="text-xs text-muted-foreground wrap-break-word">
                {trailVersions
                  .map(
                    (item) =>
                      `${item.version} · ${t(`pages.complianceRuleSets.states.${item.lifecycleState}`)}`,
                  )
                  .join(" / ")}
              </p>
            </section>
          ) : null}

          <section
            id="historical-versions"
            className="flex min-w-0 max-w-full flex-col gap-3"
          >
            <h2 className="text-base font-semibold">
              {t("pages.complianceRuleSets.history")}
            </h2>
            <ComplianceRuleSetHistoryTable
              ruleSets={history.data.ruleSets}
              activeRuleSetId={active?.ruleSetVersionId ?? null}
              hasUnresolvedPreparation={hasUnresolvedPreparation}
              onReactivate={(row) => setReactivateTargetId(row.ruleSetVersionId)}
            />
          </section>
        </div>
      )}

      <RuleSetReactivationDialog
        open={reactivateTarget !== null}
        onOpenChange={(open) => {
          if (!open) setReactivateTargetId(null);
        }}
        targetRuleSet={reactivateTarget}
        activeRuleSet={active}
        hasUnresolvedPreparation={hasUnresolvedPreparation}
      />
    </div>
  );
}
