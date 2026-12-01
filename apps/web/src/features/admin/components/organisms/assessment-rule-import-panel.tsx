"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, FormProvider, useForm, useWatch } from "react-hook-form";
import type {
  LegalRuleActivationResult,
  LegalRuleListItem,
} from "@lcsp/contracts/legal-rule-catalog";
import {
  StatusBadge,
  STATUS_BADGE_TONES,
} from "@/components/atoms/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
import {
  buildImportCheckSnapshotKey,
  buildSelectedActivationManifest,
  collectImportedCandidates,
  hasImportActivationSnapshotDrifted,
  IMPORT_PROVENANCE_STATUSES,
  isPreOpenImportActivationStale,
  parseAssessmentRuleImportBatch,
  resolveImportProvenanceStatus,
  shouldHaltSequentialImportOnRevision,
  type ImportActivationSnapshot,
} from "../../utils/m19-import-activation-state";
import { AssessmentRuleImportFileRow } from "../molecules/assessment-rule-import-file-row";

/**
 * Business purpose: Coordinate the 3-step JSON Assessment Rule import and explicit Rule Set activation pipeline in the catalog modal (Figma Frame 114).
 *
 * Business rules:
 * - Documents must pass dry-run validation (`dryRun: true`) bound to an immutable snapshot of catalog ID, revision, legal source version, duplicate-checked files, and self-attestation; any drift invalidates prior check approval.
 * - Multi-file writes track sequential server revisions (`expectedCatalogRevision` vs running revision) and surface honest `PARTIAL` status if an earlier file commits before a later failure (never falsely claiming atomic rollback).
 * - Imported rules require explicit Admin selection of eligible results (`assessmentRuleCount > 0`) before `Review activation`; zero-rule or excluded entries stay unselectable.
 * - Activation pins an immutable confirmation snapshot (`committedCatalogRevision`, `activeRuleSetVersion`, `resultsManifest`, `idempotencyKey`) and never runs automatically or invokes AI preparation agents.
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
  activeRuleSetVersionId = null,
  activeRuleSetVersion,
  activeRuleSetCount,
  liveRules,
  onClose,
  onBusyChange,
}: {
  catalogId: string;
  catalogRevision: number;
  legalSourceVersionId?: string | null;
  activeRuleSetVersionId?: string | null;
  activeRuleSetVersion?: string | null;
  activeRuleSetCount?: number | null;
  liveRules?: readonly LegalRuleListItem[];
  onClose: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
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
  const importer = useAssessmentRuleImport(catalogId);
  const activate = useLegalRuleActivation(catalogId);
  const [stage, setStage] = useState<(typeof STAGES)[keyof typeof STAGES]>(
    STAGES.IDLE,
  );
  const [outcomes, setOutcomes] = useState<
    Record<number, AssessmentRuleImportOutcome>
  >({});
  const [checkedSnapshot, setCheckedSnapshot] = useState<{
    key: string;
    catalogRevision: number;
  } | null>(null);
  const [preImportCatalogRevision, setPreImportCatalogRevision] = useState<
    number | null
  >(null);
  const [partialHaltReason, setPartialHaltReason] = useState<
    "ERROR" | "REVISION_DRIFT" | null
  >(null);
  const [selectedRuleIds, setSelectedRuleIds] = useState<Set<string>>(
    new Set(),
  );
  const [committedCount, setCommittedCount] = useState(0);
  const [activationSnapshot, setActivationSnapshot] =
    useState<ImportActivationSnapshot | null>(null);
  const [activationResult, setActivationResult] =
    useState<LegalRuleActivationResult | null>(null);
  const chooseSequenceRef = useRef(0);
  const inFlightRunRef = useRef(false);
  const inFlightActivateRef = useRef(false);
  const pendingActivationKeyRef = useRef<{
    fingerprint: string;
    idempotencyKey: string;
  } | null>(null);

  const parsed = useMemo(
    () =>
      parseAssessmentRuleImportBatch(documents ?? [], {
        catalogId,
        catalogRevision,
      }),
    [documents, catalogId, catalogRevision],
  );

  const checkSnapshotKey = useMemo(
    () =>
      buildImportCheckSnapshotKey({
        catalogId,
        catalogRevision,
        legalSourceVersionId,
        documents: documents ?? [],
        selfAttest,
        selfAttestReason: selfAttestReason ?? "",
      }),
    [
      catalogId,
      catalogRevision,
      legalSourceVersionId,
      documents,
      selfAttest,
      selfAttestReason,
    ],
  );

  const allReady = parsed.length > 0 && parsed.every((item) => item.ok);
  const isCheckFresh =
    stage === STAGES.CHECKED &&
    checkedSnapshot !== null &&
    checkedSnapshot.key === checkSnapshotKey;
  const isCheckStale =
    stage === STAGES.CHECKED &&
    checkedSnapshot !== null &&
    checkedSnapshot.key !== checkSnapshotKey;

  const busy =
    stage === STAGES.CHECKING ||
    stage === STAGES.IMPORTING ||
    activate.isPending;
  const hasFailedOutcome = Object.values(outcomes).some(
    (item) => item.kind === "ERROR",
  );

  const provenanceStatus = resolveImportProvenanceStatus({
    hasParsedReady: allReady,
    hasServerValidatedResult:
      isCheckFresh ||
      stage === STAGES.DONE ||
      stage === STAGES.PARTIAL ||
      stage === STAGES.ACTIVATION_CONFIRMING ||
      stage === STAGES.ACTIVATED,
    hasServerError: hasFailedOutcome,
  });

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

  const isPreOpenActivationStale = useMemo(
    () =>
      (stage === STAGES.DONE || stage === STAGES.PARTIAL) &&
      importedSummary.eligibleCount > 0 &&
      isPreOpenImportActivationStale({
        preImportCatalogRevision:
          preImportCatalogRevision ??
          checkedSnapshot?.catalogRevision ??
          catalogRevision,
        committedCatalogRevision: importedSummary.committedRevision,
        liveCatalogRevision: catalogRevision,
        liveRules,
        resultsManifest: selectedManifest.resultsManifest,
      }),
    [
      stage,
      importedSummary.eligibleCount,
      importedSummary.committedRevision,
      preImportCatalogRevision,
      checkedSnapshot?.catalogRevision,
      catalogRevision,
      liveRules,
      selectedManifest.resultsManifest,
    ],
  );

  const isActivationStale = useMemo(
    () =>
      stage === STAGES.ACTIVATION_CONFIRMING &&
      hasImportActivationSnapshotDrifted(activationSnapshot, {
        catalogId,
        catalogRevision,
        activeRuleSetVersionId: activeRuleSetVersionId ?? null,
        liveRules,
      }),
    [
      stage,
      activationSnapshot,
      catalogId,
      catalogRevision,
      activeRuleSetVersionId,
      liveRules,
    ],
  );

  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);

  /**
   * Business purpose: Invalidate earlier dry-run, candidate selection, or activation snapshots whenever file inputs or self-attestation choices change.
   * Business rules: An import or activation may only proceed from fresh verification over current inputs.
   * Execution flow: Reset post-idle stage to `IDLE`, clear outcomes, checked snapshot, selection, and activation snapshot.
   * Failure cases: Pure local state reset.
   * Side effects: Resets local component state.
   */
  function invalidateCheck() {
    setStage((current) => (current === STAGES.IDLE ? current : STAGES.IDLE));
    setOutcomes({});
    setCheckedSnapshot(null);
    setPreImportCatalogRevision(null);
    setPartialHaltReason(null);
    setSelectedRuleIds(new Set());
    setCommittedCount(0);
    setActivationSnapshot(null);
    setActivationResult(null);
    pendingActivationKeyRef.current = null;
  }

  /**
   * Business purpose: Load selected local JSON files cleanly with async stale-read protection.
   * Business rules:
   * - Newer file selections cancel stale async FileReader completions via `chooseSequenceRef`.
   * - Choosing files always clears previous dry-run checks, selections, and activation snapshots.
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
    setPreImportCatalogRevision(null);
    setPartialHaltReason(null);
    setSelectedRuleIds(new Set());
    setCommittedCount(0);
    setActivationSnapshot(null);
    setActivationResult(null);
    pendingActivationKeyRef.current = null;
    form.setValue("documents", chosen, { shouldValidate: true });
  }

  /**
   * Business purpose: Execute validated documents sequentially against the import API in either `dryRun` preview or sequential write mode.
   * Business rules:
   * - Guards synchronous double-clicks with `inFlightRunRef`.
   * - `dryRun: true` requires no prior check and binds `checkedSnapshot` when every document passes.
   * - `dryRun: false` requires fresh `checkedSnapshot`, halts cleanly on revision drift (`shouldHaltSequentialImportOnRevision`) even for portable files without rewriting `expectedCatalogRevision`, and transitions to `PARTIAL` when earlier files committed.
   * Execution flow:
   * 1. Enter `CHECKING` or `IMPORTING` and clear prior outcomes/selections.
   * 2. Submit each ready document sequentially with explicit attestation and live revision guard.
   * 3. Transition to `CHECKED`, `DONE`, `PARTIAL`, or `IDLE` faithfully matching server persistence.
   * Failure cases:
   * - Any file error in dry-run returns to `IDLE`; any write error or mid-sequence revision drift after >=1 commit enters `PARTIAL`.
   * Side effects:
   * - Dry-run writes nothing; write mode commits prepared rule revisions sequentially per document.
   */
  async function run(dryRun: boolean) {
    if (inFlightRunRef.current) return;
    if (!dryRun && (!isCheckFresh || !checkedSnapshot)) return;
    inFlightRunRef.current = true;
    setStage(dryRun ? STAGES.CHECKING : STAGES.IMPORTING);
    const next: Record<number, AssessmentRuleImportOutcome> = {};
    setOutcomes({});
    setSelectedRuleIds(new Set());
    setCommittedCount(0);
    setActivationSnapshot(null);
    setActivationResult(null);
    pendingActivationKeyRef.current = null;
    if (!dryRun && checkedSnapshot) {
      setPreImportCatalogRevision(checkedSnapshot.catalogRevision);
    }
    setPartialHaltReason(null);
    let failed = false;
    let haltReason: "ERROR" | "REVISION_DRIFT" = "ERROR";
    let committedDocs = 0;
    let runningRevision = checkedSnapshot?.catalogRevision ?? catalogRevision;

    try {
      for (const [index, item] of parsed.entries()) {
        if (!item.ok) continue;
        if (
          !dryRun &&
          checkedSnapshot &&
          shouldHaltSequentialImportOnRevision({
            fileIndex: index,
            checkedCatalogRevision: checkedSnapshot.catalogRevision,
            runningRevision,
            itemExpectedCatalogRevision: item.request.expectedCatalogRevision,
          })
        ) {
          failed = true;
          haltReason = "REVISION_DRIFT";
          next[index] = {
            kind: "ERROR",
            message: t(ISSUES.STALE_REVISION),
          };
          setOutcomes({ ...next });
          break;
        }
        try {
          const result = await importer.mutateAsync({
            ...withSelfAttestation(item.request, form.getValues()),
            dryRun,
          });
          next[index] = { kind: "RESULT", result };
          if (!dryRun) {
            runningRevision = result.catalogRevision;
            committedDocs += 1;
            setCommittedCount(committedDocs);
          }
        } catch (error: unknown) {
          failed = true;
          haltReason = "ERROR";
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
        setCheckedSnapshot(
          failed ? null : { key: checkSnapshotKey, catalogRevision },
        );
        setStage(failed ? STAGES.IDLE : STAGES.CHECKED);
        return;
      }

      if (failed) {
        setCheckedSnapshot(null);
        setPartialHaltReason(haltReason);
        setStage(committedDocs > 0 ? STAGES.PARTIAL : STAGES.IDLE);
        return;
      }
      setStage(STAGES.DONE);
    } finally {
      inFlightRunRef.current = false;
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
   * Execution flow: Capture snapshot (`catalogId`, `openedAtCatalogRevision`, `committedCatalogRevision`, `activeRuleSetVersion`, `resultsManifest`, `idempotencyKey`) and transition to `ACTIVATION_CONFIRMING`.
   * Failure cases: Guards missing selection or uncommitted revision cleanly.
   * Side effects: Updates `activationSnapshot` and stage.
   */
  function openActivationReview() {
    if (
      selectedManifest.resultsManifest.length === 0 ||
      importedSummary.committedRevision === null ||
      isPreOpenActivationStale
    ) {
      return;
    }
    activate.reset();
    const fingerprint = JSON.stringify({
      catalogId,
      committedRevision: importedSummary.committedRevision,
      activeRuleSetVersionId: activeRuleSetVersionId ?? null,
      resultsManifest: selectedManifest.resultsManifest,
    });
    const reusedKey =
      pendingActivationKeyRef.current?.fingerprint === fingerprint
        ? pendingActivationKeyRef.current.idempotencyKey
        : null;
    const idempotencyKey = reusedKey ?? crypto.randomUUID();
    pendingActivationKeyRef.current = { fingerprint, idempotencyKey };
    setActivationSnapshot({
      catalogId,
      preImportCatalogRevision:
        preImportCatalogRevision ??
        checkedSnapshot?.catalogRevision ??
        catalogRevision,
      openedAtCatalogRevision: catalogRevision,
      committedCatalogRevision: importedSummary.committedRevision,
      activeRuleSetVersionId: activeRuleSetVersionId ?? null,
      activeRuleSetVersion: activeRuleSetVersion ?? null,
      resultsManifest: selectedManifest.resultsManifest,
      totalAssessmentRules: selectedManifest.totalAssessmentRules,
      idempotencyKey,
    });
    setStage(STAGES.ACTIVATION_CONFIRMING);
  }

  /**
   * Business purpose: Confirm activation using strictly the pinned immutable confirmation snapshot unless live state drifted.
   * Business rules:
   * - Guards synchronous double-clicks with `inFlightActivateRef`.
   * - Blocks submission when `activationSnapshot` is missing or `isActivationStale` is true.
   * - Reuses the pinned `idempotencyKey` and `committedCatalogRevision` on network retry without invoking any preparation agent.
   * Execution flow: 1. Validate snapshot freshness and lock mutex. 2. POST `/assessment-rules/activate`. 3. Record result, clear pending key, and transition to `ACTIVATED`.
   * Failure cases: Rejections retain the snapshot and `pendingActivationKeyRef` for idempotent retry and surface the error alert.
   * Side effects: Publishes a new ACTIVE Rule Set on the backend.
   */
  async function confirmImportedActivation() {
    if (inFlightActivateRef.current || !activationSnapshot || isActivationStale) {
      return;
    }
    inFlightActivateRef.current = true;
    try {
      const res = await activate
        .mutateAsync({
          expectedRevision: activationSnapshot.committedCatalogRevision,
          idempotencyKey: activationSnapshot.idempotencyKey,
          results: activationSnapshot.resultsManifest,
        })
        .catch(() => null);
      if (res) {
        setActivationResult(res);
        setStage(STAGES.ACTIVATED);
        setActivationSnapshot(null);
        pendingActivationKeyRef.current = null;
      }
    } finally {
      inFlightActivateRef.current = false;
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

  const heroTitle =
    stage === STAGES.ACTIVATED && activationResult
      ? `${activationResult.version} · ${t("importStepActive")}`
      : stage === STAGES.ACTIVATION_CONFIRMING && activationSnapshot
        ? `${activationSnapshot.resultsManifest.length} ${t("importItems")}`
        : stage === STAGES.DONE
          ? t("importHeroImportedSummary")
          : stage === STAGES.PARTIAL
            ? t("importPartialTitle")
            : isCheckFresh
              ? t("importHeroReadyToImport")
              : isCheckStale || (stage === STAGES.IDLE && hasFailedOutcome)
                ? t("importHeroCheckFailed")
                : parsed.length > 0
                  ? t("importHeroJsonReady")
                  : `${t("revision")} ${catalogRevision}`;

  return (
    <FormProvider {...form}>
      <form
        className="min-w-0 space-y-5 p-4 sm:p-6"
        onSubmit={(event) => {
          void form.handleSubmit(() => run(true))(event);
        }}
        data-component="AssessmentRuleImportPanel"
      >
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border bg-linear-to-r from-bento-from to-bento-to p-5 text-white">
            <p className="text-xs font-medium text-bento-muted">
              {t("importHeroSelectedCatalog")}
            </p>
            <p className="text-xl font-semibold tracking-tight wrap-break-word">
              {heroTitle}
            </p>
            <p className="text-xs text-bento-muted">
              {stage === STAGES.ACTIVATED && activationResult
                ? `${activationResult.selectedResultCount} ${t("importItems")} · ${activationResult.assessmentRuleCount} ${t("assessmentRuleCount")}`
                : stage === STAGES.ACTIVATION_CONFIRMING && activationSnapshot
                  ? `${t("importPinnedCatalogLabel")} ${activationSnapshot.committedCatalogRevision} · ${activationSnapshot.resultsManifest.length} ${t("importItems")} · ${activationSnapshot.totalAssessmentRules} ${t("assessmentRuleCount")}`
                  : stage === STAGES.DONE || stage === STAGES.PARTIAL
                    ? `${importedSummary.eligibleCount} ${t("importCandidateEligible")} · ${importedSummary.newRevisions} ${t("importRecorded")} · ${importedSummary.excludedCount} ${t("importExcluded")}`
                    : `${t("revision")} ${catalogRevision} · ${totalItemCount} ${t("importItems")} · ${totalExcludedCount} ${t("importExcluded")}`}
            </p>
          </div>

          <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border bg-card p-5 text-sm">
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
                  {activationSnapshot?.activeRuleSetVersion ??
                    activeRuleSetVersion ??
                    t("noActiveRuleSet")}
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
            ) : isCheckFresh ? (
              <>
                <h3 className="font-semibold text-foreground">
                  {t("importStepPassed")}
                </h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("importCheckPassed")}
                </p>
              </>
            ) : isCheckStale ? (
              <>
                <h3 className="font-semibold text-destructive">
                  {t("importStaleCheckTitle")}
                </h3>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("importStaleCheckDescription")}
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

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-4 py-2.5 text-xs">
          <span className="text-muted-foreground">
            {t("importNoAgentExecutionNote")}
          </span>
          {provenanceStatus !== IMPORT_PROVENANCE_STATUSES.NONE ? (
            <StatusBadge
              tone={
                provenanceStatus === IMPORT_PROVENANCE_STATUSES.SERVER_VALIDATED
                  ? STATUS_BADGE_TONES.info
                  : provenanceStatus ===
                      IMPORT_PROVENANCE_STATUSES.SERVER_REJECTED
                    ? STATUS_BADGE_TONES.danger
                    : STATUS_BADGE_TONES.warning
              }
              label={
                provenanceStatus === IMPORT_PROVENANCE_STATUSES.SERVER_VALIDATED
                  ? t("importProvenanceServerValidated")
                  : provenanceStatus ===
                      IMPORT_PROVENANCE_STATUSES.SERVER_REJECTED
                    ? t("importProvenanceRejected")
                    : t("importProvenancePending")
              }
            />
          ) : null}
        </div>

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
                        disabled={
                          busy ||
                          stage === STAGES.DONE ||
                          stage === STAGES.PARTIAL
                        }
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
              {importedSummary.candidates.map((candidate) => {
                const checkboxId = `import-candidate-${candidate.ruleId}`;
                const checked = selectedRuleIds.has(candidate.ruleId);
                return (
                  <li
                    key={candidate.ruleId}
                    className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-sm"
                  >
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
                        className="font-mono text-xs wrap-break-word"
                      >
                        {candidate.ruleId}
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
                    </div>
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
                <AlertDescription>{t("error")}</AlertDescription>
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
              {(partialHaltReason === "REVISION_DRIFT"
                ? t("importPartialRevisionDrift")
                : t("importPartialNotice")
              ).replace("{committed}", String(committedCount))}
            </AlertDescription>
          </Alert>
        ) : null}

        {isPreOpenActivationStale ? (
          <Alert variant="destructive" data-testid="import-pre-open-stale-alert">
            <AlertTitle>{t("importPreOpenStaleTitle")}</AlertTitle>
            <AlertDescription>
              {t("importPreOpenStaleDescription")}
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
                onClick={() =>
                  setStage(committedCount > 0 && hasFailedOutcome ? STAGES.PARTIAL : STAGES.DONE)
                }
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
                  activationSnapshot.resultsManifest.length === 0
                }
                onClick={() => void confirmImportedActivation()}
              >
                {activate.isPending
                  ? t("activating")
                  : t("importConfirmActivation")}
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
                    importedSummary.committedRevision === null ||
                    isPreOpenActivationStale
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
                disabled={!allReady || busy}
              >
                {stage === STAGES.CHECKING
                  ? t("importChecking")
                  : t("importCheck")}
              </Button>
              <Button
                type="button"
                disabled={!isCheckFresh || busy}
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
