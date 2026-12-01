"use client";

import { useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, FormProvider, useForm } from "react-hook-form";
import { ARTIFACT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import {
  RULE_SET_REACTIVATION_REASONS,
  type ComplianceRuleSetReactivationResult,
} from "@lcsp/contracts/compliance-rule-set";
import type { MessageKey } from "@lcsp/i18n";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { StatusBadge, STATUS_BADGE_TONES } from "@/components/atoms/status-badge";
import { resolveAppMessage } from "@/lib/i18n";
import { useReactivateComplianceRuleSetMutation } from "@/lib/api/compliance-rule-set-queries";
import { formatLocaleTimestamp } from "@/features/workspace/utils/assessment-runtime-formatter";
import {
  ruleSetReactivationFormSchema,
  type RuleSetReactivationFormValues,
} from "../../schemas/rule-set-reactivation.schema";
import type { ComplianceRuleSetRow } from "../../types/compliance-rule-sets.types";
import { resolveRuleSetReactivationErrorKey } from "../../utils/rule-set-reactivation-error";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Present Figma Frame 115 controlled historical Rule Set reactivation with explicit semantic-containment confirmation.
 *
 * Business rules:
 * - Reactivating a superseded version requires an existing ACTIVE version and no unresolved Preparation run (`PREPARATION_IN_PROGRESS`).
 * - Admin must explicitly attest `SEMANTIC_AUTHORITY_CONTAINMENT` via `react-hook-form` + Zod before the mutation dispatches.
 * - Uses one stable `idempotencyKey` per dialog open / target until succeeded, never fabricating transition success locally.
 * - All backend eligibility, integrity, and official corpus checks remain authoritative.
 *
 * Execution flow:
 * 1. Render dialog chrome and key the inner form body on the open target version ID so fresh state resets cleanly on open/target change.
 * 2. Delegate comparison cards, validation, and reactivation submission to `RuleSetReactivationFormBody`.
 *
 * Failure cases:
 * - Precondition failures display localized conflict guidance without mutating local version state.
 *
 * Side effects:
 * - Triggers authenticated reactivation mutation and refreshes Rule Set history queries upon server completion.
 */
export function RuleSetReactivationDialog({
  open,
  onOpenChange,
  targetRuleSet,
  activeRuleSet,
  hasUnresolvedPreparation,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targetRuleSet: ComplianceRuleSetRow | null;
  activeRuleSet: ComplianceRuleSetRow | undefined;
  hasUnresolvedPreparation: boolean;
}) {
  const [busy, setBusy] = useState(false);
  if (!open || !targetRuleSet) return null;

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy) {
          onOpenChange(false);
        }
      }}
    >
      <DialogContent className="max-h-dvh overflow-hidden p-0 sm:max-w-3xl">
        <DialogHeader className="shrink-0 flex-col gap-1 border-b border-border px-4 py-3 pr-12 sm:px-6 sm:py-5 sm:pr-14">
          <DialogTitle className="text-lg sm:text-2xl">
            {t("pages.complianceRuleSets.reactivation.title")}
          </DialogTitle>
          <DialogDescription className="text-xs sm:text-sm">
            {t("pages.complianceRuleSets.reactivation.description")}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5">
          <RuleSetReactivationFormBody
            key={targetRuleSet.ruleSetVersionId}
            targetRuleSet={targetRuleSet}
            activeRuleSet={activeRuleSet}
            hasUnresolvedPreparation={hasUnresolvedPreparation}
            onClose={() => onOpenChange(false)}
            onBusyChange={setBusy}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Business purpose: Own the isolated per-target reactivation form, stable idempotency key, and verified receipt state for one dialog session.
 *
 * Business rules:
 * - Keying this component by `targetRuleSet.ruleSetVersionId` initializes a fresh idempotency key and clean form without effects.
 *
 * Execution flow:
 * 1. Compare current ACTIVE and target SUPERSEDED versions.
 * 2. Validate explicit semantic-containment confirmation.
 * 3. Submit `POST /api/admin/compliance-rule-sets/:id/reactivate` and render receipt or typed error.
 *
 * Failure cases:
 * - Server rejection keeps the stable idempotency key for retry and displays `resolveRuleSetReactivationErrorKey`.
 *
 * Side effects:
 * - Dispatches reactivation command and notifies parent when busy.
 */
