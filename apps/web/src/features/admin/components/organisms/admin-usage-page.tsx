"use client";
import Link from "next/link";
import { useUsageAlertOverview } from "@/lib/api/admin-usage-alert-queries";
import { useAdminUsageNavigation } from "../../hooks/use-admin-usage-navigation";
import { AdminUsageAlerts } from "../molecules/admin-usage-alerts";
import { USAGE_MODEL_GROUPS } from "../../config/admin-usage.config";
import { useState } from "react";
import {
  RefreshCwIcon,
  SlidersHorizontalIcon,
  SettingsIcon,
} from "lucide-react";
import { ActionButton } from "@/components/molecules/action-button";
import { LoadingText } from "@/components/atoms/loading-text";
import {
  adminUsageQuerySchema,
  USAGE_ANALYTICS_DIMENSIONS,
  USAGE_ALERT_KINDS,
  type AdminUsageQuery,
} from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import { useAdminUsageQuery } from "@/lib/api/admin-usage-queries";
import { Button } from "@/components/ui/button";
import { AdminUsageAssessmentChip } from "../molecules/admin-usage-assessment-chip";
import { AdminUsageFiltersForm } from "../molecules/admin-usage-filters";
import { AdminUsageMetrics } from "../molecules/admin-usage-metrics";
import { AdminUsageInvocations } from "./admin-usage-invocations";
import { AdminPagination } from "../molecules/admin-pagination";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogBody,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  USAGE_DASHBOARD_TABS,
  USAGE_PERIODS,
} from "../../config/admin-usage.config";
import { rankUsage, usagePeriod } from "../../utils/admin-usage-charts";
import {
  AdminUsageTrend,
  AdminUsageMetricSwitch,
} from "../molecules/admin-usage-chart";
import { AdminUsageTopUsers } from "../molecules/admin-usage-top-users";
import { AdminUsageRanking } from "./admin-usage-ranking";
import {
  failedUsageQuery,
  usageWarnings,
} from "../../utils/admin-usage-alerts";
import { toUsageQuery } from "../../schemas/admin-usage.schema";
/**
 * Business purpose: Present filtered usage reports with independent daily operational warnings.
 * Business rules:
 * - Daily policy never derives from filtered account/model aggregates; authorization remains server-owned.
 * Execution flow: 1. Load report and daily warning overview. 2. Render scoped metrics and charts. 3. Delegate explicit filter actions.
 * Failure cases:
 * - Report or warning query failures remain visible through existing error states; missing warning data never creates a healthy claim.
 * Side effects:
 * - Authenticated read queries and local navigation only; no provider calls or billing mutations.
 */
