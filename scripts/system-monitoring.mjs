import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cpus, loadavg } from "node:os";
import {
  access,
  readFile,
  readdir,
  statfs,
  mkdir,
  writeFile,
  rename,
} from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";

const execute = promisify(execFile);
const UNITS = {
  B: 1,
  kB: 1000,
  MB: 1e6,
  GB: 1e9,
  TB: 1e12,
  KiB: 1024,
  MiB: 1048576,
  GiB: 1073741824,
  TiB: 1099511627776,
};

// Only numeric statistics and known infrastructure names cross the monitoring boundary.
export function parseBytes(value) {
  const match = /^(\d+(?:\.\d+)?)\s*(B|kB|MB|GB|TB|KiB|MiB|GiB|TiB)$/.exec(
    value.trim(),
  );
  const bytes = match ? Math.round(Number(match[1]) * UNITS[match[2]]) : null;
  return Number.isSafeInteger(bytes) ? bytes : null;
}

export function parseDockerStats(output) {
  return output
    .trim()
    .split("\n")
    .filter(Boolean)
    .slice(0, 500)
    .flatMap((line) => {
      try {
        const row = JSON.parse(line);
        if (!/^[a-f0-9]{12,64}$/.test(row.ID)) return [];
        const parts = String(row.MemUsage).split("/");
        const memoryUsedBytes = parseBytes(parts[0] ?? "");
        const memoryLimitBytes = parseBytes(parts[1] ?? "");
        const cpuPercent = /^(\d+(?:\.\d+)?)%$/.test(row.CPUPerc)
          ? Number.parseFloat(row.CPUPerc)
          : null;
        if (
          memoryUsedBytes === null ||
          memoryLimitBytes === null ||
          cpuPercent === null ||
          !Number.isFinite(cpuPercent)
        )
          return [];
        const name =
          /^(?:lcsp[-_])?(?:api|web|agent-runtime(?:-server)?|postgres(?:ql)?|redis|rabbitmq)(?:[-_]\d+)?$/.test(
            row.Name,
          )
            ? row.Name
            : null;
        return [
          {
            id: row.ID.slice(0, 12),
            name,
            cpuPercent,
            memoryUsedBytes,
            memoryLimitBytes,
          },
        ];
      } catch {
        return [];
      }
    });
}

export function parseMemory(text) {
  const values = Object.fromEntries(
    [
      ...text.matchAll(
        /^(MemTotal|MemAvailable|SwapTotal|SwapFree):\s+(\d+)\s+kB$/gm,
      ),
    ].map((m) => [m[1], Number(m[2]) * 1024]),
  );
  if (
    !["MemTotal", "MemAvailable", "SwapTotal", "SwapFree"].every((k) =>
      Number.isSafeInteger(values[k]),
    ) ||
    values.MemAvailable > values.MemTotal ||
    values.SwapFree > values.SwapTotal
  )
    throw new Error("Invalid host memory counters");
  return {
    memoryTotalBytes: values.MemTotal,
    memoryUsedBytes: values.MemTotal - values.MemAvailable,
    swapTotalBytes: values.SwapTotal,
    swapUsedBytes: values.SwapTotal - values.SwapFree,
  };
}

function cpuTicks() {
  return cpus().reduce(
    (a, cpu) => ({
      idle: a.idle + cpu.times.idle,
      total: a.total + Object.values(cpu.times).reduce((sum, n) => sum + n, 0),
    }),
    { idle: 0, total: 0 },
  );
}

export function cpuUsage(before, after) {
  const delta = after.total - before.total;
  return delta > 0 && after.idle >= before.idle
    ? Math.max(0, Math.min(100, (1 - (after.idle - before.idle) / delta) * 100))
    : null;
}

