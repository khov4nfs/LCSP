"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { MessageKey } from "@lcsp/i18n";
import { ARTIFACT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  LEGAL_CONTEXT_RELATION_KINDS,
  RULE_SET_PREPARATION_UNRESOLVED_STATES,
} from "@lcsp/contracts/compliance-rule-set";
import { StatusBadge } from "@/components/atoms/status-badge";
import {
  COLLECTION_METRIC_TONES,
  COLLECTION_METRIC_VARIANTS,
  CollectionMetricCard,
} from "@/components/molecules/collection-metric-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { formatLegalEffectStatus } from "@/lib/legal-effect-status";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useComplianceRuleSetHistoryQuery,
  useComplianceRuleSetResultQuery,
} from "@/lib/api/compliance-rule-set-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { formatLocaleTimestamp } from "@/features/workspace/utils/assessment-runtime-formatter";
import { LIFECYCLE_STATUS_TONES } from "../../config/rule-set-lifecycle.config";
import type { ComplianceRuleSetResultPageProps } from "../../types/compliance-rule-set-result.types";
import { isRuleSetComparisonRequested } from "../../utils/rule-set-diff-state";
import { ComplianceRuleSetReviewTabs } from "./compliance-rule-set-review-tabs";
import { RuleSetReactivationDialog } from "./rule-set-reactivation-dialog";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Inspect one immutable Compliance Rule Set version (ACTIVE or SUPERSEDED) with grouping review, source provenance, and controlled reactivation access (Figma Frames 53 & 115).
 *
 * Business rules:
 * - Reactivation is offered only for `SUPERSEDED` historical versions when another version is currently `ACTIVE`; backend integrity and corpus checks stay authoritative.
 * - The comparison with the previous version is read-only, chosen by the server, and requested only once the Admin opens it (or arrived via the compare link).
 * - Selected-rule regeneration lives inside the catalog result workflow rather than inventing a rule-lookup shortcut absent from the version payload.
 *
 * Execution flow:
 * 1. Load version detail (`useComplianceRuleSetResultQuery`) alongside rule set history (`useComplianceRuleSetHistoryQuery`) for active pointer / unresolved-preparation awareness.
 * 2. Present top navigation (`Back to rule sets`), header status, grouping review sections, metadata, legal sources, and context relations. Show assessment rules one group at a time, using linked requirements for limits in the rule details.
 * 3. Expose `Reactivate` trigger opening `RuleSetReactivationDialog` when viewing a `SUPERSEDED` historical version.
 * 4. Offer the comparison in a second tab for ACTIVE and SUPERSEDED versions. Existing `?compare=1` links select that tab.
 *
 * Failure cases:
 * - Missing versions (`ruleSetNotFound`) or load errors render recoverable alerts without empty stubs.
 *
 * Side effects:
 * - Read queries (including the on-demand comparison) and optional modal reactivation mutation.
 */
