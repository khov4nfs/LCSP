import { Injectable } from "@nestjs/common";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import {
  systemMonitoringSnapshotSchema,
  type SystemMonitoringResponse,
} from "@lcsp/contracts/shared";

// The same bound protects local files and authenticated private transport responses.
const MAX_SNAPSHOT_BYTES = 256 * 1024;

@Injectable()
export class SystemMonitoringReader {
  /**
   * Business purpose: Provide a bounded host and Docker resource projection to Admin.
   * Business rules:
   * - Prefer the operator-configured local file and accept only the strict host projection.
   * Execution flow:
   * 1. Read the local file or the authenticated private host transport.
   * 2. Bound and validate the payload and mark stale samples.
   * Failure cases:
   * - Missing configuration, invalid data or failed I/O return an unavailable snapshot.
   * Side effects:
   * - Read-only I/O; never invokes Docker or exposes paths or raw errors.
   */
  async read(): Promise<SystemMonitoringResponse> {
    const unavailable = { snapshot: null, stale: true };
    const path = process.env.LCSP_MONITORING_SNAPSHOT;
    try {
      const body = path
        ? await this.readFile(path)
        : await this.readTransport();
      if (!body) return unavailable;
      const parsed = systemMonitoringSnapshotSchema.safeParse(JSON.parse(body));
      if (!parsed.success) return unavailable;
      const age = Date.now() - Date.parse(parsed.data.sampledAt);
      return { snapshot: parsed.data, stale: age < -5000 || age > 20000 };
    } catch {
      return unavailable;
    }
  }

  /** Read a bounded regular snapshot file without traversing a symbolic link. */
  private async readFile(path: string): Promise<string | null> {
    const file = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MAX_SNAPSHOT_BYTES) return null;
      const buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      return bytesRead === stat.size
        ? buffer.subarray(0, bytesRead).toString("utf8")
        : null;
    } finally {
      await file.close();
    }
  }

  /** Read metadata from the operator-configured host without following a redirect with the token. */
  private async readTransport(): Promise<string | null> {
    const url = process.env.LCSP_MONITORING_TRANSPORT_URL;
    const token = process.env.LCSP_MONITORING_TRANSPORT_TOKEN;
    if (!url || !token || token.length < 32) return null;
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return null;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return Buffer.concat(chunks).toString("utf8");
        bytes += chunk.value.byteLength;
        if (bytes > MAX_SNAPSHOT_BYTES) {
          await reader.cancel();
          return null;
        }
        chunks.push(chunk.value);
      }
    } finally {
      reader.releaseLock();
    }
  }
}