// Compute direction-specific rates only across the exact same set of valid counters.
export function counterRates(before, after, elapsedMs) {
  const devices = Object.keys(after);
  if (
    elapsedMs <= 0 ||
    !devices.length ||
    devices.length !== Object.keys(before).length
  )
    return null;
  const totals = [0, 0];
  for (const device of devices) {
    if (!Object.hasOwn(before, device)) return null;
    const [read, write] = after[device].map(
      (value, index) => value - before[device][index],
    );
    if (
      !Number.isSafeInteger(read) ||
      !Number.isSafeInteger(write) ||
      read < 0 ||
      write < 0
    )
      return null;
    totals[0] += read;
    totals[1] += write;
  }
  return totals.map((value) => (value * 1000) / elapsedMs);
}

// Exclude bridge, loopback, veth, partitions, loop and stacked block devices from physical totals.
async function hardwareCounters() {
  const [interfaces, blocks, network, disks, boot, pressure] =
    await Promise.all([
      readdir("/sys/class/net"),
      readdir("/sys/block"),
      readFile("/proc/net/dev", "utf8"),
      readFile("/proc/diskstats", "utf8"),
      readFile("/proc/sys/kernel/random/boot_id", "utf8"),
      readFile("/proc/pressure/memory", "utf8").catch(() => ""),
    ]);
  const hasDevice = (path) =>
    access(path).then(
      () => true,
      () => false,
    );
  const networkDevices = new Set(
    (
      await Promise.all(
        interfaces.map(async (name) =>
          (await hasDevice(`/sys/class/net/${name}/device`)) ? name : null,
        ),
      )
    ).filter(Boolean),
  );
  const diskDevices = new Set(
    (
      await Promise.all(
        blocks.map(async (name) =>
          (await hasDevice(`/sys/block/${name}/device`)) ? name : null,
        ),
      )
    ).filter(Boolean),
  );
  const networkRows = network.split("\n").flatMap((line) => {
    const [name, stats] = line.split(":").map((value) => value.trim());
    if (!networkDevices.has(name) || !stats) return [];
    const fields = stats.split(/\s+/).map(Number);
    return [[name, [fields[0], fields[8]]]];
  });
  const diskRows = disks
    .trim()
    .split("\n")
    .flatMap((line) => {
      const fields = line.trim().split(/\s+/);
      return diskDevices.has(fields[2])
        ? [[fields[2], [Number(fields[5]) * 512, Number(fields[9]) * 512]]]
        : [];
    });
  const pressureMatch = /^some avg10=(\d+(?:\.\d+)?)/m.exec(pressure);
  return {
    network: Object.fromEntries(networkRows),
    disk: Object.fromEntries(diskRows),
    boot,
    memoryPressure: pressureMatch ? Number(pressureMatch[1]) : null,
  };
}

// Bound dense recent history and retain one observation per 30-second bucket for older windows.
function retainSamples(history, sample) {
  const time = Date.parse(sample.at);
  const recent = [];
  const older = new Map();
  for (const entry of [...history, sample]) {
    const at = Date.parse(entry.at);
    if (time - at <= 300_000) recent.push(entry);
    else if (time - at <= 3_600_000) older.set(Math.floor(at / 30_000), entry);
  }
  return [...older.values(), ...recent].slice(-300);
}

function coreTicks() {
  return cpus().map((cpu) => ({
    idle: cpu.times.idle,
    total: Object.values(cpu.times).reduce((sum, ticks) => sum + ticks, 0),
  }));
}

function totalCounters(counters) {
  const values = Object.values(counters);
  if (
    !values.length ||
    values.some((row) =>
      row.some((value) => !Number.isSafeInteger(value) || value < 0),
    )
  )
    return null;
  const totals = values.reduce(
    ([left, right], [a, b]) => [left + a, right + b],
    [0, 0],
  );
  return totals.every(Number.isSafeInteger) ? totals : null;
}

