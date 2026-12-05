import type { AssessmentRuleImportRequest } from "@lcsp/contracts/legal-rule-catalog";
import { STATUS_BADGE_TONES, StatusBadge } from "@/components/atoms/status-badge";
import { ASSESSMENT_RULE_IMPORT_UNMATCHED_REASON_KEYS } from "../../config/legal-rule-catalog.config";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import type { AssessmentRuleImportOutcome } from "../../types/legal-rule-catalog.types";

function stripProvisionLocatorFromTitle(title: string): string {
  // Why: The technical locator suffix (e.g. "- art-18::cl-3::pt-a") is redundant on UI
  // once the hierarchical Điều / Khoản / Điểm breakdown is displayed below the header.
  return title.replace(/\s+-\s+(?:art|cl|pt|sec|ch|app|sub)-[^\s]+$/iu, "");
}

/**
 * Business purpose: Show the Admin, per chosen file, whether it can be sent and what the server said about it.
 * Business rules:
 * - A file that cannot be sent shows its reason and no server result; a server result shows only counts and the API's safe message.
 * - Entries the server skipped because the catalog has no identical provision are counted by reason, so the Admin knows they stay unprepared.
 * Execution flow:
 * 1. Render the file name with its readiness, issue or count pills.
 * 2. Render the dry-run or import outcome beneath it in a collapsible list when entries exist.
 * Failure cases:
 * - Failures render as an alert line; nothing is hidden or fabricated.
 * Side effects:
 * - Presentation only.
 */
