"use client";
import { LoadingText } from "@/components/atoms/loading-text";
import { PANEL_STATES, PanelState } from "@/components/molecules/panel-state";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import {
  hasSpendableWalletBalance,
  isPaymentRequiredProblem,
} from "@/features/billing/utils/wallet-balance";
import { SETTINGS_SECTION_IDS } from "@/features/settings/types/settings.types";
import { openSettingsModal } from "@/features/settings/utils/open-settings-modal";
import { apiValidated } from "@/lib/api/api-request";
import { useAssessmentDiscoveryLatestQuery } from "@/lib/api/assessment-discovery-queries";
import { useBillingWalletQuery } from "@/lib/api/billing-queries";
import {
  useRetryRuleAudit,
  useRuleAuditCatalogQuery,
  useRuleAuditRequestQuery,
  useSubmitRuleAudit,
} from "@/lib/api/rule-audit-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot, subscribeToAppLocale } from "@/lib/locale";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  ASSESSMENT_AUDIT_MODES,
  RULE_AUDIT_PROGRESS_STATES,
  RULE_AUDIT_SCOPE_MODES,
  RULE_AUDIT_STATUSES,
  ruleAuditAllowsNewRequest,
  ruleAuditExportMetadataSchema,
} from "@lcsp/contracts/assessment-domain";
import type { MessageKey } from "@lcsp/i18n";
import { ChevronLeftIcon, RotateCcwIcon } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import { failedRuleIdsOf } from "../../utils/audit-run-state";
import {
  PREVIOUS_RESULT_KINDS,
  PREVIOUS_RESULT_LABEL_KEYS,
  RULE_FILTER_ALL,
} from "../../config/rule-selection.config";
import {
  ruleAuditSelectionSchema,
  type RuleAuditSelection,
} from "../../schemas/rule-audit-selection.schema";
import type {
  SelectableRuleGroup,
  SelectableRuleItem,
} from "../../types/selectable-rule-list.types";
import { copy } from "../../utils/conversation-copy";
import { discoveryBatchIsActive } from "../../utils/discovery-runs";
import {
  previousResultOf,
  summarizePreviousResults,
} from "../../utils/previous-result";
import {
  clearGroupMembers,
  filterRules,
  legalReferenceLabels,
  legalReferenceLinks,
  selectGroupMembers,
  selectableRuleIds,
  toggleMatchingSelection,
  toggleRuleSelection,
} from "../../utils/rule-selection";
import { AuditProgressPanel } from "../molecules/audit-progress-panel";
import { DiscoveryRuleDefaults } from "../molecules/discovery-rule-defaults";
import {
  INSUFFICIENT_BALANCE_MODES,
  InsufficientBalanceNotice,
} from "../molecules/insufficient-balance-notice";
import { RuleFilterBar } from "../molecules/rule-filter-bar";
import {
  RuleGroupSelector,
  type RuleGroupSummaryCard,
} from "../molecules/rule-group-selector";
import { RuleSelectionHeader } from "../molecules/rule-selection-header";
import { RuleSelectionToolbar } from "../molecules/rule-selection-toolbar";
import { AssessmentDiscoveryOverview } from "./assessment-discovery-overview";
import { SelectableRuleList } from "./selectable-rule-list";

/** Which Figma surface the picker renders: rule selection (76) or run progress (77). */
export const RULE_AUDIT_PICKER_MODES = {
  SELECT: "SELECT",
  PROGRESS: "PROGRESS",
} as const;
export type RuleAuditPickerMode =
  (typeof RULE_AUDIT_PICKER_MODES)[keyof typeof RULE_AUDIT_PICKER_MODES];

/**
 * Business purpose: Let the customer explicitly choose a frozen rule scope in the assessment conversation.
 * Business rules: No rule is preselected; zero cannot start; Audit all is a separate deliberate action. A verified pending display fallback may use canonical rules without approving a translation.
 * Execution flow:
 * 1. Load pinned catalog, automatic discovery and current request progress; wait for active preparation to settle.
 * 2. Collect explicitly chosen IDs, optionally populate them from fully loaded candidate suggestions, and submit exact versions/pins.
 * 3. Show durable per-rule progress and navigate to the accepted decision turn.
 * Failure cases: Catalog or submit errors retain the selection without inventing a result.
 * Side effects: Sends one idempotent audit request and scrolls to a persisted result on demand.
 */
