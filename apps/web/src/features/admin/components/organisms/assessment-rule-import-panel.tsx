"use client";

import { useEffect, useMemo, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, FormProvider, useForm, useWatch } from "react-hook-form";
import type { LegalRuleActivationResult } from "@lcsp/contracts/legal-rule-catalog";
import {
  StatusBadge,
  STATUS_BADGE_TONES,
} from "@/components/atoms/status-badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  useAssessmentRuleImport,
  useLegalRuleActivation,
} from "@/lib/api/legal-rule-catalog-queries";
import { ASSESSMENT_RULE_IMPORT_STAGES as STAGES } from "../../config/legal-rule-catalog.config";
import {
  assessmentRuleImportFormSchema,
  parseAssessmentRuleImportDocument,
  withSelfAttestation,
} from "../../schemas/assessment-rule-import-form.schema";
import type {
  AssessmentRuleImportFormValues,
  AssessmentRuleImportOutcome,
} from "../../types/legal-rule-catalog.types";
import { assessmentRuleImportErrorMessage } from "../../utils/assessment-rule-import-error";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { AssessmentRuleImportFileRow } from "../molecules/assessment-rule-import-file-row";

/**
 * Business purpose: Coordinate the 3-step JSON Assessment Rule import and explicit Rule Set activation pipeline in the catalog modal (Figma Frame 114).
 *
 * Business rules:
 * - Documents must pass dry-run validation (`dryRun: true`) before import (`dryRun: false`) is enabled; choosing new files or modifying self-attestation invalidates earlier checks and resets activation progress.
 * - Importing stays model-free (never invokes the Preparation Agent) and never activates rules automatically; activation always requires an explicit second confirmation step.
 * - Admin self-attestation requires a stated reason and invalidates prior dry-run results when changed.
 *
 * Execution flow:
 * 1. Read selected JSON files into form state and validate them against `assessmentRuleImportRequestSchema` & target catalog/revision.
 * 2. Step 1 (Check): POST `dryRun: true` and show per-file validation previews and pipeline status (`Passed` or `Failed`).
 * 3. Step 2 (Import): POST `dryRun: false` one file at a time, recording prepared result revisions.
 * 4. Step 3 (Optional explicit activation): When imported rules include valid prepared results, allow `Review activation` -> `Confirm activation` -> `POST /assessment-rules/activate` -> `Rule Set activated`.
 *
 * Failure cases:
 * - Invalid files, stale revisions, API errors, or failed activations preserve inputs/selection and reset dry-run verification without creating partial or unconfirmed active Rule Sets.
 *
 * Side effects:
 * - Dry-run writes nothing; Import records prepared result revisions; Activation publishes an ACTIVE Rule Set only after explicit confirmation.
 */