export function AssessmentRuleImportFileRow({
  name,
  issue,
  request,
  outcome,
}: {
  name: string;
  issue: string | null;
  request: AssessmentRuleImportRequest | null;
  outcome: AssessmentRuleImportOutcome | undefined;
}) {
  const replayed =
    outcome?.kind === "RESULT"
      ? outcome.result.imported.filter((entry) => entry.replayed).length
      : 0;
  const newCount =
    outcome?.kind === "RESULT" ? outcome.result.imported.length - replayed : 0;
  const excludedCount =
    outcome?.kind === "RESULT" ? outcome.result.excludedItems.length : 0;

  return (
    <li className="space-y-2 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium break-all text-foreground">{name}</p>
        {request && !outcome && !issue ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge
              tone={STATUS_BADGE_TONES.info}
              label={t("importFileReady")}
            />
            <StatusBadge
              tone={STATUS_BADGE_TONES.muted}
              className="tabular-nums"
              label={`${t("importItems")}: ${request.items.length}`}
            />
            <StatusBadge
              tone={
                request.excludedItems.length > 0
                  ? STATUS_BADGE_TONES.warning
                  : STATUS_BADGE_TONES.muted
              }
              className="tabular-nums"
              label={`${t("importExcluded")}: ${request.excludedItems.length}`}
            />
          </div>
        ) : null}
        {outcome?.kind === "RESULT" ? (
          <div className="flex flex-wrap items-center gap-1.5" role="status">
            <StatusBadge
              tone={
                newCount > 0
                  ? STATUS_BADGE_TONES.success
                  : STATUS_BADGE_TONES.muted
              }
              className="tabular-nums"
              label={`${outcome.result.dryRun ? t("importWouldRecord") : t("importRecorded")}: ${newCount}`}
            />
            <StatusBadge
              tone={STATUS_BADGE_TONES.muted}
              className="tabular-nums"
              label={`${t("importReplayed")}: ${replayed}`}
            />
            <StatusBadge
              tone={
                excludedCount > 0
                  ? STATUS_BADGE_TONES.warning
                  : STATUS_BADGE_TONES.muted
              }
              className="tabular-nums"
              label={`${t("importExcluded")}: ${excludedCount}`}
            />
          </div>
        ) : null}
      </div>
      {issue ? (
        <p role="alert" className="text-destructive">
          {t(issue)}
        </p>
      ) : null}
      {outcome?.kind === "RESULT" &&
      outcome.result.dryRun &&
      outcome.result.imported.length ? (
        <details className="rounded-md border border-border bg-muted/20 px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium text-foreground select-none">
            {t("importItems")}: {outcome.result.imported.length}
          </summary>
          <ul className="mt-2 divide-y rounded-md border border-border bg-card">
            {outcome.result.imported.map((entry, index) => (
              <li
                key={entry.ruleId}
                className="space-y-2.5 px-3 py-3"
              >
                <p className="font-semibold text-foreground wrap-break-word">
                  {stripProvisionLocatorFromTitle(
                    entry.title ?? `${t("importItems")} ${index + 1}`,
                  )}
                </p>
                {entry.sourceHierarchy ? (
                  <div className="space-y-1.5 rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs leading-relaxed text-foreground/90">
                    {entry.sourceHierarchy.article ? (
                      <p className="font-medium whitespace-pre-line">
                        {entry.sourceHierarchy.article}
                      </p>
                    ) : null}
                    {entry.sourceHierarchy.clause ? (
                      <p className="pl-3 whitespace-pre-line text-foreground/85">
                        {entry.sourceHierarchy.clause}
                      </p>
                    ) : null}
                    {entry.sourceHierarchy.point ? (
                      <p className="pl-6 whitespace-pre-line text-foreground/80">
                        {entry.sourceHierarchy.point}
                      </p>
                    ) : null}
                  </div>
                ) : entry.sourceContent ? (
                  <div className="rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs leading-relaxed whitespace-pre-line text-foreground/90">
                    {entry.sourceContent}
                  </div>
                ) : null}
                {entry.assessmentRules?.length ? (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-foreground">
                      {t("assessmentRules")} ({entry.assessmentRules.length})
                    </p>
                    <ul className="space-y-2">
                      {entry.assessmentRules.map((rule) => (
                        <li
                          key={rule.assessmentRuleId}
                          className="space-y-1.5 rounded-md border border-border/70 bg-muted/15 px-3 py-2 text-xs"
                        >
                          <p className="font-medium text-foreground wrap-break-word">
                            {rule.concept}
                          </p>
                          {rule.qualifiers.length ? (
                            <div>
                              <p className="font-medium text-muted-foreground">
                                {t("qualifiers")}
                              </p>
                              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-muted-foreground">
                                {rule.qualifiers.map((q, qIndex) => (
                                  <li key={qIndex}>{q}</li>
                                ))}
                              </ul>
                            </div>
                          ) : null}
                          {rule.investigationGoals.length ? (
                            <div>
                              <p className="font-medium text-muted-foreground">
                                {t("investigationGoals")}
                              </p>
                              <ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-muted-foreground">
                                {rule.investigationGoals.map((goal, gIndex) => (
                                  <li key={gIndex}>{goal}</li>
                                ))}
                              </ul>
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {outcome?.kind === "RESULT" && outcome.result.unmatched.length ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-1.5 rounded-md border border-status-warning-border bg-status-warning-bg/60 px-2.5 py-1.5 text-xs text-status-warning"
        >
          <span className="font-medium tabular-nums">
            {t("importUnmatched")}: {outcome.result.unmatched.length}
          </span>
          {Object.entries(ASSESSMENT_RULE_IMPORT_UNMATCHED_REASON_KEYS)
            .map(
              ([reason, key]) =>
                [
                  key,
                  outcome.result.unmatched.filter(
                    (entry) => entry.reason === reason,
                  ).length,
                ] as const,
            )
            .filter(([, count]) => count > 0)
            .map(([key, count]) => (
              <StatusBadge
                key={key}
                tone={STATUS_BADGE_TONES.warning}
                className="h-auto py-0.5 tabular-nums"
                label={`${t(key)}: ${count}`}
              />
            ))}
        </div>
      ) : null}
      {outcome?.kind === "ERROR" ? (
        <p role="alert" className="text-destructive">
          {outcome.message}
        </p>
      ) : null}
    </li>
  );
}
