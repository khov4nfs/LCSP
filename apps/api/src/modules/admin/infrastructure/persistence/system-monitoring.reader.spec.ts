import { describe, expect, it } from "@jest/globals";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemMonitoringReader } from "./system-monitoring.reader.js";

// Verify stale and malformed data are distinguishable from live measurements.
describe("SystemMonitoringReader", () => {
  it("fails closed and marks old valid snapshots stale", async () => {
    const directory = await mkdtemp(join(tmpdir(), "lcsp-monitoring-"));
    const original = process.env.LCSP_MONITORING_SNAPSHOT;
    const path = join(directory, "snapshot.json");
    process.env.LCSP_MONITORING_SNAPSHOT = path;
    try {
      const reader = new SystemMonitoringReader();
      expect(await reader.read()).toEqual({ snapshot: null, stale: true });
      const data = {
        sampledAt: new Date(Date.now() - 60000).toISOString(),
        host: {
          cpuPercent: 10,
          memoryTotalBytes: 100,
          memoryUsedBytes: 20,
          swapTotalBytes: 0,
          swapUsedBytes: 0,
          diskTotalBytes: 100,
          diskUsedBytes: 20,
          diskAvailableBytes: 80,
        },
        containers: [],
        containersComplete: true,
      };
      await writeFile(path, JSON.stringify(data));
      expect(await reader.read()).toEqual({ snapshot: data, stale: true });
      await writeFile(
        path,
        JSON.stringify({ ...data, secret: "not permitted" }),
      );
      expect(await reader.read()).toEqual({ snapshot: null, stale: true });
    } finally {
      if (original === undefined) delete process.env.LCSP_MONITORING_SNAPSHOT;
      else process.env.LCSP_MONITORING_SNAPSHOT = original;
      await rm(directory, { recursive: true, force: true });
    }
  });
});
