import { describe, expect, it } from "@jest/globals";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { SystemMonitoringReader } from "./system-monitoring.reader.js";

// Verify stale and malformed data are distinguishable from live measurements.
describe("SystemMonitoringReader", () => {
  it("authenticates the private transport and validates its host projection", async () => {
    const original = { ...process.env };
    const token = "test-only-monitoring-transport-key";
    const snapshot = {
      sampledAt: new Date().toISOString(),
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
    // The local fixture rejects anonymous calls and streams the same envelope as the file writer.
    const server = createServer((request, response) => {
      if (request.headers.authorization !== `Bearer ${token}`) {
        response.writeHead(404).end();
        return;
      }
      response.end(JSON.stringify(snapshot));
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Expected test listener address");
      delete process.env.LCSP_MONITORING_SNAPSHOT;
      process.env.LCSP_MONITORING_TRANSPORT_URL = `http://127.0.0.1:${address.port}/snapshot`;
      process.env.LCSP_MONITORING_TRANSPORT_TOKEN = token;
      expect(await new SystemMonitoringReader().read()).toEqual({
        snapshot,
        stale: false,
      });
      process.env.LCSP_MONITORING_TRANSPORT_TOKEN =
        "incorrect-test-monitoring-transport-key";
      expect(await new SystemMonitoringReader().read()).toEqual({
        snapshot: null,
        stale: true,
      });
    } finally {
      for (const key of [
        "LCSP_MONITORING_SNAPSHOT",
        "LCSP_MONITORING_TRANSPORT_URL",
        "LCSP_MONITORING_TRANSPORT_TOKEN",
      ]) {
        if (original[key] === undefined) delete process.env[key];
        else process.env[key] = original[key];
      }
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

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
