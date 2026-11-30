"use client";
import { useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Search } from "lucide-react";
import { zodResolver } from "@hookform/resolvers/zod";
import { FormProvider, useForm, useWatch } from "react-hook-form";
import {
  ASSESSMENT_AUDIT_MODES,
  AUTHORED_LOCALIZATION_CODES,
  AUTHORED_LOCALIZATION_READINESS_STATES,
  RULE_AUDIT_PROGRESS_STATES,
  RULE_AUDIT_SCOPE_MODES,
  RULE_AUDIT_STATUSES,
  ruleAuditExportMetadataSchema,
} from "@lcsp/contracts/assessment-domain";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  useRetryRuleAudit,
  useRuleAuditCatalogQuery,
  useRuleAuditRequestQuery,
  useSubmitRuleAudit,
} from "@/lib/api/rule-audit-queries";
import { apiValidated } from "@/lib/api/api-request";
import {
  ruleAuditSelectionSchema,
  type RuleAuditSelection,
} from "../../schemas/rule-audit-selection.schema";
import { copy } from "../../utils/conversation-copy";
import { AuditProgressPanel } from "../molecules/audit-progress-panel";
import { RuleAuditOption } from "../molecules/rule-audit-option";
import { RuleAuditGroup } from "../molecules/rule-audit-group";
import { AssessmentDiscoveryOverview } from "./assessment-discovery-overview";

/**
 * Business purpose: Let the customer explicitly choose a frozen rule scope in the assessment conversation.
 * Business rules: No rule is preselected; zero cannot start; Audit all is a separate deliberate action.
 * Execution flow:
 * 1. Load every pinned catalog page and current request progress.
 * 2. Collect explicitly chosen IDs, optionally populate them from fully loaded candidate suggestions, and submit exact versions/pins.
 * 3. Show durable per-rule progress and navigate to the accepted decision turn.
 * Failure cases: Catalog or submit errors retain the selection without inventing a result.
 * Side effects: Sends one idempotent audit request and scrolls to a persisted result on demand.
 */
