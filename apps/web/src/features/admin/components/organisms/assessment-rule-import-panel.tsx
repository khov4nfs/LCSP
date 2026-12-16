"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { zodResolver } from "@hookform/resolvers/zod";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import type { LegalRuleActivationResult } from "@lcsp/contracts/legal-rule-catalog";
import {
  StatusBadge,
  STATUS_BADGE_TONES,
} from "@/components/atoms/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  legalRuleCatalogKey,
  useAssessmentRuleImport,
  useLegalRuleActivation,
} from "@/lib/api/legal-rule-catalog-queries";
import {
  ASSESSMENT_RULE_IMPORT_FILE_ISSUES as ISSUES,
  ASSESSMENT_RULE_IMPORT_STAGES as STAGES,
} from "../../config/legal-rule-catalog.config";
import {
  assessmentRuleImportFormSchema,
  withSelfAttestation,
} from "../../schemas/assessment-rule-import-form.schema";
import type {
  AssessmentRuleImportFormValues,
  AssessmentRuleImportOutcome,
} from "../../types/legal-rule-catalog.types";
import { assessmentRuleImportErrorMessage } from "../../utils/assessment-rule-import-error";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { resolveActivationFailureMessage } from "../../utils/rule-set-diff-state";
import {
  buildImportCheckSnapshotKey,
  buildSelectedActivationManifest,
  classifyLegalSourceProvenance,
  collectImportedCandidates,
  hasImportActivationSnapshotDrifted,
  LEGAL_PROVENANCE_STATES,
  parseAssessmentRuleImportBatch,
  type ImportActivationSnapshot,
} from "../../utils/m19-import-activation-state";
import { useActivationRemovalGuard } from "../../hooks/use-activation-removal-guard";
import { ActivationChangePreview } from "./activation-change-preview";
import { AssessmentRuleImportFileRow } from "../molecules/assessment-rule-import-file-row";
import { ImportedRuleResultMapping } from "../molecules/legal-rule-catalog-result";

/**
 * Business purpose: Coordinate the 3-step JSON Assessment Rule import and explicit Rule Set activation pipeline in the catalog modal (Figma Frame 114).
 *
 * Business rules:
 * - Documents must pass dry-run validation (`dryRun: true`) bound to an immutable snapshot of catalog ID, revision, legal source version, duplicate-checked files, and self-attestation; any drift invalidates prior check approval.
 * - Multi-file writes track sequential server revisions (`expectedCatalogRevision` vs running revision) and surface honest `PARTIAL` status if an earlier file commits before a later failure (never falsely claiming atomic rollback).
 * - Imported rules require explicit Admin selection of eligible results (`assessmentRuleCount > 0`) before `Review activation`; zero-rule or excluded entries stay unselectable.
 * - Activation pins an immutable confirmation snapshot (`committedCatalogRevision`, `activeRuleSetVersion`, `resultsManifest`, `idempotencyKey`) and never runs automatically or invokes AI preparation agents.
 * - Confirmation shows the server's read-only change preview against the ACTIVE Rule Set and stays disabled until it loads; when ACTIVE rules would be removed the Admin must tick an acknowledgement, and only then is `acknowledgeRemovals: true` sent.
 *
 * Execution flow:
 * 1. Read selected JSON files with sequence-guarded async handling, validate contracts, and reject duplicates.
 * 2. Step 1 (Check): POST `dryRun: true` and bind `checkedSnapshot`.
 * 3. Step 2 (Import): POST `dryRun: false` sequentially per file, updating `committedCount` and gathering eligible candidates.
 * 4. Step 3 (Selection & Activation): Let Admin explicitly select eligible imported results, review an immutable snapshot, and POST `/assessment-rules/activate`.
 *
 * Failure cases:
 * - Duplicate files, invalid contracts, live state drift, partial failures, or server errors display clear alerts while preserving user inputs and exact persisted counts.
 *
 * Side effects:
 * - Dry-run writes nothing; sequential import records prepared rule revisions; Activation publishes an ACTIVE Rule Set only after explicit Admin confirmation of a fresh pinned snapshot.
 */
