"use client";
import { useRef, useState } from "react";
import { AGENT_EXECUTION_STATES as A } from "@lcsp/contracts/assessment";
import {
  preparationRuleBatchSchema,
  type PreparationRuleHistory,
} from "@lcsp/contracts/legal-rule-catalog";
import { Button } from "@/components/ui/button";
import { LoadingText } from "@/components/atoms/loading-text";
import { Spinner } from "@/components/ui/spinner";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { useAdminBreadcrumbTrail } from "../../hooks/use-admin-breadcrumb-trail";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import {
  useLegalRuleCommand,
  usePreparationRuleHistory,
} from "@/lib/api/legal-rule-catalog-queries";
import { usePreparationActivityHistory } from "@/lib/api/compliance-rule-set-queries";
import { canonicalExecutionLabel } from "@/features/workspace/utils/assessment-runtime-formatter";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import {
  ASSESSMENT_RUNTIME_RUN_STATUSES,
  type AssessmentAgentStreamEvent,
} from "@lcsp/contracts/evidence";
import { useRuleSetPreparationActivity } from "../../hooks/use-rule-set-preparation-activity";
import {
  isPreparationActivityLive,
  mergePreparationEvents,
  projectPreparationActivity,
  preparationTokenUsage,
  type SelectedRuleDraftPreview,
} from "../../utils/rule-set-preparation-activity";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { formatLocator, resolvePreparationFailureDetails } from "../../utils/legal-rule-formatter";
import { LEGAL_RULE_COMPARE_NONE } from "../../config/legal-rule-catalog.config";
import { useLegalSourceVersionQuery } from "@/lib/api/legal-source-queries";
import { LegalProvisionHeading } from "./legal-provision-heading";
import { PreparationReferenceContextList } from "./legal-rule-reference-preview";
import { AssessmentRuleDetails, projectAssessmentRuleDetails } from "./assessment-rule-details";

type ResultRevision = PreparationRuleHistory["results"][number];

/**
 * Business purpose: Display the prepared Assessment Rule in concise business language.
 * Business rules:
 * - Render only the linked qualifiers and investigation goals, never raw criteria or actions.
 * - Failed attempts show readable failure guidance rather than technical diagnostics.
 * Execution flow:
 * 1. Project each generated rule from its explicitly linked requirements.
 * 2. Present the two sections or a localized empty state.
 * Failure cases:
 * - Missing output is displayed without inferring legal applicability.
 * Side effects:
 * - Pure presentation; no changes to persisted revisions.
 */
export function LegalRuleResultRevision({
  result,
  events,
}: {
  result: ResultRevision;
  current?: boolean;
  events?: AssessmentAgentStreamEvent[];
  documentTitles?: Readonly<Record<string, string>>;
}) {
  const reqs = result.output?.legalRequirements ?? [];
  // Exclude Assessment Rules that lack any readable investigation goal so they default to NO_ASSESSMENT_RULE.
  const qualifiedRules = (result.output?.assessmentRules ?? []).flatMap((rule) => {
    const details = projectAssessmentRuleDetails(reqs, rule);
    return details.investigationGoals.length > 0 ? [{ rule, details }] : [];
  });
  const failure = resolvePreparationFailureDetails({
    failureCode: result.failureCode,
    executionState: result.executionState,
    events,
    t: (key) => t(key as Parameters<typeof t>[0]),
  });
  return (
    <article className="min-w-0 space-y-4" data-testid="legal-rule-output-mapping">
      {failure ? (
        <Alert variant="destructive">
          <AlertTitle>{failure.title}</AlertTitle>
          <AlertDescription>{failure.description}{failure.guidance ? <p>{failure.guidance}</p> : null}</AlertDescription>
        </Alert>
      ) : null}
      <h3 className="text-base font-semibold">{t("assessmentRules")}</h3>
      {qualifiedRules.length ? (
        <div className="divide-y">
          {qualifiedRules.map(({ rule, details }) => (
            <div key={rule.assessmentRuleId} className="py-4 first:pt-0">
              <AssessmentRuleDetails details={details} />
            </div>
          ))}
        </div>
      ) : <p className="text-sm text-muted-foreground">{result.executionState === A.SUCCEEDED && result.output ? t("noAssessmentRuleGenerated") : t("noResult")}</p>}
    </article>
  );
}

