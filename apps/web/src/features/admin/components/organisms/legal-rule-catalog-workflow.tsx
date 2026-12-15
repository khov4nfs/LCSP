"use client";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { LoadingText } from "@/components/atoms/loading-text";
import { Spinner } from "@/components/ui/spinner";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useComplianceRuleSetHistoryQuery } from "@/lib/api/compliance-rule-set-queries";
import {
  exportLegalRuleCatalogStructure,
  useDeleteLegalRuleCatalog,
  useLegalRuleActivation,
  useLegalRuleActivationSelection,
  useLegalRuleCatalogs,
  useLegalRuleCommand,
  useLegalRules,
  usePreparationRuleBatch,
} from "@/lib/api/legal-rule-catalog-queries";
import { useLegalSourceVersionQuery } from "@/lib/api/legal-source-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { ARTIFACT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import {
  LEGAL_RULE_SELECTION_MODES as MODES,
  LEGAL_RULE_PREPARATION_STATES as STATES,
  legalRuleSelectionResultSchema,
  preparationRuleBatchSchema,
  type LegalRuleActivationResult,
  type LegalRuleFilter,
  type LegalRuleListItem,
} from "@lcsp/contracts/legal-rule-catalog";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  FileTextIcon,
  MoreVerticalIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  UploadIcon,
  CopyPlusIcon,
  XIcon,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useAdminBreadcrumbTrail } from "../../hooks/use-admin-breadcrumb-trail";
import { useMemo, useRef, useState } from "react";
import {
  LEGAL_RULE_FILTER_ALL,
  LEGAL_RULE_FILTER_PREPARED_WITH_ASSESSMENT_RULES,
  LEGAL_RULE_WORKFLOW_MODES,
} from "../../config/legal-rule-catalog.config";
import { useActivationBaselineStart } from "../../hooks/use-activation-baseline-start";
import { useActivationRemovalGuard } from "../../hooks/use-activation-removal-guard";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { catalogWideSelection, isCatalogBulkScope } from "../../utils/catalog-scoped-selection";
import type {
  CatalogScopedSelection,
  LegalRuleWorkflowMode,
} from "../../types/legal-rule-catalog.types";
import { formatLegalDocumentTitle } from "../../utils/legal-rule-formatter";
import { selectLegalRulePreparationFilter } from "../../utils/legal-rule-preparation-filter";
import {
  hasWorkflowActivationSnapshotDrifted,
  type WorkflowActivationSnapshot,
} from "../../utils/m19-import-activation-state";
import { resolveActivationFailureMessage } from "../../utils/rule-set-diff-state";
import { LegalRuleCatalogCreateForm } from "../molecules/legal-rule-catalog-forms";
import { LegalRuleCatalogSelectionBar } from "../molecules/legal-rule-catalog-selection-bar";
import { LegalRuleResultDialog } from "../molecules/legal-rule-catalog-result";
import { LegalRuleDocumentFilter } from "../molecules/legal-rule-document-filter";
import { LegalRuleModeSwitch } from "../molecules/legal-rule-mode-switch";
import { SelectableRuleRow } from "../molecules/selectable-rule-row";
import { ActivationChangePreview } from "./activation-change-preview";
import { AssessmentRuleImportDialog } from "./assessment-rule-import-dialog";
import { LegalRuleCarryForwardDialog } from "./legal-rule-carry-forward-dialog";
import { LegalRuleCatalogBatch } from "./legal-rule-catalog-batch";

/**
 * Business purpose: Build a Preparation Rule Set from explicitly selected canonical rules after chunking.
 * Business rules:
 * - Each document tab retains its own preparation and activation selections. Whole-catalog actions operate on the deduplicated selection or an explicit catalog-wide bulk selection.
 * - Assessment Rule filtering and activation candidates reflect only current successful persisted outputs. Selecting all in activation mode includes every matching page.
 * Execution flow:
 * 1. Choose/edit the catalog
 * 2. Select eligible rules
 * 3. Review and confirm the exact Preparation or activation scope
 * 4. Observe the build and inspect/regenerate individual results.
 * Failure cases:
 * - Empty, stale and ineligible selections cannot submit; request failures retain inputs and stable submission identity.
 * Side effects:
 * - Catalog/query subscriptions and explicitly invoked authoring, selection, bulk and regeneration API operations.
 */
