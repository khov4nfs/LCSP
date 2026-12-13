"use client";

import {
  RULE_AUDIT_SCOPE_MODES,
  type ReassessmentOptions,
  type ReassessmentPreviewResponse,
} from "@lcsp/contracts/assessment-domain";
import { ArrowRightIcon, TriangleAlertIcon } from "lucide-react";

import { useAppLocale } from "@/components/providers/locale-provider";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";

import {
  formatReassessmentDay,
  formatReassessmentTime,
  reassessmentCopy,
} from "../../utils/reassessment-copy";
import { ruleSetLabel } from "../../utils/reassessment-plan";
import { shortCommit } from "../../utils/reassessment-request";

/**
 * Business purpose: Show the customer, in plain words, exactly what starting the reassessment will assess, so the
 * approval they give is informed.
 * Business rules:
 * - Shows the commit before and after for every repository and whether it changed.
 * - A legal version that is no longer current is flagged with a warning that the report is not today's position.
 * - States how many rules will run and that nothing is reused from earlier decisions.
 * - Never shows plan ids, digests or other technical identifiers.
 * Execution flow:
 * 1. List repositories with their commits. 2. Show the legal version, date and any historical warning.
 * 3. Show the rule count, earlier-answer hints and when the preview stops being valid.
 * Failure cases:
 * - A legal version the screen cannot name is shown without a label rather than with an id.
 * Side effects:
 * - Presentational only.
 */
export function ReassessmentPlanSummary({
  response,
  options,
}: {
  response: ReassessmentPreviewResponse;
  options: ReassessmentOptions;
}) {
  const locale = useAppLocale();
  const { plan } = response;
  const version = ruleSetLabel(options, plan.ruleSetVersionId);
  const fullCatalog = plan.scopeMode === RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET;

  return (
    <div className="space-y-4">
      <section
        aria-labelledby="reassessment-review-repositories"
        className="space-y-3 rounded-lg border border-border bg-card p-4"
      >
        <h2 id="reassessment-review-repositories" className="text-sm font-semibold">
          {reassessmentCopy(locale, "assessment.reassessment.review.repositoriesHeading")}
        </h2>
        <ul className="space-y-3">
          {plan.repositories.map((repository) => (
            <li
              key={repository.baseRepositorySnapshotId}
              className="flex flex-wrap items-center gap-x-4 gap-y-2"
            >
              <span className="text-sm font-medium break-all">
                {repository.repositoryFullName}
              </span>
              <span className="flex items-center gap-2 text-xs">
                <span className="text-muted-foreground">
                  {reassessmentCopy(locale, "assessment.reassessment.review.previousCommit")}
                </span>
                <code className="rounded-sm bg-muted px-1.5 py-0.5">
                  {shortCommit(repository.previousCommit)}
                </code>
                <ArrowRightIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
                <span className="text-muted-foreground">
                  {reassessmentCopy(locale, "assessment.reassessment.review.newCommit")}
                </span>
                <code className="rounded-sm bg-muted px-1.5 py-0.5">
                  {shortCommit(repository.targetCommit)}
                </code>
              </span>
              <Badge variant={repository.changed ? "default" : "secondary"}>
                {reassessmentCopy(
                  locale,
                  repository.changed
                    ? "assessment.reassessment.review.changed"
                    : "assessment.reassessment.review.unchanged",
                )}
              </Badge>
            </li>
          ))}
        </ul>
      </section>

      <section
        aria-labelledby="reassessment-review-legal"
        className="space-y-2 rounded-lg border border-border bg-card p-4"
      >
        <h2 id="reassessment-review-legal" className="text-sm font-semibold">
          {reassessmentCopy(locale, "assessment.reassessment.review.legalHeading")}
        </h2>
        {version ? (
          <p className="text-sm font-medium">
            {reassessmentCopy(locale, "assessment.reassessment.review.ruleSet", { version })}
          </p>
        ) : null}
        <p className="text-sm text-muted-foreground">
          {reassessmentCopy(locale, "assessment.reassessment.review.evaluationDate", {
            date: formatReassessmentDay(locale, plan.legalEvaluationDate),
          })}
        </p>
        {plan.historicalLegalBasis ? (
          <Alert>
            <TriangleAlertIcon aria-hidden="true" />
            <AlertTitle>
              {reassessmentCopy(locale, "assessment.reassessment.review.historicalTitle")}
            </AlertTitle>
            <AlertDescription>
              {reassessmentCopy(locale, "assessment.reassessment.review.historicalBody")}
            </AlertDescription>
          </Alert>
        ) : null}
      </section>

      <section
        aria-labelledby="reassessment-review-scope"
        className="space-y-1.5 rounded-lg border border-border bg-card p-4"
      >
        <h2 id="reassessment-review-scope" className="text-sm font-semibold">
          {reassessmentCopy(locale, "assessment.reassessment.review.scopeHeading")}
        </h2>
        <p className="text-sm font-medium">
          {reassessmentCopy(locale, "assessment.reassessment.review.ruleCount", {
            count: response.estimatedRulesToExecute,
          })}
        </p>
        {!fullCatalog && plan.versionChangedRuleCount > 0 ? (
          <p className="text-sm text-muted-foreground">
            {reassessmentCopy(locale, "assessment.reassessment.review.versionChanged", {
              count: plan.versionChangedRuleCount,
            })}
          </p>
        ) : null}
        <p className="text-sm text-muted-foreground">
          {reassessmentCopy(locale, "assessment.reassessment.review.fullRun")}
        </p>
      </section>

      {plan.contextCandidates.length > 0 ? (
        <section
          aria-labelledby="reassessment-review-context"
          className="space-y-1.5 rounded-lg border border-border bg-card p-4"
        >
          <h2 id="reassessment-review-context" className="text-sm font-semibold">
            {reassessmentCopy(locale, "assessment.reassessment.review.contextHeading")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {reassessmentCopy(locale, "assessment.reassessment.review.contextBody", {
              count: plan.contextCandidates.length,
            })}
          </p>
        </section>
      ) : null}

      <p className="text-xs text-muted-foreground">
        {reassessmentCopy(locale, "assessment.reassessment.review.expires", {
          time: formatReassessmentTime(locale, response.expiresAt),
        })}
      </p>
    </div>
  );
}
