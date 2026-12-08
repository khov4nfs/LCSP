"use client";

import { formatLegalLibraryVersionLabel } from "../../utils/legal-library-version-overview";
import { formatRuleSetVersionLabel } from "../../utils/legal-source-version-label";

import { useRef, useState } from "react";
import Link from "next/link";
import type { MessageKey } from "@lcsp/i18n";
import { AGENT_EXECUTION_STATES } from "@lcsp/contracts/assessment";
import {
  CLAIM_PREPARATION_PHASES,
  PREPARATION_EXECUTION_CONTRACTS,
  RULE_SET_PREPARATION_STAGES,
  RULE_SET_PREPARATION_SYSTEM_ACTOR,
} from "@lcsp/contracts/compliance-rule-set";
import { StatusBadge } from "@/components/atoms/status-badge";
import {
  DataTable,
  DataTableCell,
  DataTableHead,
  DataTableHeaderRow,
  DataTableRow,
} from "@/components/molecules/data-table";
import { DATA_TABLE_CELL_TONES } from "@/components/types/data-table.types";
import { useAppLocale } from "@/components/providers/locale-provider";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TableBody, TableHeader } from "@/components/ui/table";
import { resolveAppMessage } from "@/lib/i18n";
import {
  useCancelRuleSetPreparationMutation,
  usePreparationSourceUnitsQuery,
  useResumeRuleSetPreparationMutation,
  useRetryRuleSetPreparationMutation,
} from "@/lib/api/compliance-rule-set-queries";
import {
  canonicalExecutionLabel,
  formatLocaleTimestamp,
} from "@/features/workspace/utils/assessment-runtime-formatter";
import { EXECUTION_STATUS_TONES } from "../../config/rule-set-lifecycle.config";
import type { RuleSetPreparationListProps } from "../../types/compliance-rule-sets.types";
import { useRuleSetPreparationActivity } from "../../hooks/use-rule-set-preparation-activity";
import { isPreparationActivityLive } from "../../utils/rule-set-preparation-activity";
import { PreparationObservability } from "../molecules/preparation-observability";
import { RuleSetPreparationActivity } from "../molecules/rule-set-preparation-activity";
import { RuleSetPreparationDraft } from "../molecules/rule-set-preparation-draft";
import { PreparationGeneratedCatalog } from "./preparation-generated-catalog";
import { PreparationSourceAnalysisExplorer } from "./preparation-source-analysis-explorer";

const t = (key: string) => resolveAppMessage(key as MessageKey);
const PREPARATION_SECTIONS = [
  "source-analysis",
  "generated-catalog",
  "run-activity",
] as const;
type PreparationSection = (typeof PREPARATION_SECTIONS)[number];

/**
 * Business purpose: Present a known Preparation stage using its localized business label.
 *
 * Business rules:
 * - Only values in the shared Rule Set Preparation stage or Claim Preparation phase sets receive localized labels; unknown persisted values remain visible for diagnosis.
 *
 * Execution flow:
 * 1. Match the recorded stage against the shared stage constants.
 * 2. Resolve the matching translation key or preserve the unknown value, and use the localized not-recorded label when absent.
 *
 * Failure cases:
 * - An unknown stage is shown as recorded instead of being mapped to a different lifecycle outcome.
 *
 * Side effects:
 * - None: pure presentation mapping of an existing stage value.
 */
function localizedPreparationStageLabel(stage: string | null | undefined) {
  if (!stage) return t("pages.complianceRuleSets.sourceAnalysis.notRecorded");
  const stageEntry = Object.entries(RULE_SET_PREPARATION_STAGES).find(
    ([, value]) => value === stage,
  );
  if (stageEntry)
    return t(`pages.complianceRuleSets.stages.${stageEntry[0]}` as MessageKey);
  const phaseEntry = Object.entries(CLAIM_PREPARATION_PHASES).find(
    ([, value]) => value === stage,
  );
  return phaseEntry
    ? t(`pages.preparationOps.stages.${phaseEntry[0]}` as MessageKey)
    : stage;
}