export function AssessmentRuleImportPanel({
  catalogId,
  catalogRevision,
  legalSourceVersionId = null,
  activeRuleSetVersion,
  activeRuleSetCount,
  onClose,
  onBusyChange,
}: {
  catalogId: string;
  catalogRevision: number;
  legalSourceVersionId?: string | null;
  activeRuleSetVersion?: string | null;
  activeRuleSetCount?: number | null;
  onClose: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [inspectedResultId, setInspectedResultId] = useState<string | null>(null);
  const form = useForm<AssessmentRuleImportFormValues>({
    resolver: zodResolver(assessmentRuleImportFormSchema),
    defaultValues: { documents: [], selfAttest: false, selfAttestReason: "" },
  });
  const documents = useWatch({ control: form.control, name: "documents" });
  const selfAttest = useWatch({ control: form.control, name: "selfAttest" });
  const selfAttestReason = useWatch({
    control: form.control,
    name: "selfAttestReason",
  });
  const queryClient = useQueryClient();
  // Defer cache invalidation until the sequential import batch finishes so multi-file writes invalidate once.
  const importer = useAssessmentRuleImport(catalogId, {
    invalidateOnSuccess: false,
  });
  const activate = useLegalRuleActivation(catalogId);
  const [stage, setStage] = useState<(typeof STAGES)[keyof typeof STAGES]>(
    STAGES.IDLE,
  );
  const [outcomes, setOutcomes] = useState<
    Record<number, AssessmentRuleImportOutcome>
  >({});
  const [checkedSnapshot, setCheckedSnapshot] = useState<{
    inputKey: string;
    selfAttest: boolean;
    selfAttestReason: string;
    catalogRevision: number;
    checkTokens: Record<number, string>;
  } | null>(null);
  const [selectedRuleIds, setSelectedRuleIds] = useState<Set<string>>(
    new Set(),
  );
  const [committedCount, setCommittedCount] = useState(0);
  const [activationSnapshot, setActivationSnapshot] =
    useState<ImportActivationSnapshot | null>(null);
  const [activationResult, setActivationResult] =
    useState<LegalRuleActivationResult | null>(null);
  const chooseSequenceRef = useRef(0);
  // Synchronous re-entrancy guard prevents double-clicks or rapid Enter presses in the same render tick
  // from firing duplicate check/import requests before `busy` React state flips.
  const runInFlightRef = useRef(false);
  // The preview is requested only while the confirm step is open on a pinned snapshot, so cancelling
  // the review (which keeps the snapshot in memory) stops asking the server about it.
  const removalGuard = useActivationRemovalGuard(
    catalogId,
    stage === STAGES.ACTIVATION_CONFIRMING && activationSnapshot
      ? {
          expectedRevision: activationSnapshot.committedCatalogRevision,
          idempotencyKey: activationSnapshot.idempotencyKey,
          results: activationSnapshot.resultsManifest,
        }
      : null,
  );

  const parsed = useMemo(
    () =>
      parseAssessmentRuleImportBatch(documents ?? [], {
        catalogId,
        catalogRevision,
      }),
    [documents, catalogId, catalogRevision],
  );

  // Bind file/catalog/source identity separately from self-attestation so adding self-attestation after
  // an independently approved check does not force re-running dry-run verification.
  const checkInputKey = useMemo(
    () =>
      buildImportCheckSnapshotKey({
        catalogId,
        catalogRevision,
        legalSourceVersionId,
        documents: documents ?? [],
        selfAttest: false,
        selfAttestReason: "",
      }),
    [catalogId, catalogRevision, legalSourceVersionId, documents],
  );

  const provenanceState = useMemo(() => {
    const docIds = parsed.flatMap((entry) =>
      entry.ok
        ? entry.request.items.flatMap((item) => [
            ...item.legalRequirements.flatMap((req) =>
              req.sourceRefs.map((src) => src.documentId),
            ),
            ...item.assessmentRules.flatMap((rule) =>
              rule.sourceRefs.map((src) => src.documentId),
            ),
          ])
        : [],
    );
    return classifyLegalSourceProvenance(docIds);
  }, [parsed]);

  const allReady = parsed.length > 0 && parsed.every((item) => item.ok);
  const hasSameCheckInputs =
    checkedSnapshot !== null && checkedSnapshot.inputKey === checkInputKey;
  // Adding self-attestation (false -> true) after a passing check preserves check validity, whereas
  // withdrawing self-attestation (true -> false) or changing the reason requires a fresh check.
  const attestationSatisfiesCheck =
    checkedSnapshot !== null &&
    (!checkedSnapshot.selfAttest ||
      (selfAttest &&
        (selfAttestReason ?? "").trim() === checkedSnapshot.selfAttestReason));
  const isCheckFresh =
    stage === STAGES.CHECKED && hasSameCheckInputs && attestationSatisfiesCheck;
  const isCheckStale =
    stage === STAGES.CHECKED &&
    checkedSnapshot !== null &&
    (!hasSameCheckInputs || !attestationSatisfiesCheck);

  const busy =
    stage === STAGES.CHECKING ||
    stage === STAGES.IMPORTING ||
    activate.isPending;
  const hasFailedOutcome = Object.values(outcomes).some(
    (item) => item.kind === "ERROR",
  );

  const importedSummary = useMemo(
    () => collectImportedCandidates(outcomes),
    [outcomes],
  );

  const selectedManifest = useMemo(
    () =>
      buildSelectedActivationManifest(
        importedSummary.candidates,
        selectedRuleIds,
      ),
    [importedSummary.candidates, selectedRuleIds],
  );

  const isActivationStale = useMemo(
    () =>
      stage === STAGES.ACTIVATION_CONFIRMING &&
      hasImportActivationSnapshotDrifted(activationSnapshot, {
        catalogId,
        catalogRevision,
        activeRuleSetVersion: activeRuleSetVersion ?? null,
      }),
    [
      stage,
      activationSnapshot,
      catalogId,
      catalogRevision,
      activeRuleSetVersion,
    ],
  );

  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);

  /**
   * Business purpose: Invalidate earlier dry-run, candidate selection, or activation snapshots whenever file inputs or self-attestation choices change.
   * Business rules: An import or activation may only proceed from fresh verification over current inputs.
   * Execution flow: Reset post-idle stage to `IDLE`, clear outcomes, checked snapshot, selection, activation snapshot, and the removal acknowledgement.
   * Failure cases: Pure local state reset.
   * Side effects: Resets local component state.
   */
  function invalidateCheck() {
    setStage((current) => (current === STAGES.IDLE ? current : STAGES.IDLE));
    setOutcomes({});
    setCheckedSnapshot(null);
    setSelectedRuleIds(new Set());
    setCommittedCount(0);
    setActivationSnapshot(null);
    setActivationResult(null);
    removalGuard.resetAcknowledgement();
  }

  /**
   * Business purpose: Load selected local JSON files cleanly with async stale-read protection.
   * Business rules:
   * - Newer file selections cancel stale async FileReader completions via `chooseSequenceRef`.
   * - Choosing files always clears previous dry-run checks, selections, activation snapshots, and removal acknowledgements.
   * Execution flow: 1. Capture monotonic sequence ID. 2. Read file text async. 3. Abort if superseded, otherwise replace `documents` and reset pipeline state.
   * Failure cases: Unreadable files resolve to empty list triggering required-files validation.
   * Side effects: Reads local browser File handles only.
   */
  async function chooseFiles(files: FileList | null) {
    const seq = ++chooseSequenceRef.current;
    const chosen = files
      ? await Promise.all(
          Array.from(files).map(async (file) => ({
            name: file.name,
            text: await file.text(),
          })),
        ).catch(() => [])
      : [];
    if (seq !== chooseSequenceRef.current) return;
    setStage(STAGES.IDLE);
    setOutcomes({});
    setCheckedSnapshot(null);
    setSelectedRuleIds(new Set());
    setCommittedCount(0);
    setActivationSnapshot(null);
    setActivationResult(null);
    removalGuard.resetAcknowledgement();
    form.setValue("documents", chosen, { shouldValidate: true });
  }

  /**
   * Business purpose: Execute validated documents sequentially against the import API in either `dryRun` preview or sequential write mode.
   * Business rules:
   * - `dryRun: true` requires no prior check and binds `checkedSnapshot` when every document passes.
   * - `dryRun: false` requires fresh `checkedSnapshot`, tracks sequential `runningRevision` across multi-file writes, and transitions to `PARTIAL` when earlier files persisted before a subsequent error.
   * Execution flow:
   * 1. Enter `CHECKING` (clearing prior outcomes) or `IMPORTING` (preserving dry-run outcomes while updating each row).
   * 2. Submit each ready document sequentially with explicit attestation and live revision guard.
   * 3. Transition to `CHECKED`, `DONE`, `PARTIAL`, or `IDLE` faithfully matching server persistence.
   * Failure cases:
   * - Any file error in dry-run returns to `IDLE`; any write error after >=1 persisted commit enters `PARTIAL`.
   * Side effects:
   * - Dry-run writes nothing; write mode commits prepared rule revisions sequentially per document.
   */
  async function run(dryRun: boolean) {
    // Never repeat dry-run checking once the current snapshot has already passed check, and never allow
    // synchronous double-trigger before React commits `busy`.
    if (runInFlightRef.current) return;
    if (dryRun && isCheckFresh) return;
    if (!dryRun && (!isCheckFresh || !checkedSnapshot)) return;
    runInFlightRef.current = true;
    try {
      setStage(dryRun ? STAGES.CHECKING : STAGES.IMPORTING);
      const next: Record<number, AssessmentRuleImportOutcome> = dryRun
        ? {}
        : { ...outcomes };
      const checkTokens: Record<number, string> = {};
      // Keep prior dry-run outcomes visible during write mode so rows transition directly to persisted status.
      if (dryRun) {
        setOutcomes({});
      }
      setSelectedRuleIds(new Set());
      setCommittedCount(0);
      setActivationSnapshot(null);
      setActivationResult(null);
      removalGuard.resetAcknowledgement();
      let failed = false;
      let committedDocs = 0;
      let runningRevision = checkedSnapshot?.catalogRevision ?? catalogRevision;

      for (const [index, item] of parsed.entries()) {
        if (!item.ok) continue;
        if (
          !dryRun &&
          item.request.expectedCatalogRevision !== undefined &&
          item.request.expectedCatalogRevision !== runningRevision
        ) {
          failed = true;
          next[index] = {
            kind: "ERROR",
            message: t(ISSUES.STALE_REVISION),
          };
          setOutcomes({ ...next });
          break;
        }
        try {
          const checkToken = !dryRun
            ? checkedSnapshot?.checkTokens[index]
            : undefined;
          const result = await importer.mutateAsync({
            ...withSelfAttestation(item.request, form.getValues()),
            dryRun,
            // Forward the server-signed dry-run receipt so the backend skips redundant rule checks.
            ...(checkToken ? { checkToken } : {}),
          });
          next[index] = { kind: "RESULT", result };
          if (dryRun && result.checkToken) {
            checkTokens[index] = result.checkToken;
          }
          if (!dryRun) {
            runningRevision = result.catalogRevision;
            committedDocs += 1;
            setCommittedCount(committedDocs);
          }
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

      if (dryRun) {
        const values = form.getValues();
        setCheckedSnapshot(
          failed
            ? null
            : {
                inputKey: checkInputKey,
                selfAttest: values.selfAttest,
                selfAttestReason: (values.selfAttestReason ?? "").trim(),
                catalogRevision,
                checkTokens,
              },
        );
        setStage(failed ? STAGES.IDLE : STAGES.CHECKED);
        return;
      }

      if (committedDocs > 0) {
        await queryClient.invalidateQueries({ queryKey: legalRuleCatalogKey });
      }

      if (failed) {
        setCheckedSnapshot(null);
        setStage(committedDocs > 0 ? STAGES.PARTIAL : STAGES.IDLE);
        return;
      }
      setStage(STAGES.DONE);
    } finally {
      runInFlightRef.current = false;
    }
  }

  /**
   * Business purpose: Toggle selection of one eligible imported result for explicit Rule Set activation.
   * Business rules:
   * - Only entries with a persisted `resultId` and positive `assessmentRuleCount` are selectable.
   * Execution flow: Copy the selected set and add or remove `ruleId`.
   * Failure cases: Pure local toggle.
   * Side effects: Updates `selectedRuleIds`.
   */
  function toggleImportedCandidate(ruleId: string, eligible: boolean) {
    if (!eligible) return;
    setSelectedRuleIds((prev) => {
      const next = new Set(prev);
      if (next.has(ruleId)) next.delete(ruleId);
      else next.add(ruleId);
      return next;
    });
  }

  /**
   * Business purpose: Select all eligible imported results or clear all selections before activation review.
   * Business rules: Zero-rule or ineligible entries are never added to `selectedRuleIds`.
   * Execution flow: Build a Set of eligible candidate ruleIds or empty Set.
   * Failure cases: Pure state update.
   * Side effects: Updates `selectedRuleIds`.
   */
  function selectAllEligibleCandidates(selectAll: boolean) {
    if (!selectAll) {
      setSelectedRuleIds(new Set());
      return;
    }
    setSelectedRuleIds(
      new Set(
        importedSummary.candidates
          .filter((item) => item.eligible)
          .map((item) => item.ruleId),
      ),
    );
  }

  /**
   * Business purpose: Freeze an immutable confirmation snapshot from selected eligible imported rules before presenting activation confirmation.
   * Business rules:
   * - Requires non-empty selected eligible rules and an exact committed server `catalogRevision`.
   * - A new snapshot always starts with the removal acknowledgement cleared, so an earlier tick never applies to a different selection.
   * Execution flow: Clear the acknowledgement, capture snapshot (`catalogId`, `openedAtCatalogRevision`, `committedCatalogRevision`, `activeRuleSetVersion`, `resultsManifest`, `idempotencyKey`) and transition to `ACTIVATION_CONFIRMING`, which makes the change preview load for that snapshot.
   * Failure cases: Guards missing selection or uncommitted revision cleanly.
   * Side effects: Updates `activationSnapshot`, acknowledgement and stage; the preview request starts read-only.
   */
  function openActivationReview() {
    if (
      selectedManifest.resultsManifest.length === 0 ||
      importedSummary.committedRevision === null
    ) {
      return;
    }
    activate.reset();
    // A tick belongs to one pinned snapshot; a fresh review always starts unacknowledged.
    removalGuard.resetAcknowledgement();
    setActivationSnapshot({
      catalogId,
      openedAtCatalogRevision: catalogRevision,
      committedCatalogRevision: importedSummary.committedRevision,
      activeRuleSetVersion: activeRuleSetVersion ?? null,
      resultsManifest: selectedManifest.resultsManifest,
      totalAssessmentRules: selectedManifest.totalAssessmentRules,
      idempotencyKey: crypto.randomUUID(),
    });
    setStage(STAGES.ACTIVATION_CONFIRMING);
  }

  /**
   * Business purpose: Confirm activation using strictly the pinned immutable confirmation snapshot unless live state drifted.
   * Business rules:
   * - Blocks submission when `activationSnapshot` is missing or `isActivationStale` is true.
   * - Blocks submission until the server change preview has loaded and, when it reports ACTIVE rules that would be removed, the Admin has ticked the acknowledgement (`removalGuard.canConfirm`).
   * - `acknowledgeRemovals: true` is sent only when the preview required it and the Admin ticked it, together with `expectedActiveRuleSetVersionId` (the ACTIVE version the preview was computed against); the server re-enforces the same rule and refuses an acknowledgement for a version that is no longer ACTIVE.
   * - Reuses the pinned `idempotencyKey` and `committedCatalogRevision` on network retry without invoking any preparation agent.
   * Execution flow: 1. Validate snapshot freshness and the removal gate. 2. POST `/assessment-rules/activate` with the pinned manifest and, when due, the acknowledgement. 3. Record result, clear the acknowledgement and transition to `ACTIVATED`.
   * Failure cases: Rejections retain the snapshot and surface the error alert (the dedicated message for a missing removal acknowledgement, which also re-reads the preview).
   * Side effects: Publishes a new ACTIVE Rule Set on the backend.
   */
  async function confirmImportedActivation() {
    if (!activationSnapshot || isActivationStale || !removalGuard.canConfirm)
      return;
    const res = await activate
      .mutateAsync({
        expectedRevision: activationSnapshot.committedCatalogRevision,
        idempotencyKey: activationSnapshot.idempotencyKey,
        results: activationSnapshot.resultsManifest,
        ...removalGuard.acknowledgePayload,
      })
      .catch((error: unknown) => {
        removalGuard.refreshAfterRejection(error);
        return null;
      });
    if (res) {
      setActivationResult(res);
      setStage(STAGES.ACTIVATED);
      setActivationSnapshot(null);
      removalGuard.resetAcknowledgement();
    }
  }

  const step1Badge = isCheckFresh ||
    stage === STAGES.DONE ||
    stage === STAGES.PARTIAL ||
    stage === STAGES.ACTIVATION_CONFIRMING ||
    stage === STAGES.ACTIVATED
    ? { tone: STATUS_BADGE_TONES.success, label: t("importStepPassed") }
    : isCheckStale || (stage === STAGES.IDLE && hasFailedOutcome)
      ? { tone: STATUS_BADGE_TONES.danger, label: t("importStepFailed") }
      : { tone: STATUS_BADGE_TONES.muted, label: t("importStepNotChecked") };

  const step2Badge =
    stage === STAGES.DONE ||
    stage === STAGES.ACTIVATION_CONFIRMING ||
    stage === STAGES.ACTIVATED
      ? { tone: STATUS_BADGE_TONES.success, label: t("importStepPrepared") }
      : stage === STAGES.PARTIAL
        ? { tone: STATUS_BADGE_TONES.warning, label: t("importPartialTitle") }
        : isCheckFresh
          ? { tone: STATUS_BADGE_TONES.info, label: t("importStepReady") }
          : isCheckStale || (stage === STAGES.IDLE && hasFailedOutcome)
            ? { tone: STATUS_BADGE_TONES.warning, label: t("importStepBlocked") }
            : {
                tone: STATUS_BADGE_TONES.muted,
                label: t("importStepNotImported"),
              };

  const step3Badge =
    stage === STAGES.ACTIVATED
      ? { tone: STATUS_BADGE_TONES.success, label: t("importStepActive") }
      : stage === STAGES.ACTIVATION_CONFIRMING
        ? isActivationStale
          ? { tone: STATUS_BADGE_TONES.danger, label: t("importStepBlocked") }
          : { tone: STATUS_BADGE_TONES.info, label: t("importStepReady") }
        : { tone: STATUS_BADGE_TONES.muted, label: t("importStepNotActive") };

  return (
    <FormProvider {...form}>
      <form
        className="min-w-0 space-y-5 p-6"
        onSubmit={(event) =>
          void form.handleSubmit(() => {
            // Only run dry-run check when not already freshly checked in IDLE/stale CHECKED state.
            if (busy || isCheckFresh || (stage !== STAGES.IDLE && stage !== STAGES.CHECKED)) {
              return;
            }
            void run(true);
          })(event)
        }
        data-component="AssessmentRuleImportPanel"
      >
        {provenanceState !== LEGAL_PROVENANCE_STATES.UNKNOWN ? (
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              tone={
                provenanceState === LEGAL_PROVENANCE_STATES.OFFICIAL_CONG_BAO
                  ? STATUS_BADGE_TONES.success
                  : STATUS_BADGE_TONES.warning
              }
              label={
                provenanceState === LEGAL_PROVENANCE_STATES.OFFICIAL_CONG_BAO
                  ? t("importProvenanceBadgeOfficial")
                  : t("importProvenanceBadgeWarning")
              }
            />
          </div>
        ) : null}

        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="border-b border-border bg-muted/40 px-4 py-2.5 text-sm font-semibold text-foreground">
            {t("importPipelineTitle")}
          </div>
          <ul className="divide-y divide-border text-sm">
            <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
              <span>{t("importStep1")}</span>
              <StatusBadge tone={step1Badge.tone} label={step1Badge.label} />
            </li>
            <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
              <span>{t("importStep2")}</span>
              <StatusBadge tone={step2Badge.tone} label={step2Badge.label} />
            </li>
            <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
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
                  disabled={
                    busy || stage === STAGES.DONE || stage === STAGES.PARTIAL
                  }
                  onCheckedChange={(checked) => {
                    const nextSelfAttest = checked === true;
                    form.setValue("selfAttest", nextSelfAttest, {
                      shouldValidate: true,
                    });
                    // Keep an already-passed check intact when the check did not rely on self-attestation
                    // (`!checkedSnapshot.selfAttest`), or while self-attestation stays enabled (`nextSelfAttest`);
                    // only invalidate when withdrawing a required self-attestation or resetting an earlier failure.
                    if (
                      stage === STAGES.CHECKED &&
                      checkedSnapshot !== null &&
                      checkedSnapshot.inputKey === checkInputKey &&
                      (!checkedSnapshot.selfAttest || nextSelfAttest)
                    ) {
                      return;
                    }
                    invalidateCheck();
                  }}
                />
                <Label htmlFor="assessment-rule-import-self-attest">
                  {t("importSelfAttest")}
                </Label>
              </div>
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

        {(stage === STAGES.DONE || stage === STAGES.PARTIAL) &&
        importedSummary.candidates.length > 0 ? (
          <div
            data-testid="imported-activation-candidate-selection"
            className="space-y-3 rounded-xl border border-border bg-card p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-foreground">
                {t("importSelectedForActivation")
                  .replace(
                    "{selected}",
                    String(selectedManifest.resultsManifest.length),
                  )
                  .replace("{eligible}", String(importedSummary.eligibleCount))}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={importedSummary.eligibleCount === 0}
                  onClick={() => selectAllEligibleCandidates(true)}
                >
                  {t("importSelectAllEligible")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={selectedRuleIds.size === 0}
                  onClick={() => selectAllEligibleCandidates(false)}
                >
                  {t("importClearSelection")}
                </Button>
              </div>
            </div>
            <ul className="divide-y divide-border rounded-lg border border-border/70">
              {importedSummary.candidates.map((candidate, index) => {
                const checkboxId = `import-candidate-${candidate.ruleId}`;
                const checked = selectedRuleIds.has(candidate.ruleId);
                return (
                  <li
                    key={candidate.ruleId}
                    className="space-y-3 px-3 py-2.5 text-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Checkbox
                        id={checkboxId}
                        checked={checked}
                        disabled={!candidate.eligible}
                        onCheckedChange={() =>
                          toggleImportedCandidate(
                            candidate.ruleId,
                            candidate.eligible,
                          )
                        }
                      />
                      <Label
                        htmlFor={checkboxId}
                        className="font-medium wrap-break-word"
                      >
                        {candidate.title ?? `${t("importItems")} ${index + 1}`}
                      </Label>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-muted-foreground">
                        {t("revision")} {candidate.revision} ·{" "}
                        {candidate.assessmentRuleCount}{" "}
                        {t("assessmentRuleCount")}
                      </span>
                      <Badge
                        variant={candidate.eligible ? "outline" : "secondary"}
                      >
                        {candidate.eligible
                          ? t("importCandidateEligible")
                          : t("importCandidateZeroRules")}
                      </Badge>
                    {candidate.resultId ? (
                      <Button type="button" size="sm" variant="outline"
                        aria-expanded={inspectedResultId === candidate.resultId}
                        onClick={() => setInspectedResultId(inspectedResultId === candidate.resultId ? null : candidate.resultId)}>
                        {t("viewResult")}
                      </Button>
                    ) : null}
                    </div>
                    </div>
                    {candidate.resultId && inspectedResultId === candidate.resultId ? (
                      <ImportedRuleResultMapping
                        ruleId={candidate.ruleId}
                        resultId={candidate.resultId}
                        catalogId={catalogId}
                        sourceVersionId={legalSourceVersionId}
                        live={false}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {selectedManifest.resultsManifest.length === 0 &&
            importedSummary.eligibleCount > 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("importNoSelectionError")}
              </p>
            ) : null}
          </div>
        ) : null}

        {stage === STAGES.ACTIVATION_CONFIRMING && activationSnapshot ? (
          <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-4 text-sm">
            <p>
              {t("activationSelectedCount")}:{" "}
              <strong>{activationSnapshot.resultsManifest.length}</strong> ·{" "}
              {t("assessmentRuleCount")}:{" "}
              <strong>{activationSnapshot.totalAssessmentRules}</strong> ·{" "}
              {t("importPinnedCatalogLabel")}:{" "}
              <strong>{activationSnapshot.committedCatalogRevision}</strong>
            </p>
            <p className="text-xs text-muted-foreground">
              {t("currentActiveRuleCount")}:{" "}
              <strong>{activeRuleSetCount ?? 0}</strong> (
              {activationSnapshot.activeRuleSetVersion ?? t("noActiveRuleSet")})
            </p>
            <ActivationChangePreview
              isPending={removalGuard.preview.isPending}
              isError={removalGuard.preview.isError}
              data={removalGuard.preview.data}
              acknowledged={removalGuard.acknowledged}
              onAcknowledgedChange={removalGuard.setAcknowledged}
            />
            {isActivationStale ? (
              <Alert variant="destructive" data-testid="import-activation-stale-alert">
                <AlertTitle>{t("importStaleActivationTitle")}</AlertTitle>
                <AlertDescription>
                  {t("importStaleActivationDescription")}
                </AlertDescription>
              </Alert>
            ) : null}
            {activate.isError ? (
              <Alert variant="destructive">
                <AlertDescription>
                  {resolveActivationFailureMessage(activate.error, t("error"))}
                </AlertDescription>
              </Alert>
            ) : null}
          </div>
        ) : null}

        {isCheckStale ? (
          <Alert variant="destructive" data-testid="import-check-stale-alert">
            <AlertTitle>{t("importStaleCheckTitle")}</AlertTitle>
            <AlertDescription>
              {t("importStaleCheckDescription")}
            </AlertDescription>
          </Alert>
        ) : null}

        {isCheckFresh ? (
          <Alert>
            <AlertDescription>{t("importCheckPassed")}</AlertDescription>
          </Alert>
        ) : null}

        {stage === STAGES.PARTIAL ? (
          <Alert variant="destructive" data-testid="import-partial-alert">
            <AlertTitle>{t("importPartialTitle")}</AlertTitle>
            <AlertDescription>
              {t("importPartialNotice").replace(
                "{committed}",
                String(committedCount),
              )}
            </AlertDescription>
          </Alert>
        ) : null}

        {stage === STAGES.DONE ? (
          <Alert>
            <AlertDescription>
              {importedSummary.eligibleCount > 0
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

        <DialogFooter className="gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
          {stage === STAGES.ACTIVATION_CONFIRMING ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={activate.isPending}
                onClick={() => {
                  // Leaving the review drops any tick so reopening starts unacknowledged.
                  removalGuard.resetAcknowledgement();
                  setStage(committedCount > 0 && hasFailedOutcome ? STAGES.PARTIAL : STAGES.DONE);
                }}
              >
                {t("importCancelActivation")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={
                  activate.isPending ||
                  isActivationStale ||
                  !activationSnapshot ||
                  activationSnapshot.resultsManifest.length === 0 ||
                  !removalGuard.canConfirm
                }
                onClick={() => void confirmImportedActivation()}
              >
                {activate.isPending
                  ? t("activating")
                  : t("importConfirmActivation")}
                {activate.isPending ? (
                  <Spinner data-icon="inline-end" aria-hidden="true" />
                ) : null}
              </Button>
            </>
          ) : stage === STAGES.DONE || stage === STAGES.PARTIAL ? (
            <>
              <Button type="button" variant="outline" onClick={onClose}>
                {t("importBackToCatalog")}
              </Button>
              {importedSummary.eligibleCount > 0 ? (
                <Button
                  type="button"
                  disabled={
                    selectedManifest.resultsManifest.length === 0 ||
                    importedSummary.committedRevision === null
                  }
                  onClick={openActivationReview}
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
                disabled={!allReady || busy || isCheckFresh}
              >
                {stage === STAGES.CHECKING
                  ? t("importChecking")
                  : t("importCheck")}
                {stage === STAGES.CHECKING ? (
                  <Spinner data-icon="inline-end" aria-hidden="true" />
                ) : null}
              </Button>
              <Button
                type="button"
                disabled={!isCheckFresh || busy}
                onClick={() => void run(false)}
              >
                {stage === STAGES.IMPORTING
                  ? t("importRunning")
                  : t("importConfirm")}
                {stage === STAGES.IMPORTING ? (
                  <Spinner data-icon="inline-end" aria-hidden="true" />
                ) : null}
              </Button>
            </>
          )}
        </DialogFooter>
      </form>
    </FormProvider>
  );
}