export function LegalRuleCatalogWorkflow({
  sourceId,
  sourceVersionName,
  breadcrumbActive = true,
}: {
  sourceId: string | null;
  sourceVersionName?: string;
  /** False while the workflow is mounted but hidden (inactive tab) so it adds no header crumbs. */
  breadcrumbActive?: boolean;
}) {
  const catalogs = useLegalRuleCatalogs();
  const [selectedCatalogId, setSelectedCatalogId] = useState("");
  const scoped = sourceVersionName !== undefined;
  const availableCatalogs = (catalogs.data ?? []).filter(
    (catalog) => !scoped || catalog.legalSourceVersionId === sourceId,
  );
  // Keep the visible label consistent in the closed selector and its options. Revisions still guard writes.
  const catalogItems = availableCatalogs.map((catalog, index) => ({
    value: catalog.id,
    label: scoped
      ? `${resolveAppMessage("pages.legalSources.catalogLabel")} ${index + 1}`
      : catalog.version,
  }));
  const catalogId =
    availableCatalogs.find((catalog) => catalog.id === selectedCatalogId)?.id ||
    availableCatalogs.find(
      (catalog) => catalog.legalSourceVersionId === sourceId,
    )?.id ||
    availableCatalogs[0]?.id ||
    "";
  const [page, setPage] = useState(1);
  const [filterPreferences, setFilters] = useState<LegalRuleFilter>({ search: "" });
  // Key local selections by document. Null is reserved for the explicit whole-catalog action.
  const [buildSelections, setBuildSelections] = useState(
    () => new Map<string | null, CatalogScopedSelection<string>>(),
  );
  const [activationSelections, setActivationSelections] = useState(
    () => new Map<string | null, CatalogScopedSelection<LegalRuleListItem>>(),
  );
  const [activationConfirming, setActivationConfirming] = useState(false);
  const [activationSuccess, setActivationSuccess] =
    useState<LegalRuleActivationResult | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [inspectedRule, setInspectedRule] = useState<{
    ruleId: string;
    resultId?: string;
  } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [carryForwardOpen, setCarryForwardOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const batchId = useSearchParams()?.get("preparationBatchId") ?? null;
  const [confirming, setConfirming] = useState(false);
  const [snapshot, setSnapshot] = useState<ReturnType<
    typeof legalRuleSelectionResultSchema.parse
  > | null>(null);
  const [workflowActivationSnapshot, setWorkflowActivationSnapshot] =
    useState<WorkflowActivationSnapshot | null>(null);
  const submissionKey = useRef("");
  const activationSubmissionKey = useRef("");
  const ruleSetHistory = useComplianceRuleSetHistoryQuery();
  const currentActiveRuleSet = ruleSetHistory.data?.ruleSets.find(
    (item) => item.lifecycleState === ARTIFACT_LIFECYCLE_STATES.ACTIVE,
  );
  const currentCatalog = availableCatalogs.find((catalog) => catalog.id === catalogId);
  const catalogSource = useLegalSourceVersionQuery(
    currentCatalog?.legalSourceVersionId ?? "",
  );
  const sourceDocuments = catalogSource.data?.documents ?? [];
  // Choose the first pinned document until the Admin chooses another tab. Never query an unscoped page while loading.
  const activeDocument =
    sourceDocuments.find((document) => document.documentId === filterPreferences.documentId) ??
    sourceDocuments[0];
  const filters = { ...filterPreferences, documentId: activeDocument?.documentId };
  // Keep the short labels independent of row statuses. Eligible still selects results that can be activated.
  const preparationFilterItems = [
    { value: LEGAL_RULE_FILTER_ALL, label: t("allStates") },
    { value: STATES.INELIGIBLE, label: t("filterIneligible") },
    {
      value: LEGAL_RULE_FILTER_PREPARED_WITH_ASSESSMENT_RULES,
      label: t("preparedWithAssessmentRules"),
    },
    { value: STATES.FAILED, label: t("state_FAILED") },
  ];
  // Keep each catalog page compact (10 rules) so pagination controls stay reachable without long vertical scrolling.
  // Pause 3s polling while the import modal is open to avoid churn during interactive import steps.
  const rules = useLegalRules(
    activeDocument ? catalogId : "",
    {
      ...filters,
      page,
      limit: 10,
    },
    { poll: !importOpen },
  );
  // Match the visible batch without letting historical runs change activation eligibility.
  const viewedBatch = usePreparationRuleBatch(batchId).data;
  const batchResults = new Map(
    viewedBatch?.scope.catalogVersionId === catalogId &&
      !filters.withAssessmentRules
      ? viewedBatch.items.map((item) => [item.ruleId, item] as const)
      : [],
  );
  const selection = useLegalRuleCommand(
    "/selections",
    legalRuleSelectionResultSchema,
  );
  const submit = useLegalRuleCommand(
    "/preparations",
    preparationRuleBatchSchema,
  );
  const activate = useLegalRuleActivation(catalogId);
  // The preview ignores the idempotency key (the publish key is only created at confirmation time), so
  // it gets a throwaway one that changes with the pinned snapshot.
  const previewKey = useMemo(
    () => (workflowActivationSnapshot ? crypto.randomUUID() : ""),
    [workflowActivationSnapshot],
  );
  // Previewed only while the confirmation dialog is open on a pinned snapshot.
  const removalGuard = useActivationRemovalGuard(
    catalogId,
    activationConfirming && workflowActivationSnapshot
      ? {
          expectedRevision: workflowActivationSnapshot.expectedRevision,
          idempotencyKey: previewKey,
          results: workflowActivationSnapshot.items,
        }
      : null,
  );
  const activationCandidates = useLegalRuleActivationSelection(catalogId);
  // "Start from ACTIVE" reads the whole catalog (empty search) so every baseline rule can be matched.
  const baselineStart = useActivationBaselineStart(
    catalogId,
    (expectedRevision) =>
      activationCandidates.mutateAsync({
        filters: { search: "" },
        expectedRevision,
      }),
  );
  const deleteMutation = useDeleteLegalRuleCatalog();

  const snapshotDocumentId = snapshot?.scope.filters.documentId;
  const snapshotDocument = sourceDocuments.find(
    (document) => document.documentId === snapshotDocumentId,
  );
  // Freeze selection controls while matching activation results (or the ACTIVE baseline) are being collected.
  const selectingAllForActivation =
    activationCandidates.isPending || baselineStart.isPending;
  const busy =
    selection.isPending ||
    submit.isPending ||
    activate.isPending ||
    selectingAllForActivation;
  const selectingForActivation = filters.withAssessmentRules === true;
  const workflowMode: LegalRuleWorkflowMode = selectingForActivation
    ? LEGAL_RULE_WORKFLOW_MODES.ACTIVATE
    : LEGAL_RULE_WORKFLOW_MODES.PREPARE;
  const documentScope = activeDocument?.documentId ?? null;
  const documentBuild = documentScope === null ? undefined : buildSelections.get(documentScope);
  const documentActivation = documentScope === null ? undefined : activationSelections.get(documentScope);
  const catalogBuild = catalogWideSelection(buildSelections);
  const catalogActivation = catalogWideSelection(activationSelections);
  // The catalog toolbar still has a revision when the active document page is loading.
  const displayedCatalogRevision = rules.data?.catalogRevision ?? currentCatalog?.revision;
  const visibleSelection = selectingForActivation ? documentActivation : documentBuild;
  // A selection from another tab or search must never make this tab's master checkbox look checked.
  const allInDocumentSelected =
    visibleSelection?.revision === rules.data?.catalogRevision &&
    isCatalogBulkScope(visibleSelection?.bulkFilters, filters);
  // The catalog-wide summary follows the active mode; the other mode keeps its selection untouched.
  const catalogSelection = selectingForActivation ? catalogActivation : catalogBuild;
  const catalogBulkSelected = selectingForActivation
    ? activationSelections.has(null)
    : buildSelections.has(null);
  const catalogCanSubmit = selectingForActivation
    ? catalogActivation.rules.size > 0 &&
      catalogActivation.revision !== null &&
      ruleSetHistory.isSuccess
    : catalogBuild.rules.size > 0 && catalogBuild.revision !== null;

  /**
   * Business purpose: Keep the acknowledged Preparation Rule Set reopenable after a page refresh.
   * Business rules:
   * - A URL identity only reads an existing batch; opening it never dispatches preparation.
   * Execution flow:
   * 1. Replace the batch query parameter with the acknowledged identity.
   * Failure cases:
   * - Missing or inaccessible batch identities are handled by the existing batch read boundary.
   * Side effects:
   * - Updates the current browser URL without creating domain state.
   */
  function showBatch(id: string) {
    const url = new URL(window.location.href);
    url.searchParams.set("preparationBatchId", id);
    window.history.replaceState(null, "", url);
  }

  /**
   * Business purpose: Clear only the current selection without starting or cancelling preparation.
   * Business rules:
   * - Persisted batches/results remain intact; local build and activation selections are both cleared.
   * Execution flow:
   * 1. Reset selected IDs, revision and pending confirmation snapshot.
   * Failure cases:
   * - None; this is local selection state only.
   * Side effects:
   * - Updates local UI state.
   */
  function clearSelection() {
    setBuildSelections(new Map());
    setSnapshot(null);
    setActivationSelections(new Map());
    setActivationConfirming(false);
    setActivationSuccess(null);
    baselineStart.clearNotice();
  }

  /**
   * Business purpose: Deselect only the active document and mode.
   * Business rules:
   * - Selections in other documents and the whole-catalog bulk selection are retained.
   * Execution flow:
   * 1. Remove the active document from the current mode's selections.
   * Failure cases:
   * - Without an active document there is no group to clear.
   * Side effects:
   * - Changes local selection state without preparing or activating rules.
   */
  function clearDocumentSelection() {
    if (documentScope === null) return;
    if (selectingForActivation) {
      setActivationSelections((current) => {
        const next = new Map(current);
        next.delete(documentScope);
        return next;
      });
    } else {
      setBuildSelections((current) => {
        const next = new Map(current);
        next.delete(documentScope);
        return next;
      });
    }
  }

  /**
   * Business purpose: Escalate the active mode from "this document" to every document of the catalog.
   * Business rules:
   * - Preparation and activation retain independent catalog-wide selections; only the active mode is replaced.
   * Execution flow:
   * 1. Load all eligible rules (Preparation) or all prepared results (Activation) without a document filter.
   * Failure cases:
   * - A failed server read leaves the selections in each document intact.
   * Side effects:
   * - Updates the catalog-wide selection; no preparation or publication happens until confirmation.
   */
  function selectCatalogRules(forActivation: boolean) {
    void (forActivation ? selectAllActivationRules(null) : selectAll(null));
  }

  /**
   * Business purpose: Undo the "select all documents" choice of the active mode without touching per-document choices.
   * Business rules:
   * - Only the explicit whole-catalog selection is removed; document selections and the other mode are retained.
   * Execution flow:
   * 1. Drop the whole-catalog scope from the active mode's selections.
   * Failure cases:
   * - None; this is local selection state only.
   * Side effects:
   * - Updates local UI state; nothing is prepared or published.
   */
  function deselectCatalogRules(forActivation: boolean) {
    if (forActivation) {
      setActivationSelections((current) => {
        const next = new Map(current);
        next.delete(null);
        return next;
      });
    } else {
      setBuildSelections((current) => {
        const next = new Map(current);
        next.delete(null);
        return next;
      });
    }
  }

  /**
   * Business purpose: Discard the whole catalog-wide selection of the active mode in one step.
   * Business rules:
   * - The summary count is the union of document and catalog selections, so clearing drops all of them for that mode.
   * - The other mode's selection and any confirmed batch are untouched.
   * Execution flow:
   * 1. Empty the mode's selections and invalidate its pending confirmation snapshot.
   * Failure cases:
   * - None; this is local selection state only.
   * Side effects:
   * - Updates local UI state; nothing is prepared or published.
   */
  function clearCatalogSelection(forActivation: boolean) {
    if (forActivation) {
      setActivationSelections(new Map());
      setActivationSuccess(null);
      activationSubmissionKey.current = "";
      baselineStart.clearNotice();
    } else {
      setBuildSelections(new Map());
      setSnapshot(null);
    }
  }

  /**
   * Business purpose: Let the Admin switch between preparing rules and activating prepared results with one explicit choice.
   * Business rules:
   * - Activation mode uses the server's prepared-with-results filter; Preparation mode returns to all states.
   * - Both modes keep their own selections, so switching never loses checked rules.
   * Execution flow:
   * 1. Apply the matching preparation filter and return to the first page.
   * Failure cases:
   * - None; an unchanged mode is ignored by the switch.
   * Side effects:
   * - Updates the list query only.
   */
  function changeWorkflowMode(mode: LegalRuleWorkflowMode) {
    changePreparationFilter(
      mode === LEGAL_RULE_WORKFLOW_MODES.ACTIVATE
        ? LEGAL_RULE_FILTER_PREPARED_WITH_ASSESSMENT_RULES
        : LEGAL_RULE_FILTER_ALL,
    );
  }

  /**
   * Business purpose: Retain one exact prepared result revision for explicit activation confirmation.
   *
   * Business rules:
   * - Only current PREPARED rows with a positive persisted Assessment Rule count are selectable; one catalog revision owns the cross-page selection.
   *
   * Execution flow:
   * 1. Ignore a row missing its current result identity or revision.
   * 2. Toggle the exact result identity in a copied selection map.
   * 3. Pin or clear the catalog revision and reset any prior confirmation result.
   *
   * Failure cases:
   * - Ineligible or zero-rule rows cannot enter the activation selection.
   *
   * Side effects:
   * - Updates local Admin selection only; no publication occurs until the confirmation action.
   */
  function toggleActivationRule(rule: LegalRuleListItem) {
    if (
      rule.state !== STATES.PREPARED ||
      rule.assessmentRuleCount <= 0 ||
      !rule.lastResultId ||
      !rule.lastResultRevision ||
      !rules.data ||
      documentScope === null
    )
      return;
    if (
      documentActivation &&
      documentActivation.revision !== rules.data.catalogRevision
    )
      return;
    const next = new Map(documentActivation?.rules);
    if (next.has(rule.id)) next.delete(rule.id);
    else next.set(rule.id, rule);
    const revision = rules.data.catalogRevision;
    setActivationSelections((current) => {
      const scopes = new Map(current);
      if (next.size) scopes.set(documentScope, { rules: next, revision });
      else scopes.delete(documentScope);
      return scopes;
    });
    setActivationSuccess(null);
    activationSubmissionKey.current = "";
    baselineStart.clearNotice();
  }

  /**
   * Business purpose: Select every prepared result matching the Admin's current catalog filters for one confirmation.
   * Business rules:
   * - A complete bulk selection replaces only the requested scope. The displayed catalog revision and exact result identities are retained for server revalidation.
   * Execution flow:
   * 1. Request the complete set of matching prepared results at the displayed catalog revision.
   * 2. Replace the checked results and pin their catalog revision once the read succeeds.
   * Failure cases:
   * - A failed or stale read leaves the previous selection intact and displays the catalog error.
   * Side effects:
   * - Reads catalog data and updates local activation state. Publication requires explicit confirmation.
   */
  async function selectAllActivationRules(scope: string | null) {
    const expectedRevision = scope === null ? displayedCatalogRevision : rules.data?.catalogRevision;
    if (expectedRevision === undefined || (scope !== null && !rules.data?.total)) return;
    const scopeFilters = scope === null
      ? { search: "", withAssessmentRules: true }
      : { ...filters, documentId: scope };
    const candidates = await activationCandidates
      .mutateAsync({ filters: scopeFilters, expectedRevision })
      .catch(() => null);
    if (!candidates) return;

    setActivationSelections((current) => new Map(current).set(scope, {
      rules: candidates,
      revision: expectedRevision,
      bulkFilters: scopeFilters,
    }));
    setActivationSuccess(null);
    activationSubmissionKey.current = "";
    baselineStart.clearNotice();
  }

  /**
   * Business purpose: Toggle one canonical ID while preserving selection on other server pages.
   * Business rules:
   * - Ineligible rows are disabled; the first selection in a document pins the expected catalog revision.
   * Execution flow:
   * 1. Copy the ID set
   * 2. Toggle this ID
   * 3. Invalidate the old preview and retain revision guards.
   * Failure cases:
   * - A later catalog edit is rejected by the server when previewing this selection.
   * Side effects:
   * - Updates local selection only; no model work or preparation artifact.
   */
  function toggleRule(id: string) {
    if (documentScope === null || !rules.data) return;
    const revision = documentBuild?.revision ?? rules.data.catalogRevision;
    const next = new Map(documentBuild?.rules);
    if (next.has(id)) next.delete(id);
    else next.set(id, id);
    setBuildSelections((current) => {
      const scopes = new Map(current);
      if (next.size) scopes.set(documentScope, { rules: next, revision });
      else scopes.delete(documentScope);
      return scopes;
    });
  }

  /**
   * Business purpose: Resolve all matching eligible IDs across the complete server result set.
   * Business rules:
   * - This action replaces only the requested document or whole-catalog selection with the exact server snapshot.
   * Execution flow:
   * 1. Request an all-matching preview
   * 2. Retain acknowledged IDs, revision and scope.
   * Failure cases:
   * - Empty/stale/unavailable results keep the previous selection and show a request error.
   * Side effects:
   * - Persists a selection preview only; no preparation dispatch.
   */
  async function selectAll(scope: string | null) {
    const expectedRevision = scope === null ? displayedCatalogRevision : rules.data?.catalogRevision;
    if (expectedRevision === undefined) return;
    const scopeFilters = scope === null
      ? { search: "" }
      : { ...filters, documentId: scope };
    const result = await selection
      .mutateAsync({
        catalogVersionId: catalogId,
        expectedRevision,
        mode: MODES.ALL_MATCHING,
        filters: scopeFilters,
        ruleIds: [],
      })
      .catch(() => null);
    if (result) {
      setBuildSelections((current) => new Map(current).set(scope, {
        rules: new Map(result.ruleIds.map((id) => [id, id])),
        revision: result.catalogRevision,
        bulkFilters: scopeFilters,
        preview: result,
      }));
    }
  }

  /**
   * Business purpose: Present an exact persisted selection for confirmation before dispatch.
   * Business rules:
   * - Use only the requested document or catalog scope. Unchanged bulk selections retain their original filter scope.
   * Execution flow:
   * 1. Reuse or persist the exact selected IDs
   * 2. Create one stable submission key
   * 3. Open confirmation.
   * Failure cases:
   * - Revision/source validation errors leave the selection visible and do not create model work.
   * Side effects:
   * - May persist a selection preview and changes local confirmation state.
   */
  async function previewSelection(scope: string | null) {
    const chosen = scope === null ? catalogBuild : buildSelections.get(scope);
    if (!chosen?.rules.size || chosen.revision === null) return;
    const result =
      chosen.preview ??
      (await selection
        .mutateAsync({
          catalogVersionId: catalogId,
          expectedRevision: chosen.revision,
          mode: MODES.EXPLICIT,
          filters: scope === null ? { search: "" } : { ...filters, documentId: scope },
          ruleIds: [...chosen.rules.keys()],
        })
        .catch(() => null));
    if (result) {
      setSnapshot(result);
      submissionKey.current = crypto.randomUUID();
      setConfirming(true);
    }
  }

  /**
   * Business purpose: Submit only the administrator-confirmed snapshot as one idempotent build.
   * Business rules:
   * - Stable request identity survives transport failure; acknowledgement alone changes the displayed batch.
   * Execution flow:
   * 1. Send selection and request key
   * 2. Show the acknowledged build
   * 3. Clear the consumed preparation scope while retaining unrelated document selections.
   * Failure cases:
   * - Failed submissions retain the same confirmation and request key for safe replay.
   * Side effects:
   * - Dispatches the explicit selected-rule build through the API and updates local UI state.
   */
  async function confirmSelection() {
    if (!snapshot || snapshot.scope.catalogVersionId !== catalogId) return;
    const result = await submit
      .mutateAsync({
        selectionId: snapshot.selectionId,
        idempotencyKey: submissionKey.current,
      })
      .catch(() => null);
    if (result) {
      showBatch(result.id);
      setConfirming(false);
      const scope = snapshot.scope.filters.documentId;
      setBuildSelections((current) => {
        if (!scope) return new Map();
        const next = new Map(current);
        next.delete(scope);
        return next;
      });
      setSnapshot(null);
    }
  }

  const workflowActivationDrifted =
    activationConfirming &&
    hasWorkflowActivationSnapshotDrifted(
      workflowActivationSnapshot,
      rules.data?.items,
      catalogId,
      rules.data?.catalogRevision,
      currentActiveRuleSet?.ruleSetVersionId ?? null,
      removalGuard.preview.data?.activeRuleSetVersionId,
    );

  /**
   * Business purpose: Pin the current catalog revision, active Rule Set identity, and selected result versions when opening activation confirmation.
   *
   * Business rules:
   * - Prevents background polling or concurrent Rule Set publications from silently shifting what the Admin reviewed and confirmed.
   * - A new snapshot always starts with the removal acknowledgement cleared, so an earlier tick never applies to a different selection.
   *
   * Execution flow:
   * 1. Clear the removal acknowledgement.
   * 2. Build an immutable snapshot from the selected scope and the current ACTIVE Rule Set.
   * 3. Open confirmation dialog, which makes the read-only change preview load for that snapshot.
   *
   * Failure cases:
   * - Guards empty selection or missing revision cleanly.
   *
   * Side effects:
   * - Updates local confirmation snapshot, acknowledgement and dialog state; the preview request starts read-only.
   */
  function openActivationReview(scope: string | null) {
    const chosen = scope === null ? catalogActivation : activationSelections.get(scope);
    if (!chosen?.rules.size || chosen.revision === null) return;
    activate.reset();
    removalGuard.resetAcknowledgement();
    setWorkflowActivationSnapshot({
      catalogId,
      documentId: scope ?? undefined,
      expectedRevision: chosen.revision,
      activeRuleSetVersionId: currentActiveRuleSet?.ruleSetVersionId ?? null,
      items: [...chosen.rules.values()].flatMap((rule) =>
        rule.lastResultId && rule.lastResultRevision
          ? [
              {
                ruleId: rule.id,
                resultId: rule.lastResultId,
                revision: rule.lastResultRevision,
              },
            ]
          : [],
      ),
    });
    setActivationConfirming(true);
  }

  /**
   * Business purpose: Activate the exact pinned prepared result revisions after the Admin reviews the replacement warning and rule count.
   *
   * Business rules:
   * - The stable request key and pinned result revision identities are reused after transport failure; only a validated server acknowledgement is success.
   * - Aborts confirmation when `workflowActivationDrifted` indicates live catalog or result state changed after opening the dialog.
   * - Blocks confirmation until the server change preview has loaded and, when it reports ACTIVE rules that would be removed, the Admin has ticked the acknowledgement (`removalGuard.canConfirm`).
   * - `acknowledgeRemovals: true` is sent only when the preview required it and the Admin ticked it, together with `expectedActiveRuleSetVersionId` (the ACTIVE version the preview was computed against); the server re-enforces the same rule and refuses an acknowledgement for a version that is no longer ACTIVE.
   *
   * Execution flow:
   * 1. Guard drifted or missing snapshot and a closed removal gate.
   * 2. Submit the pinned result manifest and pinned catalog revision, plus the acknowledgement when due.
   * 3. Keep selection and idempotency identity on failure for safe retry.
   * 4. On acknowledgement, display the published version, clear local activation selection and the removal acknowledgement.
   *
   * Failure cases:
   * - Server freshness, eligibility, source, validation, authorization, and network errors remain visible without an optimistic success state.
   * - A rejection for a missing removal acknowledgement shows its dedicated message and re-reads the preview.
   *
   * Side effects:
   * - Requests canonical Rule Set publication; the server owns the ACTIVE lifecycle and cache invalidation.
   */
  async function confirmActivation() {
    if (
      !workflowActivationSnapshot ||
      !workflowActivationSnapshot.items.length ||
      workflowActivationDrifted ||
      !removalGuard.canConfirm
    ) {
      return;
    }
    if (!activationSubmissionKey.current)
      activationSubmissionKey.current = crypto.randomUUID();
    const result = await activate
      .mutateAsync({
        expectedRevision: workflowActivationSnapshot.expectedRevision,
        idempotencyKey: activationSubmissionKey.current,
        results: workflowActivationSnapshot.items,
        ...removalGuard.acknowledgePayload,
      })
      .catch((error: unknown) => {
        removalGuard.refreshAfterRejection(error);
        return null;
      });
    if (result) {
      setActivationSuccess(result);
      setActivationConfirming(false);
      setWorkflowActivationSnapshot(null);
      removalGuard.resetAcknowledgement();
      const scope = workflowActivationSnapshot.documentId;
      setActivationSelections((current) => {
        if (!scope) return new Map();
        const next = new Map(current);
        next.delete(scope);
        return next;
      });
      activationSubmissionKey.current = "";
      baselineStart.clearNotice();
    }
  }

  /**
   * Business purpose: Let an admin reach prepared results for activation from the toolbar or state filter.
   * Business rules:
   * - Preserve search and both existing selections. Activation mode uses the server's prepared-with-results filter.
   * Execution flow:
   * 1. Apply the selected preparation state and return to the first matching page.
   * Failure cases:
   * - An unrecognized filter leaves the current filter intact.
   * Side effects:
   * - Updates the list query. Publication requires a separate confirmation.
   */
  function changePreparationFilter(value: string | null) {
    // Share filter and pagination behavior across both entry points.
    setFilters((current) => selectLegalRulePreparationFilter(current, value));
    setPage(1);
  }

  /**
   * Business purpose: Browse the catalog's rules for one source file without losing checked rules.
   * Business rules:
   * - The chosen file belongs to the catalog's pinned version. Clearing the preference selects that version's first document.
   * Execution flow:
   * 1. Update the document filter and return to the first matching page.
   * Failure cases:
   * - List failures remain visible through the existing catalog request error.
   * Side effects:
   * - Changes the list query only. Existing checked rules and acknowledged selection scopes are retained.
   */
  function changeDocumentFilter(documentId: string | undefined) {
    setFilters((current) => ({ ...current, documentId }));
    setPage(1);
  }

  // Why: opening a rule moves the admin one level deeper without a URL change.
  // How: when scoped to a version (Build tab) the tab itself is a crumb (order 20) whose click
  // closes any open rule detail; the rule detail view adds its own deeper crumb (order 30).
  // Invariant: inactive (hidden) workflows register nothing, so a tab switch drops these crumbs.
  useAdminBreadcrumbTrail(
    20,
    breadcrumbActive && scoped
      ? [
          {
            key: "build",
            label: resolveAppMessage("pages.legalSources.buildRulesTab"),
            onSelect: () => {
              setInspectedRule(null);
              void rules.refetch();
            },
          },
        ]
      : null,
  );

  if (inspectedRule) {
    return (
      <LegalRuleResultDialog
        key={inspectedRule.resultId ?? inspectedRule.ruleId}
        ruleId={inspectedRule.ruleId}
        initialResultId={inspectedRule.resultId}
        catalogId={catalogId}
        breadcrumbActive={breadcrumbActive}
        // Closing the detail is done from the header breadcrumb (Build-rules crumb onSelect above).
        onBatch={(id) => {
          showBatch(id);
          setInspectedRule(null);
          void rules.refetch();
        }}
      />
    );
  }

  return (
    <section
      className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6"
      data-testid="rule-set-preparation-entry-point"
      data-figma-node="1726:12444"
      aria-label={t("title")}
    >
      {/* Keep the version and creation controls on the title row when there is room, with wrapping on narrow screens. */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="min-w-0 text-lg font-semibold">
          {scoped
            ? resolveAppMessage("pages.legalSources.buildRulesTab")
            : t("title")}
        </h2>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {!catalogs.isPending && availableCatalogs.length === 0 ? (
            <Button
              size="sm"
              variant="default"
              disabled={selectingAllForActivation}
              onClick={() => setCreateOpen(true)}
            >
              <PlusIcon className="mr-1.5 size-4" />
              {t("createCatalog")}
            </Button>
          ) : (
            <>
              <Select
                items={catalogItems}
                value={catalogId || null}
                disabled={busy}
                onValueChange={(id) => {
                  setSelectedCatalogId(id ?? "");
                  setInspectedRule(null);
                  setImportOpen(false);
                  setCarryForwardOpen(false);
                  const url = new URL(window.location.href);
                  url.searchParams.delete("preparationBatchId");
                  window.history.replaceState(null, "", url);
                  // A document ID only has meaning in the newly selected catalog's source.
                  changeDocumentFilter(undefined);
                  clearSelection();
                }}
              >
                <SelectTrigger
                  className="h-8 min-w-0 max-w-full sm:min-w-36"
                  aria-label={t("catalog")}
                >
                  <SelectValue placeholder={t("chooseCatalog")} />
                </SelectTrigger>
                <SelectContent>
                  {catalogItems.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                variant="outline"
                disabled={selectingAllForActivation}
                onClick={() => setCreateOpen(true)}
              >
                <PlusIcon className="mr-1.5 size-4" />
                {t("createCatalog")}
              </Button>
            </>
          )}
          {catalogId ? (
            <>
              {/* Source rules arrive at creation; these actions operate on the resulting catalog. */}
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t("catalog")}
                    />
                  }
                >
                  <MoreVerticalIcon className="size-4" />
                </DropdownMenuTrigger>
                {/* Size the menu to its content instead of the 28px icon trigger so icons and text stay on one row. */}
                <DropdownMenuContent align="end" className="w-auto min-w-36">
                  {/* Export full source structure & exact locators for external preparation and JSON import. */}
                  <DropdownMenuItem
                    className="whitespace-nowrap"
                    disabled={!rules.data || exporting}
                    onClick={async () => {
                      setExporting(true);
                      setExportError(false);
                      try {
                        const payload =
                          await exportLegalRuleCatalogStructure(catalogId);
                        const blob = new Blob(
                          [JSON.stringify(payload, null, 2)],
                          {
                            type: "application/json",
                          },
                        );
                        const url = URL.createObjectURL(blob);
                        const link = document.createElement("a");
                        link.href = url;
                        link.download = `legal-source-structure-${catalogId}.json`;
                        link.click();
                        URL.revokeObjectURL(url);
                      } catch {
                        setExportError(true);
                      } finally {
                        setExporting(false);
                      }
                    }}
                  >
                    <DownloadIcon className="mr-2 size-4" />
                    {t(exporting ? "exportingStructure" : "exportStructure")}
                    {exporting ? (
                      <Spinner data-icon="inline-end" aria-hidden="true" />
                    ) : null}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="whitespace-nowrap"
                    disabled={!rules.data}
                    onClick={() => setImportOpen(true)}
                  >
                    <UploadIcon className="mr-2 size-4" />
                    {t("importAssessmentRules")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="whitespace-nowrap"
                    onClick={() => setCarryForwardOpen(true)}
                  >
                    <CopyPlusIcon className="mr-2 size-4" />
                    {t("carryForward.action")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="whitespace-nowrap text-destructive focus:text-destructive"
                    disabled={
                      deleteMutation.isPending || selectingAllForActivation
                    }
                    onClick={() => setDeleteOpen(true)}
                  >
                    <Trash2Icon className="mr-2 size-4" />
                    {t("deleteCatalog")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          ) : null}
        </div>
      </div>
      {catalogs.isPending ? (
        <p role="status">
          <LoadingText text={t("loading")} />
        </p>
      ) : null}
      {catalogs.isError || catalogSource.isError || exportError ? (
        <Alert variant="destructive">
          <AlertDescription>{t("error")}</AlertDescription>
        </Alert>
      ) : null}
      {catalogs.isSuccess && availableCatalogs.length === 0 ? (
        <p role="status">{t("emptyCatalog")}</p>
      ) : null}
      {activeDocument ? (
        <LegalRuleModeSwitch
          mode={workflowMode}
          disabled={busy}
          onChange={changeWorkflowMode}
        />
      ) : null}
      {catalogId && catalogSource.isPending ? (
        <p role="status">
          <LoadingText text={t("loading")} />
        </p>
      ) : null}
      {catalogId && catalogSource.isSuccess ? (
        !activeDocument ? (
          <div
            role="status"
            className="flex flex-col items-center justify-center gap-4 rounded-xl border border-dashed border-border/70 bg-muted/15 p-12 text-center"
          >
            <div className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
              <FileTextIcon className="size-6" />
            </div>
            <div className="max-w-md space-y-1">
              <h3 className="text-base font-semibold">
                {t("emptyCatalogRulesTitle")}
              </h3>
              <p className="text-sm text-muted-foreground">
                {t("emptyCatalogRules")}
              </p>
            </div>
          </div>
        ) : (
          <LegalRuleDocumentFilter
            documents={sourceDocuments}
            documentId={activeDocument.documentId}
            disabled={busy}
            onChange={changeDocumentFilter}
            allDocuments={{
              checked: catalogBulkSelected,
              disabled: busy || displayedCatalogRevision === undefined,
              onCheckedChange: (checked) =>
                checked
                  ? selectCatalogRules(selectingForActivation)
                  : deselectCatalogRules(selectingForActivation),
            }}
          >
            {/* Unified Gmail-style search bar + inline status filter */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="legal-rule-search"
                  className="pl-9"
                  aria-label={t("search")}
                  placeholder={t("search")}
                  value={filters.search}
                  disabled={selectingAllForActivation}
                  onChange={(event) => {
                    setFilters((current) => ({ ...current, search: event.target.value }));
                    setPage(1);
                  }}
                />
              </div>
              <Select
                items={preparationFilterItems}
                disabled={selectingAllForActivation}
                value={
                  filters.withAssessmentRules
                    ? LEGAL_RULE_FILTER_PREPARED_WITH_ASSESSMENT_RULES
                    : (filters.state ?? LEGAL_RULE_FILTER_ALL)
                }
                onValueChange={changePreparationFilter}
              >
                <SelectTrigger
                  className="w-full sm:w-60"
                  aria-label={t("status")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {preparationFilterItems.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {activationSuccess ? (
              <Alert>
                <AlertDescription>
                  {t("activationSuccess")}: {activationSuccess.version}
                </AlertDescription>
              </Alert>
            ) : null}
            {selection.isError ||
            activationCandidates.isError ||
            (selectingForActivation && baselineStart.isError) ||
            rules.isError ||
            activate.isError ||
            ruleSetHistory.isError ? (
              <Alert variant="destructive">
                <AlertDescription>{t("error")}</AlertDescription>
              </Alert>
            ) : null}
            {/* Gmail-style unified list surface: sticky action+pagination toolbar on top of rule rows */}
            <div className="overflow-hidden rounded-xl border border-border/70 bg-background">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <div className="flex items-center">
                          <Checkbox
                            aria-label={t(allInDocumentSelected ? "clear" : "selectAll")}
                            checked={catalogBulkSelected || allInDocumentSelected}
                            disabled={
                              catalogBulkSelected ||
                              busy ||
                              activationCandidates.isPending ||
                              !(selectingForActivation
                                ? rules.data?.total
                                : rules.data?.eligibleTotal)
                            }
                            onCheckedChange={(checked) => {
                              if (checked) {
                                void (selectingForActivation
                                  ? selectAllActivationRules(activeDocument.documentId)
                                  : selectAll(activeDocument.documentId));
                              } else {
                                clearDocumentSelection();
                              }
                            }}
                          />
                        </div>
                      }
                    />
                    <TooltipContent>
                      {t(allInDocumentSelected ? "clear" : "selectAll")}
                    </TooltipContent>
                  </Tooltip>
                  <span
                    className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-xs"
                    role="status"
                  >
                    {catalogBulkSelected ? (
                      // Every document is selected, so a per-document number would only disagree with the summary.
                      <strong data-testid="legal-rule-all-documents-selected">
                        {t("allDocumentsSelected")}
                      </strong>
                    ) : (
                      <>
                        <span className="text-muted-foreground">
                          {t("selected")}:
                        </span>
                        {/* The count belongs to this document and mode, independently of the catalog-wide toolbar. */}
                        <strong data-testid="legal-rule-selected-count">
                          {visibleSelection?.rules.size ?? 0}
                        </strong>
                      </>
                    )}
                  </span>
                  {visibleSelection?.rules.size && !catalogBulkSelected ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t("clear")}
                            disabled={busy}
                            onClick={clearDocumentSelection}
                          />
                        }
                      >
                        <XIcon className="size-4" />
                      </TooltipTrigger>
                      <TooltipContent>{t("clear")}</TooltipContent>
                    </Tooltip>
                  ) : null}
                  {!selectingForActivation ? (
                    <Button
                      size="sm"
                      disabled={!documentBuild?.rules.size || catalogBulkSelected || busy}
                      onClick={() => void previewSelection(activeDocument.documentId)}
                    >
                      {busy ? t("loading") : t("prepare")}
                      {busy ? (
                        <Spinner data-icon="inline-end" aria-hidden="true" />
                      ) : null}
                    </Button>
                  ) : (
                    // Why: Remove the "start from current ACTIVE rules" baseline button per UX request; keep direct activation of selected rules.
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={
                        !documentActivation?.rules.size ||
                        catalogBulkSelected ||
                        !ruleSetHistory.isSuccess ||
                        busy
                      }
                      onClick={() => openActivationReview(activeDocument.documentId)}
                    >
                      {t("activateSelectedAssessmentRules")}
                    </Button>
                  )}
                </div>
                <div className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                  <span className="mr-1">
                    {t("page")} {page}/
                    {Math.max(
                      1,
                      Math.ceil(
                        (rules.data?.total ?? 0) / (rules.data?.limit ?? 10),
                      ),
                    )}
                  </span>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={t("previous")}
                          disabled={page === 1 || rules.isFetching}
                          onClick={() => setPage((value) => value - 1)}
                        />
                      }
                    >
                      <ChevronLeftIcon className="size-4" />
                    </TooltipTrigger>
                    <TooltipContent>{t("previous")}</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={t("next")}
                          disabled={
                            !rules.data ||
                            page * rules.data.limit >= rules.data.total ||
                            rules.isFetching
                          }
                          onClick={() => setPage((value) => value + 1)}
                        />
                      }
                    >
                      <ChevronRightIcon className="size-4" />
                    </TooltipTrigger>
                    <TooltipContent>{t("next")}</TooltipContent>
                  </Tooltip>
                </div>
              </div>
              {catalogBulkSelected ? (
                <p className="border-b bg-primary/5 px-3 py-2 text-sm text-muted-foreground">
                  {t("allDocumentsSelectedHint")}
                </p>
              ) : null}
              {rules.isPending ? (
                <p className="p-4 text-sm text-muted-foreground" role="status">
                  <LoadingText text={t("loading")} />
                </p>
              ) : null}
              <ul className="divide-y">
                {rules.data?.items.map((rule) => (
                  <SelectableRuleRow
                    key={rule.id}
                    rule={rule}
                    batchResult={batchResults.get(rule.id)}
                    selectingForActivation={selectingForActivation}
                    selected={visibleSelection?.rules.has(rule.id) ?? false}
                    allDocumentsSelected={catalogBulkSelected}
                    busy={busy}
                    sourceDocumentTitle={activeDocument.title}
                    onToggle={(target) =>
                      selectingForActivation
                        ? toggleActivationRule(target)
                        : toggleRule(target.id)
                    }
                    onInspect={(ruleId, resultId) =>
                      setInspectedRule({ ruleId, resultId })
                    }
                  />
                ))}
              </ul>
              {rules.data?.items.length === 0 ? (
                <p className="p-4 text-sm text-muted-foreground" role="status">
                  {t("empty")}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/15 px-3 py-2 text-xs text-muted-foreground">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {rules.data ? (
                    <span role="status">
                      {t("total")}: <strong>{rules.data.total}</strong>
                    </span>
                  ) : null}
                  <span>{t("acrossPages")}</span>
                </div>
                <div className="flex items-center gap-1 tabular-nums">
                  <span className="mr-1">
                    {t("page")} {page}/
                    {Math.max(
                      1,
                      Math.ceil(
                        (rules.data?.total ?? 0) / (rules.data?.limit ?? 10),
                      ),
                    )}
                  </span>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("previous")}
                    disabled={page === 1 || rules.isFetching}
                    onClick={() => setPage((value) => value - 1)}
                  >
                    <ChevronLeftIcon className="size-4" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("next")}
                    disabled={
                      !rules.data ||
                      page * rules.data.limit >= rules.data.total ||
                      rules.isFetching
                    }
                    onClick={() => setPage((value) => value + 1)}
                  >
                    <ChevronRightIcon className="size-4" />
                  </Button>
                </div>
              </div>
            </div>
          </LegalRuleDocumentFilter>
        )
      ) : null}
      {/* One sticky summary for the active mode, visible whichever document tab is open. */}
      {activeDocument && catalogSelection.rules.size > 0 ? (
        <LegalRuleCatalogSelectionBar
          mode={workflowMode}
          count={catalogSelection.rules.size}
          disabled={busy || displayedCatalogRevision === undefined}
          canSubmit={catalogCanSubmit}
          onClear={() => clearCatalogSelection(selectingForActivation)}
          onSubmit={() =>
            selectingForActivation
              ? openActivationReview(null)
              : void previewSelection(null)
          }
        />
      ) : null}
      {batchId && (!scoped || catalogId) ? (
        <LegalRuleCatalogBatch
          key={batchId}
          batchId={batchId}
          expectedCatalogId={scoped ? catalogId : undefined}
          onInspect={(ruleId, resultId) =>
            setInspectedRule({ ruleId, resultId })
          }
          onBatch={showBatch}
        />
      ) : null}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-lg">
          {/* Tell the Admin that creation imports all eligible rules from the chosen version. */}
          <DialogHeader className="flex flex-col gap-1.5 border-b pb-4">
            <DialogTitle>{t("createCatalog")}</DialogTitle>
            <DialogDescription>
              {t("createCatalogDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="p-6">
            <LegalRuleCatalogCreateForm
              sourceId={sourceId ?? ""}
              sourceVersionName={sourceVersionName}
              onCreated={(id) => {
                setSelectedCatalogId(id);
                setCreateOpen(false);
                changeDocumentFilter(undefined);
                clearSelection();
              }}
            />
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="flex flex-col gap-1.5 border-b pb-4">
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <Trash2Icon className="size-5" />
              {t("deleteCatalogTitle")}
            </DialogTitle>
            <DialogDescription>
              {t("deleteCatalogDescription")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 p-6">
            {deleteMutation.isError ? (
              <Alert variant="destructive">
                <AlertDescription>
                  {t("deleteCatalogConflict")}
                </AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter className="flex flex-row justify-end gap-2 pt-2">
              <Button
                variant="outline"
                disabled={deleteMutation.isPending}
                onClick={() => setDeleteOpen(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                variant="destructive"
                disabled={deleteMutation.isPending}
                onClick={async () => {
                  if (!catalogId) return;
                  const res = await deleteMutation
                    .mutateAsync(catalogId)
                    .catch(() => null);
                  if (res) {
                    setDeleteOpen(false);
                    setSelectedCatalogId("");
                    changeDocumentFilter(undefined);
                    clearSelection();
                  }
                }}
              >
                {deleteMutation.isPending
                  ? t("loading")
                  : t("deleteCatalogConfirm")}
                {deleteMutation.isPending ? (
                  <Spinner data-icon="inline-end" aria-hidden="true" />
                ) : null}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
      {/* Manual rule creation/editing dialog removed; rules come from source document selection or JSON import. */}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader className="flex flex-col gap-1.5 border-b pb-4">
            <DialogTitle>{t("confirm")}</DialogTitle>
            {/* Visually hide DialogDescription while preserving accessible dialog semantics. */}
            <DialogDescription className="sr-only">
              {t("confirm")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 p-6">
            <p>
              {t("confirmCount")}: <strong>{snapshot?.selectedCount}</strong>
            </p>
            <p className="text-sm text-muted-foreground">
              {scoped ? sourceVersionName : currentCatalog?.version}
            </p>
            <div className="rounded-lg border bg-muted/20 p-3 text-sm">
              <p className="font-medium">{t("confirmScope")}</p>
              {snapshot ? (
                <p className="mt-1 text-muted-foreground">
                  {snapshot.scope.mode === MODES.ALL_MATCHING
                    ? t("selectAll")
                    : t("selected")}
                </p>
              ) : null}
              {snapshot?.scope.filters.search ? (
                <p className="text-muted-foreground wrap-break-word">
                  {t("search")}: {snapshot.scope.filters.search}
                </p>
              ) : null}
              {/* Show the acknowledged file scope even when the list is now browsing another file. */}
              {snapshotDocumentId ? (
                <p className="text-muted-foreground wrap-break-word">
                  {t("filterBySourceFile")}:{" "}
                  {snapshotDocument
                    ? formatLegalDocumentTitle(snapshotDocument.title)
                    : snapshotDocumentId}
                </p>
              ) : <p className="text-muted-foreground">{t("catalogWideActions")}</p>}
            </div>
            {submit.isError ? (
              <Alert variant="destructive">
                <AlertDescription>{t("error")}</AlertDescription>
              </Alert>
            ) : null}
          </div>
          <DialogFooter className="px-6 pb-6">
            <Button
              variant="outline"
              disabled={submit.isPending}
              onClick={() => setConfirming(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              disabled={submit.isPending || !snapshot?.selectedCount}
              onClick={() => void confirmSelection()}
            >
              {submit.isPending ? t("loading") : t("confirm")}
              {submit.isPending ? (
                <Spinner data-icon="inline-end" aria-hidden="true" />
              ) : null}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={activationConfirming}
        onOpenChange={(open) => {
          // Closing the dialog by any route drops the tick so reopening starts unacknowledged.
          if (!open) removalGuard.resetAcknowledgement();
          setActivationConfirming(open);
        }}
      >
        <DialogContent className="sm:max-w-xl">
          <DialogHeader className="border-b px-6 py-4">
            <DialogTitle>{t("activateConfirmTitle")}</DialogTitle>
            <DialogDescription>
              {workflowActivationSnapshot?.documentId
                ? formatLegalDocumentTitle(
                    sourceDocuments.find((document) =>
                      document.documentId === workflowActivationSnapshot.documentId
                    )?.title ?? workflowActivationSnapshot.documentId,
                  )
                : t("catalogWideActions")}
            </DialogDescription>
          </DialogHeader>
          {/* Why: Show only the server change preview and removal warning inside the confirmation dialog to avoid duplicate count strips. */}
          <div className="max-h-96 space-y-4 overflow-y-auto p-6">
            <ActivationChangePreview
              isPending={removalGuard.preview.isPending}
              isError={removalGuard.preview.isError}
              data={removalGuard.preview.data}
              acknowledged={removalGuard.acknowledged}
              onAcknowledgedChange={removalGuard.setAcknowledged}
            />
            {workflowActivationDrifted ? (
              <Alert variant="destructive">
                <AlertDescription>
                  {t("workflowStaleActivationNotice")}
                </AlertDescription>
              </Alert>
            ) : null}
            {activate.isError || ruleSetHistory.isError ? (
              <Alert variant="destructive">
                <AlertDescription>
                  {activate.isError
                    ? resolveActivationFailureMessage(
                        activate.error,
                        t("error"),
                      )
                    : t("error")}
                </AlertDescription>
              </Alert>
            ) : null}
          </div>
          <DialogFooter className="flex-row justify-end gap-2 border-t px-6 py-4">
            <Button
              variant="outline"
              disabled={activate.isPending}
              onClick={() => {
                setActivationConfirming(false);
                setWorkflowActivationSnapshot(null);
                removalGuard.resetAcknowledgement();
              }}
            >
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={
                !workflowActivationSnapshot?.items.length ||
                workflowActivationDrifted ||
                !ruleSetHistory.isSuccess ||
                !removalGuard.canConfirm ||
                activate.isPending
              }
              onClick={() => void confirmActivation()}
            >
              {activate.isPending
                ? t("activating")
                : t("activateSelectedAssessmentRules")}
              {activate.isPending ? (
                <Spinner data-icon="inline-end" aria-hidden="true" />
              ) : null}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {carryForwardOpen && catalogId ? (
        <LegalRuleCarryForwardDialog
          open={carryForwardOpen}
          onOpenChange={setCarryForwardOpen}
          catalogId={catalogId}
          // Rules can only come from another catalog; the server decides whether the pairing is allowed.
          baseOptions={(catalogs.data ?? [])
            .filter((catalog) => catalog.id !== catalogId)
            .map((catalog) => ({ value: catalog.id, label: catalog.version }))}
        />
      ) : null}
      {importOpen && catalogId && rules.data ? (
        <AssessmentRuleImportDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          catalogId={catalogId}
          catalogRevision={rules.data.catalogRevision}
          legalSourceVersionId={currentCatalog?.legalSourceVersionId ?? null}
          activeRuleSetVersion={currentActiveRuleSet?.version ?? null}
          activeRuleSetCount={currentActiveRuleSet?.assessmentRuleCount ?? null}
        />
      ) : null}
    </section>
  );
}
