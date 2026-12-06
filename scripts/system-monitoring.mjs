import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cpus } from "node:os";
import { readFile, statfs, mkdir, writeFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

const execute = promisify(execFile);
const UNITS = { B: 1, kB: 1000, MB: 1e6, GB: 1e9, TB: 1e12, KiB: 1024, MiB: 1048576, GiB: 1073741824, TiB: 1099511627776 };

// Only numeric statistics and known infrastructure names cross the monitoring boundary.
export function parseBytes(value) {
  const match = /^(\d+(?:\.\d+)?)\s*(B|kB|MB|GB|TB|KiB|MiB|GiB|TiB)$/.exec(value.trim());
  const bytes = match ? Math.round(Number(match[1]) * UNITS[match[2]]) : null;
  return Number.isSafeInteger(bytes) ? bytes : null;
}

export function parseDockerStats(output) {
  return output.trim().split("\n").filter(Boolean).slice(0, 500).flatMap(line => {
    try {
      const row = JSON.parse(line);
      if (!/^[a-f0-9]{12,64}$/.test(row.ID)) return [];
      const parts = String(row.MemUsage).split("/");
      const memoryUsedBytes = parseBytes(parts[0] ?? "");
      const memoryLimitBytes = parseBytes(parts[1] ?? "");
      const cpuPercent = /^(\d+(?:\.\d+)?)%$/.test(row.CPUPerc) ? Number.parseFloat(row.CPUPerc) : null;
      if (memoryUsedBytes === null || memoryLimitBytes === null || cpuPercent === null || !Number.isFinite(cpuPercent)) return [];
      const name = /^(?:lcsp[-_])?(?:api|web|agent-runtime(?:-server)?|postgres(?:ql)?|redis|rabbitmq)(?:[-_]\d+)?$/.test(row.Name)
        ? row.Name : null;
      return [{ id: row.ID.slice(0, 12), name, cpuPercent, memoryUsedBytes, memoryLimitBytes }];
    } catch { return []; }
  });
}

export function parseMemory(text) {
  const values = Object.fromEntries([...text.matchAll(/^(MemTotal|MemAvailable|SwapTotal|SwapFree):\s+(\d+)\s+kB$/gm)].map(m => [m[1], Number(m[2]) * 1024]));
  if (!["MemTotal", "MemAvailable", "SwapTotal", "SwapFree"].every(k => Number.isSafeInteger(values[k])) ||
      values.MemAvailable > values.MemTotal || values.SwapFree > values.SwapTotal) throw new Error("Invalid host memory counters");
  return { memoryTotalBytes: values.MemTotal, memoryUsedBytes: values.MemTotal - values.MemAvailable,
    swapTotalBytes: values.SwapTotal, swapUsedBytes: values.SwapTotal - values.SwapFree };
}

function cpuTicks() {
  return cpus().reduce((a, cpu) => ({ idle: a.idle + cpu.times.idle,
    total: a.total + Object.values(cpu.times).reduce((sum, n) => sum + n, 0) }), { idle: 0, total: 0 });
}

export function cpuUsage(before, after) {
  const delta = after.total - before.total;
  return delta > 0 && after.idle >= before.idle ? Math.max(0, Math.min(100, (1 - (after.idle - before.idle) / delta) * 100)) : null;
}

async function dockerSnapshot() {
  try {
    // No shell, inspect, environment, logs, or Docker mutation; bounded time and output.
    const { stdout } = await execute("docker", ["stats", "--no-stream", "--format", "{{json .}}"], { timeout: 4000, maxBuffer: 1024 * 1024 });
    const containers = parseDockerStats(stdout);
    return { containers, containersComplete: stdout.trim().split("\n").filter(Boolean).length === containers.length };
  } catch { return { containers: [], containersComplete: false }; }
}

// One collector per VPS; HTTP requests only read its atomic snapshot.
export async function collectSnapshot(previousCpu) {
  const currentCpu = cpuTicks();
  const [memory, disk, docker] = await Promise.all([readFile("/proc/meminfo", "utf8"), statfs("/"), dockerSnapshot()]);
  return { currentCpu, snapshot: { sampledAt: new Date().toISOString(),
    host: { ...parseMemory(memory), cpuPercent: cpuUsage(previousCpu, currentCpu),
      diskTotalBytes: disk.blocks * disk.bsize, diskUsedBytes: (disk.blocks - disk.bfree) * disk.bsize,
      diskAvailableBytes: disk.bavail * disk.bsize }, ...docker } };
}

async function main() {
  const target = process.env.LCSP_MONITORING_SNAPSHOT;
  if (!target) throw new Error("LCSP_MONITORING_SNAPSHOT is required");
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  let previous = cpuTicks();
  while (true) {
    const start = Date.now();
    try {
      const { currentCpu, snapshot } = await collectSnapshot(previous);
      previous = currentCpu;
      await writeFile(target + ".tmp", JSON.stringify(snapshot), { mode: 0o600 });
      await rename(target + ".tmp", target);
    } catch { console.error("LCSP monitoring sample unavailable"); }
    await new Promise(resolve => setTimeout(resolve, Math.max(1000, 5000 - (Date.now() - start))));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error("LCSP monitoring startup failed"); process.exitCode = 1; });
}