export function ComplianceRuleSetResultPage({
  ruleSetVersionId,
}: ComplianceRuleSetResultPageProps) {
  const result = useComplianceRuleSetResultQuery(ruleSetVersionId);
  const history = useComplianceRuleSetHistoryQuery();
  const compareRequested = isRuleSetComparisonRequested(useSearchParams());
  const [reactivateOpen, setReactivateOpen] = useState(false);

  if (result.isPending) {
    return (
      <div className="flex flex-col gap-6 pb-12">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (result.isError) {
    const notFound =
      result.error.message === COMPLIANCE_RULE_SET_ERROR_CODES.ruleSetNotFound;
    return (
      <div className="flex flex-col gap-4">
        <Link
          className="text-sm font-medium text-primary underline underline-offset-4"
          href="/admin/compliance-rule-sets"
        >
          {t("pages.complianceRuleSets.result.backToHistory")}
        </Link>
        <Alert variant={notFound ? "default" : "destructive"}>
          <AlertDescription className="flex flex-col items-start gap-3">
            <span>
              {t(
                notFound
                  ? "pages.complianceRuleSets.result.notFoundDescription"
                  : "pages.complianceRuleSets.result.loadErrorDescription",
              )}
            </span>
            {!notFound ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => void result.refetch()}
              >
                {t("pages.complianceRuleSets.result.retry")}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
        <h1 className="text-xl font-semibold">
          {t(
            notFound
              ? "pages.complianceRuleSets.result.notFoundTitle"
              : "pages.complianceRuleSets.result.loadErrorTitle",
          )}
        </h1>
      </div>
    );
  }

  const { ruleSet, legalSourceVersion, supersededAt } = result.data;
  const activeVersion = history.data?.ruleSets.find(
    (item) => item.lifecycleState === ARTIFACT_LIFECYCLE_STATES.ACTIVE,
  );
  const historyTargetRow = history.data?.ruleSets.find(
    (item) => item.ruleSetVersionId === ruleSet.ruleSetVersionId,
  );
  const hasUnresolvedPreparation =
    history.data?.preparations.some((run) =>
      (RULE_SET_PREPARATION_UNRESOLVED_STATES as readonly string[]).includes(
        run.executionState,
      ),
    ) ?? false;

  const metadata = [
    ["version", ruleSet.version],
    ["sourceVersion", legalSourceVersion.version],
    [
      "activatedAt",
      ruleSet.activatedAt
        ? formatLocaleTimestamp(ruleSet.activatedAt)
        : t("pages.complianceRuleSets.result.noneStated"),
    ],
    [
      "supersededAt",
      supersededAt
        ? formatLocaleTimestamp(supersededAt)
        : t("pages.complianceRuleSets.result.noneStated"),
    ],
    ["digest", ruleSet.ruleSetDigest],
    ["requirements", String(ruleSet.legalRequirements.length)],
    ["assessmentRules", String(ruleSet.assessmentRules.length)],
  ];
  const relationCounts = Object.values(LEGAL_CONTEXT_RELATION_KINDS).map(
    (kind) =>
      [
        kind,
        ruleSet.contextRelations.filter((relation) => relation.kind === kind)
          .length,
      ] as const,
  );

  return (
    <div
      className="flex min-w-0 max-w-full flex-col gap-6 pb-12"
      data-component="ComplianceRuleSetResultPage"
      data-figma-node="1662:4469"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <header className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold">
              {t("pages.complianceRuleSets.result.title")} · {ruleSet.version}
            </h1>
            <StatusBadge
              tone={LIFECYCLE_STATUS_TONES[ruleSet.lifecycleState]}
              label={t(
                `pages.complianceRuleSets.states.${ruleSet.lifecycleState}`,
              )}
            />
          </div>
          <p className="break-all font-mono text-xs text-muted-foreground">
            {ruleSet.ruleSetVersionId}
          </p>
        </header>
        <div className="flex flex-wrap items-center gap-2">
          {ruleSet.lifecycleState === ARTIFACT_LIFECYCLE_STATES.SUPERSEDED &&
          historyTargetRow &&
          activeVersion ? (
            <Button
              type="button"
              disabled={hasUnresolvedPreparation}
              onClick={() => setReactivateOpen(true)}
            >
              {t("pages.complianceRuleSets.reactivation.action")}
            </Button>
          ) : null}
          <Button
            variant="outline"
            render={<Link href="/admin/compliance-rule-sets" />}
            nativeButton={false}
          >
            {t("pages.complianceRuleSets.reactivation.backToRuleSets")}
          </Button>
        </div>
      </div>

      <section
        aria-label={t("pages.complianceRuleSets.result.title")}
        className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.spotlight}
          label={t("pages.complianceRuleSets.version")}
          value={ruleSet.version}
          context={t(
            `pages.complianceRuleSets.states.${ruleSet.lifecycleState}`,
          )}
        />
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.indicator}
          tone={COLLECTION_METRIC_TONES.primary}
          label={t("pages.complianceRuleSets.requirements")}
          value={ruleSet.legalRequirements.length}
          context={legalSourceVersion.version}
        />
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.indicator}
          tone={COLLECTION_METRIC_TONES.success}
          label={t("pages.complianceRuleSets.assessmentRules")}
          value={ruleSet.assessmentRules.length}
          context={t("pages.complianceRuleSets.result.title")}
        />
        <CollectionMetricCard
          variant={COLLECTION_METRIC_VARIANTS.indicator}
          tone={COLLECTION_METRIC_TONES.warning}
          label={t("pages.complianceRuleSets.result.legalSource")}
          value={legalSourceVersion.documents.length}
          context={legalSourceVersion.version}
        />
      </section>

      {/* Keep both review modes on this version page and honor existing comparison links. */}
      <ComplianceRuleSetReviewTabs
        key={`${ruleSet.ruleSetVersionId}:${compareRequested}`}
        ruleSet={ruleSet}
        compareRequested={compareRequested}
      />

      <Card>
        <CardHeader>
          <CardTitle>{t("pages.complianceRuleSets.state")}</CardTitle>
          <CardDescription>
            {t("pages.complianceRuleSets.result.regenerationHint")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {metadata.map(([key, value]) => (
              <div key={key} className="flex min-w-0 flex-col gap-1">
                <dt className="text-xs font-medium text-muted-foreground">
                  {t(
                    key === "supersededAt"
                      ? "pages.complianceRuleSets.result.supersededAt"
                      : `pages.complianceRuleSets.${key}`,
                  )}
                </dt>
                <dd
                  className={
                    key === "digest"
                      ? "break-all font-mono text-xs"
                      : "text-sm font-medium"
                  }
                >
                  {value}
                </dd>
              </div>
            ))}
          </dl>
          <div>
            <Button
              variant="outline"
              size="sm"
              render={<Link href="/admin/compliance-rule-sets?view=prepare" />}
              nativeButton={false}
            >
              {t("pages.complianceRuleSets.result.backToPreparationCatalog")}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            {t("pages.complianceRuleSets.result.legalSource")}
          </CardTitle>
          <CardDescription>
            {legalSourceVersion.version} ·{" "}
            {legalSourceVersion.legalSourceVersionId}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {legalSourceVersion.documents.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("pages.complianceRuleSets.result.noneStated")}
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {legalSourceVersion.documents.map((document) => (
                <li
                  key={document.documentId}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-sm font-medium">
                      {document.title}
                    </span>
                    <span className="break-all font-mono text-xs text-muted-foreground">
                      {document.documentId}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">
                      {formatLegalEffectStatus(document.sourceEffectStatus)}
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      {t("pages.complianceRuleSets.result.chunkCount")}:{" "}
                      {document.chunkCount}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            {t("pages.complianceRuleSets.result.contextRelations")}
          </CardTitle>
          <CardDescription>
            {ruleSet.contextRelations.length === 0
              ? t("pages.complianceRuleSets.result.noneStated")
              : String(ruleSet.contextRelations.length)}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {relationCounts.map(([kind, count]) => (
              <div key={kind} className="flex flex-col gap-1">
                <dt className="text-xs font-medium text-muted-foreground">
                  {t(
                    `pages.complianceRuleSets.result.contextRelationKinds.${kind}`,
                  )}
                </dt>
                <dd className="text-sm font-medium">{count}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>

      {historyTargetRow ? (
        <RuleSetReactivationDialog
          open={reactivateOpen}
          onOpenChange={setReactivateOpen}
          targetRuleSet={historyTargetRow}
          activeRuleSet={activeVersion}
          hasUnresolvedPreparation={hasUnresolvedPreparation}
        />
      ) : null}
    </div>
  );
}
