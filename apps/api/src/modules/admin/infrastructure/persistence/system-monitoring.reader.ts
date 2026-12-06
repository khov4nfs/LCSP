import { Injectable } from "@nestjs/common";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import {
  systemMonitoringSnapshotSchema,
  type SystemMonitoringResponse,
} from "@lcsp/contracts/shared";

@Injectable()
export class SystemMonitoringReader {
  /**
   * Business purpose: Provide a bounded host and Docker resource projection to Admin.
   * Business rules: Read only the configured local snapshot; missing or invalid data is unavailable, not zero.
   * Execution flow: 1. Open without following symlinks. 2. Bound and validate JSON. 3. Mark stale samples.
   * Failure cases: Missing configuration, invalid data, or failed I/O return an unavailable snapshot.
   * Side effects: Read-only local file access; never invokes Docker or exposes paths or raw errors.
   */
  async read(): Promise<SystemMonitoringResponse> {
    const unavailable = { snapshot: null, stale: true };
    const path = process.env.LCSP_MONITORING_SNAPSHOT;
    if (!path) return unavailable;
    try {
      const file = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > 256 * 1024) return unavailable;
        const buffer = Buffer.alloc(stat.size + 1);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        if (bytesRead !== stat.size) return unavailable;
        const parsed = systemMonitoringSnapshotSchema.safeParse(
          JSON.parse(buffer.subarray(0, bytesRead).toString("utf8")),
        );
        if (!parsed.success) return unavailable;
        const age = Date.now() - Date.parse(parsed.data.sampledAt);
        return { snapshot: parsed.data, stale: age < -5000 || age > 20000 };
      } finally {
        await file.close();
      }
    } catch {
      return unavailable;
    }
  }
}