async function dockerStorage() {
  try {
    const { stdout } = await execute(
      "docker",
      ["system", "df", "--format", "{{json .}}"],
      {
        timeout: 6000,
        maxBuffer: 64 * 1024,
      },
    );
    const groups = {
      Images: "imagesBytes",
      Containers: "containersBytes",
      "Local Volumes": "volumesBytes",
      "Build Cache": "buildCacheBytes",
    };
    const values = Object.fromEntries(
      stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .flatMap((line) => {
          const row = JSON.parse(line);
          return Object.hasOwn(groups, row.Type)
            ? [[groups[row.Type], parseBytes(String(row.Size ?? ""))]]
            : [];
        }),
    );
    return Object.keys(values).length
      ? { sampledAt: new Date().toISOString(), ...values }
      : null;
  } catch {
    return null;
  }
}

// Procfs exposes CPU ticks, process start identity and RSS without command lines or usernames.
async function readHostProcesses(
  previous,
  sampledAt,
  ticksPerSecond,
  pageBytes,
) {
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
  const capped = pids.slice(0, 4096);
  const counters = new Map();
  let unread = 0;
  for (let offset = 0; offset < capped.length; offset += 32) {
    const rows = await Promise.all(
      capped.slice(offset, offset + 32).map(async (pid) => {
        try {
          const raw = await readFile(`/proc/${pid}/stat`, "utf8");
          const fields = raw
            .slice(raw.lastIndexOf(")") + 2)
            .trim()
            .split(/\s+/);
          const ticks = Number(fields[11]) + Number(fields[12]);
          const memoryBytes = Number(fields[21]) * pageBytes;
          if (
            !Number.isSafeInteger(ticks) ||
            !Number.isSafeInteger(memoryBytes) ||
            memoryBytes < 0 ||
            !fields[19]
          )
            return null;
          const id = `${pid}:${fields[19]}`;
          return [id, { pid: Number(pid), ticks, memoryBytes }];
        } catch {
          return null;
        }
      }),
    );
    for (const row of rows) {
      if (row) counters.set(...row);
      else unread++;
    }
  }
  const elapsed = sampledAt - (previous?.time ?? sampledAt);
  const rows = [...counters].map(([id, process]) => {
    const prior = previous?.counters.get(id);
    const delta = prior ? process.ticks - prior.ticks : -1;
    return {
      pid: process.pid,
      memoryBytes: process.memoryBytes,
      cpuPercent:
        delta >= 0 && elapsed > 0
          ? (delta * 100_000) / (ticksPerSecond * elapsed)
          : null,
    };
  });
  // Retain the leaders of each sort so a CPU-intensive, small process is not discarded.
  const highestMemory = [...rows]
    .sort((a, b) => b.memoryBytes - a.memoryBytes)
    .slice(0, 32);
  const highestCpu = rows
    .filter((row) => row.cpuPercent !== null)
    .sort((a, b) => b.cpuPercent - a.cpuPercent)
    .slice(0, 32);
  return {
    time: sampledAt,
    counters,
    snapshot: {
      sampledAt: new Date().toISOString(),
      complete: pids.length <= capped.length && unread === 0,
      rows: [
        ...new Map(
          [...highestMemory, ...highestCpu].map((row) => [row.pid, row]),
        ).values(),
      ],
    },
  };
}

