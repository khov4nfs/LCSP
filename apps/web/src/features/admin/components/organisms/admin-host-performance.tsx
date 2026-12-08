"use client";

import { memo, useState } from "react";
import type { SystemMonitoringSnapshot } from "@lcsp/contracts/shared";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { useSystemMonitoringQuery } from "../../hooks/system-monitoring-queries";

type Sample = NonNullable<SystemMonitoringSnapshot["history"]>[number];
const windows = [1, 5, 15, 60];
const gib = (value: number) => `${(value / 1024 ** 3).toFixed(2)} GiB`;
const rate = (value: number) => `${(value / 1024).toFixed(1)} KiB/s`;
const percent = (value: number) => `${value.toFixed(1)}%`;

// Each series is scaled to the actual timestamp window; missing values split the path.
const MetricChart = memo(function MetricChart({
  title,
  points,
  start,
  end,
  value,
  format,
  maximum,
}: {
  title: string;
  points: readonly Sample[];
  start: number;
  end: number;
  value: (sample: Sample) => number | null;
  format: (value: number) => string;
  maximum?: number;
}) {
  const values = points.map(value);
  const max = maximum || Math.max(1, ...values.map((item) => item ?? 0));
  // Plain loop state keeps gaps and stale spacing explicit without mutating captured variables.
  const segments: string[] = [];
  let drawing = false;
  let last = start;
  for (const [index, point] of points.entries()) {
    const sample = values[index];
    if (sample == null) {
      drawing = false;
      continue;
    }
    const timestamp = Date.parse(point.at);
    const x = ((timestamp - start) / Math.max(1, end - start)) * 360;
    const y = 96 - Math.min(1, sample / max) * 90;
    segments.push(
      `${drawing && timestamp - last <= 65000 ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`,
    );
    drawing = true;
    last = timestamp;
  }
  const path = segments.join(" ");
  const latest = values.at(-1);
  return (
    <section className="space-y-2 rounded-md border p-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="font-medium">{title}</h3>
        <span className="text-sm tabular-nums">
          {latest == null ? "—" : format(latest)}
        </span>
      </div>
      {path ? (
        <svg
          viewBox="0 0 360 100"
          preserveAspectRatio="none"
          role="img"
          aria-label={title}
          className="h-24 w-full text-primary"
        >
          {[20, 45, 70, 95].map((y) => (
            <path
              key={y}
              className="text-border"
              d={`M0,${y}H360`}
              stroke="currentColor"
            />
          ))}
          <path
            d={path}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
          {points.length === 1 && (
            <circle
              cx="360"
              cy={96 - ((latest ?? 0) / max) * 90}
              r="2"
              fill="currentColor"
            />
          )}
        </svg>
      ) : (
        <p className="text-sm text-muted-foreground">
          {resolveAppMessage("pages.admin.observability.noSeries")}
        </p>
      )}
      <div className="flex justify-between text-xs text-muted-foreground">
        <time>{new Date(start).toLocaleTimeString()}</time>
        <time>{new Date(end).toLocaleTimeString()}</time>
      </div>
    </section>
  );
});

// Metric selectors stay stable across viewport changes and never impute missing samples.
const series = [
  {
    label: "pages.admin.systemMonitoring.cpu",
    value: (s: Sample) => s.cpuPercent,
    format: percent,
    maximum: 100,
  },
  {
    label: "pages.admin.systemMonitoring.memory",
    value: (s: Sample) => s.memoryUsedBytes,
    format: gib,
  },
  {
    label: "pages.admin.systemMonitoring.swap",
    value: (s: Sample) => s.swapUsedBytes,
    format: gib,
  },
  {
    label: "pages.admin.observability.pressure",
    value: (s: Sample) => s.memoryPressure,
    format: percent,
    maximum: 100,
  },
  {
    label: "pages.admin.observability.rx",
    value: (s: Sample) => s.network?.[0] ?? null,
    format: rate,
  },
  {
    label: "pages.admin.observability.tx",
    value: (s: Sample) => s.network?.[1] ?? null,
    format: rate,
  },
  {
    label: "pages.admin.observability.read",
    value: (s: Sample) => s.disk?.[0] ?? null,
    format: rate,
  },
  {
    label: "pages.admin.observability.write",
    value: (s: Sample) => s.disk?.[1] ?? null,
    format: rate,
  },
] as const;