/** Read-only preview of an exact persisted revision, shared by the import workflow. */
export function ImportedRuleResultMapping({ ruleId, resultId, catalogId, sourceVersionId, documentTitles, live = true, requireCurrent = false }: {
  ruleId: string;
  resultId: string;
  catalogId: string;
  sourceVersionId?: string | null;
  documentTitles?: Readonly<Record<string, string>>;
  live?: boolean;
  requireCurrent?: boolean;
}) {
  const history = usePreparationRuleHistory(ruleId, live);
  const result = history.data?.results.find((item) =>
    item.id === resultId && item.input.ruleId === ruleId &&
    item.input.catalogVersionId === catalogId &&
    (!sourceVersionId || item.input.legalSourceVersionId === sourceVersionId),
  );
  if (history.isPending)
    return (
      <p role="status">
        <LoadingText text={t("loading")} />
      </p>
    );
  if (history.isError) return <Alert variant="destructive"><AlertDescription>{t("error")}</AlertDescription></Alert>;
  if (requireCurrent && (history.data?.currentResultId !== resultId || (result && (result.executionState !== A.SUCCEEDED || !result.output)))) return <p role="status">{t("noResult")}</p>;
  if (!result) return <div className="space-y-2"><p role="status">{t("noResult")}</p>{history.hasNextPage ? <Button type="button" variant="outline" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>{t("previous")}</Button> : null}</div>;
  return <LegalRuleResultRevision result={result} current={history.data?.currentResultId === resultId} documentTitles={documentTitles} />;
}

/**
 * Business purpose: Present the selected-rule model's explicit draft as a readable business output preview.
 * Business rules:
 * - Do not display raw JSON, technical IDs, prompts or unvalidated output as accepted results.
 * - Counts reflect returned collections and are not persisted requirement or rule totals.
 * Execution flow:
 * 1. Render the complete available summary and all grouped business fields with their exact pinned sources.
 * 2. Label the preview as a draft and preserve unavailable counts.
 * Failure cases:
 * - Missing text or lists are omitted; no synthetic output is created.
 * Side effects:
 * - Read-only display of projected run telemetry.
 */
