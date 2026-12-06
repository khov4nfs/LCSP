"use client";

import { useState } from "react";
import { resolveAppMessage } from "@/lib/i18n";
import type { MessageKey } from "@lcsp/i18n";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useSystemMonitoringQuery } from "../../hooks/system-monitoring-queries";

const label = (key: string) =>
  resolveAppMessage(("pages.admin.systemMonitoring." + key) as MessageKey);
const gb = (bytes: number) => (bytes / 1073741824).toFixed(2);

// Keep stale measurements visible but clearly distinguished from current data.
export function AdminSystemMonitoring() {
  const { data, isPending, isError } = useSystemMonitoringQuery();
  const snapshot = data?.snapshot;
  const host = snapshot?.host;
  const [sortByMemory, setSortByMemory] = useState(false);
  // Keep Docker CPU and RAM sortable without mixing them with host totals.
  const containers = [...(snapshot?.containers ?? [])].sort((a, b) =>
    sortByMemory
      ? b.memoryUsedBytes - a.memoryUsedBytes
      : b.cpuPercent - a.cpuPercent,
  );
  const processes = [...(snapshot?.processes?.rows ?? [])].sort((a, b) =>
    sortByMemory
      ? b.memoryBytes - a.memoryBytes
      : (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1),
  );
  return (
    <section aria-labelledby="system-monitoring-title" className="min-w-0">
      {/* Use the workflow panel's card and status treatment for infrastructure metrics. */}
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>
            <h2 id="system-monitoring-title">{label("sectionTitle")}</h2>
          </CardTitle>
          <Badge
            role="status"
            variant={
              snapshot && !data?.stale && !isError ? "secondary" : "outline"
            }
          >
            {isPending
              ? label("loading")
              : isError || !snapshot
                ? label("unavailable")
                : data?.stale
                  ? label("stale")
                  : label("live")}
            {snapshot
              ? " · " + new Date(snapshot.sampledAt).toLocaleTimeString()
              : ""}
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
                [
                  "admission",
                  data.runtime.draining
                    ? label("draining")
                    : label("notDraining"),
                ],
              ].map(([key, value]) => (
                <div className="rounded-lg border bg-muted/30 p-3" key={key}>
                  <div className="text-xs font-medium text-muted-foreground">
                    {label(String(key))}
                  </div>
                  <div className="font-semibold tabular-nums">{value}</div>
                </div>
              ))}
            </div>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {label("unavailable")}
            </p>
          )}
          {host && snapshot ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {[
                  [
                    "cpu",
                    host.cpuPercent === null
                      ? "—"
                      : host.cpuPercent.toFixed(1) + "%",
                  ],
                  [
                    "memory",
                    gb(host.memoryUsedBytes) +
                      " / " +
                      gb(host.memoryTotalBytes) +
                      " GiB",
                  ],
                  [
                    "disk",
                    gb(host.diskUsedBytes) +
                      " / " +
                      gb(host.diskTotalBytes) +
                      " GiB",
                  ],
                  [
                    "swap",
                    gb(host.swapUsedBytes) +
                      " / " +
                      gb(host.swapTotalBytes) +
                      " GiB",
                  ],
                ].map(([key, value]) => (
                  <div className="rounded-lg border bg-muted/30 p-3" key={key}>
                    <div className="text-xs font-medium text-muted-foreground">
                      {label(key)}
                    </div>
                    <div className="font-semibold tabular-nums">{value}</div>
                  </div>
                ))}
              </div>
              <h3 className="font-medium">{label("containers")}</h3>
              <button
                type="button"
                className="rounded border px-2 py-1 text-sm"
                onClick={() => setSortByMemory((current) => !current)}
              >
                {resolveAppMessage(
                  sortByMemory
                    ? "pages.admin.observability.sortCpu"
                    : "pages.admin.observability.sortMemory",
                )}
              </button>
              {!snapshot.containersComplete && (
                <p role="status" className="text-sm text-muted-foreground">
                  {label("partial")}
                </p>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b">
                      <th className="p-2">{label("container")}</th>
                      <th className="p-2">{label("cpu")}</th>
                      <th className="p-2">{label("memory")}</th>
                      <th className="p-2">
                        {resolveAppMessage("pages.admin.observability.restart")}
                      </th>
                      <th className="p-2">
                        {resolveAppMessage("pages.admin.observability.oom")}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {containers.map((container) => (
                      <tr key={container.id} className="border-b">
                        <td className="p-2">
                          {container.name ??
                            label("container") + " " + container.id}
                        </td>
                        <td className="p-2 tabular-nums">
                          {container.cpuPercent.toFixed(1)}%
                        </td>
                        <td className="p-2 tabular-nums">
                          {gb(container.memoryUsedBytes)} /{" "}
                          {gb(container.memoryLimitBytes)} GiB
                        </td>
                        <td className="p-2 tabular-nums">
                          {container.restartCount ?? "—"}
                        </td>
                        <td className="p-2">
                          {container.oomKilled === undefined
                            ? "—"
                            : resolveAppMessage(
                                container.oomKilled
                                  ? "pages.admin.observability.yes"
                                  : "pages.admin.observability.no",
                              )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {snapshot.containers.length === 0 &&
                  snapshot.containersComplete && (
                    <p className="py-2 text-sm text-muted-foreground">
                      {label("empty")}
                    </p>
                  )}
              </div>
              {snapshot.storage ? (
                <section className="space-y-2">
                  <h3>
                    {resolveAppMessage("pages.admin.observability.storage")}
                  </h3>
                  <time className="text-xs text-muted-foreground">
                    {new Date(snapshot.storage.sampledAt).toLocaleTimeString()}
                  </time>
                  <dl className="grid gap-2 text-sm sm:grid-cols-2">
                    {(
                      [
                        [
                          "pages.admin.observability.images",
                          snapshot.storage.imagesBytes,
                        ],
                        [
                          "pages.admin.systemMonitoring.containers",
                          snapshot.storage.containersBytes,
                        ],
                        [
                          "pages.admin.observability.volumes",
                          snapshot.storage.volumesBytes,
                        ],
                        [
                          "pages.admin.observability.buildCache",
                          snapshot.storage.buildCacheBytes,
                        ],
                      ] as const
                    ).map(([key, size]) => (
                      <div key={key} className="rounded border p-2">
                        <dt>{resolveAppMessage(key)}</dt>
                        <dd>{size == null ? "—" : gb(size) + " GiB"}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ) : null}
              {snapshot.processes ? (
                <section className="space-y-2">
                  <h3>
                    {resolveAppMessage(
                      "pages.admin.observability.hostProcesses",
                    )}
                  </h3>
                  <time className="text-xs text-muted-foreground">
                    {new Date(
                      snapshot.processes.sampledAt,
                    ).toLocaleTimeString()}
                  </time>
                  {!snapshot.processes.complete && (
                    <p role="status" className="text-sm text-muted-foreground">
                      {label("partial")}
                    </p>
                  )}
                  <div className="max-h-80 overflow-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr>
                          <th className="p-2">
                            {resolveAppMessage("pages.admin.observability.pid")}
                          </th>
                          <th className="p-2">{label("cpu")}</th>
                          <th className="p-2">{label("memory")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {processes.map((row) => (
                          <tr key={row.pid} className="border-t tabular-nums">
                            <td className="p-2">{row.pid}</td>
                            <td className="p-2">
                              {row.cpuPercent == null
                                ? "—"
                                : row.cpuPercent.toFixed(1) + "%"}
                            </td>
                            <td className="p-2">{gb(row.memoryBytes)} GiB</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              ) : null}
            </>
          ) : null}
        </CardContent>
      </Card>
    </section>
  );
}
