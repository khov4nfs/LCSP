"use client";

import type { UsageWarningProps } from "../../types/admin-usage.types";
import type { UsageInvocation } from "../../types/admin-usage.types";
import { AdminUsageInvocations } from "./admin-usage-invocations";
import { AdminUsageMetrics } from "../molecules/admin-usage-metrics";
import { useState } from "react";
import {
  USAGE_ANALYTICS_DIMENSIONS,
  MODEL_ATTEMPT_STATUSES,
  type AdminUsageAnalytics,
} from "@lcsp/contracts/billing";
import { Button } from "@/components/ui/button";
import {
  USAGE_PERIODS,
  USAGE_CHART_METRICS,
  USAGE_MODEL_GROUPS,
} from "../../config/admin-usage.config";
import { rankUsage } from "../../utils/admin-usage-charts";
import { AdminUsageTrend, usageMessage } from "../molecules/admin-usage-chart";
import { AdminUsageTopUsers } from "../molecules/admin-usage-top-users";
import { AdminUsageRanking } from "./admin-usage-ranking";

/**
 * Business purpose: Preview seeded usage charts locally without generating provider usage or wallet transactions.
 * Business rules:
 * - Reports are explicit mock assets; this component is exposed only by the development-only preview route.
 * Execution flow: 1. Select a sample window. 2. Render the production line and ranking components against that report.
 * Failure cases:
 * - Absent sample reports render no charts; no production dataset is substituted.
 * Side effects:
 * - Changes local preview selection only; no HTTP mutations or provider calls.
 */
export function AdminUsagePreview({
  reports,
  alerts,
  failures = [],
}: {
  reports: AdminUsageAnalytics[];
  alerts?: UsageWarningProps & Pick<AdminUsageAnalytics, "from" | "to">;
  failures?: UsageInvocation[];
}) {
  const [showErrors, setShowErrors] = useState(false);
  const [selected, setSelected] = useState<number>(7);
  const [user, setUser] = useState<string | null>(null);
  const [dimension, setDimension] = useState<string>(USAGE_ANALYTICS_DIMENSIONS.MODEL);
  // Match by reporting duration so adding a seeded period cannot mislabel another report.
  const report = reports.find(
    (sample) =>
      Math.ceil(
        (Date.parse(sample.to) - Date.parse(sample.from)) / 86400000,
      ) === selected,
  );
  return (
    <main className="mx-auto max-w-7xl space-y-6 p-6">
      <h1 className="text-2xl font-semibold">
        {usageMessage("samplePreview")}
      </h1>
      {alerts ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            {usageMessage("sampleErrorScenario")}
          </p>
          <AdminUsageMetrics
            summary={alerts.today}
            alerts={alerts}
            onViewErrors={() => setShowErrors(true)}
          />
        </div>
      ) : null}
      {showErrors ? (
        <section className="space-y-3">
          <header className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">
              {usageMessage("viewFailedCalls")}
            </h2>
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowErrors(false)}
            >
              {usageMessage("taboverview")}
            </Button>
          </header>
          <p className="text-sm text-muted-foreground">
            {alerts
              ? `${alerts.from.slice(0, 10)} · UTC`
              : null}{" "}
            · {failures.length} {usageMessage(MODEL_ATTEMPT_STATUSES.FAILED)}
          </p>
          <AdminUsageInvocations items={failures} />
        </section>
      ) : (
        <>
          <div className="flex gap-2">
            {USAGE_PERIODS.map((days) => (
              <Button
                key={days}
                variant={selected === days ? "secondary" : "outline"}
                onClick={() => setSelected(days)}
                aria-pressed={selected === days}
              >
                {usageMessage(`period${days}`)}
              </Button>
            ))}
          </div>
          {report ? (
            <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
              <AdminUsageTrend report={report} />
              <AdminUsageTopUsers
                rows={rankUsage(
                  report.breakdowns,
                  USAGE_ANALYTICS_DIMENSIONS.USER,
                  USAGE_CHART_METRICS.tokens,
                  5,
                )}
                metric={USAGE_CHART_METRICS.tokens}
                title={usageMessage("topUsers")}
                onSelect={setUser}
              />
            </div>
          ) : null}
        </>
      )}
      {user ? (
        <p role="status">
          {/* Model/provider samples have a category key rather than an account display name. */}
          {report?.breakdowns.find((row) => row.key === user)?.displayName ?? user}
        </p>
      ) : null}
      {/* Reuse the same seeded aggregates to inspect sparse model/provider layouts without touching the database. */}
      {report ? <section className="space-y-3">
        {/* Preview measured groups and zero-call catalog entries without generating invocation records. */}
        <label className="flex items-center gap-3 text-sm">
          {usageMessage("groupBy")}
          <select className="min-h-10 rounded-md border border-input bg-background px-3" value={dimension} onChange={(event) => setDimension(event.target.value)}>
            {USAGE_MODEL_GROUPS.map((group) => <option key={group} value={group}>{usageMessage(group)}</option>)}
          </select>
        </label>
        <AdminUsageRanking key={dimension} rows={report.breakdowns} dimension={dimension} metric={USAGE_CHART_METRICS.tokens} title={usageMessage(dimension)} onSelect={setUser} />
      </section> : null}
    </main>
  );
}