/** Read-only host performance view. The collector owns timing and history. */
export function AdminHostPerformance() {
  const { data, isError, isPending } = useSystemMonitoringQuery();
  const [minutes, setMinutes] = useState(1);
  const snapshot = data?.snapshot;
  const end = snapshot ? Date.parse(snapshot.sampledAt) : 0;
  const start = end - minutes * 60_000;
  const points = (snapshot?.history ?? []).filter(
    (point) => Date.parse(point.at) >= start,
  );
  const performance = snapshot?.performance;
  const host = snapshot?.host;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{resolveAppMessage("pages.admin.observability.host")}</h2>
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          {resolveAppMessage("pages.admin.observability.scopeHost")}
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {isPending || isError || !snapshot || data?.stale ? (
          <p role="status">
            {resolveAppMessage(
              isPending
                ? "pages.admin.systemMonitoring.loading"
                : isError || !snapshot
                  ? "pages.admin.systemMonitoring.unavailable"
                  : "pages.admin.systemMonitoring.stale",
            )}
          </p>
        ) : null}
        {snapshot && host ? (
          <>
            <label className="flex w-fit items-center gap-2 text-sm">
              {resolveAppMessage("pages.admin.observability.window")}
              <select
                value={minutes}
                onChange={(event) => setMinutes(Number(event.target.value))}
                className="rounded border bg-background px-2 py-1"
              >
                {windows.map((count) => (
                  <option value={count} key={count}>
                    {formatAppMessage("pages.admin.observability.minutes", {
                      count,
                    })}
                  </option>
                ))}
              </select>
            </label>
            <dl className="grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
              {[
                [
                  "pages.admin.systemMonitoring.memory",
                  `${gib(host.memoryUsedBytes)} / ${gib(host.memoryTotalBytes)}`,
                ],
                [
                  "pages.admin.observability.available",
                  gib(host.memoryTotalBytes - host.memoryUsedBytes),
                ],
                [
                  "pages.admin.observability.cache",
                  performance?.cacheBytes == null
                    ? "—"
                    : gib(performance.cacheBytes),
                ],
                [
                  "pages.admin.systemMonitoring.swap",
                  `${gib(host.swapUsedBytes)} / ${gib(host.swapTotalBytes)}`,
                ],
                [
                  "pages.admin.systemMonitoring.disk",
                  `${gib(host.diskUsedBytes)} / ${gib(host.diskTotalBytes)} · ${host.diskTotalBytes ? percent((100 * host.diskUsedBytes) / host.diskTotalBytes) : "—"}`,
                ],
                [
                  "pages.admin.observability.load",
                  performance?.load
                    .map((value) => value.toFixed(2))
                    .join(" / ") ?? "—",
                ],
                [
                  "pages.admin.observability.network",
                  performance?.networkTotals?.map(gib).join(" / ") ?? "—",
                ],
                [
                  "pages.admin.observability.diskIo",
                  performance?.diskTotals?.map(gib).join(" / ") ?? "—",
                ],
              ].map(([key, value]) => (
                <div key={key} className="rounded-md border p-2">
                  <dt className="text-muted-foreground">
                    {resolveAppMessage(key as "pages.admin.observability.host")}
                  </dt>
                  <dd className="font-medium tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="grid gap-3 md:grid-cols-2">
              {series.map(({ label, ...chart }) => (
                <MetricChart
                  key={label}
                  title={resolveAppMessage(label)}
                  {...chart}
                  points={points}
                  start={start}
                  end={end}
                />
              ))}
            </div>
            {performance?.cores.length ? (
              <details className="rounded-md border p-3">
                <summary className="font-medium">
                  {resolveAppMessage("pages.admin.observability.cores")}
                </summary>
                <div className="mt-2 grid gap-2 sm:grid-cols-4">
                  {performance.cores.map((value, index) => (
                    <div
                      key={index}
                      className="rounded border px-2 py-1 tabular-nums"
                    >
                      #{index} · {value === null ? "—" : percent(value)}
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