async function kernelConstant(key) {
  try {
    const result = await execute("getconf", [key], {
      timeout: 1000,
      maxBuffer: 1024,
    });
    const value = Number(result.stdout.trim());
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

async function dockerSnapshot() {
  try {
    // No shell, inspect, environment, logs, or Docker mutation; bounded time and output.
    const { stdout } = await execute(
      "docker",
      ["stats", "--no-stream", "--format", "{{json .}}"],
      { timeout: 4000, maxBuffer: 1024 * 1024 },
    );
    const containers = parseDockerStats(stdout);
    let lifecycle = new Map();
    if (containers.length) {
      try {
        // Fixed format exposes only opaque IDs and operational state, never inspect JSON or env.
        const { stdout: states } = await execute(
          "docker",
          [
            "inspect",
            "--type",
            "container",
            "--format",
            "{{.Id}} {{.RestartCount}} {{.State.OOMKilled}}",
            ...containers.map((row) => row.id),
          ],
          { timeout: 2000, maxBuffer: 64 * 1024 },
        );
        lifecycle = new Map(
          states.split("\n").flatMap((line) => {
            const match = /^([0-9a-f]{64}) (\d+) (true|false)$/.exec(
              line.trim(),
            );
            return match
              ? [
                  [
                    match[1].slice(0, 12),
                    {
                      restartCount: Number(match[2]),
                      oomKilled: match[3] === "true",
                    },
                  ],
                ]
              : [];
          }),
        );
      } catch {
        /* A container can disappear during collection; lifecycle stays unknown. */
      }
    }
    return {
      containers: containers.map((row) => ({
        ...row,
        ...lifecycle.get(row.id),
      })),
      containersComplete:
        stdout.trim().split("\n").filter(Boolean).length === containers.length,
    };
  } catch {
    return { containers: [], containersComplete: false };
  }
}

async function main() {
  const target = process.env.LCSP_MONITORING_SNAPSHOT;
  if (!target) throw new Error("LCSP_MONITORING_SNAPSHOT is required");
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  let previous = null;
  let previousCpu = cpuTicks();
  let previousCores = coreTicks();
  let history = [];
  let containers = { containers: [], containersComplete: false };
  let storage = null;
  let nextDocker = 0;
  let nextStorage = 0;
  let dockerInFlight = false;
  let storageInFlight = false;
  let processes = null;
  let processCounters = null;
  let processInFlight = false;
  let nextProcesses = 0;
  const [ticksPerSecond, pageBytes] = await Promise.all([
    kernelConstant("CLK_TCK"),
    kernelConstant("PAGE_SIZE"),
  ]);
  let payload = null;
  const transportBind = process.env.LCSP_MONITORING_TRANSPORT_BIND;
  const transportToken = process.env.LCSP_MONITORING_TRANSPORT_TOKEN;
  // PM2 can still use the file. Fogewise reads the same snapshot over a private host interface.
  if (transportBind) {
    if (
      !/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.|127\.)/.test(
        transportBind,
      ) ||
      !transportToken ||
      transportToken.length < 32
    )
      throw new Error("Invalid monitoring transport configuration");
    const expected = Buffer.from("Bearer " + transportToken);
    const server = createServer((request, response) => {
      const supplied = Buffer.from(request.headers.authorization ?? "");
      const allowed =
        supplied.length === expected.length &&
        timingSafeEqual(supplied, expected);
      response.setHeader("Cache-Control", "no-store");
      if (!allowed || request.method !== "GET" || request.url !== "/snapshot") {
        response.writeHead(404).end();
      } else if (payload === null) {
        response.writeHead(503).end();
      } else {
        response
          .writeHead(200, { "Content-Type": "application/json" })
          .end(payload);
      }
    });
    server.requestTimeout = 3000;
    server.headersTimeout = 3000;
    server.maxConnections = 32;
    server.on("error", () =>
      console.error("LCSP private monitoring listener unavailable"),
    );
    server.listen(18240, transportBind);
  }
  while (true) {
    const start = performance.now();
    try {
      // Slow Docker commands run on independent cadences so they cannot delay procfs sampling.
      if (start >= nextDocker && !dockerInFlight) {
        nextDocker = start + 5000;
        dockerInFlight = true;
        void dockerSnapshot()
          .then((result) => {
            containers = result;
          })
          .finally(() => {
            dockerInFlight = false;
          });
      }
      if (start >= nextStorage && !storageInFlight) {
        nextStorage = start + 45_000;
        storageInFlight = true;
        void dockerStorage()
          .then((result) => {
            storage = result;
          })
          .finally(() => {
            storageInFlight = false;
          });
      }
      if (
        ticksPerSecond &&
        pageBytes &&
        start >= nextProcesses &&
        !processInFlight
      ) {
        nextProcesses = start + 5000;
        processInFlight = true;
        void readHostProcesses(
          processCounters,
          start,
          ticksPerSecond,
          pageBytes,
        )
          .then((result) => {
            processCounters = result;
            processes = result.snapshot;
          })
          .catch(() => {
            processes = null;
            processCounters = null;
          })
          .finally(() => {
            processInFlight = false;
          });
      }
      const [memory, disk, counters] = await Promise.all([
        readFile("/proc/meminfo", "utf8"),
        statfs("/"),
        hardwareCounters().catch(() => null),
      ]);
      const currentCpu = cpuTicks();
      const currentCores = coreTicks();
      const at = new Date().toISOString();
      const comparable = counters && previous?.boot === counters.boot;
      const elapsed = start - (previous?.time ?? start);
      const network = comparable
        ? counterRates(previous.network, counters.network, elapsed)
        : null;
      const io = comparable
        ? counterRates(previous.disk, counters.disk, elapsed)
        : null;
      const host = {
        ...parseMemory(memory),
        cpuPercent: cpuUsage(previousCpu, currentCpu),
        diskTotalBytes: disk.blocks * disk.bsize,
        diskUsedBytes: (disk.blocks - disk.bfree) * disk.bsize,
        diskAvailableBytes: disk.bavail * disk.bsize,
      };
      history = retainSamples(history, {
        at,
        cpuPercent: host.cpuPercent,
        memoryUsedBytes: host.memoryUsedBytes,
        swapUsedBytes: host.swapUsedBytes,
        memoryPressure: counters?.memoryPressure ?? null,
        network,
        disk: io,
      });
      const cached = Object.fromEntries(
        [
          ...memory.matchAll(/^(Cached|SReclaimable|Shmem):\s+(\d+)\s+kB$/gm),
        ].map((match) => [match[1], Number(match[2]) * 1024]),
      );
      const snapshot = {
        sampledAt: at,
        host,
        ...containers,
        history,
        storage,
        processes,
        performance: {
          cores: currentCores
            .slice(0, 512)
            .map((core, index) =>
              previousCores.length === currentCores.length
                ? cpuUsage(previousCores[index], core)
                : null,
            ),
          load: loadavg(),
          cacheBytes:
            Object.keys(cached).length === 3
              ? Math.max(0, cached.Cached + cached.SReclaimable - cached.Shmem)
              : null,
          networkTotals: counters ? totalCounters(counters.network) : null,
          diskTotals: counters ? totalCounters(counters.disk) : null,
        },
      };
      previous = counters && { ...counters, time: start };
      previousCpu = currentCpu;
      previousCores = currentCores;
      payload = JSON.stringify(snapshot);
      await writeFile(target + ".tmp", payload, { mode: 0o600 });
      await rename(target + ".tmp", target);
    } catch {
      console.error("LCSP monitoring sample unavailable");
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(100, 2000 - (performance.now() - start))),
    );
  }
}

/**
 * Business purpose: Start the shared sampler for the process that owns it, and never when imported by tests.
 * Business rules: PM2 runs scripts through its fork wrapper, so its exec path identifies the real entry script.
 * Execution flow: 1. Compare argv[1] with this module. 2. Fall back to the PM2 exec path.
 * Failure cases: Missing argv or a different script returns false, so nothing starts.
 * Side effects: Pure; reads only its arguments.
 */
export function isEntrypoint(metaUrl, argv1, env) {
  const matches = (path) => !!path && pathToFileURL(path).href === metaUrl;
  return matches(argv1) || matches(env.pm_exec_path);
}

if (isEntrypoint(import.meta.url, process.argv[1], process.env)) {
  main().catch(() => {
    console.error("LCSP monitoring startup failed");
    process.exitCode = 1;
  });
}