export function AssessmentRuleImportPanel({
  catalogId,
  catalogRevision,
  activeRuleSetVersion,
  activeRuleSetCount,
  onClose,
  onBusyChange,
}: {
  catalogId: string;
  catalogRevision: number;
  activeRuleSetVersion?: string | null;
  activeRuleSetCount?: number | null;
  onClose: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const form = useForm<AssessmentRuleImportFormValues>({
    resolver: zodResolver(assessmentRuleImportFormSchema),
    defaultValues: { documents: [], selfAttest: false, selfAttestReason: "" },
  });
  const documents = useWatch({ control: form.control, name: "documents" });
  const selfAttest = useWatch({ control: form.control, name: "selfAttest" });
  const importer = useAssessmentRuleImport(catalogId);
  const activate = useLegalRuleActivation(catalogId);
  const [stage, setStage] = useState<(typeof STAGES)[keyof typeof STAGES]>(
    STAGES.IDLE,
  );
  const [outcomes, setOutcomes] = useState<
    Record<number, AssessmentRuleImportOutcome>
  >({});
  const [activationResult, setActivationResult] =
    useState<LegalRuleActivationResult | null>(null);
  const [activationIdempotencyKey, setActivationIdempotencyKey] = useState("");

  const parsed = useMemo(
    () =>
      (documents ?? []).map((document) =>
        parseAssessmentRuleImportDocument(document, {
          catalogId,
          catalogRevision,
        }),
      ),
    [documents, catalogId, catalogRevision],
  );

  const allReady = parsed.length > 0 && parsed.every((item) => item.ok);
  const busy =
    stage === STAGES.CHECKING ||
    stage === STAGES.IMPORTING ||
    activate.isPending;
  const hasFailedOutcome = Object.values(outcomes).some(
    (item) => item.kind === "ERROR",
  );

  const importedAggregation = useMemo(() => {
    const importedEntries = new Map<
      string,
      { ruleId: string; resultId: string; revision: number; count: number }
    >();
    let excludedCount = 0;
    let totalNewRevisions = 0;
    let latestRevision = catalogRevision;

    for (const outcome of Object.values(outcomes)) {
      if (outcome.kind !== "RESULT" || outcome.result.dryRun) continue;
      latestRevision = Math.max(latestRevision, outcome.result.catalogRevision);
      excludedCount += outcome.result.excludedItems.length;
      for (const entry of outcome.result.imported) {
        if (!entry.replayed) totalNewRevisions += 1;
        if (entry.resultId && entry.assessmentRuleCount > 0) {
          importedEntries.set(entry.ruleId, {
            ruleId: entry.ruleId,
            resultId: entry.resultId,
            revision: entry.revision,
            count: entry.assessmentRuleCount,
          });
        }
      }
    }

    const resultsManifest = [...importedEntries.values()].map(
      ({ ruleId, resultId, revision }) => ({ ruleId, resultId, revision }),
    );
    const totalAssessmentRules = [...importedEntries.values()].reduce(
      (sum, item) => sum + item.count,
      0,
    );
    return {
      ruleCount: importedEntries.size,
      totalAssessmentRules,
      newRevisions: totalNewRevisions,
      excludedCount,
      latestRevision,
      resultsManifest,
    };
  }, [outcomes, catalogRevision]);

  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);

  /**
   * Business purpose: Invalidate earlier dry-run or activation results whenever file inputs or self-attestation choices change.
   * Business rules: An import may only proceed after checking the exact current inputs.
   * Execution flow: Reset `CHECKED` or post-import stages back to `IDLE` and clear recorded outcomes.
   * Failure cases: Pure state reset; never leaves stale outcomes attached to new input.
   * Side effects: Resets local component state and idempotency ref.
   */
  function invalidateCheck() {
    setStage((current) => (current === STAGES.IDLE ? current : STAGES.IDLE));
    setOutcomes({});
    setActivationResult(null);
    setActivationIdempotencyKey("");
  }

  /**
   * Business purpose: Load selected local JSON files into form state and discard stale validation results.
   * Business rules: New file selections always reset the pipeline to `IDLE`.
   * Execution flow: 1. Read file text async. 2. Replace `documents` form array and clear prior outcomes.
   * Failure cases: Unreadable files produce an empty selection triggering the required-files validation message.
   * Side effects: Reads local browser File handles only; nothing is transmitted yet.
   */
  async function chooseFiles(files: FileList | null) {
    const chosen = files
      ? await Promise.all(
          Array.from(files).map(async (file) => ({
            name: file.name,
            text: await file.text(),
          })),
        ).catch(() => [])
      : [];
    setStage(STAGES.IDLE);
    setOutcomes({});
    setActivationResult(null);
    setActivationIdempotencyKey("");
    form.setValue("documents", chosen, { shouldValidate: true });
  }

  /**
   * Business purpose: Execute all validated documents sequentially against the import API in either `dryRun` or write mode.
   * Business rules:
   * - `dryRun: true` reports all documents; `dryRun: false` halts on the first server rejection so partial writes stay explicit.
   * Execution flow:
   * 1. Transition stage to `CHECKING` or `IMPORTING`.
   * 2. Submit each ready document with optional Admin self-attestation.
   * 3. Transition to `CHECKED` or `DONE` if all succeed, otherwise revert to `IDLE`.
   * Failure cases:
   * - Failed requests record per-file error alerts and return stage to `IDLE` so re-checking is required.
   * Side effects:
   * - Dry runs write nothing; non-dry-run imports write prepared rule revisions server-side.
   */
  async function run(dryRun: boolean) {
    setStage(dryRun ? STAGES.CHECKING : STAGES.IMPORTING);
    const next: Record<number, AssessmentRuleImportOutcome> = {};
    setOutcomes({});
    setActivationResult(null);
    let failed = false;
    for (const [index, item] of parsed.entries()) {
      if (!item.ok) continue;
      try {
        const result = await importer.mutateAsync({
          ...withSelfAttestation(item.request, form.getValues()),
          dryRun,
        });
        next[index] = { kind: "RESULT", result };
      } catch (error: unknown) {
        failed = true;
        next[index] = {
          kind: "ERROR",
          message: assessmentRuleImportErrorMessage(error),
        };
        if (!dryRun) {
          setOutcomes({ ...next });
          break;
        }
      }
      setOutcomes({ ...next });
    }
    setStage(failed ? STAGES.IDLE : dryRun ? STAGES.CHECKED : STAGES.DONE);
  }

  /**
   * Business purpose: Explicitly confirm activation of the newly imported prepared rules using a stable idempotency key.
   * Business rules: Requires non-empty prepared rule results and an explicit Admin confirmation action; never called automatically.
   * Execution flow: 1. Ensure stable idempotency key. 2. POST activation manifest at `latestRevision`. 3. Transition to `ACTIVATED`.
   * Failure cases: API/freshness failures remain visible on the confirmation step with the same idempotency key for safe retry.
   * Side effects: Publishes a new ACTIVE Rule Set on the backend and invalidates Rule Set / catalog caches.
   */
  async function confirmImportedActivation() {
    if (!importedAggregation.resultsManifest.length) return;
    const key = activationIdempotencyKey || crypto.randomUUID();
    if (!activationIdempotencyKey) {
      setActivationIdempotencyKey(key);
    }
    const res = await activate
      .mutateAsync({
        expectedRevision: importedAggregation.latestRevision,
        idempotencyKey: key,
        results: importedAggregation.resultsManifest,
      })
      .catch(() => null);
    if (res) {
      setActivationResult(res);
      setStage(STAGES.ACTIVATED);
      setActivationIdempotencyKey("");
    }
  }

  const totalItemCount = parsed.reduce(
    (sum, item) => sum + (item.ok ? item.request.items.length : 0),
    0,
  );
  const totalExcludedCount = parsed.reduce(
    (sum, item) => sum + (item.ok ? item.request.excludedItems.length : 0),
    0,
  );

  const step1Badge =
    stage === STAGES.CHECKED ||
    stage === STAGES.DONE ||
    stage === STAGES.ACTIVATION_CONFIRMING ||
    stage === STAGES.ACTIVATED
      ? { tone: STATUS_BADGE_TONES.success, label: t("importStepPassed") }
      : stage === STAGES.IDLE && hasFailedOutcome
        ? { tone: STATUS_BADGE_TONES.danger, label: t("importStepFailed") }
        : { tone: STATUS_BADGE_TONES.muted, label: t("importStepNotChecked") };

  const step2Badge =
    stage === STAGES.DONE ||
    stage === STAGES.ACTIVATION_CONFIRMING ||
    stage === STAGES.ACTIVATED
      ? { tone: STATUS_BADGE_TONES.success, label: t("importStepPrepared") }
      : stage === STAGES.CHECKED
        ? { tone: STATUS_BADGE_TONES.info, label: t("importStepReady") }
        : stage === STAGES.IDLE && hasFailedOutcome
          ? { tone: STATUS_BADGE_TONES.warning, label: t("importStepBlocked") }
          : { tone: STATUS_BADGE_TONES.muted, label: t("importStepNotImported") };

  const step3Badge =
    stage === STAGES.ACTIVATED
      ? { tone: STATUS_BADGE_TONES.success, label: t("importStepActive") }
      : stage === STAGES.ACTIVATION_CONFIRMING
        ? { tone: STATUS_BADGE_TONES.info, label: t("importStepReady") }
        : { tone: STATUS_BADGE_TONES.muted, label: t("importStepNotActive") };

  const heroTitle =
    stage === STAGES.ACTIVATED && activationResult
      ? `${activationResult.version} · ${t("importStepActive")}`
      : stage === STAGES.ACTIVATION_CONFIRMING
        ? `${importedAggregation.ruleCount} ${t("importItems")}`
        : stage === STAGES.DONE
          ? t("importHeroImportedSummary")
          : stage === STAGES.CHECKED
            ? t("importHeroReadyToImport")
            : stage === STAGES.IDLE && hasFailedOutcome
              ? t("importHeroCheckFailed")
              : parsed.length > 0
                ? t("importHeroJsonReady")
                : `${t("revision")} ${catalogRevision}`;

  return (
    <FormProvider {...form}>
      <form
        className="space-y-5 p-6"
        onSubmit={form.handleSubmit(() => run(true))}
        data-component="AssessmentRuleImportPanel"
      >
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col justify-between gap-2 rounded-xl border border-border bg-linear-to-r from-bento-from to-bento-to p-5 text-white">
            <p className="text-xs font-medium text-bento-muted">
              {t("importHeroSelectedCatalog")}
            </p>
            <p className="text-xl font-semibold tracking-tight">{heroTitle}</p>
            <p className="text-xs text-bento-muted">
              {stage === STAGES.ACTIVATED && activationResult
                ? `${activationResult.selectedResultCount} ${t("importItems")} · ${activationResult.assessmentRuleCount} ${t("assessmentRuleCount")}`
                : stage === STAGES.DONE ||
                    stage === STAGES.ACTIVATION_CONFIRMING
                  ? `${importedAggregation.ruleCount} ${t("importItems")} · ${importedAggregation.newRevisions} ${t("importRecorded")} · ${importedAggregation.excludedCount} ${t("importExcluded")}`
                  : `${t("revision")} ${catalogRevision} · ${totalItemCount} ${t("importItems")} · ${totalExcludedCount} ${t("importExcluded")}`}
            </p>
          </div>

          <div className="flex flex-col justify-between gap-2 rounded-xl border border-border bg-card p-5 text-sm">
            {stage === STAGES.ACTIVATED ? (
              <>
                <h3 className="font-semibold text-foreground">
                  {t("importHeroActivated")}
                </h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("importActivatedSummary")}
                </p>
              </>
            ) : stage === STAGES.ACTIVATION_CONFIRMING ? (
              <>
                <h3 className="font-semibold text-foreground">
                  {t("importHeroConfirmActivation")}
                </h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("importActivationNotice")}
                </p>
                <p className="text-xs font-medium text-foreground">
                  {t("activateCurrentActiveLabel")}:{" "}
                  {activeRuleSetVersion ?? t("noActiveRuleSet")}
                </p>
              </>
            ) : stage === STAGES.DONE ? (
              <>
                <h3 className="font-semibold text-foreground">
                  {t("importHeroImportedSummary")}
                </h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("importDone")}
                </p>
              </>
            ) : stage === STAGES.CHECKED ? (
              <>
                <h3 className="font-semibold text-foreground">
                  {t("importStepPassed")}
                </h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("importCheckPassed")}
                </p>
              </>
            ) : stage === STAGES.IDLE && hasFailedOutcome ? (
              <>
                <h3 className="font-semibold text-destructive">
                  {t("importHeroCheckFailed")}
                </h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("importCheckFailed")}
                </p>
              </>
            ) : (
              <>
                <h3 className="font-semibold text-foreground">
                  {t("importCheck")}
                </h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("importDialogDescription")}
                </p>
              </>
            )}
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="border-b border-border bg-muted/40 px-4 py-2.5 text-sm font-semibold text-foreground">
            {t("importPipelineTitle")}
          </div>
          <ul className="divide-y divide-border text-sm">
            <li className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span>{t("importStep1")}</span>
              <StatusBadge tone={step1Badge.tone} label={step1Badge.label} />
            </li>
            <li className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span>{t("importStep2")}</span>
              <StatusBadge tone={step2Badge.tone} label={step2Badge.label} />
            </li>
            <li className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span>{t("importStep3")}</span>
              <StatusBadge tone={step3Badge.tone} label={step3Badge.label} />
            </li>
          </ul>
        </div>

        {stage === STAGES.ACTIVATION_CONFIRMING ||
        stage === STAGES.ACTIVATED ? null : (
          <>
            <div className="grid gap-2">
              <Label htmlFor="assessment-rule-import-files">
                {t("importFiles")}
              </Label>
              <Input
                id="assessment-rule-import-files"
                type="file"
                multiple
                accept="application/json,.json"
                disabled={busy}
                onChange={(event) => void chooseFiles(event.target.files)}
              />
              {form.formState.errors.documents?.message ? (
                <p role="alert" className="text-sm text-destructive">
                  {t(form.formState.errors.documents.message)}
                </p>
              ) : null}
            </div>

            <div className="grid gap-2">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="assessment-rule-import-self-attest"
                  checked={selfAttest}
                  disabled={busy || stage === STAGES.DONE}
                  onCheckedChange={(checked) => {
                    form.setValue("selfAttest", checked === true, {
                      shouldValidate: true,
                    });
                    invalidateCheck();
                  }}
                />
                <Label htmlFor="assessment-rule-import-self-attest">
                  {t("importSelfAttest")}
                </Label>
              </div>
              <p className="text-sm text-muted-foreground">
                {t("importSelfAttestHelp")}
              </p>
              {selfAttest ? (
                <>
                  <Label htmlFor="assessment-rule-import-self-attest-reason">
                    {t("importSelfAttestReason")}
                  </Label>
                  <Controller
                    control={form.control}
                    name="selfAttestReason"
                    render={({ field }) => (
                      <Textarea
                        id="assessment-rule-import-self-attest-reason"
                        disabled={busy || stage === STAGES.DONE}
                        value={field.value}
                        onBlur={field.onBlur}
                        name={field.name}
                        onChange={(event) => {
                          field.onChange(event);
                          invalidateCheck();
                        }}
                      />
                    )}
                  />
                  {form.formState.errors.selfAttestReason?.message ? (
                    <p role="alert" className="text-sm text-destructive">
                      {t(form.formState.errors.selfAttestReason.message)}
                    </p>
                  ) : null}
                </>
              ) : null}
            </div>

            {parsed.length ? (
              <ul className="divide-y rounded-lg border px-3">
                {parsed.map((item, index) => (
                  <AssessmentRuleImportFileRow
                    key={`${item.name}-${index}`}
                    name={item.name}
                    issue={item.ok ? null : item.issue}
                    request={item.ok ? item.request : null}
                    outcome={outcomes[index]}
                  />
                ))}
              </ul>
            ) : null}
          </>
        )}

        {stage === STAGES.ACTIVATION_CONFIRMING ? (
          <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-4 text-sm">
            <p>
              {t("activationSelectedCount")}:{" "}
              <strong>{importedAggregation.ruleCount}</strong> ·{" "}
              {t("assessmentRuleCount")}:{" "}
              <strong>{importedAggregation.totalAssessmentRules}</strong>
            </p>
            <p className="text-xs text-muted-foreground">
              {t("currentActiveRuleCount")}:{" "}
              <strong>{activeRuleSetCount ?? 0}</strong> (
              {activeRuleSetVersion ?? t("noActiveRuleSet")})
            </p>
            {activate.isError ? (
              <Alert variant="destructive">
                <AlertDescription>{t("error")}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        ) : null}

        {stage === STAGES.CHECKED ? (
          <Alert>
            <AlertDescription>{t("importCheckPassed")}</AlertDescription>
          </Alert>
        ) : null}
        {stage === STAGES.DONE ? (
          <Alert>
            <AlertDescription>
              {importedAggregation.resultsManifest.length > 0
                ? t("importDone")
                : t("importNoActivatableRules")}
            </AlertDescription>
          </Alert>
        ) : null}
        {stage === STAGES.IDLE && hasFailedOutcome ? (
          <Alert variant="destructive">
            <AlertDescription>{t("importCheckFailed")}</AlertDescription>
          </Alert>
        ) : null}

        <DialogFooter className="sm:flex-row sm:flex-wrap sm:justify-end gap-2">
          {stage === STAGES.ACTIVATION_CONFIRMING ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={activate.isPending}
                onClick={() => setStage(STAGES.DONE)}
              >
                {t("importCancelActivation")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={
                  activate.isPending ||
                  importedAggregation.resultsManifest.length === 0
                }
                onClick={() => void confirmImportedActivation()}
              >
                {activate.isPending
                  ? t("activating")
                  : t("importConfirmActivation")}
              </Button>
            </>
          ) : stage === STAGES.DONE ? (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={onClose}
              >
                {t("importBackToCatalog")}
              </Button>
              {importedAggregation.resultsManifest.length > 0 ? (
                <Button
                  type="button"
                  onClick={() => {
                    setActivationIdempotencyKey(crypto.randomUUID());
                    activate.reset();
                    setStage(STAGES.ACTIVATION_CONFIRMING);
                  }}
                >
                  {t("importReviewActivation")}
                </Button>
              ) : null}
            </>
          ) : stage === STAGES.ACTIVATED ? (
            <Button type="button" onClick={onClose}>
              {t("importBackToCatalog")}
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onClose}
              >
                {t("importClose")}
              </Button>
              <Button
                type="submit"
                variant="outline"
                disabled={!allReady || busy}
              >
                {stage === STAGES.CHECKING
                  ? t("importChecking")
                  : t("importCheck")}
              </Button>
              <Button
                type="button"
                disabled={stage !== STAGES.CHECKED || busy}
                onClick={() => void run(false)}
              >
                {stage === STAGES.IMPORTING
                  ? t("importRunning")
                  : t("importConfirm")}
              </Button>
            </>
          )}
        </DialogFooter>
      </form>
    </FormProvider>
  );
}