export function RuleAuditPicker({
  assessmentId,
  mode = RULE_AUDIT_PICKER_MODES.SELECT,
  paused = false,
  awaitingContinuation = false,
  runtimeControls,
  onViewFindings,
  onRunStarted,
  onViewProgress,
  onOpenTopUpModal,
}: {
  assessmentId: string;
  /** Figma 76 (`SELECT`) or Figma 77 (`PROGRESS`); the page decides which view is open. */
  mode?: RuleAuditPickerMode;
  paused?: boolean;
  awaitingContinuation?: boolean;
  runtimeControls?: ReactNode;
  /** Opens the findings; a rule id focuses that rule's result (Figma 78). */
  onViewFindings?: (assessmentRuleId?: string) => void;
  /** Called once the server accepted a new request so the page can switch to the progress view. */
  onRunStarted?: () => void;
  onViewProgress?: () => void;
  onOpenTopUpModal?: () => void;
}) {
  // Start wallet polling/invalidation observation lazily once blocked so unclicked catalog mounts emit zero billing requests.
  const [blockedWalletSnapshot, setBlockedWalletSnapshot] = useState<{
    snapshot: ReturnType<typeof useBillingWalletQuery>["data"];
  } | null>(null);
  const walletQuery = useBillingWalletQuery({
    enabled: blockedWalletSnapshot !== null,
    staleTime: 5_000,
  });
  const catalog = useRuleAuditCatalogQuery(assessmentId);
  const discovery = useAssessmentDiscoveryLatestQuery(assessmentId);
  const current = useRuleAuditRequestQuery(
    assessmentId,
    catalog.data?.latestRequestId ?? null,
  );
  const submit = useSubmitRuleAudit(assessmentId);
  const retry = useRetryRuleAudit(assessmentId);
  const form = useForm<RuleAuditSelection>({
    resolver: zodResolver(ruleAuditSelectionSchema),
    defaultValues: { selectedRuleIds: [] },
  });
  const draftSelectedIds =
    useWatch({ control: form.control, name: "selectedRuleIds" }) ?? [];
  const [search, setSearch] = useState("");
  const [source, setSource] = useState(RULE_FILTER_ALL);
  const [outcome, setOutcome] = useState(RULE_FILTER_ALL);
  const formId = useId();
  const headingId = useId();
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  // Why: Multi-group catalogs start in group-selection mode before drilling into a single group's rules.
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const [suggestedRuleIds, setSuggestedRuleIds] = useState<string[]>([]);
  const selectionEdited = useRef(false);
  const replay = useRef<{ digest: string; key: string } | null>(null);
  const exportKey = useRef<string | null>(null);
  const retryKey = useRef<string | null>(null);
  const data = catalog.data;
  const latest = current.data;
  const requestRules = useMemo(
    () =>
      new Map(latest?.rules.map((rule) => [rule.assessmentRuleId, rule]) ?? []),
    [latest],
  );
  const rules = useMemo(
    () =>
      (data?.rules ?? []).map((rule) => {
        const request = requestRules.get(rule.assessmentRuleId);
        return request
          ? {
              ...rule,
              progress: request.progress,
              decisionId: request.decisionId,
            }
          : rule;
      }),
    [data, requestRules],
  );
  const locale = useSyncExternalStore(
    subscribeToAppLocale,
    getAppLocaleSnapshot,
    getAppLocaleSnapshot,
  );
  const sourceOptions = useMemo(
    () =>
      [...new Set(rules.flatMap((rule) => legalReferenceLabels(rule)))].map(
        (label) => ({ value: label, label }),
      ),
    [rules],
  );
  const outcomeOptions = useMemo(
    () =>
      [...new Set(rules.map((rule) => previousResultOf(rule)))].map((kind) => ({
        value: kind,
        label: resolveAppMessage(
          `pages.assessmentWorkspace.selectedAudit.${PREVIOUS_RESULT_LABEL_KEYS[kind]}` as MessageKey,
        ),
      })),
    // The labels follow the active locale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rules, locale],
  );
  // A filter value that is no longer present in the catalog (e.g. after a locale change) falls back to "All".
  const activeSource = sourceOptions.some((option) => option.value === source)
    ? source
    : RULE_FILTER_ALL;
  const activeOutcome = outcomeOptions.some(
    (option) => option.value === outcome,
  )
    ? outcome
    : RULE_FILTER_ALL;
  const filtered = useMemo(
    () =>
      filterRules(rules, data?.groups ?? [], {
        search,
        source: activeSource,
        outcome: activeOutcome,
      }),
    [rules, data, search, activeSource, activeOutcome],
  );
  const suggestedIdSet = useMemo(
    () => new Set(suggestedRuleIds),
    [suggestedRuleIds],
  );
  if (catalog.isPending)
    return (
      <p role="status">
        <LoadingText text={copy("ruleAudit.loading")} />
      </p>
    );
  if (
    catalog.isError ||
    !data ||
    data.auditMode !== ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED
  )
    return null;
  // Automatic preparation precedes scope selection; terminal failures and legacy
  // cases may use the Root's governed discovery fallback rather than deadlock.
  const discoveryPending =
    !data.latestRequestId &&
    (discovery.isPending ||
      (discovery.data?.available &&
        discoveryBatchIsActive(discovery.data.runs)));
  // Once submitted, the active request owns the selection displayed in the table.
  const activeRun =
    Boolean(data.latestRequestId) &&
    !ruleAuditAllowsNewRequest(latest?.status ?? data.latestRequestStatus);
  const selectedIds = activeRun
    ? (latest?.rules.map((rule) => rule.assessmentRuleId) ?? [])
    : draftSelectedIds;
  // Selection uses canonical IDs from the pinned rule catalog.
  const canSelect =
    !discoveryPending &&
    data.total > 0 &&
    data.excludedRuleCount === 0 &&
    // A failed or cancelled run no longer locks the picker; the customer may start a new scope instead of retrying.
    !activeRun;
  // Audit admission uses the pinned rule selection and current run state.
  const canStart = canSelect;
  // Figma 77: the progress view shows only the run (progress + current run); Figma 76 is the selection view.
  // A new audit still cannot start mid-run because `canStart` stays false until the request completes.
  const tracking =
    mode === RULE_AUDIT_PICKER_MODES.PROGRESS &&
    Boolean(latest && latest.rules.length > 0);

  const discoveryRuns = discovery.data?.available ? discovery.data.runs : [];
  const completedRuns = discoveryRuns.filter((run) => run.discovery.available);
  const eligibleIds = selectableRuleIds(rules);
  // Why: Collect only failed/interrupted rules for single-rule or batch restore without touching completed decisions.
  const failedCatalogRuleIds = failedRuleIdsOf(rules);
  const failedRunRuleIds = failedRuleIdsOf(latest?.rules ?? []);
  const refreshedToFunded =
    blockedWalletSnapshot !== null &&
    walletQuery.isSuccess &&
    walletQuery.data !== blockedWalletSnapshot.snapshot &&
    hasSpendableWalletBalance(walletQuery.data);
  const insufficientBalanceVisible =
    !refreshedToFunded &&
    (blockedWalletSnapshot !== null ||
      isPaymentRequiredProblem(submit.error) ||
      isPaymentRequiredProblem(retry.error));

  function handleOpenTopUp() {
    if (onOpenTopUpModal) {
      onOpenTopUpModal();
      return;
    }
    openSettingsModal(SETTINGS_SECTION_IDS.billing);
  }

  /**
   * Business purpose: Verify spendable customer balance before dispatching selected-rule or retry audit requests.
   *
   * Business rules:
   * - Never block if the wallet query itself failed (e.g. non-customer role or test stub); rely on authoritative 402 fallback.
   * - Block submission and trigger replacement top-up UI whenever a loaded customer wallet has zero spendable balance.
   *
   * Execution flow:
   * 1. Refetch live billing wallet state on demand.
   * 2. Return `{ allowed: false, checkedWallet }` and save `blockedWalletSnapshot` when zero balance; otherwise allow submission.
   *
   * Failure cases:
   * - Empty wallet blocks submission without sending an invalid POST request.
   *
   * Side effects:
   * - Triggers one wallet query refetch and updates `blockedWalletSnapshot`.
   */
  async function verifySpendableBalanceBeforeSubmit(): Promise<{
    allowed: boolean;
    checkedWallet: ReturnType<typeof useBillingWalletQuery>["data"];
  }> {
    // Why: Check billing tokens/credits immediately on audit click so empty wallets see replacement content + top-up CTA.
    // How: Refetch live wallet on demand and return the exact snapshot reference for stale-closure-safe 402 comparison.
    // Invariant: Backend POST still enforces 402 PAYMENT_REQUIRED authoritatively if stale client cache passes.
    const result = await walletQuery.refetch();
    const wallet = result.data ?? walletQuery.data;
    if (wallet && !hasSpendableWalletBalance(wallet)) {
      setBlockedWalletSnapshot({ snapshot: wallet });
      return { allowed: false, checkedWallet: wallet };
    }
    setBlockedWalletSnapshot(null);
    return { allowed: true, checkedWallet: wallet };
  }

  /**
   * Business purpose: Protect the customer's selection from late Discovery defaults.
   * Business rules: After a manual edit, only the customer controls the selected scope.
   * Execution flow: 1. Mark the form edited. 2. Apply the selected canonical IDs.
   * Failure cases: The form and server validate the final scope before admission.
   * Side effects: Updates the editable form without submitting it.
   */
  function editSelection(ids: string[]) {
    if (!canSelect) return;
    selectionEdited.current = true;
    form.setValue("selectedRuleIds", ids, {
      shouldDirty: true,
      shouldValidate: true,
    });
  }

  /**
   * Business purpose: Freeze a selected or full scope with one stable retry identity.
   * Business rules: The client sends exact current pins and selected versions; the server validates all membership.
   * Execution flow:
   * 1. Build payload from the complete catalog and preserve an idempotency key for identical retries.
   * 2. Submit, then clear the form only after server acceptance.
   * Failure cases: A rejected request leaves the choice visible for correction or retry.
   * Side effects: Sends one audit POST and resets local selection on success.
   */
  async function start(
    scopeMode: (typeof RULE_AUDIT_SCOPE_MODES)[keyof typeof RULE_AUDIT_SCOPE_MODES],
    ids: string[],
  ) {
    // Native form submission must honor the same admission gate as the visible button.
    if (!canStart || submit.isPending) return;
    const balanceCheck = await verifySpendableBalanceBeforeSubmit();
    if (!balanceCheck.allowed) return;
    const chosen = data!.rules
      .filter((rule) => ids.includes(rule.assessmentRuleId))
      .map(({ assessmentRuleId, assessmentRuleVersion }) => ({
        assessmentRuleId,
        assessmentRuleVersion,
      }));
    const body = {
      expectedAuditRevision: data!.auditRevision,
      ruleSetVersionId: data!.ruleSetVersionId,
      ruleSetDigest: data!.ruleSetDigest,
      repositorySnapshotId: data!.repositorySnapshotId,
      repositoryCommit: data!.repositoryCommit,
      // With several repositories the digest of the pinned set is what the API checks; one repository omits it.
      ...(data!.repositorySetDigest
        ? { repositorySetDigest: data!.repositorySetDigest }
        : {}),
      scopeMode,
      rules: scopeMode === RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET ? [] : chosen,
    };
    const digest = JSON.stringify(body);
    if (replay.current?.digest !== digest)
      replay.current = { digest, key: crypto.randomUUID() };
    try {
      await submit.mutateAsync({
        ...body,
        idempotencyKey: replay.current!.key,
      });
      setBlockedWalletSnapshot(null);
      replay.current = null;
      form.reset({ selectedRuleIds: [] });
      onRunStarted?.();
    } catch (error) {
      if (isPaymentRequiredProblem(error)) {
        setBlockedWalletSnapshot({ snapshot: balanceCheck.checkedWallet });
      }
      // The mutation exposes the problem while keeping the same key for a safe retry.
    }
  }

  /**
   * Business purpose: Submit the rule selection validated by the form when the customer starts an audit.
   * Business rules: The form schema rejects an empty selection; the server revalidates rule membership and pins.
   * Execution flow:
   * 1. Receive the validated rule IDs from react-hook-form.
   * 2. Pass them to the canonical selected-scope submission flow.
   * Failure cases: Submission errors retain the customer's selection for a safe retry.
   * Side effects: Starts one idempotent selected-rule audit request.
   */
  async function submitSelected(value: RuleAuditSelection) {
    await start(RULE_AUDIT_SCOPE_MODES.SELECTED_RULES, value.selectedRuleIds);
  }

  /**
   * Business purpose: Route the browser submit event through validated form state.
   * Business rules: Invalid or empty selections cannot reach the audit request command.
   * Execution flow:
   * 1. Receive the native form event after user submission.
   * 2. Ask react-hook-form to validate and deliver the selected rule IDs.
   * Failure cases: Validation errors leave the picker selection available for correction.
   * Side effects: A valid event starts one selected-rule request.
   */
  async function handleSelectionSubmit(event: FormEvent<HTMLFormElement>) {
    await form.handleSubmit(submitSelected)(event);
  }

  /**
   * Business purpose: Give the customer a durable partial export of accepted results available now.
   * Business rules: The server chooses accepted decisions; a retry reuses the same export key.
   * Execution flow:
   * 1. Request an immutable selected-rule snapshot.
   * 2. Trigger a browser download for the owner-scoped export without invoking Next.js client page navigation.
   * Failure cases: A rejected or empty export displays an error without claiming a full report.
   * Side effects: Creates one partial export and triggers a file download via a temporary anchor element.
   */
  async function downloadPartial() {
    if (!latest || latest.ready === 0) return;
    setExporting(true);
    setExportFailed(false);
    exportKey.current ??= crypto.randomUUID();
    try {
      const result = await apiValidated(
        `/api/assessments/${encodeURIComponent(assessmentId)}/rule-audits/${encodeURIComponent(latest.requestId)}/exports`,
        ruleAuditExportMetadataSchema,
        {
          method: "POST",
          body: JSON.stringify({ idempotencyKey: exportKey.current }),
        },
      );
      exportKey.current = null;
      // Trigger the attachment download via a temporary anchor rather than window.location.assign or router.push
      // because /download streams a file response rather than rendering an internal Next.js App Router page.
      const downloadPath = `/api/assessments/${encodeURIComponent(assessmentId)}/rule-audits/${encodeURIComponent(latest.requestId)}/exports/${encodeURIComponent(result.exportId)}/download`;
      const downloadLink = document.createElement("a");
      downloadLink.href = downloadPath;
      downloadLink.download = "";
      document.body.appendChild(downloadLink);
      downloadLink.click();
      downloadLink.remove();
    } catch {
      setExportFailed(true);
    } finally {
      setExporting(false);
    }
  }

  /**
   * Business purpose: Restart the same failed frozen request without changing customer scope.
   * Business rules: A stable key identifies network replays; the API owns checkpoint and paid usage recovery.
   * Execution flow:
   * 1. Keep a retry identity until the server accepts the request.
   * 2. Refresh canonical progress after acceptance.
   * Failure cases: A rejected retry leaves earlier accepted results available.
   * Side effects: Sends an owner-scoped retry command for the current request.
   */
  async function retryCurrent() {
    if (!latest || retry.isPending) return;
    const balanceCheck = await verifySpendableBalanceBeforeSubmit();
    if (!balanceCheck.allowed) return;
    retryKey.current ??= crypto.randomUUID();
    try {
      await retry.mutateAsync({
        requestId: latest.requestId,
        idempotencyKey: retryKey.current,
      });
      setBlockedWalletSnapshot(null);
      retryKey.current = null;
    } catch (error) {
      if (isPaymentRequiredProblem(error)) {
        setBlockedWalletSnapshot({ snapshot: balanceCheck.checkedWallet });
      }
      // Keep the retry identity until the API acknowledges it.
    }
  }

  const scopeSummary = summarizePreviousResults(rules);
  const selectedNonCompliant = rules.filter(
    (rule) =>
      selectedIds.includes(rule.assessmentRuleId) &&
      previousResultOf(rule) === PREVIOUS_RESULT_KINDS.NON_COMPLIANT,
  ).length;
  const selectableMatching = selectableRuleIds(filtered);
  const allMatchingSelected =
    selectableMatching.length > 0 &&
    selectableMatching.every((ruleId) => selectedIds.includes(ruleId));
  const items: SelectableRuleItem[] = filtered.map((rule) => ({
    assessmentRuleId: rule.assessmentRuleId,
    concept: rule.concept,
    legalReference: legalReferenceLabels(rule).join("; "),
    legalReferences: legalReferenceLinks(rule, assessmentId),
    progress: rule.progress,
    previousResult: previousResultOf(rule),
    evidenceCount: rule.evidenceCount,
    decisionId: rule.decisionId,
    summary: rule.summary,
    suggested: suggestedIdSet.has(rule.assessmentRuleId),
    qualifiers: rule.qualifiers,
    investigationGoals: rule.investigationGoals,
    context: rule.membership
      ? copy("ruleAudit.actorStage", {
          actor: rule.membership.actor,
          stage: copy("ruleAudit.developmentStage"),
        })
      : undefined,
  }));
  const visibleRuleIds = new Set(filtered.map((rule) => rule.assessmentRuleId));
  const groupBands: SelectableRuleGroup[] = data.groups.map((group) => {
    const name = locale === "vi" ? group.nameVi : group.nameEn;
    const members = group.ruleIds.flatMap((ruleId) =>
      rules.filter((rule) => rule.assessmentRuleId === ruleId),
    );
    const eligible = selectableRuleIds(members);
    const complete =
      members.length === group.count &&
      new Set(members.map((rule) => rule.assessmentRuleId)).size ===
        group.count;
    return {
      groupId: group.groupId,
      name,
      description: locale === "vi" ? group.descriptionVi : group.descriptionEn,
      count: group.count,
      ruleIds: group.ruleIds.filter((ruleId) => visibleRuleIds.has(ruleId)),
      selectLabel: copy("ruleAudit.selectGroup", { name }),
      clearLabel: copy("ruleAudit.clearGroup", { name }),
      canSelect: canSelect && complete && eligible.length > 0,
      canClear:
        canSelect &&
        members.some((rule) => selectedIds.includes(rule.assessmentRuleId)),
      onSelect: () => editSelection(selectGroupMembers(selectedIds, eligible)),
      onClear: () =>
        editSelection(clearGroupMembers(selectedIds, group.ruleIds)),
    };
  });
  const groupSummaryCards: RuleGroupSummaryCard[] = groupBands.map((band) => {
    const rawGroup = data.groups.find((g) => g.groupId === band.groupId);
    const groupIds = rawGroup?.ruleIds ?? band.ruleIds;
    return {
      ...band,
      selectedCount: groupIds.filter((id) => selectedIds.includes(id)).length,
      suggestedCount: groupIds.filter((id) => suggestedIdSet.has(id)).length,
    };
  });
  const activeGroup = activeGroupId
    ? (groupSummaryCards.find((g) => g.groupId === activeGroupId) ?? null)
    : null;
  const activeGroupItems = activeGroup
    ? items.filter((item) =>
        activeGroup.ruleIds.includes(item.assessmentRuleId),
      )
    : items;
  const filtersActive =
    search.trim() !== "" ||
    activeSource !== RULE_FILTER_ALL ||
    activeOutcome !== RULE_FILTER_ALL;
  return (
    <section
      className="w-full space-y-4"
      aria-labelledby={discoveryPending || tracking ? undefined : headingId}
      aria-label={
        discoveryPending ? copy("ruleAudit.discovery.title") : undefined
      }
      data-slot="rule-audit-picker"
    >
      {!tracking && discoveryPending ? (
        <AssessmentDiscoveryOverview
          assessmentId={assessmentId}
          rules={rules}
          canDiscover={!data.latestRequestId}
        />
      ) : null}
      {/* Read candidate inventories independently of opening the repository details. */}
      {!tracking && canSelect
        ? completedRuns.map((run) => (
            <DiscoveryRuleDefaults
              key={run.runId}
              assessmentId={assessmentId}
              runId={run.runId}
              eligibleIds={eligibleIds}
              onDefaults={(ids) => {
                // Why: Always track Discovery-suggested IDs for UI badges and preselect them before manual edits.
                setSuggestedRuleIds((prev) => [...new Set([...prev, ...ids])]);
                if (selectionEdited.current) return;
                form.setValue("selectedRuleIds", [
                  ...new Set([...form.getValues("selectedRuleIds"), ...ids]),
                ]);
              }}
            />
          ))
        : null}
      {!tracking && !discoveryPending && discoveryRuns.length > 0 ? (
        <Dialog open={discoveryOpen} onOpenChange={setDiscoveryOpen}>
          <DialogContent className="max-h-[85dvh] sm:max-w-4xl">
            <DialogHeader>
              <DialogTitle>
                {copy("ruleAudit.discovery.reviewDiscovery")}
              </DialogTitle>
            </DialogHeader>
            {/* Why: DialogContent uses flex-col + overflow-hidden, so the body wrapper must own min-h-0 flex-1 overflow-y-auto to scroll. */}
            <div className="min-h-0 flex-1 overflow-y-auto">
              <AssessmentDiscoveryOverview
                assessmentId={assessmentId}
                rules={rules.map((rule) => {
                  const group = data.groups.find((item) =>
                    item.ruleIds.includes(rule.assessmentRuleId),
                  );
                  return {
                    assessmentRuleId: rule.assessmentRuleId,
                    concept: rule.concept,
                    groupName: group
                      ? locale === "vi"
                        ? group.nameVi
                        : group.nameEn
                      : undefined,
                    legalReference: legalReferenceLabels(rule).join("; "),
                    legalReferences: legalReferenceLinks(rule, assessmentId),
                    qualifiers: rule.qualifiers,
                    investigationGoals: rule.investigationGoals,
                  };
                })}
                canDiscover={!data.latestRequestId}
                canSelect={canSelect}
                selectedIds={selectedIds}
                onToggleRule={(ruleId) =>
                  editSelection(toggleRuleSelection(selectedIds, ruleId))
                }
                onChooseCandidates={(ids) =>
                  editSelection([...new Set([...selectedIds, ...ids])])
                }
              />
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
      {discoveryPending ? null : (
        <>
          {!tracking ? (
            <RuleSelectionHeader
              headingId={headingId}
              title={resolveAppMessage(
                activeRun
                  ? "pages.assessmentWorkspace.selectedAudit.currentRunTitle"
                  : "pages.assessmentWorkspace.selectedAudit.title",
              )}
              subtitle={
                activeRun
                  ? resolveAppMessage(
                      "pages.assessmentWorkspace.selectedAudit.trackingSubtitle",
                    ).replace(
                      "{count}",
                      String(latest?.requested ?? selectedIds.length),
                    )
                  : resolveAppMessage(
                      "pages.assessmentWorkspace.selectedAudit.subtitle",
                    )
              }

              action={
                activeRun ? (
                  onViewProgress ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={onViewProgress}
                    >
                      {resolveAppMessage(
                        "pages.assessmentWorkspace.selectedAudit.viewProgress",
                      )}
                    </Button>
                  ) : null
                ) : (
                  <Button
                    type="submit"
                    form={formId}
                    disabled={
                      !canStart || selectedIds.length === 0 || submit.isPending
                    }
                  >
                    {resolveAppMessage(
                      "pages.assessmentWorkspace.selectedAudit.runSelected",
                    )}
                  </Button>
                )
              }
            />
          ) : null}
          {!tracking && data.excludedRuleCount > 0 ? (
            <Alert>
              <AlertDescription>
                {copy("ruleAudit.groupingReviewRequired")}
              </AlertDescription>
            </Alert>
          ) : null}
          {tracking &&
          (insufficientBalanceVisible || retry.isError || exportFailed) ? (
            <div className="space-y-2" role="status">
              {insufficientBalanceVisible ? (
                <InsufficientBalanceNotice
                  mode={INSUFFICIENT_BALANCE_MODES.RULE_AUDIT}
                  onTopUp={handleOpenTopUp}
                />
              ) : retry.isError ? (
                <Alert variant="destructive" className="py-2">
                  <AlertDescription>
                    {copy("ruleAudit.retryFailed")}
                  </AlertDescription>
                </Alert>
              ) : null}
              {exportFailed ? (
                <Alert variant="destructive" className="py-2">
                  <AlertDescription>
                    {copy("ruleAudit.exportFailed")}
                  </AlertDescription>
                </Alert>
              ) : null}
            </div>
          ) : null}
          {tracking ? null : (
            <RuleSelectionToolbar
              disabled={!canSelect}
              readOnly={activeRun}
              selectedCount={selectedIds.length}
              totalCount={data.total}
              nonCompliantSelectedCount={selectedNonCompliant}
              failedCount={failedCatalogRuleIds.length}
              retryingFailed={submit.isPending || retry.isPending}
              onRetryFailed={
                canStart && failedCatalogRuleIds.length > 0
                  ? () =>
                      void start(
                        RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
                        failedCatalogRuleIds,
                      )
                  : undefined
              }
              onClearSelection={() => editSelection([])}
              onReviewDiscovery={
                discoveryRuns.length ? () => setDiscoveryOpen(true) : undefined
              }
            />
          )}
          {tracking && latest ? (
            <AuditProgressPanel
              currentRunOnly
              requestStatus={latest.status}
              dispatchState={latest.dispatchState}
              items={latest.rules.map((item) => {
                const catalogRule = rules.find(
                  (rule) => rule.assessmentRuleId === item.assessmentRuleId,
                );
                return {
                  assessmentRuleId: item.assessmentRuleId,
                  concept:
                    catalogRule?.concept ?? copy("decision.missingRuleTitle"),
                  // Context follows the pinned rule throughout the run, including while it is queued.
                  legalReferences: catalogRule
                    ? legalReferenceLinks(catalogRule, assessmentId)
                    : [],
                  qualifiers: catalogRule?.qualifiers,
                  investigationGoals: catalogRule?.investigationGoals,
                  // Previously investigating rules are queued while their checkpoint resumes.
                  progress:
                    awaitingContinuation &&
                    item.progress === RULE_AUDIT_PROGRESS_STATES.INVESTIGATING
                      ? RULE_AUDIT_PROGRESS_STATES.QUEUED
                      : item.progress,
                  decisionId: item.decisionId,
                  previousResult: previousResultOf({
                    progress: item.progress,
                    previousCompliance: item.previousCompliance,
                  }),
                };
              })}
              // Disable per-rule and header retry controls while either submission or retry is in flight.
              retrying={retry.isPending || submit.isPending}
              paused={paused}
              onReviewResult={(ruleId) => onViewFindings?.(ruleId)}
              // Why: Wire per-rule Retry directly to SELECTED_RULES with `[ruleId]` so restoring a single failed rule never re-runs completed siblings.
              // How: Guard by `canStart` so an active run cannot double-submit while failed/completed/cancelled runs dispatch immediately.
              onRetryRule={
                canStart
                  ? (ruleId) => {
                      void start(RULE_AUDIT_SCOPE_MODES.SELECTED_RULES, [
                        ruleId,
                      ]);
                    }
                  : undefined
              }
              extraActions={
                <>
                  {runtimeControls}
                  {/* Why: When specific rules failed, submit a new SELECTED_RULES request containing ONLY failedRuleIds instead of replaying the whole previous request (including succeeded rules). */}
                  {canStart && failedRunRuleIds.length > 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={submit.isPending || retry.isPending}
                      onClick={() =>
                        void start(
                          RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
                          failedRunRuleIds,
                        )
                      }
                    >
                      <RotateCcwIcon
                        className="mr-1.5 size-3.5"
                        aria-hidden="true"
                      />
                      {copy("ruleAudit.retryFailedRules")}
                    </Button>
                  ) : null}
                  {latest?.status === RULE_AUDIT_STATUSES.FAILED &&
                  failedRunRuleIds.length === 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={retry.isPending}
                      onClick={() => void retryCurrent()}
                    >
                      {copy("ruleAudit.retry")}
                    </Button>
                  ) : null}
                  {latest && latest.ready > 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={exporting}
                      onClick={() => void downloadPartial()}
                    >
                      {copy(
                        exporting
                          ? "ruleAudit.exporting"
                          : "ruleAudit.exportPartial",
                      )}
                      {exporting ? (
                        <Spinner data-icon="inline-end" aria-hidden="true" />
                      ) : null}
                    </Button>
                  ) : null}
                </>
              }
            />
          ) : null}
          {/* The live conversation can submit answers and must sit outside the rule-selection form. */}
          <FormProvider {...form}>
            <form
              id={formId}
              onSubmit={handleSelectionSubmit}
              className="space-y-4"
            >
              {tracking ? null : insufficientBalanceVisible ? (
                <InsufficientBalanceNotice
                  mode={INSUFFICIENT_BALANCE_MODES.RULE_AUDIT}
                  onTopUp={handleOpenTopUp}
                />
              ) : (
                <div className="@container overflow-hidden rounded-xl border border-border bg-card shadow-sm">
                  <div className="space-y-3 p-4">
                    <h3 className="text-lg font-semibold text-foreground">
                      {resolveAppMessage(
                        "pages.assessmentWorkspace.selectedAudit.legalRequirementsTitle",
                      )}
                    </h3>
                    <RuleFilterBar
                      search={search}
                      source={activeSource}
                      outcome={activeOutcome}
                      sourceOptions={sourceOptions}
                      outcomeOptions={outcomeOptions}
                      allMatchingSelected={allMatchingSelected}
                      selectAllDisabled={
                        !canSelect || selectableMatching.length === 0
                      }
                      onSearchChange={setSearch}
                      onSourceChange={setSource}
                      onOutcomeChange={setOutcome}
                      onToggleSelectAll={() =>
                        editSelection(
                          toggleMatchingSelection(selectedIds, filtered),
                        )
                      }
                    />
                  </div>
                  {groupBands.length > 1 && !filtersActive ? (
                    activeGroup ? (
                      <div className="border-t border-border">
                        <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/20 px-4 py-2.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setActiveGroupId(null)}
                          >
                            <ChevronLeftIcon
                              data-icon="inline-start"
                              aria-hidden="true"
                            />
                            <span>{copy("ruleAudit.backToGroups")}</span>
                          </Button>
                          <p className="text-xs text-muted-foreground">
                            {copy("ruleAudit.groupSelectedCount", {
                              selected: activeGroup.selectedCount,
                              total: activeGroup.count,
                            })}
                          </p>
                        </div>
                        <SelectableRuleList
                          className="rounded-none border-x-0 border-b-0"
                          rules={activeGroupItems}
                          groups={[activeGroup]}
                          selectedIds={selectedIds}
                          selectionDisabled={!canSelect}
                          onToggleRule={(ruleId) =>
                            editSelection(
                              toggleRuleSelection(selectedIds, ruleId),
                            )
                          }
                        />
                      </div>
                    ) : (
                      <RuleGroupSelector
                        groups={groupSummaryCards}
                        onOpenGroup={setActiveGroupId}
                      />
                    )
                  ) : items.length > 0 ? (
                    <SelectableRuleList
                      className="rounded-none border-x-0 border-b-0"
                      rules={items}
                      groups={groupBands.length > 0 ? groupBands : undefined}
                      selectedIds={selectedIds}
                      selectionDisabled={!canSelect}
                      onToggleRule={(ruleId) =>
                        editSelection(toggleRuleSelection(selectedIds, ruleId))
                      }
                    />
                  ) : (
                    <div className="border-t border-border p-4">
                      <PanelState
                        state={
                          filtersActive
                            ? PANEL_STATES.filtered
                            : PANEL_STATES.empty
                        }
                        onAction={
                          filtersActive
                            ? () => {
                                setSearch("");
                                setSource(RULE_FILTER_ALL);
                                setOutcome(RULE_FILTER_ALL);
                              }
                            : undefined
                        }
                      />
                    </div>
                  )}
                  {/* Why: Omit the secondary scopeSummary note; keep only the "Audit all" footer action when eligible. */}
                  {canStart ? (
                    <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border px-4 py-4">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={submit.isPending}
                        onClick={() =>
                          void start(RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET, [])
                        }
                      >
                        {copy("ruleAudit.auditAll")}
                      </Button>
                    </div>
                  ) : null}
                </div>
              )}
              {submit.isError && !insufficientBalanceVisible ? (
                <Alert variant="destructive">
                  <AlertDescription>
                    {copy("ruleAudit.submitFailed")}
                  </AlertDescription>
                </Alert>
              ) : null}
            </form>
          </FormProvider>
        </>
      )}
    </section>
  );
}
