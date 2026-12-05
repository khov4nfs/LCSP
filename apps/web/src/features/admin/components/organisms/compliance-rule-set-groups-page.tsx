"use client";

import type { MessageKey } from "@lcsp/i18n";
import { COMPLIANCE_RULE_SET_ERROR_CODES } from "@lcsp/contracts/compliance-rule-set";
import { StatusBadge } from "@/components/atoms/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAppLocale } from "@/components/providers/locale-provider";
import { useComplianceRuleSetResultQuery } from "@/lib/api/compliance-rule-set-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { LIFECYCLE_STATUS_TONES } from "../../config/rule-set-lifecycle.config";
import { useAdminBreadcrumbTrail } from "../../hooks/use-admin-breadcrumb-trail";
import type { ComplianceRuleSetGroupsPageProps } from "../../types/compliance-rule-set-groups.types";
import { ComplianceRuleSetGroupsView } from "./compliance-rule-set-groups-view";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Let an Admin check how one Rule Set's Assessment Rules are grouped, for example after importing files that declare main groups.
 *
 * Business rules:
 * - Read-only: it never changes a rule, a group or the Rule Set; the API stays authoritative for Admin access.
 * - The groups shown are the ones declared in the import and stored with each rule, in the Admin's language.
 * - A missing version or a load error shows a recoverable message, never an empty page.
 *
 * Execution flow:
 * 1. Load the stored Rule Set version through the existing result query.
 * 2. Show a skeleton while loading, or the not-found / error state with a retry for load errors.
 * 3. Otherwise show the header with navigation back, then the grouped rules.
 *
 * Failure cases:
 * - A not-found version shows a description without retry; any other failure offers a retry.
 *
 * Side effects:
 * - One read query; no mutations.
 */
export function ComplianceRuleSetGroupsPage({
  ruleSetVersionId,
}: ComplianceRuleSetGroupsPageProps) {
  const result = useComplianceRuleSetResultQuery(ruleSetVersionId);
  const locale = useAppLocale();

  // Why: the groups view is two levels below the rule-set list; its back buttons were removed.
  // How: registers the parent version (link to the result page) and this page as the current
  // crumb. Invariant: nothing registered before the version is loaded.
  useAdminBreadcrumbTrail(
    10,
    result.data
      ? [
          {
            key: "rule-set-version",
            label: `${t("pages.complianceRuleSets.version")} ${result.data.ruleSet.version}`,
            href: `/admin/compliance-rule-sets/${encodeURIComponent(ruleSetVersionId)}`,
          },
          { key: "groups", label: t("pages.complianceRuleSets.groups.title") },
        ]
      : null,
  );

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
        {/* Why: the "back to rule sets" link was removed; the breadcrumb (Nguồn pháp lý > Rule sets) links back. */}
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

  const { ruleSet } = result.data;
  return (
    <div
      className="flex min-w-0 max-w-full flex-col gap-6 pb-12"
      data-component="ComplianceRuleSetGroupsPage"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <header className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold">
              {t("pages.complianceRuleSets.groups.title")} · {ruleSet.version}
            </h1>
            <StatusBadge
              tone={LIFECYCLE_STATUS_TONES[ruleSet.lifecycleState]}
              label={t(
                `pages.complianceRuleSets.states.${ruleSet.lifecycleState}`,
              )}
            />
          </div>
          <p className="text-sm text-muted-foreground">
            {t("pages.complianceRuleSets.groups.description")}
          </p>
        </header>
        {/* Why: both "back to result" and "back to rule sets" buttons were removed; the breadcrumb
            (Rule sets > Phiên bản X > Nhóm) links to each parent. */}
      </div>
      <ComplianceRuleSetGroupsView
        rules={ruleSet.assessmentRules}
        locale={locale}
      />
    </div>
  );
}