/**
 * Business purpose: Present Admin Preparation history, Figma 112 run detail split, Figma 113 recovery controls, and revision-pinned Source Analysis / Catalog / Run Activity views.
 *
 * Business rules:
 * - Selected run drives the bento recovery summary, Source Analysis Explorer, Generated Catalog, and Activity stream; recovery actions remain bound to their exact server run IDs.
 * - Completed results stay preserved; Resume applies only to server-flagged `resumable` runs, Retry only to latest FAILED retryable runs, and Cancel requires explicit confirmation.
 * - A succeeded run with neither a persisted draft nor a Rule Set Version is labeled as historical success without an artifact, never as an Assessment-ready result.
 *
 * Execution flow:
 * 1. Select the active/latest run or user-selected Preparation run.
 * 2. Render the two-column Figma 112/113 hero (dark summary card + white recovery controls card).
 * 3. Render structured Preparation History rows in shared `DataTable` with inline selection and eligible recovery actions.
 * 4. Host the existing 3-tab inspection surface (`Source Analysis`, `Generated Catalog`, `Run Activity`) and cancellation confirmation modal.
 *
 * Failure cases:
 * - Empty history shows `emptyPreparations`; failed recovery actions display destructive alerts without altering local run status.
 *
 * Side effects:
 * - Subscribes to run activity and invokes retry, resume, and cancel mutations via BFF routes.
 */
