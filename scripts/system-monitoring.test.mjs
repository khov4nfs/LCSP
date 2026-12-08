import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import {
  parseDockerStats,
  parseMemory,
  parseBytes,
  cpuUsage,
} from "./system-monitoring.mjs";

// Verify normalization and prevent customer metadata from entering the snapshot.
test("Docker stats normalize binary units and discard arbitrary names and fields", () => {
  const row = {
    ID: "123456789abc",
    Name: "customer-repository-secret",
    CPUPerc: "12.5%",
    MemUsage: "1.5GiB / 4GiB",
    Secret: "never return",
  };
  assert.deepEqual(parseDockerStats(JSON.stringify(row)), [
    {
      id: row.ID,
      name: null,
      cpuPercent: 12.5,
      memoryUsedBytes: 1610612736,
      memoryLimitBytes: 4294967296,
    },
  ]);
  assert.equal(
    parseDockerStats(JSON.stringify({ ...row, ID: "bad" })).length,
    0,
  );
  assert.equal(
    parseDockerStats(JSON.stringify({ ...row, MemUsage: "-- / --" })).length,
    0,
  );
  assert.equal(parseBytes("1MB"), 1000000);
});
test("host counters use available memory and do not fabricate missing data", () => {
  assert.deepEqual(
    parseMemory(
      "MemTotal: 1000 kB\nMemAvailable: 300 kB\nSwapTotal: 100 kB\nSwapFree: 80 kB",
    ),
    {
      memoryTotalBytes: 1024000,
      memoryUsedBytes: 716800,
      swapTotalBytes: 102400,
      swapUsedBytes: 20480,
    },
  );
  assert.throws(() => parseMemory("MemTotal: 1000 kB"));
  assert.equal(
    cpuUsage({ idle: 10, total: 100 }, { idle: 60, total: 200 }),
    50,
  );
  assert.equal(
    cpuUsage({ idle: 10, total: 100 }, { idle: 10, total: 100 }),
    null,
  );
});
// Counter gaps and resets must never produce invented throughput.
test("rates use actual elapsed time and reject resets or interface changes", async () => {
  const { counterRates } = await import("./system-monitoring.mjs");
  assert.deepEqual(
    counterRates({ eth0: [10, 20] }, { eth0: [30, 26] }, 2000),
    [10, 3],
  );
  assert.equal(counterRates({ eth0: [10, 20] }, { eth0: [5, 26] }, 2000), null);
  assert.equal(
    counterRates({ eth0: [10, 20] }, { eth1: [30, 26] }, 2000),
    null,
  );
  assert.equal(counterRates({ eth0: [10, 20] }, { eth0: [30, 26] }, 0), null);
});

// PM2 launches scripts through its fork wrapper, so argv[1] is not the script path.
test("collector starts directly and under the PM2 fork wrapper but not when imported", async () => {
  const { isEntrypoint } = await import("./system-monitoring.mjs");
  const script = "/srv/apps/LCSP/scripts/system-monitoring.mjs";
  const url = pathToFileURL(script).href;
  assert.equal(isEntrypoint(url, script, {}), true);
  assert.equal(
    isEntrypoint(url, "/usr/lib/pm2/ProcessContainerFork.js", {
      pm_exec_path: script,
    }),
    true,
  );
  assert.equal(
    isEntrypoint(url, "/usr/lib/pm2/ProcessContainerFork.js", {
      pm_exec_path: "/srv/apps/other/app.js",
    }),
    false,
  );
  assert.equal(isEntrypoint(url, "/repo/test-runner.mjs", {}), false);
  assert.equal(isEntrypoint(url, undefined, {}), false);
});