function RuleSetReactivationFormBody({
  targetRuleSet,
  activeRuleSet,
  hasUnresolvedPreparation,
  onClose,
  onBusyChange,
}: {
  targetRuleSet: ComplianceRuleSetRow;
  activeRuleSet: ComplianceRuleSetRow | undefined;
  hasUnresolvedPreparation: boolean;
  onClose: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const mutation = useReactivateComplianceRuleSetMutation();
  const inFlightConfirmRef = useRef(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    crypto.randomUUID(),
  );
  const [pinnedReview, setPinnedReview] = useState(() => ({
    activeVersionId: activeRuleSet?.ruleSetVersionId ?? null,
    activeVersion: activeRuleSet?.version ?? null,
    activeSourceVersion: activeRuleSet?.legalSourceVersion ?? null,
    activeAssessmentRuleCount: activeRuleSet?.assessmentRuleCount ?? 0,
    activeActivatedAt: activeRuleSet?.activatedAt ?? null,
    targetVersionId: targetRuleSet.ruleSetVersionId,
    targetVersion: targetRuleSet.version,
    targetSourceVersion: targetRuleSet.legalSourceVersion,
    targetLifecycle: targetRuleSet.lifecycleState,
    targetAssessmentRuleCount: targetRuleSet.assessmentRuleCount,
    targetSupersededAt: targetRuleSet.supersededAt ?? null,
  }));
  const [receipt, setReceipt] =
    useState<ComplianceRuleSetReactivationResult | null>(null);

  const form = useForm<RuleSetReactivationFormValues>({
    resolver: zodResolver(ruleSetReactivationFormSchema),
    defaultValues: {
      reason: RULE_SET_REACTIVATION_REASONS.SEMANTIC_AUTHORITY_CONTAINMENT,
      confirmsSemanticContainment: false,
    },
  });

  const missingActive = receipt === null && !pinnedReview.activeVersionId;
  const zeroRulesIneligible =
    receipt === null && pinnedReview.targetAssessmentRuleCount <= 0;
  const reviewDrifted =
    receipt === null &&
    ((activeRuleSet?.ruleSetVersionId ?? null) !==
      pinnedReview.activeVersionId ||
      targetRuleSet.ruleSetVersionId !== pinnedReview.targetVersionId ||
      targetRuleSet.lifecycleState !== pinnedReview.targetLifecycle ||
      targetRuleSet.lifecycleState !== ARTIFACT_LIFECYCLE_STATES.SUPERSEDED ||
      targetRuleSet.assessmentRuleCount !==
        pinnedReview.targetAssessmentRuleCount);
  const blocked =
    missingActive ||
    zeroRulesIneligible ||
    reviewDrifted ||
    hasUnresolvedPreparation ||
    mutation.isPending ||
    receipt !== null;

  /**
   * Business purpose: Re-pin the reviewed active and target version snapshot after concurrent server state changes.
   * Business rules: Generates a fresh idempotency key and unchecks confirmation so the Admin explicitly verifies the updated target.
   * Execution flow: Capture current live props into `pinnedReview`, reset confirmation and mutation errors, and rotate key.
   * Failure cases: Pure state refresh.
   * Side effects: Resets form confirmation checkbox.
   */
  function refreshReview() {
    setPinnedReview({
      activeVersionId: activeRuleSet?.ruleSetVersionId ?? null,
      activeVersion: activeRuleSet?.version ?? null,
      activeSourceVersion: activeRuleSet?.legalSourceVersion ?? null,
      activeAssessmentRuleCount: activeRuleSet?.assessmentRuleCount ?? 0,
      activeActivatedAt: activeRuleSet?.activatedAt ?? null,
      targetVersionId: targetRuleSet.ruleSetVersionId,
      targetVersion: targetRuleSet.version,
      targetSourceVersion: targetRuleSet.legalSourceVersion,
      targetLifecycle: targetRuleSet.lifecycleState,
      targetAssessmentRuleCount: targetRuleSet.assessmentRuleCount,
      targetSupersededAt: targetRuleSet.supersededAt ?? null,
    });
    setIdempotencyKey(crypto.randomUUID());
    form.setValue("confirmsSemanticContainment", false);
    mutation.reset();
  }

  /**
   * Business purpose: Submit the confirmed reactivation command with a stable idempotency key and pinned reviewed active version identity.
   *
   * Business rules:
   * - Guards synchronous double-clicks with `inFlightConfirmRef`.
   * - Always submits the pinned `pinnedReview.activeVersionId` rather than silently reading drifted background refetches.
   * - Blocks submission when zero assessment rules, missing active version, unresolved preparations, or live drift is present.
   *
   * Execution flow:
   * 1. Guard duplicate submit, missing active version, zero-rule ineligibility, drift, or unresolved preparations.
   * 2. Submit `reactivate` mutation with session idempotency key.
   * 3. Record verified receipt upon acknowledgement.
   *
   * Failure cases:
   * - Rejection exposes localized guidance while preserving state.
   *
   * Side effects:
   * - Sends POST reactivation request to BFF.
   */
  async function handleConfirm() {
    if (
      inFlightConfirmRef.current ||
      !pinnedReview.activeVersionId ||
      hasUnresolvedPreparation ||
      zeroRulesIneligible ||
      reviewDrifted
    ) {
      return;
    }
    inFlightConfirmRef.current = true;
    onBusyChange(true);
    try {
      const result = await mutation
        .mutateAsync({
          targetRuleSetVersionId: pinnedReview.targetVersionId,
          request: {
            expectedActiveRuleSetVersionId: pinnedReview.activeVersionId,
            idempotencyKey,
            reason:
              RULE_SET_REACTIVATION_REASONS.SEMANTIC_AUTHORITY_CONTAINMENT,
          },
        })
        .catch(() => null);
      if (result) {
        setReceipt(result);
      }
    } finally {
      inFlightConfirmRef.current = false;
      onBusyChange(false);
    }
  }

  return (
    <FormProvider {...form}>
      <form
        onSubmit={(event) => {
          void form.handleSubmit(() => void handleConfirm())(event);
        }}
        className="flex flex-col gap-5"
      >
        <DialogBody className="flex flex-col gap-5 px-0 py-0">
          {receipt ? (
            <div className="grid gap-4 md:grid-cols-2" data-testid="reactivation-receipt-transition">
              <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border bg-linear-to-r from-bento-from to-bento-to p-5 text-white">
                <div className="space-y-1">
                  <p className="text-xs font-medium text-bento-muted">
                    {t("pages.complianceRuleSets.reactivation.newActiveTag")}
                  </p>
                  <p className="text-2xl font-semibold tracking-tight tabular-nums wrap-break-word">
                    {pinnedReview.targetVersion} ·{" "}
                    {t("pages.complianceRuleSets.states.ACTIVE")}
                  </p>
                </div>
                <div className="space-y-1 text-xs text-bento-muted">
                  <p>
                    {t("pages.complianceRuleSets.sourceVersion")}:{" "}
                    {pinnedReview.targetSourceVersion}
                  </p>
                  <p>
                    {pinnedReview.targetAssessmentRuleCount}{" "}
                    {t("pages.complianceRuleSets.assessmentRules")}
                  </p>
                  <p className="font-mono break-all">
                    {receipt.ruleSetVersionId}
                  </p>
                </div>
              </div>

              <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border bg-card p-5">
                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">
                    {t(
                      "pages.complianceRuleSets.reactivation.previousActiveLabel",
                    )}
                  </p>
                  <p className="text-lg font-semibold text-foreground wrap-break-word">
                    {pinnedReview.activeVersion ??
                      receipt.previousActiveRuleSetVersionId}{" "}
                    · {t("pages.complianceRuleSets.states.SUPERSEDED")}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {pinnedReview.activeSourceVersion
                      ? `${t("pages.complianceRuleSets.sourceVersion")}: ${pinnedReview.activeSourceVersion} · `
                      : ""}
                    {pinnedReview.activeAssessmentRuleCount}{" "}
                    {t("pages.complianceRuleSets.assessmentRules")}
                  </p>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t(
                    "pages.complianceRuleSets.reactivation.historicalRetainedNotice",
                  )}
                </p>
              </div>
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border bg-linear-to-r from-bento-from to-bento-to p-5 text-white">
                <div className="space-y-1">
                  <p className="text-xs font-medium text-bento-muted">
                    {t("pages.complianceRuleSets.reactivation.activeVersionLabel")}
                  </p>
                  <p className="text-2xl font-semibold tracking-tight tabular-nums wrap-break-word">
                    {activeRuleSet
                      ? `${activeRuleSet.version} · ${t("pages.complianceRuleSets.states.ACTIVE")}`
                      : t("pages.complianceRuleSets.unavailable")}
                  </p>
                </div>
                {activeRuleSet ? (
                  <div className="space-y-1 text-xs text-bento-muted">
                    <p>
                      {t("pages.complianceRuleSets.sourceVersion")}:{" "}
                      {activeRuleSet.legalSourceVersion}
                    </p>
                    <p>
                      {activeRuleSet.assessmentRuleCount}{" "}
                      {t("pages.complianceRuleSets.assessmentRules")}
                    </p>
                    <p>
                      {t(
                        "pages.complianceRuleSets.reactivation.historicalRetainedNotice",
                      )}
                    </p>
                  </div>
                ) : null}
              </div>

              <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border bg-card p-5">
                <div className="space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">
                    {t("pages.complianceRuleSets.reactivation.targetVersionLabel")}
                  </p>
                  <p className="text-lg font-semibold text-foreground wrap-break-word">
                    {targetRuleSet.version}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t("pages.complianceRuleSets.sourceVersion")}:{" "}
                    {targetRuleSet.legalSourceVersion} ·{" "}
                    {targetRuleSet.assessmentRuleCount}{" "}
                    {t("pages.complianceRuleSets.assessmentRules")}
                  </p>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t(
                    "pages.complianceRuleSets.reactivation.targetEligibleDescription",
                  )}
                </p>
              </div>
            </div>
          )}

          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <div className="border-b border-border bg-muted/40 px-4 py-2.5 text-sm font-semibold text-foreground">
              {t("pages.complianceRuleSets.reactivation.versionHistoryTitle")}
            </div>
            {receipt ? (
              <ul className="divide-y divide-border text-sm">
                <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="font-medium text-foreground">
                      {pinnedReview.targetVersion} ·{" "}
                      {t("pages.complianceRuleSets.reactivation.newActiveTag")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {pinnedReview.targetSourceVersion} ·{" "}
                      {formatLocaleTimestamp(receipt.completedAt)}
                    </p>
                  </div>
                  <StatusBadge
                    tone={STATUS_BADGE_TONES.success}
                    label={t("pages.complianceRuleSets.states.ACTIVE")}
                  />
                </li>
                <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="font-medium text-foreground">
                      {pinnedReview.activeVersion ??
                        receipt.previousActiveRuleSetVersionId}{" "}
                      ·{" "}
                      {t(
                        "pages.complianceRuleSets.reactivation.supersededPreviousTag",
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {pinnedReview.activeSourceVersion ?? "—"} ·{" "}
                      {pinnedReview.activeActivatedAt
                        ? formatLocaleTimestamp(pinnedReview.activeActivatedAt)
                        : "—"}
                    </p>
                  </div>
                  <StatusBadge
                    tone={STATUS_BADGE_TONES.muted}
                    label={t("pages.complianceRuleSets.states.SUPERSEDED")}
                  />
                </li>
              </ul>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {activeRuleSet ? (
                  <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="font-medium text-foreground">
                        {activeRuleSet.version} ·{" "}
                        {t(
                          "pages.complianceRuleSets.reactivation.currentActiveTag",
                        )}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {activeRuleSet.legalSourceVersion} ·{" "}
                        {activeRuleSet.activatedAt
                          ? formatLocaleTimestamp(activeRuleSet.activatedAt)
                          : "—"}
                      </p>
                    </div>
                    <StatusBadge
                      tone={STATUS_BADGE_TONES.success}
                      label={t("pages.complianceRuleSets.states.ACTIVE")}
                    />
                  </li>
                ) : null}
                <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="font-medium text-foreground">
                      {targetRuleSet.version} ·{" "}
                      {t("pages.complianceRuleSets.reactivation.historicalTag")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {targetRuleSet.legalSourceVersion} ·{" "}
                      {targetRuleSet.supersededAt
                        ? formatLocaleTimestamp(targetRuleSet.supersededAt)
                        : "—"}
                    </p>
                  </div>
                  <StatusBadge
                    tone={STATUS_BADGE_TONES.muted}
                    label={t(
                      `pages.complianceRuleSets.states.${targetRuleSet.lifecycleState}`,
                    )}
                  />
                </li>
              </ul>
            )}
          </div>

          {missingActive ? (
            <Alert variant="destructive">
              <AlertDescription>
                {t(
                  "pages.complianceRuleSets.reactivation.cannotReactivateNoActive",
                )}
              </AlertDescription>
            </Alert>
          ) : null}

          {zeroRulesIneligible ? (
            <Alert variant="destructive">
              <AlertDescription>
                {t(
                  "pages.complianceRuleSets.reactivation.errors.zeroRulesNotEligible",
                )}
              </AlertDescription>
            </Alert>
          ) : null}

          {reviewDrifted ? (
            <Alert
              variant="destructive"
              data-testid="rule-set-reactivation-stale-alert"
            >
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {t(
                    "pages.complianceRuleSets.reactivation.errors.staleReviewContext",
                  )}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={refreshReview}
                >
                  {t("pages.complianceRuleSets.reactivation.refreshReview")}
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}

          {hasUnresolvedPreparation ? (
            <Alert variant="destructive">
              <AlertDescription>
                {t(
                  "pages.complianceRuleSets.reactivation.cannotReactivatePrepRunning",
                )}
              </AlertDescription>
            </Alert>
          ) : null}

          {receipt ? (
            <Alert data-testid="rule-set-reactivation-receipt">
              <AlertTitle>
                {t("pages.complianceRuleSets.reactivation.successTitle")}
              </AlertTitle>
              <AlertDescription className="space-y-1 text-xs">
                <p>
                  {t(
                    "pages.complianceRuleSets.reactivation.successDescription",
                  )}
                </p>
                <p className="font-mono break-all">
                  {t("pages.complianceRuleSets.reactivation.transitionReceipt")}:{" "}
                  {receipt.transitionId}
                </p>
                <p className="font-mono break-all">
                  {t(
                    "pages.complianceRuleSets.reactivation.previousActiveLabel",
                  )}
                  : {receipt.previousActiveRuleSetVersionId}
                </p>
                <p className="font-mono break-all">
                  {t("pages.complianceRuleSets.reactivation.auditEventLabel")}:{" "}
                  {receipt.auditEventId}
                </p>
              </AlertDescription>
            </Alert>
          ) : (
            <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-4">
              <div className="space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {t("pages.complianceRuleSets.reactivation.reasonLabel")}
                </p>
                <p className="text-xs text-foreground">
                  {t("pages.complianceRuleSets.reactivation.reasonContainment")}
                </p>
              </div>
              <Controller
                control={form.control}
                name="confirmsSemanticContainment"
                render={({ field, fieldState }) => (
                  <div className="space-y-2">
                    <div className="flex items-start gap-2.5">
                      <Checkbox
                        id="confirm-reactivation-containment"
                        checked={field.value}
                        disabled={blocked}
                        onCheckedChange={(checked) =>
                          field.onChange(checked === true)
                        }
                      />
                      <Label
                        htmlFor="confirm-reactivation-containment"
                        className="text-xs font-normal leading-relaxed text-foreground"
                      >
                        {t(
                          "pages.complianceRuleSets.reactivation.attestationLabel",
                        )}
                      </Label>
                    </div>
                    {fieldState.error?.message ? (
                      <p role="alert" className="text-xs text-destructive">
                        {t(fieldState.error.message)}
                      </p>
                    ) : null}
                  </div>
                )}
              />
            </div>
          )}

          {mutation.isError ? (
            <Alert variant="destructive">
              <AlertDescription>
                {t(resolveRuleSetReactivationErrorKey(mutation.error))}
              </AlertDescription>
            </Alert>
          ) : null}
        </DialogBody>

        <DialogFooter className="flex-col gap-3 border-t border-border px-0 pt-4 pb-0 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <p className="text-xs text-muted-foreground">
            {t("pages.complianceRuleSets.recovery.authorityNotice")}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={mutation.isPending}
              onClick={onClose}
            >
              {t(
                receipt
                  ? "pages.complianceRuleSets.reactivation.backToRuleSets"
                  : "pages.complianceRuleSets.cancel",
              )}
            </Button>
            {receipt ? null : (
              <Button
                type="submit"
                disabled={blocked}
                data-testid="confirm-rule-set-reactivation"
              >
                {mutation.isPending
                  ? t("pages.complianceRuleSets.reactivation.confirming")
                  : t("pages.complianceRuleSets.reactivation.confirmButton")}
              </Button>
            )}
          </div>
        </DialogFooter>
      </form>
    </FormProvider>
  );
}