export function RuleSetPreparationList({
  preparations,
  availability,
  ruleSets,
}: RuleSetPreparationListProps) {
  useAppLocale();
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<PreparationSection>(
    PREPARATION_SECTIONS[0],
  );
  const sectionTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const preferred =
    preparations.find(
      (run) => run.executionState === AGENT_EXECUTION_STATES.RUNNING,
    ) ??
    preparations.find(
      (run) => run.executionState === AGENT_EXECUTION_STATES.QUEUED,
    ) ??
    preparations[0];
  const activeRunId = preparations.some(
    (run) => run.preparationRunId === selectedRunId,
  )
    ? selectedRunId
    : (preferred?.preparationRunId ?? null);
  const retry = useRetryRuleSetPreparationMutation();
  const cancel = useCancelRuleSetPreparationMutation();
  const resume = useResumeRuleSetPreparationMutation();
  const [confirmRunId, setConfirmRunId] = useState<string | null>(null);
  const selectedRun = preparations.find(
    (run) => run.preparationRunId === activeRunId,
  );
  const terminal =
    selectedRun !== undefined &&
    !isPreparationActivityLive(selectedRun.executionState);
  const activity = useRuleSetPreparationActivity(activeRunId, terminal);
  const sourceUnits = usePreparationSourceUnitsQuery(
    activeSection === "run-activity" ? activeRunId : null,
    selectedRun?.sourceAnalysisInventoryRevision ?? null,
    {},
  );
  const sectionLabelKeys: Record<PreparationSection, MessageKey> = {
    "source-analysis":
      "pages.complianceRuleSets.sourceAnalysis.sections.sourceAnalysis",
    "generated-catalog":
      "pages.complianceRuleSets.sourceAnalysis.sections.generatedCatalog",
    "run-activity":
      "pages.complianceRuleSets.sourceAnalysis.sections.runActivity",
  };
  const activityProps = selectedRun
    ? {
        events: activity.events,
        frontierCoverage: sourceUnits.data?.pages[0]?.frontier.coverage ?? null,
        frontierCoverageError: sourceUnits.isError,
        frontierCoverageLoading: sourceUnits.isPending,
        connected: activity.connected,
        terminal,
        executionState: selectedRun.executionState,
        runStatusLabel: canonicalExecutionLabel(selectedRun.executionState),
        preparationRunId: selectedRun.preparationRunId,
        hasOlder: Boolean(activity.history.hasNextPage),
        historyError: activity.history.isError,
        historyLoading: activity.history.isPending,
        loadingOlder: activity.history.isFetchingNextPage,
        onLoadOlder: () => {
          if (activity.history.isError) void activity.history.refetch();
          else void activity.history.fetchNextPage();
        },
        directDraft:
          selectedRun.executionContract ===
          PREPARATION_EXECUTION_CONTRACTS.DIRECT_DRAFT_V1,
      }
    : null;

  function selectSectionAt(index: number) {
    const boundedIndex =
      (index + PREPARATION_SECTIONS.length) % PREPARATION_SECTIONS.length;
    setActiveSection(PREPARATION_SECTIONS[boundedIndex]);
    sectionTabRefs.current[boundedIndex]?.focus();
  }

  const activeRuleSet = ruleSets.find(
    (ruleSet) =>
      ruleSet.ruleSetVersionId === availability.activeRuleSetVersionId,
  );

  if (preparations.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        {t("pages.complianceRuleSets.emptyPreparations")}
      </p>
    );

  const selectedCoverage = selectedRun?.draft?.coverage;
  const selectedIsLive =
    selectedRun !== undefined &&
    (selectedRun.executionState === AGENT_EXECUTION_STATES.QUEUED ||
      selectedRun.executionState === AGENT_EXECUTION_STATES.RUNNING);
  const selectedCanRetry =
    selectedRun !== undefined &&
    !selectedRun.resumable &&
    selectedRun.retryable &&
    selectedRun.executionState === AGENT_EXECUTION_STATES.FAILED;

  return (
    <div
      className="flex min-w-0 max-w-full flex-col gap-5"
      data-component="RuleSetPreparationList"
    >
      {selectedRun ? (
        <div className="grid min-w-0 gap-4 lg:grid-cols-2">
          <div className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border border-border bg-linear-to-r from-bento-from to-bento-to p-5 text-white">
            <div className="space-y-1">
              <p className="text-xs font-medium text-bento-muted">
                {t("pages.complianceRuleSets.recovery.latestRunLabel")}
              </p>
              <p className="text-2xl font-semibold tracking-tight">
                {formatLegalLibraryVersionLabel(selectedRun.legalSourceVersion)} ·{" "}
                {canonicalExecutionLabel(selectedRun.executionState)}
              </p>
            </div>
            <div className="space-y-1 text-xs text-bento-muted">
              <p>
                {t("pages.complianceRuleSets.attempt")} {selectedRun.attempt} ·{" "}
                {localizedPreparationStageLabel(
                  selectedRun.draft?.stage ?? selectedRun.claimPhase,
                )}
              </p>
              {selectedCoverage ? (
                <p>
                  {t("pages.complianceRuleSets.recovery.countsSummary")
                    .replace("{completed}", String(selectedCoverage.completed))
                    .replace("{total}", String(selectedCoverage.total))
                    .replace("{blocked}", String(selectedCoverage.blocked))}
                </p>
              ) : null}
              <p>
                {t("pages.complianceRuleSets.requirements")}:{" "}
                {selectedRun.draft?.requirementCount ?? 0} ·{" "}
                {t("pages.complianceRuleSets.assessmentRules")}:{" "}
                {selectedRun.draft?.assessmentRuleCount ?? 0}
              </p>
              <p>{t("pages.complianceRuleSets.recovery.completedRetained")}</p>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-4 rounded-xl border border-border bg-card p-5">
            <div className="space-y-2">
              <h3 className="text-base font-semibold text-foreground">
                {t("pages.complianceRuleSets.recovery.runDetailTitle")}
              </h3>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t("pages.complianceRuleSets.recovery.runDetailDescription")}
              </p>
              {selectedIsLive && activeRuleSet ? (
                <p className="text-xs text-muted-foreground">
                  {t("pages.complianceRuleSets.replacingActiveVersion")}{" "}
                  <span className="font-medium">
                    {formatRuleSetVersionLabel(
                      activeRuleSet.version,
                      activeRuleSet.versionNumber,
                    )}
                  </span>
                  . {t("pages.complianceRuleSets.activeVersionRemainsInUse")}
                </p>
              ) : selectedRun.retryable && activeRuleSet ? (
                <p className="text-xs text-muted-foreground">
                  {t("pages.complianceRuleSets.activeVersionRemainsInUse")}
                </p>
              ) : null}
              {!selectedRun.resumable &&
              !selectedCanRetry &&
              !selectedIsLive &&
              selectedRun.executionState !== AGENT_EXECUTION_STATES.SUCCEEDED ? (
                <p className="text-xs text-muted-foreground">
                  {t("pages.complianceRuleSets.recovery.noActiveRecoveryNeeded")}
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedRun.resumable ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    resume.isPending || cancel.isPending || retry.isPending
                  }
                  onClick={() => resume.mutate(selectedRun.preparationRunId)}
                >
                  {t(
                    resume.isPending
                      ? "pages.complianceRuleSets.resuming"
                      : "pages.complianceRuleSets.recovery.resumeRun",
                  )}
                  {resume.isPending ? (
                    <Spinner data-icon="inline-end" aria-hidden="true" />
                  ) : null}
                </Button>
              ) : null}
              {selectedCanRetry ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={retry.isPending || cancel.isPending}
                  onClick={() => retry.mutate(selectedRun.preparationRunId)}
                >
                  {t(
                    retry.isPending
                      ? "pages.complianceRuleSets.retrying"
                      : "pages.complianceRuleSets.recovery.retryFailed",
                  )}
                  {retry.isPending ? (
                    <Spinner data-icon="inline-end" aria-hidden="true" />
                  ) : null}
                </Button>
              ) : null}
              {selectedIsLive ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={cancel.isPending || retry.isPending}
                  onClick={() => setConfirmRunId(selectedRun.preparationRunId)}
                >
                  {t(
                    cancel.isPending &&
                      cancel.variables === selectedRun.preparationRunId
                      ? "pages.complianceRuleSets.cancelling"
                      : "pages.complianceRuleSets.recovery.cancelRun",
                  )}
                  {cancel.isPending &&
                  cancel.variables === selectedRun.preparationRunId ? (
                    <Spinner data-icon="inline-end" aria-hidden="true" />
                  ) : null}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setActiveSection("generated-catalog")}
              >
                {t("pages.complianceRuleSets.recovery.viewPreparedRules")}
              </Button>
              {selectedRun.executionState === AGENT_EXECUTION_STATES.SUCCEEDED &&
              selectedRun.ruleSetVersionId ? (
                <Button
                  variant="outline"
                  size="sm"
                  render={
                    <Link
                      href={`/admin/compliance-rule-sets/${selectedRun.ruleSetVersionId}`}
                    />
                  }
                  nativeButton={false}
                >
                  {t("pages.complianceRuleSets.viewResult")}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      <div className="min-w-0 rounded-xl border border-border bg-card p-4 shadow-xs sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-foreground">
            {t("pages.complianceRuleSets.preparations")}
          </h3>
          <span className="text-xs text-muted-foreground">
            {t("pages.complianceRuleSets.recovery.authorityNotice")}
          </span>
        </div>
        <DataTable>
          <TableHeader>
            <DataTableHeaderRow>
              <DataTableHead>
                {t("pages.complianceRuleSets.sourceVersion")}
              </DataTableHead>
              <DataTableHead>
                {t("pages.complianceRuleSets.sourceAnalysis.currentStage")}
              </DataTableHead>
              <DataTableHead>
                {t("pages.complianceRuleSets.state")}
              </DataTableHead>
              <DataTableHead>
                {t("pages.complianceRuleSets.recovery.actionsColumn")}
              </DataTableHead>
            </DataTableHeaderRow>
          </TableHeader>
          <TableBody>
            {preparations.map((run) => {
              const isSelected = activeRunId === run.preparationRunId;
              const isLive =
                run.executionState === AGENT_EXECUTION_STATES.QUEUED ||
                run.executionState === AGENT_EXECUTION_STATES.RUNNING;
              const isRecoverable =
                run.resumable ||
                (!run.resumable &&
                  run.retryable &&
                  run.executionState === AGENT_EXECUTION_STATES.FAILED) ||
                isLive;
              return (
                <DataTableRow
                  key={run.preparationRunId}
                  data-preparation-state={run.executionState}
                  className={isSelected ? "bg-muted/40" : undefined}
                >
                  <DataTableCell tone={DATA_TABLE_CELL_TONES.primary}>
                    <button
                      type="button"
                      className="flex flex-col items-start gap-0.5 text-left"
                      aria-pressed={isSelected}
                      onClick={() => setSelectedRunId(run.preparationRunId)}
                    >
                      <span className="font-semibold text-foreground">
                        {formatLegalLibraryVersionLabel(run.legalSourceVersion)} ·{" "}
                        {t("pages.complianceRuleSets.attempt")} {run.attempt}
                      </span>
                      <span className="text-xs font-normal text-muted-foreground">
                        {formatLocaleTimestamp(run.createdAt)} ·{" "}
                        {run.requestedBy === RULE_SET_PREPARATION_SYSTEM_ACTOR
                          ? t("pages.complianceRuleSets.system")
                          : run.requestedBy}
                      </span>
                    </button>
                  </DataTableCell>
                  <DataTableCell tone={DATA_TABLE_CELL_TONES.muted}>
                    <div className="flex flex-col gap-0.5">
                      <span>
                        {localizedPreparationStageLabel(
                          run.draft?.stage ?? run.claimPhase,
                        )}
                      </span>
                      {run.failureReason ? (
                        <span className="text-xs text-destructive">
                          {t(
                            `pages.complianceRuleSets.failureReasons.${run.failureReason}`,
                          )}
                        </span>
                      ) : null}
                    </div>
                  </DataTableCell>
                  <DataTableCell>
                    <StatusBadge
                      tone={EXECUTION_STATUS_TONES[run.executionState]}
                      label={canonicalExecutionLabel(run.executionState)}
                    />
                  </DataTableCell>
                  <DataTableCell>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant={isSelected ? "secondary" : "outline"}
                        size="sm"
                        onClick={() => setSelectedRunId(run.preparationRunId)}
                      >
                        {t(
                          isRecoverable
                            ? "pages.complianceRuleSets.recovery.openRecovery"
                            : "pages.complianceRuleSets.recovery.openRunDetail",
                        )}
                      </Button>
                      {run.resumable ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={
                            resume.isPending ||
                            cancel.isPending ||
                            retry.isPending
                          }
                          onClick={() => resume.mutate(run.preparationRunId)}
                        >
                          {t(
                            resume.isPending
                              ? "pages.complianceRuleSets.resuming"
                              : "pages.complianceRuleSets.resume",
                          )}
                          {resume.isPending ? (
                            <Spinner data-icon="inline-end" aria-hidden="true" />
                          ) : null}
                        </Button>
                      ) : null}
                      {!run.resumable &&
                      run.retryable &&
                      run.executionState === AGENT_EXECUTION_STATES.FAILED ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={retry.isPending || cancel.isPending}
                          onClick={() => retry.mutate(run.preparationRunId)}
                        >
                          {t(
                            retry.isPending
                              ? "pages.complianceRuleSets.retrying"
                              : "pages.complianceRuleSets.retry",
                          )}
                          {retry.isPending ? (
                            <Spinner data-icon="inline-end" aria-hidden="true" />
                          ) : null}
                        </Button>
                      ) : null}
                      {isLive ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={cancel.isPending || retry.isPending}
                          aria-busy={
                            cancel.isPending &&
                            cancel.variables === run.preparationRunId
                          }
                          onClick={() => setConfirmRunId(run.preparationRunId)}
                        >
                          {t(
                            cancel.isPending &&
                              cancel.variables === run.preparationRunId
                              ? "pages.complianceRuleSets.cancelling"
                              : "pages.complianceRuleSets.cancelPreparation",
                          )}
                          {cancel.isPending &&
                          cancel.variables === run.preparationRunId ? (
                            <Spinner data-icon="inline-end" aria-hidden="true" />
                          ) : null}
                        </Button>
                      ) : null}
                      {run.executionState === AGENT_EXECUTION_STATES.SUCCEEDED &&
                      run.ruleSetVersionId ? (
                        <Link
                          className="text-sm font-medium text-primary underline underline-offset-4"
                          href={`/admin/compliance-rule-sets/${run.ruleSetVersionId}`}
                        >
                          {t("pages.complianceRuleSets.viewResult")}
                        </Link>
                      ) : null}
                    </div>
                  </DataTableCell>
                </DataTableRow>
              );
            })}
          </TableBody>
        </DataTable>
      </div>

      {selectedRun ? (
        <>
          <section className="min-w-0 space-y-3 rounded-xl border border-border bg-card p-4">
            <h3 className="font-semibold">
              {t("pages.complianceRuleSets.sourceAnalysis.runOverviewTitle")}
            </h3>
            <dl className="grid min-w-0 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div className="min-w-0">
                <dt className="text-muted-foreground">
                  {t(
                    "pages.complianceRuleSets.sourceAnalysis.sourceVersionLabel",
                  )}
                </dt>
                <dd className="wrap-break-word font-medium">
                  {formatLegalLibraryVersionLabel(selectedRun.legalSourceVersion)}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted-foreground">
                  {t("pages.complianceRuleSets.sourceAnalysis.runStatus")}
                </dt>
                <dd className="wrap-break-word font-medium">
                  {canonicalExecutionLabel(selectedRun.executionState)}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted-foreground">
                  {t("pages.complianceRuleSets.sourceAnalysis.currentStage")}
                </dt>
                <dd className="wrap-break-word">
                  {localizedPreparationStageLabel(
                    selectedRun.draft?.stage ?? selectedRun.claimPhase,
                  )}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-muted-foreground">
                  {t(
                    "pages.complianceRuleSets.sourceAnalysis.inventoryRevision",
                  )}
                </dt>
                <dd>
                  {selectedRun.sourceAnalysisInventoryRevision ??
                    t("pages.complianceRuleSets.sourceAnalysis.notRecorded")}
                </dd>
              </div>
            </dl>
            {selectedRun.executionState === AGENT_EXECUTION_STATES.SUCCEEDED &&
            selectedRun.persistedDraftAvailable === false &&
            selectedRun.ruleSetVersionId === null ? (
              <p
                className="text-sm text-amber-700 dark:text-amber-300"
                role="status"
              >
                {t(
                  "pages.complianceRuleSets.draft.historicalSuccessWithoutArtifact",
                )}
              </p>
            ) : null}
            {selectedRun.executionState === AGENT_EXECUTION_STATES.RUNNING ||
            selectedRun.executionState === AGENT_EXECUTION_STATES.QUEUED ? (
              <p role="status" className="text-xs text-muted-foreground">
                {t(
                  activity.connected
                    ? "pages.complianceRuleSets.activity.streamConnected"
                    : "pages.complianceRuleSets.activity.streamReconnecting",
                )}
              </p>
            ) : null}
            <details>
              <summary className="cursor-pointer text-xs text-muted-foreground">
                {t("pages.complianceRuleSets.sourceAnalysis.runIdentity")}
              </summary>
              <code className="mt-2 block break-all text-xs text-muted-foreground">
                {selectedRun.preparationRunId}
              </code>
            </details>
          </section>

          <div
            role="tablist"
            aria-label={t(
              "pages.complianceRuleSets.sourceAnalysis.sectionsLabel",
            )}
            className="grid w-full grid-cols-1 gap-1 rounded-lg bg-muted p-1 sm:grid-cols-3"
          >
            {PREPARATION_SECTIONS.map((section, index) => (
              <button
                key={section}
                ref={(element) => {
                  sectionTabRefs.current[index] = element;
                }}
                id={`preparation-section-tab-${section}`}
                type="button"
                role="tab"
                aria-selected={activeSection === section}
                aria-controls={`preparation-section-panel-${section}`}
                tabIndex={activeSection === section ? 0 : -1}
                onClick={() => setActiveSection(section)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowRight") {
                    event.preventDefault();
                    selectSectionAt(index + 1);
                  } else if (event.key === "ArrowLeft") {
                    event.preventDefault();
                    selectSectionAt(index - 1);
                  } else if (event.key === "Home") {
                    event.preventDefault();
                    selectSectionAt(0);
                  } else if (event.key === "End") {
                    event.preventDefault();
                    selectSectionAt(PREPARATION_SECTIONS.length - 1);
                  }
                }}
                className={`min-w-0 rounded-md px-3 py-2 text-center text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring ${
                  activeSection === section
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t(sectionLabelKeys[section])}
              </button>
            ))}
          </div>

          {PREPARATION_SECTIONS.map((section) => (
            <div
              key={section}
              id={`preparation-section-panel-${section}`}
              role="tabpanel"
              aria-labelledby={`preparation-section-tab-${section}`}
              tabIndex={activeSection === section ? 0 : -1}
              hidden={activeSection !== section}
              className="min-w-0 outline-none"
            >
              {activeSection === section &&
              section === "source-analysis" &&
              activityProps ? (
                <PreparationSourceAnalysisExplorer
                  key={`${selectedRun.preparationRunId}:${selectedRun.sourceAnalysisInventoryRevision ?? "unavailable"}`}
                  run={selectedRun}
                  activity={activityProps}
                  onOpenRunActivity={() => setActiveSection("run-activity")}
                />
              ) : null}
              {activeSection === section && section === "generated-catalog" ? (
                <div className="space-y-4">
                  <PreparationGeneratedCatalog
                    key={`${selectedRun.preparationRunId}:${selectedRun.sourceAnalysisInventoryRevision ?? "unavailable"}`}
                    run={selectedRun}
                  />
                  {selectedRun.draft ? (
                    <details className="rounded-lg border border-border px-4 py-3">
                      <summary className="cursor-pointer text-sm font-medium">
                        {t(
                          "pages.complianceRuleSets.sourceAnalysis.draftPreviewNote",
                        )}
                      </summary>
                      <div className="pt-3">
                        <RuleSetPreparationDraft
                          draft={selectedRun.draft}
                          coverageAvailable={
                            selectedRun.persistedCoverageAvailable
                          }
                          draftAvailable={selectedRun.persistedDraftAvailable}
                        />
                      </div>
                    </details>
                  ) : null}
                </div>
              ) : null}
              {activeSection === section &&
              section === "run-activity" &&
              activityProps ? (
                <div className="space-y-4">
                  <RuleSetPreparationActivity
                    key={`${selectedRun.preparationRunId}:${selectedRun.sourceAnalysisInventoryRevision ?? "unavailable"}`}
                    {...activityProps}
                  />
                  <details className="rounded-lg border border-border px-4 py-3">
                    <summary className="cursor-pointer text-sm font-medium">
                      {t("pages.complianceRuleSets.activity.technicalDetails")}
                    </summary>
                    <div className="pt-3">
                      <PreparationObservability
                        run={selectedRun}
                        events={activity.events}
                      />
                    </div>
                  </details>
                </div>
              ) : null}
            </div>
          ))}
        </>
      ) : null}

      {resume.isError ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t("pages.complianceRuleSets.resumeFailed")}
          </AlertDescription>
        </Alert>
      ) : null}
      {retry.isError ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t("pages.complianceRuleSets.retryFailed")}
          </AlertDescription>
        </Alert>
      ) : null}
      {cancel.isError ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t("pages.complianceRuleSets.cancelFailed")}
          </AlertDescription>
        </Alert>
      ) : null}

      <Dialog
        open={confirmRunId !== null}
        onOpenChange={(open) => {
          if (!open && !cancel.isPending) setConfirmRunId(null);
        }}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader className="flex-col">
            <DialogTitle>
              {t("pages.complianceRuleSets.confirmCancelTitle")}
            </DialogTitle>
            <DialogDescription>
              {t("pages.complianceRuleSets.confirmCancelDescription")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-row justify-end pt-5">
            <Button
              variant="outline"
              disabled={cancel.isPending}
              onClick={() => setConfirmRunId(null)}
            >
              {t("pages.complianceRuleSets.keepRunning")}
            </Button>
            <Button
              variant="destructive"
              disabled={cancel.isPending || confirmRunId === null}
              onClick={() => {
                if (confirmRunId === null) return;
                const runId = confirmRunId;
                setConfirmRunId(null);
                cancel.mutate(runId);
              }}
            >
              {t(
                cancel.isPending
                  ? "pages.complianceRuleSets.cancelling"
                  : "pages.complianceRuleSets.confirmCancel",
              )}
              {cancel.isPending ? (
                <Spinner data-icon="inline-end" aria-hidden="true" />
              ) : null}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