export function SelectedDraftOutput({ preview, input }: { preview: SelectedRuleDraftPreview; input: ResultRevision["input"] }) {
  const version = useLegalSourceVersionQuery(input.legalSourceVersionId);
  // Only rules with at least one readable investigation goal qualify as Assessment Rules;
  // Legal Requirements are omitted from this draft preview.
  const qualifiedRules = preview.rules.flatMap((item) => {
    const details = projectAssessmentRuleDetails(
      item.qualifiers?.length
        ? [{ legalRequirementId: "__draft__", qualifiers: item.qualifiers }]
        : [],
      {
        legalRequirementIds: item.qualifiers?.length ? ["__draft__"] : [],
        investigationGoals: item.investigationGoals?.length
          ? item.investigationGoals
          : item.points,
      },
    );
    return details.investigationGoals.length > 0 ? [{ item, details }] : [];
  });
  const count =
    preview.ruleCount !== null && preview.ruleCount > preview.rules.length
      ? preview.ruleCount
      : qualifiedRules.length;
  // Citation positions bind each draft row to this immutable input snapshot.
  return (
    <section className="mt-3 min-w-0 space-y-3 rounded-lg border border-border/70 bg-card p-3">
      <p className="text-xs font-medium text-muted-foreground">
        {resolveAppMessage("pages.complianceRuleSets.activity.selectedDraftNotice")}
      </p>
      {/* Omit raw analysis markdown (preview.summary) and Legal Requirements so only qualified Assessment Rules render in full. */}
      <div className="min-w-0 rounded-md bg-muted/40 p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h5 className="text-xs font-semibold text-foreground">{t("assessmentRules")}</h5>
          <span className="text-lg font-semibold tabular-nums text-foreground">{count}</span>
        </div>
        {qualifiedRules.length ? (
          <ul className="mt-2 divide-y divide-border/60">
            {qualifiedRules.map(({ item, details }, index) => {
              const citations = item.citationIndexes !== undefined
                ? item.citationIndexes.flatMap((position) => {
                    const citation = input.citations[position];
                    return citation ? [citation] : [];
                  })
                : input.citations.length === 1 ? input.citations : [];
              return (
              <li className="space-y-2 py-2 first:pt-0 last:pb-0" key={index}>
                {citations.map((citation) => (
                  <LegalProvisionHeading
                    key={citation.chunkId}
                    versionId={input.legalSourceVersionId}
                    documentRowId={version.data?.documents.find((doc) => doc.documentId === citation.documentId)?.id ?? ""}
                    locator={citation.locator}
                    digest={citation.contentSha256}
                    hierarchy={citation.hierarchy}
                    content={citation.content}
                  />
                ))}
                <p className="whitespace-pre-wrap wrap-break-word font-medium">{item.title}</p>
                {item.description ? (
                  <p className="whitespace-pre-wrap wrap-break-word text-sm leading-relaxed text-muted-foreground">{item.description}</p>
                ) : null}
                <AssessmentRuleDetails details={details} />
              </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">
            {t("state_NO_ASSESSMENT_RULE")}
          </p>
        )}
        <PreparationReferenceContextList referenceContext={input.referenceContext} />
        {preview.ruleCount !== null && preview.ruleCount > preview.rules.length ? (
          <p className="mt-2 text-xs text-muted-foreground">{formatAppMessage("pages.complianceRuleSets.activity.moreDraftItems", { count: preview.ruleCount - preview.rules.length })}</p>
        ) : null}
      </div>
    </section>
  );
}

/**
 * Business purpose: Present recent run observability events for a single legal rule preparation attempt in a clean, flat timeline.
 * Business rules:
 * - Only essential runtime information is rendered: overall execution status, model/provider if used, token count if reported (>0), and chronological activity steps.
 * - Technical IDs, run UUIDs, raw hashes, disclaimers, confusing fallback states (such as `NOT_REPORTED`), and nested disclosure containers are strictly omitted.
 * Execution flow:
 * 1. Subscribe to the activity event stream for the rule run.
 * 2. Project events into ordered activities using `projectPreparationActivity`.
 * 3. Render a summary bar showing execution state and optional model/token metrics.
 * 4. Render a flat vertical timeline with distinct build, validation and repair steps, complete available draft previews, status and timestamp.
 * 5. Provide pagination control to fetch older events if available.
 * Failure cases:
 * - When activity events fail to load or are empty, show a concise localized notice without breaking the view.
 * Side effects:
 * - Subscribes to activity event streams for the run.
 */
export function LegalRuleRunActivity({ result }: { result: ResultRevision }) {
  // Why: A cancellation request still needs live events until the run reaches a terminal state.
  const terminal = !isPreparationActivityLive(result.executionState);
  const activity = useRuleSetPreparationActivity(
    result.preparationRunId,
    terminal,
  );

  const activities = projectPreparationActivity(
    activity.events,
    terminal,
    result.executionState,
  );

  const usage = preparationTokenUsage(activity.events);
  const totalTokens = usage.totalTokens;

  const modelActivity = activities.find((item) => item.details.model);
  const modelName = modelActivity?.details.model;
  const provider = modelActivity?.details.provider;
  const modelDisplay = modelName
    ? provider
      ? `${provider} / ${modelName}`
      : modelName
    : null;

  return (
    <div className="space-y-4">
      {/* Summary Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-3 text-sm">
        <div className="flex items-center gap-2">
          <Badge
            variant={
              result.executionState === A.SUCCEEDED
                ? "default"
                : result.executionState === A.FAILED
                  ? "destructive"
                  : "secondary"
            }
          >
            {canonicalExecutionLabel(result.executionState)}
          </Badge>
          {!terminal && activity.connected ? (
            <span className="flex items-center gap-1.5 text-xs text-blue-600 dark:text-blue-400">
              <span className="inline-block size-2 animate-ping rounded-full bg-blue-500" />
              {resolveAppMessage("pages.complianceRuleSets.activity.live")}
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          {modelDisplay ? (
            <span className="font-medium text-foreground">
              {modelDisplay}
            </span>
          ) : null}
          {totalTokens > 0 ? (
            <span>
              {totalTokens.toLocaleString()} {t("tokens")}
            </span>
          ) : null}
        </div>
      </div>

      {/* History loading / error */}
      {activity.history.isPending ? (
        <p role="status" className="py-2 text-xs text-muted-foreground">
          <LoadingText text={t("loading")} />
        </p>
      ) : activity.history.isError ? (
        <p role="alert" className="py-2 text-xs text-destructive">
          {t("error")}
        </p>
      ) : activities.length === 0 ? (
        <p className="py-2 text-xs italic text-muted-foreground">
          {t("noActivity")}
        </p>
      ) : (
        <div className="relative space-y-4 pl-6 before:absolute before:bottom-2 before:top-2 before:left-2 before:w-0.5 before:bg-border">
          {activities.map((item) => {
            const isCompleted =
              item.status === ASSESSMENT_RUNTIME_RUN_STATUSES.completed;
            const isFailed =
              item.status === ASSESSMENT_RUNTIME_RUN_STATUSES.failed;
            const isRunning =
              item.status === ASSESSMENT_RUNTIME_RUN_STATUSES.running;

            const stepTitle = item.details.claimFile
              ? formatAppMessage(item.labelKey, { file: item.details.claimFile })
              : resolveAppMessage(item.labelKey);

            const timestamp = item.event.emittedAt
              ? new Date(item.event.emittedAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })
              : null;

            return (
              <div
                key={item.id}
                className="relative flex flex-wrap items-start justify-between gap-2 text-sm"
              >
                {/* Step indicator dot */}
                <span
                  className={`absolute -left-6 top-1 flex size-4 items-center justify-center rounded-full ring-4 ring-background ${
                    isFailed
                      ? "bg-destructive text-destructive-foreground"
                      : isCompleted
                        ? "bg-emerald-600 text-white"
                        : isRunning
                          ? "animate-pulse bg-blue-600 text-white"
                          : "bg-muted-foreground/40 text-muted"
                  }`}
                >
                  <span className="size-1.5 rounded-full bg-current" />
                </span>

                {/* Step content */}
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-foreground leading-snug">
                    {stepTitle}
                  </p>
                  {item.details.model && item.details.model !== modelName ? (
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {item.details.provider
                        ? `${item.details.provider} / `
                        : ""}
                      {item.details.model}
                    </p>
                  ) : null}
                  {item.details.providerAttempts && item.details.providerAttempts > 1 ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {formatAppMessage("pages.complianceRuleSets.activity.providerAttempts", { count: item.details.providerAttempts })}
                    </p>
                  ) : null}
                  {item.details.selectedAttempt ? (
                    <p className="mt-1 text-xs text-muted-foreground">{formatAppMessage("pages.complianceRuleSets.activity.selectedAttemptLabel", { count: item.details.selectedAttempt })}</p>
                  ) : null}
                </div>

                {/* Step metadata */}
                <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
                  <span
                    className={`text-xs font-medium ${
                      isFailed
                        ? "text-destructive"
                        : isCompleted
                          ? "text-emerald-600 dark:text-emerald-400"
                          : isRunning
                            ? "text-blue-600 dark:text-blue-400"
                            : "text-muted-foreground"
                    }`}
                  >
                    {isFailed
                      ? resolveAppMessage(
                          "pages.complianceRuleSets.activity.statuses.FAILED",
                        )
                      : isCompleted
                        ? resolveAppMessage(
                            "pages.complianceRuleSets.activity.statuses.COMPLETED",
                          )
                        : isRunning
                          ? resolveAppMessage(
                              "pages.complianceRuleSets.activity.statuses.RUNNING",
                            )
                          : resolveAppMessage(
                              "pages.complianceRuleSets.activity.terminalStatuses.FINISHED",
                            )}
                  </span>
                  {timestamp ? (
                    <span className="text-xs text-muted-foreground">
                      {timestamp}
                    </span>
                  ) : null}
                </div>
                {item.details.draftPreview ? (
                  <div className="w-full min-w-0">
                    <SelectedDraftOutput preview={item.details.draftPreview} input={result.input} />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {activity.history.hasNextPage ? (
        <div className="pt-2">
          <Button
            variant="outline"
            size="sm"
            disabled={activity.history.isFetchingNextPage}
            onClick={() => void activity.history.fetchNextPage()}
          >
            {t("loadOlder")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Business purpose: Inspect preparation results in the normal page flow, with optional history and source comparison.
 * Business rules:
 * - The accepted result stays selected by default; queued regeneration never replaces it.
 * - Only explicit confirmation dispatches regeneration; historical versions remain readable.
 * Execution flow:
 * 1. Read persisted history and show the current business output first.
 * 2. Expand history, source or activity only on demand.
 * 3. Return to the existing catalog or confirm a new preparation attempt.
 * Failure cases:
 * - Failed reads and attempts retain readable guidance; active attempts cannot be regenerated.
 * Side effects:
 * - Read subscriptions and explicitly confirmed regeneration through the existing API.
 */
export function LegalRuleResultDialog({
  ruleId,
  initialResultId,
  onBatch,
  breadcrumbActive = true,
}: {
  ruleId: string;
  catalogId?: string;
  initialResultId?: string;
  onBatch: (id: string) => void;
  /** False while the owning tab is hidden so the rule title is not shown in the header trail. */
  breadcrumbActive?: boolean;
}) {
  const history = usePreparationRuleHistory(ruleId);
  const regenerate = useLegalRuleCommand(`/rules/${ruleId}/regenerate`, preparationRuleBatchSchema);
  const [selectedId, setSelectedId] = useState<string | null>(initialResultId ?? null);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [latestInputs, setLatestInputs] = useState(false);
  const [requestedBatchId, setRequestedBatchId] = useState<string | null>(null);
  const requestKey = useRef("");
  const results = history.data?.results ?? [];
  // Failed or incomplete attempts are execution history, not comparable result versions.
  const versions = results.filter((row) => row.executionState === A.SUCCEEDED && row.output !== null);
  const current = versions.find((row) => row.id === history.data?.currentResultId);
  // An explicit attempt can be unsuccessful or on an older page. Never substitute another revision.
  const selected = selectedId
    ? results.find((row) => row.id === selectedId)
    : current ?? versions[0] ?? results[0];
  const comparable = selected && versions.some((row) => row.id === selected.id)
    ? versions.filter((row) => row.revision < selected.revision)
    : [];
  const previous = comparable.find((row) => row.id === compareId);
  // The historical generic failure code needs the selected run’s own persisted validation events.
  const failureRunId = selected?.executionState === A.FAILED ? selected.preparationRunId : null;
  const failureHistory = usePreparationActivityHistory(failureRunId);
  const failureEvents = failureRunId ? mergePreparationEvents(failureRunId, ...(failureHistory.data?.pages.map((page) => page.events) ?? [])) : undefined;
  const latest = results[0];
  const active = Boolean(requestedBatchId && latest?.batchId !== requestedBatchId) ||
    Boolean(latest && isPreparationActivityLive(latest.executionState));
  const queuedAttemptNumber = (latest?.revision ?? 0) + 1;
  const awaitingBatch = Boolean(requestedBatchId && latest?.batchId !== requestedBatchId);
  // Keep the displayed badge and its batch link on the inspected revision.
  const displayedAttempt = selectedId ? selected : latest;
  // Why: the inspected rule is the deepest level of the Build flow and is not in the URL.
  // How: registers the rule title as the current (last) crumb at order 30, after the Build tab crumb.
  useAdminBreadcrumbTrail(
    30,
    breadcrumbActive
      ? [
          {
            key: "rule",
            label: selected ? formatLocator(selected.input.title) : t("viewResult"),
          },
        ]
      : null,
  );
  return (
    <section className="min-w-0 space-y-5" aria-label={t("viewResult")} data-testid="preparation-result-page">
      <header className="space-y-3 border-b pb-4">
        {/* Why: the "back to rule list" button was removed; the breadcrumb's Build-rules crumb (onSelect) closes this detail view. */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2 className="text-lg font-semibold wrap-break-word">{selected ? formatLocator(selected.input.title) : t("viewResult")}</h2>
            <div data-testid="current-prepared-rule-hero" className="text-sm text-muted-foreground">
              {current ? `${t("current")}: ${t("revision")} ${current.revision}` : t("noResult")}
            </div>
          </div>
          <Button size="sm" disabled={active || !history.data?.latestResultId || regenerate.isPending}
            onClick={() => { requestKey.current = crypto.randomUUID(); setLatestInputs(false); setConfirming(true); }}>
            {t("regenerate")}
          </Button>
        </div>
        {awaitingBatch || (displayedAttempt && (selectedId || isPreparationActivityLive(displayedAttempt.executionState) || displayedAttempt.id !== current?.id)) ? (
          <div data-testid="latest-attempt-regeneration-card" role="status" className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>
              {awaitingBatch ? (
                t("resultRegenerationQueuedBadge").replace(
                  "{attempt}",
                  String(queuedAttemptNumber),
                )
              ) : displayedAttempt ? (
                `${t("attemptLabel")} ${displayedAttempt.revision} · ${canonicalExecutionLabel(displayedAttempt.executionState)}`
              ) : (
                <LoadingText text={t("loading")} />
              )}
            </span>
            {requestedBatchId || displayedAttempt ? <Button type="button" size="sm" variant="outline" onClick={() => onBatch(requestedBatchId ?? displayedAttempt!.batchId)}>{t("openBatchRun")}</Button> : null}
          </div>
        ) : null}
      </header>
      {history.isPending ? (
        <p role="status">
          <LoadingText text={t("loading")} />
        </p>
      ) : history.isError ? (
        <Alert variant="destructive"><AlertDescription>{t("error")}</AlertDescription></Alert>
      ) : selected ? (
        <>
          <LegalRuleResultRevision result={selected} current={selected.id === current?.id} events={failureEvents} />
          {previous ? <section className="space-y-3 border-t pt-4"><h3 className="font-semibold">{t("revision")} {previous.revision}</h3><LegalRuleResultRevision result={previous} /></section> : null}
          <div className="divide-y border-t">
            <details className="py-3">
              <summary className="cursor-pointer text-sm font-medium">{t("attemptHistoryTitle")}</summary>
              <div className="mt-3 space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  {versions.length > 0 ? (
                    <div className="min-w-0 space-y-1">
                      <Label>{t("chooseRevision")}</Label>
                      <Select value={versions.some((row) => row.id === selected.id) ? selected.id : undefined} onValueChange={(value) => { setSelectedId(value); setCompareId(null); }}>
                        <SelectTrigger className="w-full" aria-label={t("chooseRevision")}>
                          <SelectValue>{t("revision")} {selected.revision}</SelectValue>
                        </SelectTrigger>
                        <SelectContent alignItemWithTrigger={false}>
                          {versions.map((item) => <SelectItem key={item.id} value={item.id}>{t("revision")} {item.revision}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : null}
                  {comparable.length > 0 ? (
                    <div className="min-w-0 space-y-1">
                      <Label>{t("compare")}</Label>
                      <Select value={previous?.id ?? LEGAL_RULE_COMPARE_NONE} onValueChange={(value) => setCompareId(value === LEGAL_RULE_COMPARE_NONE ? null : value)}>
                        <SelectTrigger className="w-full" aria-label={t("compare")}>
                          <SelectValue>{previous ? `${t("revision")} ${previous.revision}` : t("noComparison")}</SelectValue>
                        </SelectTrigger>
                        <SelectContent alignItemWithTrigger={false}>
                          <SelectItem value={LEGAL_RULE_COMPARE_NONE}>{t("noComparison")}</SelectItem>
                          {comparable.map((item) => <SelectItem key={item.id} value={item.id}>{t("revision")} {item.revision}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                  ) : null}
                </div>
                {history.hasNextPage ? <Button size="sm" variant="outline" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>{t("loadOlder")}</Button> : null}
                <Button size="sm" variant="outline" onClick={() => onBatch(selected.batchId)}>{t("openBatchRun")}</Button>
              </div>
            </details>
            <details className="py-3">
              <summary className="cursor-pointer text-sm font-medium">{t("resultLegalReviewTab")}</summary>
              <div className="mt-3 space-y-3">
                {/* Render exact hierarchical provision headings ("Điều x. / Khoản y. / Điểm z.") and drop strict ancestor duplicates. */}
                {selected.input.citations
                  .filter((citation, _idx, list) =>
                    !list.some((other) => other.locator !== citation.locator && other.locator.startsWith(`${citation.locator}::`)),
                  )
                  .map((citation) => (
                    <article key={citation.chunkId} className="text-sm">
                      <LegalProvisionHeading
                        versionId={selected.input.legalSourceVersionId}
                        documentRowId=""
                        locator={citation.locator}
                        digest={citation.contentSha256}
                        hierarchy={citation.hierarchy}
                        content={citation.content}
                      />
                    </article>
                  ))}
                <PreparationReferenceContextList referenceContext={selected.input.referenceContext} />
              </div>
            </details>
            <details className="py-3">
              <summary className="cursor-pointer text-sm font-medium">{t("activity")}</summary>
              <div className="mt-3"><LegalRuleRunActivity result={selected} /></div>
            </details>
          </div>
        </>
      ) : (
        <div className="space-y-2">
          <p role="status">{t("noResult")}</p>
          {history.hasNextPage ? (
            <Button size="sm" variant="outline" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
              {t("loadOlder")}
            </Button>
          ) : null}
        </div>
      )}
        <Dialog open={confirming} onOpenChange={setConfirming}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader className="flex flex-col gap-1.5 border-b border-border/70 pb-4">
              <DialogTitle>{t("regenerate")}</DialogTitle>
              <DialogDescription>
                {t("regenerateDescription")}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 p-6">
              <p className="text-sm">{t("samePins")}</p>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="latest-rule-inputs"
                  checked={latestInputs}
                  onCheckedChange={(value) => setLatestInputs(value === true)}
                />
                <Label htmlFor="latest-rule-inputs">{t("latestPins")}</Label>
              </div>
              {regenerate.isError ? (
                <Alert variant="destructive">
                  <AlertDescription>{t("error")}</AlertDescription>
                </Alert>
              ) : null}
            </div>
            <DialogFooter className="px-6 pb-6">
              <Button variant="outline" onClick={() => setConfirming(false)}>
                {t("cancel")}
              </Button>
              <Button
                disabled={regenerate.isPending || !history.data?.latestResultId}
                onClick={async () => {
                  const result = await regenerate
                    .mutateAsync({
                      idempotencyKey: requestKey.current,
                      expectedResultId: history.data!.latestResultId,
                      useLatestInputs: latestInputs,
                    })
                    .catch(() => null);
                  if (result) {
                    setRequestedBatchId(result.id);
                    setConfirming(false);
                    setSelectedId(null);
                    void history.refetch();
                  }
                }}
              >
                {regenerate.isPending ? t("loading") : t("regenerate")}
                {regenerate.isPending ? (
                  <Spinner data-icon="inline-end" aria-hidden="true" />
                ) : null}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
    </section>
  );
}
