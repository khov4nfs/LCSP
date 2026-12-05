import type { MessageKey } from "@lcsp/i18n";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { resolveAppMessage } from "@/lib/i18n";
import { formatLocaleTimestamp } from "@/features/workspace/utils/assessment-runtime-formatter";
import type { ComplianceRuleSetActiveCardProps } from "../../types/compliance-rule-sets.types";
import { formatLegalLibraryVersionLabel } from "../../utils/legal-library-version-overview";
import { formatRuleSetVersionLabel } from "../../utils/legal-source-version-label";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Identify the active Rule Set and its legal source without repeating list metadata.
 *
 * Business rules:
 * - Show the active version once with its coverage totals and activation time.
 *
 * Execution flow:
 * 1. Show the active version label and its result link.
 * 2. Present the source, requirements, rules and activation timestamp.
 *
 * Failure cases:
 * - A missing active set displays the existing unavailable message.
 *
 * Side effects:
 * - Read-only presentation and navigation to the stored version.
 */
export function ComplianceRuleSetActiveCard({
  ruleSet,
}: ComplianceRuleSetActiveCardProps) {
  const facts = ruleSet
    ? [
        ["sourceVersion", formatLegalLibraryVersionLabel(ruleSet.legalSourceVersion)],
        ["requirements", String(ruleSet.legalRequirementCount)],
        ["assessmentRules", String(ruleSet.assessmentRuleCount)],
        [
          "activatedAt",
          ruleSet.activatedAt
            ? formatLocaleTimestamp(ruleSet.activatedAt)
            : "—",
        ],
      ]
    : [];
  return (
    <Card data-compliance-rule-set-active={ruleSet?.ruleSetVersionId ?? "NONE"}>
      {/* The heading already identifies the active state, so the subtitle only needs the version. */}
      <CardHeader className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <CardTitle>{t("pages.complianceRuleSets.active")}</CardTitle>
          <CardDescription>
            {ruleSet
              ? formatRuleSetVersionLabel(
                  ruleSet.version,
                  ruleSet.versionNumber,
                )
              : t("pages.complianceRuleSets.unavailable")}
          </CardDescription>
        </div>
        {ruleSet ? (
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={
              <Link
                href={`/admin/compliance-rule-sets/${ruleSet.ruleSetVersionId}`}
              />
            }
          >
            {t("pages.complianceRuleSets.viewResult")}
          </Button>
        ) : null}
      </CardHeader>
      {ruleSet ? (
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {facts.map(([key, value]) => (
              <div key={key} className="flex min-w-0 flex-col gap-1">
                <dt className="text-xs text-muted-foreground">
                  {t(`pages.complianceRuleSets.${key}`)}
                </dt>
                <dd className="text-sm font-medium">{value}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      ) : null}
    </Card>
  );
}