export function AdminUsagePage() {
  const [query, setQuery] = useState<AdminUsageQuery>(() =>
    usagePeriod(adminUsageQuerySchema.parse({}), 7),
  );
  const { tab, setTab, metric, setMetric, modelGroup, setModelGroup } =
    useAdminUsageNavigation();
  // Reuse the same cached daily overview as the banner, without issuing a separate policy write.
  const dailyAlerts = useUsageAlertOverview();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [period, setPeriod] = useState<number | null>(7);
  const { data, isLoading, isFetching, isError, refetch } =
    useAdminUsageQuery(query);
  const m = (key: string) =>
    resolveAppMessage(`pages.admin.usage.${key}` as MessageKey);
  const selectedAssessmentName = data?.breakdowns.find((row) => row.dimension === USAGE_ANALYTICS_DIMENSIONS.ASSESSMENT && row.key === query.assessmentId)?.label
    ?? data?.items.find((item) => item.assessmentId === query.assessmentId)?.assessmentName
    ?? m("assessmentUnavailable");
  /**
   * Business purpose: Remove only the selected assessment from the usage report.
   * Business rules:
   * - Date, user, model and status filters remain unchanged; pagination restarts at page one.
   * Execution flow: 1. Copy current scope. 2. Clear the assessment key. 3. Reload the first page through the existing query hook.
   * Failure cases:
   * - An absent assessment remains unfiltered; API authorization is unchanged.
   * Side effects:
   * - Updates local query state and triggers an authenticated read; never mutates billing records.
   */
  function clearAssessmentScope() {
    setQuery((current) => ({ ...current, assessmentId: undefined, page: 1 }));
  }
  /**
   * Business purpose: Investigate physical failures from the error-rate metric with the correct warning scope.
   * Business rules:
   * - Active daily warnings use the server-owned UTC day and clear unrelated report filters.
   * - Without a daily warning, investigate failures within the current filtered report.
   * Execution flow: 1. Select warning or report scope. 2. Reset query and pagination. 3. Open History and close filters.
   * Failure cases:
   * - Unavailable daily telemetry cannot supply a fabricated day; the current report scope remains usable.
   * Side effects:
   * - Updates local report query and tab only, causing the existing authenticated analytics read to refresh.
   */
  function viewErrors() {
    const daily = !dailyAlerts.isError ? dailyAlerts.data : undefined;
    const dailyWarning =
      daily &&
      usageWarnings(daily.settings, daily.today).includes(
        USAGE_ALERT_KINDS.errors,
      );
    setQuery(
      failedUsageQuery(
        query,
        dailyWarning ? { from: daily.from, to: daily.to } : undefined,
      ),
    );
    if (dailyWarning) setPeriod(null);
    setFiltersOpen(false);
    setTab(USAGE_DASHBOARD_TABS.history);
  }

  /**
   * Business purpose: Drill from a ranked chart into matching physical invocation history.
   * Business rules:
   * - Resolve account email from server aggregates and preserve date filters; unavailable accounts retain only an internal owner scope.
   * Execution flow: 1. Add model or user scope. 2. Reset pagination. 3. Open history.
   * Failure cases:
   * - Platform groups have no user ID and cannot be passed as a fabricated user filter.
   * Side effects:
   * - Updates the report query and active tab only.
   */
  function drillUser(key: string) {
    if (key === "PLATFORM") return;
    const label = data?.breakdowns.find(
      (row) =>
        row.dimension === USAGE_ANALYTICS_DIMENSIONS.USER && row.key === key,
    )?.label;
    const email = label?.includes("@") ? label.toLowerCase() : undefined;
    setQuery((current) => ({
      ...current,
      userEmail: email,
      userId: email ? undefined : key,
      page: 1,
    }));
    setTab(USAGE_DASHBOARD_TABS.history);
  }

  /**
   * Business purpose: Drill from agent, provider, feature or assessment aggregates to matching request history.
   * Business rules:
   * - Recorded agent roles map only to agentRole; other canonical dimensions select their own allowlisted query fields; unknown groups do not create invented scopes.
   * Execution flow: 1. Map dimension to a query field. 2. Preserve date/user filters. 3. Reset page and open history.
   * Failure cases:
   * - Unattributed groups cannot be scoped through a fabricated identifier.
   * Side effects:
   * - Changes the report query and active tab only.
   */
  function drillGroup(key: string, dimension: string) {
    // User ranking uses the existing email-backed owner drilldown, never the model filter.
    if (dimension === USAGE_ANALYTICS_DIMENSIONS.USER) {
      drillUser(key);
      return;
    }
    const field =
      dimension === USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE
        ? "agentRole"
        : dimension === USAGE_ANALYTICS_DIMENSIONS.PROVIDER
          ? "provider"
          : dimension === USAGE_ANALYTICS_DIMENSIONS.FEATURE
            ? "operationType"
            : dimension === USAGE_ANALYTICS_DIMENSIONS.ASSESSMENT
              ? "assessmentId"
              : "model";
    setQuery((current) => ({ ...current, [field]: key, page: 1 }));
    setTab(USAGE_DASHBOARD_TABS.history);
  }
  return (
    <div className="space-y-6" data-testid="admin-usage-page">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div>
          <h1 className="text-3xl font-semibold">{m("title")}</h1>
        </div>
        {/* Keep primary tools equal in height with visible labels and consistent icon spacing. */}
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/admin/usage/settings"
            className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-border px-3 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            aria-label={m("alertSettings")}
          >
            <SettingsIcon className="size-4" aria-hidden="true" />
            {m("alertSettings")}
          </Link>
          {query.assessmentId ? <AdminUsageAssessmentChip name={selectedAssessmentName} onClear={clearAssessmentScope} /> : null}
          <Dialog open={filtersOpen} onOpenChange={setFiltersOpen}>
            <DialogTrigger
              render={<Button type="button" variant="outline" className="h-10 gap-2" />}
            >
              <SlidersHorizontalIcon className="size-4" aria-hidden="true" />
              {resolveAppMessage("pages.admin.actions.usageFilters")}
            </DialogTrigger>
            {/* A portal overlays the dashboard instead of inserting filter fields into page flow. */}
            <DialogContent
              closeLabel={m("close")}
              aria-describedby={undefined}
              className="max-h-[min(90dvh,48rem)] max-w-3xl"
            >
              <DialogHeader>
                <DialogTitle>
                  {resolveAppMessage("pages.admin.actions.usageFilters")}
                </DialogTitle>
              </DialogHeader>
              <DialogBody className="min-h-0 overflow-hidden p-0">
                <AdminUsageFiltersForm
                  query={query}
                  providers={data?.breakdowns.filter((row) => row.dimension === USAGE_ANALYTICS_DIMENSIONS.PROVIDER).map((row) => row.key)}
                  models={data?.breakdowns.filter((row) => row.dimension === USAGE_ANALYTICS_DIMENSIONS.MODEL).map((row) => row.key)}
                  assessments={data?.breakdowns.filter(
                    (row) =>
                      row.dimension === USAGE_ANALYTICS_DIMENSIONS.ASSESSMENT,
                  )}
                  emails={data?.breakdowns
                    .filter(
                      (row) =>
                        row.dimension === USAGE_ANALYTICS_DIMENSIONS.USER &&
                        row.label?.includes("@"),
                    )
                    .map((row) => row.label!)}
                  onApply={(filters) => {
                    setPeriod(null);
                    setQuery(
                      adminUsageQuerySchema.parse(toUsageQuery(filters)),
                    );
                    setFiltersOpen(false);
                  }}
                />
              </DialogBody>
            </DialogContent>
          </Dialog>
          <ActionButton
            icon={RefreshCwIcon}
            className="h-10"
            variant="outline"
            busy={isFetching}
            busyLabel={resolveAppMessage("pages.admin.actions.refreshing")}
            onClick={() => void refetch()}
          >
            {resolveAppMessage("pages.admin.aiConfiguration.reload")}
          </ActionButton>
        </div>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {USAGE_PERIODS.map((days) => (
            <Button
              key={days}
              variant={period === days ? "secondary" : "outline"}
              aria-pressed={period === days}
              onClick={() => {
                setPeriod(days);
                setQuery(usagePeriod(query, days));
              }}
            >
              {m(`period${days}`)}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {(query.from ?? data?.from)?.slice(0, 10)} —{" "}
            {(query.to ?? data?.to)?.slice(0, 10)} · UTC
          </span>
          {/* Visible cohort scope explains changes in totals without changing stored billing. */}
          {query.userEmailDomain ? <span className="text-sm font-medium">{m("userEmailDomain")}: {query.userEmailDomain}</span> : null}
          {query.userId ||
          query.userEmail ||
          query.userEmailDomain ||
          query.runId ||
          query.model ||
          query.provider ||
          query.operationType ||
          query.agentRole ||
          query.assessmentId ||
          query.attemptStatus ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setQuery((current) => ({
                  ...current,
                  userId: undefined,
                  userEmail: undefined,
                  userEmailDomain: undefined,
                  runId: undefined,
                  model: undefined,
                  provider: undefined,
                  operationType: undefined,
                  agentRole: undefined,
                  assessmentId: undefined,
                  attemptStatus: undefined,
                  page: 1,
                }))
              }
            >
              {m("clearScope")}
            </Button>
          ) : null}
        </div>
      </div>
      <AdminUsageAlerts />
      {isLoading ? (
        <p role="status">
          <LoadingText text={m("loading")} />
        </p>
      ) : null}
      {isError ? (
        <div role="alert">
          <p>{m("error")}</p>
          <Button onClick={() => void refetch()}>{m("retry")}</Button>
        </div>
      ) : null}
      {data && !isError ? (
        <>
          <Tabs value={tab} onValueChange={(value) => setTab(String(value))}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <TabsList className="w-auto max-w-full">
                {Object.entries(USAGE_DASHBOARD_TABS).map(([key, value]) => (
                  <TabsTrigger key={value} value={value}>
                    {m(`tab${key}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
              {tab !== USAGE_DASHBOARD_TABS.history ? (
                <AdminUsageMetricSwitch metric={metric} onChange={setMetric} />
              ) : null}
            </div>
            <TabsContent
              value={USAGE_DASHBOARD_TABS.overview}
              className="space-y-4"
            >
              <AdminUsageMetrics
                summary={data.summary}
                onViewErrors={viewErrors}
                alerts={dailyAlerts.isError ? undefined : dailyAlerts.data}
              />
              {/* The overview compares system usage with its top consumers in one desktop row; model analysis stays in its own tab. */}
              <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
                <AdminUsageTrend report={data} metric={metric} />
                <AdminUsageTopUsers
                  title={m("topUsers")}
                  rows={rankUsage(
                    data.breakdowns,
                    USAGE_ANALYTICS_DIMENSIONS.USER,
                    metric,
                    5,
                  )}
                  metric={metric}
                  onSelect={drillUser}
                />
              </div>
            </TabsContent>
            <TabsContent
              value={USAGE_DASHBOARD_TABS.models}
              className="space-y-4"
            >
              <label className="flex items-center gap-3 text-sm">
                <span>{m("groupBy")}</span>
                <select
                  aria-label={m("groupBy")}
                  value={modelGroup}
                  onChange={(event) => setModelGroup(event.target.value)}
                  className="min-h-10 rounded-md border border-input bg-background px-3"
                >
                  {USAGE_MODEL_GROUPS.map((group) => (
                    <option key={group} value={group}>
                      {m(group)}
                    </option>
                  ))}
                </select>
              </label>
              <AdminUsageRanking
                key={`${modelGroup}-${query.from}-${query.to}-${metric}`}
                rows={data.breakdowns}
                dimension={modelGroup}
                metric={metric}
                title={m(
                  modelGroup === USAGE_ANALYTICS_DIMENSIONS.USER
                    ? "topUsers"
                    : modelGroup === USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE
                      ? "topAgents"
                      : modelGroup === USAGE_ANALYTICS_DIMENSIONS.PROVIDER
                        ? "topProviders"
                        : modelGroup === USAGE_ANALYTICS_DIMENSIONS.FEATURE
                          ? "topFeatures"
                          : "topModels",
                )}
                onSelect={(key) => drillGroup(key, modelGroup)}
              />
            </TabsContent>
            <TabsContent value={USAGE_DASHBOARD_TABS.history}>
              <AdminUsageInvocations items={data.items} />
              <AdminPagination
                page={data.page}
                totalPages={Math.max(
                  1,
                  Math.ceil(data.totalCount / data.pageSize),
                )}
                onPageChange={(page) => setQuery({ ...query, page })}
                disabled={isFetching}
              />
            </TabsContent>
          </Tabs>
        </>
      ) : null}
    </div>
  );
}