export function RuleAuditPicker({
  assessmentId,
  paused = false,
  runtimeControls,
}: {
  assessmentId: string;
  paused?: boolean;
  runtimeControls?: ReactNode;
}) {
  const catalog = useRuleAuditCatalogQuery(assessmentId);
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
  const selectedIds =
    useWatch({ control: form.control, name: "selectedRuleIds" }) ?? [];
  const [search, setSearch] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);
  const selectionRef = useRef<HTMLFormElement | null>(null);
  const discoveryRef = useRef<HTMLDivElement | null>(null);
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
  const filtered = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    return term
      ? rules.filter((rule) =>
          [
            rule.concept,
            rule.summary,
            rule.assessmentRuleId,
            ...(data?.groups
              .filter((group) => group.ruleIds.includes(rule.assessmentRuleId))
              .flatMap((group) => [
                group.nameEn,
                group.nameVi,
                group.descriptionEn,
                group.descriptionVi,
              ]) ?? []),
            ...rule.legalRequirements.map((requirement) => requirement.title),
          ].some((value) => value.toLocaleLowerCase().includes(term)),
        )
      : rules;
  }, [rules, search, data]);
  if (catalog.isPending)
    return <p role="status">{copy("ruleAudit.loading")}</p>;
  if (
    catalog.isError &&
    catalog.error instanceof Error &&
    catalog.error.message === AUTHORED_LOCALIZATION_CODES.INCOMPLETE
  )
    return (
      <section
        className="mx-auto w-full max-w-3xl"
        aria-label={copy("ruleAudit.title")}
        data-slot="rule-audit-picker"
      >
        <Card>
          <CardHeader className="gap-2 pb-4">
            <CardTitle className="text-lg">
              <h2>{copy("ruleAudit.title")}</h2>
            </CardTitle>
            <CardDescription>{copy("ruleAudit.description")}</CardDescription>
          </CardHeader>
          <CardContent>
            <Alert>
              <AlertDescription>
                {copy("ruleAudit.localizationReviewRequired")}
              </AlertDescription>
            </Alert>
          </CardContent>
        </Card>
      </section>
    );
  if (
    catalog.isError ||
    !data ||
    data.auditMode !== ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED
  )
    return null;
  const canStart =
    data.total > 0 &&
    data.excludedRuleCount === 0 &&
    data.localizationState === AUTHORED_LOCALIZATION_READINESS_STATES.READY &&
    (!data.latestRequestId ||
      data.latestRequestStatus === RULE_AUDIT_STATUSES.COMPLETED);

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
      replay.current = null;
      form.reset({ selectedRuleIds: [] });
    } catch {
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
   * 2. Navigate to the owner-scoped download for the returned export identity.
   * Failure cases: A rejected or empty export displays an error without claiming a full report.
   * Side effects: Creates one partial export and starts a browser download.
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
      window.location.assign(
        `/api/assessments/${encodeURIComponent(assessmentId)}/rule-audits/${encodeURIComponent(latest.requestId)}/exports/${encodeURIComponent(result.exportId)}/download`,
      );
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
    if (!latest) return;
    retryKey.current ??= crypto.randomUUID();
    try {
      await retry.mutateAsync({
        requestId: latest.requestId,
        idempotencyKey: retryKey.current,
      });
      retryKey.current = null;
    } catch {
      // Keep the retry identity until the API acknowledges it.
    }
  }

  return (
    <section
      className="mx-auto w-full max-w-3xl"
      aria-label={copy("ruleAudit.title")}
      data-slot="rule-audit-picker"
    >
      <Card>
        <CardHeader className="gap-2 pb-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <CardTitle className="text-lg">
                <h2>{copy("ruleAudit.title")}</h2>
              </CardTitle>
              <CardDescription>{copy("ruleAudit.description")}</CardDescription>
              <p className="text-xs text-muted-foreground">
                {copy("ruleAudit.discovery.existingFindingsPreserved")}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                discoveryRef.current?.scrollIntoView({
                  behavior: "smooth",
                  block: "start",
                })
              }
            >
              {copy("ruleAudit.discovery.reviewDiscovery")}
            </Button>
          </div>
        </CardHeader>
        <CardContent ref={discoveryRef} className="pb-0">
          <AssessmentDiscoveryOverview
            assessmentId={assessmentId}
            rules={rules}
            canDiscover={!data.latestRequestId}
            canChooseCandidates={canStart}
            onChooseCandidates={(assessmentRuleIds, { merge }) => {
              const eligible = new Set(
                rules
                  .filter(
                    (rule) =>
                      rule.progress !== RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
                  )
                  .map((rule) => rule.assessmentRuleId),
              );
              // Suggestions of one repository are added to what the customer already chose from another.
              const chosen = merge
                ? [...form.getValues("selectedRuleIds"), ...assessmentRuleIds]
                : assessmentRuleIds;
              form.setValue(
                "selectedRuleIds",
                [...new Set(chosen)].filter((id) => eligible.has(id)),
                { shouldDirty: true, shouldValidate: true },
              );
            }}
            onContinueToRuleSelection={() =>
              selectionRef.current?.scrollIntoView({
                behavior: "smooth",
                block: "start",
              })
            }
          />
        </CardContent>
        {latest ? (
          <CardContent className="pb-0">
            <div
              className="flex flex-wrap items-center gap-2 text-sm"
              role="status"
            >
              <span>
                {copy("ruleAudit.resultsCount", {
                  ready: latest.ready,
                  requested: latest.requested,
                })}{" "}
                ·{" "}
                {copy("ruleAudit.notRequested", { count: latest.notRequested })}
              </span>
              {latest.status === RULE_AUDIT_STATUSES.FAILED ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={retry.isPending}
                  onClick={() => void retryCurrent()}
                >
                  {copy("ruleAudit.retry")}
                </Button>
              ) : null}
              {retry.isError ? (
                <Alert variant="destructive" className="py-2">
                  <AlertDescription>
                    {copy("ruleAudit.retryFailed")}
                  </AlertDescription>
                </Alert>
              ) : null}
              {latest.ready > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={exporting}
                  onClick={() => void downloadPartial()}
                >
                  {copy(
                    exporting
                      ? "ruleAudit.exporting"
                      : "ruleAudit.exportPartial",
                  )}
                </Button>
              ) : null}
              {exportFailed ? (
                <Alert variant="destructive" className="py-2">
                  <AlertDescription>
                    {copy("ruleAudit.exportFailed")}
                  </AlertDescription>
                </Alert>
              ) : null}
            </div>
          </CardContent>
        ) : null}
        <CardContent>
          {data.localizationFallback ? (
            <Alert role="status">
              <AlertDescription>
                {copy("localizationFallback")}
              </AlertDescription>
            </Alert>
          ) : null}
          {data.excludedRuleCount > 0 ? (
            <Alert>
              <AlertDescription>
                {copy("ruleAudit.groupingReviewRequired")}
              </AlertDescription>
            </Alert>
          ) : null}
          {data.localizationState &&
          data.localizationState !==
            AUTHORED_LOCALIZATION_READINESS_STATES.READY ? (
            <Alert>
              <AlertDescription>
                {copy(
                  data.localizationState ===
                    AUTHORED_LOCALIZATION_READINESS_STATES.FAILED
                    ? "ruleAudit.localizationFailed"
                    : data.localizationState ===
                        AUTHORED_LOCALIZATION_READINESS_STATES.REVIEW_REQUIRED
                      ? "ruleAudit.localizationReviewRequired"
                      : "ruleAudit.localizationPending",
                )}
              </AlertDescription>
            </Alert>
          ) : null}
          <FormProvider {...form}>
            <form
              ref={selectionRef}
              onSubmit={handleSelectionSubmit}
              className="mt-1 space-y-4"
            >
              <div className="relative">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  aria-label={copy("ruleAudit.search")}
                  placeholder={copy("ruleAudit.search")}
                  className="h-10 rounded-lg pl-9"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="mr-auto text-sm font-medium">
                  {copy("ruleAudit.selectedCount", {
                    selected: selectedIds.length,
                    total: data.total,
                  })}
                  {data.groups.length > 0
                    ? " · " +
                      copy("ruleAudit.selectedGroups", {
                        count: data.groups.filter((group) =>
                          group.ruleIds.some((id) => selectedIds.includes(id)),
                        ).length,
                        total: data.groups.length,
                      })
                    : null}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-lg"
                  disabled={!canStart}
                  onClick={() =>
                    form.setValue(
                      "selectedRuleIds",
                      rules
                        .filter(
                          (rule) =>
                            rule.progress !==
                            RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
                        )
                        .map((rule) => rule.assessmentRuleId),
                    )
                  }
                >
                  {copy("ruleAudit.selectAll")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="rounded-lg"
                  disabled={!canStart || selectedIds.length === 0}
                  onClick={() => form.setValue("selectedRuleIds", [])}
                >
                  {copy("ruleAudit.clearAll")}
                </Button>
              </div>
              {latest && latest.rules.length > 0 ? (
                <AuditProgressPanel
                  items={latest.rules.map((item) => {
                    const catalogRule = rules.find(
                      (rule) => rule.assessmentRuleId === item.assessmentRuleId,
                    );
                    return {
                      assessmentRuleId: item.assessmentRuleId,
                      concept:
                        catalogRule?.concept ??
                        copy("decision.missingRuleTitle"),
                      progress: item.progress,
                      decisionId: item.decisionId,
                    };
                  })}
                  retrying={retry.isPending}
                  paused={paused}
                  runtimeControls={runtimeControls}
                  onViewResult={(decisionId) =>
                    document
                      .getElementById(`decision-${decisionId}`)
                      ?.scrollIntoView({
                        behavior: "smooth",
                        block: "center",
                      })
                  }
                />
              ) : null}
              <ul
                className="max-h-72 space-y-2 overflow-y-auto rounded-xl border bg-muted/20 p-2 sm:max-h-96"
                aria-label={copy("ruleAudit.title")}
              >
                {data.groups.length > 0
                  ? data.groups.map((group) => (
                      <RuleAuditGroup
                        key={group.groupId}
                        group={group}
                        rules={rules}
                        visibleRuleIds={
                          new Set(filtered.map((rule) => rule.assessmentRuleId))
                        }
                        canStart={canStart}
                        onView={(decisionId) =>
                          document
                            .getElementById(`decision-${decisionId}`)
                            ?.scrollIntoView({
                              behavior: "smooth",
                              block: "center",
                            })
                        }
                      />
                    ))
                  : filtered.map((rule) => (
                      <RuleAuditOption
                        key={rule.assessmentRuleId}
                        rule={rule}
                        onView={(decisionId) =>
                          document
                            .getElementById(`decision-${decisionId}`)
                            ?.scrollIntoView({
                              behavior: "smooth",
                              block: "center",
                            })
                        }
                      />
                    ))}
              </ul>
              {canStart ? (
                <div className="flex flex-wrap gap-2 border-t pt-4">
                  <Button
                    type="submit"
                    className="rounded-lg"
                    disabled={selectedIds.length === 0 || submit.isPending}
                  >
                    {copy("ruleAudit.auditSelected")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="rounded-lg"
                    disabled={submit.isPending}
                    onClick={() =>
                      void start(RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET, [])
                    }
                  >
                    {copy("ruleAudit.auditAll")}
                  </Button>
                </div>
              ) : null}
              {submit.isError ? (
                <Alert variant="destructive">
                  <AlertDescription>
                    {copy("ruleAudit.submitFailed")}
                  </AlertDescription>
                </Alert>
              ) : null}
            </form>
          </FormProvider>
        </CardContent>
      </Card>
    </section>
  );
}
