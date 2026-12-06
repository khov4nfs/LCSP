"use client";

import { resolveAppMessage } from "@/lib/i18n";
import type { MessageKey } from "@lcsp/i18n";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useSystemMonitoringQuery } from "../../hooks/system-monitoring-queries";

const label = (key: string) => resolveAppMessage(("pages.admin.systemMonitoring." + key) as MessageKey);
const gb = (bytes: number) => (bytes / 1073741824).toFixed(2);

// Keep stale measurements visible but clearly distinguished from current data.
export function AdminSystemMonitoring() {
  const { data, isPending, isError } = useSystemMonitoringQuery();
  const snapshot = data?.snapshot;
  const host = snapshot?.host;
  return (
    <section aria-labelledby="system-monitoring-title" className="min-w-0">
      {/* Use the workflow panel's card and status treatment for infrastructure metrics. */}
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle><h2 id="system-monitoring-title">{label("sectionTitle")}</h2></CardTitle>
          <Badge role="status" variant={snapshot && !data?.stale && !isError ? "secondary" : "outline"}>
            {isPending ? label("loading") : isError || !snapshot ? label("unavailable") : data?.stale ? label("stale") : label("live")}
            {snapshot ? " · " + new Date(snapshot.sampledAt).toLocaleTimeString() : ""}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Native occupancy comes from the existing runtime, not the container count. */}
          <h3 className="font-medium">{label("runtime")}</h3>
          {data?.runtime && !isError ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {[
                ["activeNativeRuns", data.runtime.activeNativeRuns],
                ["activeNativeRoots", data.runtime.activeNativeRoots],
                ["reservedRootRuns", data.runtime.reservedRootRuns],
                ["admission", data.runtime.draining ? label("draining") : label("notDraining")],
              ].map(([key, value]) => (
                <div className="rounded-lg border bg-muted/30 p-3" key={key}>
                  <div className="text-xs font-medium text-muted-foreground">{label(String(key))}</div>
                  <div className="font-semibold tabular-nums">{value}</div>
                </div>
              ))}
            </div>
          ) : <p role="status" className="text-sm text-muted-foreground">{label("unavailable")}</p>}
          {host && snapshot ? <>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {[
                ["cpu", host.cpuPercent === null ? "—" : host.cpuPercent.toFixed(1) + "%"],
                ["memory", gb(host.memoryUsedBytes) + " / " + gb(host.memoryTotalBytes) + " GiB"],
                ["disk", gb(host.diskUsedBytes) + " / " + gb(host.diskTotalBytes) + " GiB"],
                ["swap", gb(host.swapUsedBytes) + " / " + gb(host.swapTotalBytes) + " GiB"],
              ].map(([key, value]) => <div className="rounded-lg border bg-muted/30 p-3" key={key}>
                <div className="text-xs font-medium text-muted-foreground">{label(key)}</div>
                <div className="font-semibold tabular-nums">{value}</div>
              </div>)}
            </div>
            <h3 className="font-medium">{label("containers")}</h3>
            {!snapshot.containersComplete && <p role="status" className="text-sm text-muted-foreground">{label("partial")}</p>}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead><tr className="border-b"><th className="p-2">{label("container")}</th><th className="p-2">{label("cpu")}</th><th className="p-2">{label("memory")}</th></tr></thead>
                <tbody>{snapshot.containers.map(container => <tr key={container.id} className="border-b">
                  <td className="p-2">{container.name ?? label("container") + " " + container.id}</td>
                  <td className="p-2 tabular-nums">{container.cpuPercent.toFixed(1)}%</td>
                  <td className="p-2 tabular-nums">{gb(container.memoryUsedBytes)} / {gb(container.memoryLimitBytes)} GiB</td>
                </tr>)}</tbody>
              </table>
              {snapshot.containers.length === 0 && snapshot.containersComplete && <p className="py-2 text-sm text-muted-foreground">{label("empty")}</p>}
            </div>
          </> : null}
        </CardContent>
      </Card>
    </section>
  );
}
