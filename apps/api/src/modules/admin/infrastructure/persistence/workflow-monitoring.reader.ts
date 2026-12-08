import { Injectable, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { z } from "zod";
import {
  workflowSnapshotSchema,
  type WorkflowSnapshot,
} from "@lcsp/contracts/shared";
import type { AppConfig } from "../../../../config/config.types.js";

const responseSchema = z.strictObject({
  ok: z.literal(true),
  data: workflowSnapshotSchema,
});

@Injectable()
export class WorkflowMonitoringReader {
  constructor(
    @Optional() private readonly configService?: ConfigService<AppConfig>,
  ) {}

  /**
   * Business purpose: Read the runtime-owned invocation tree for Admin.
   * Business rules: The target and credential are server configuration only; strict bounded metadata is the only accepted payload.
   * Execution flow: 1. Request fixed internal GET. 2. Limit bytes/time. 3. Validate graph and return its projection.
   * Failure cases: Missing configuration, invalid graph, redirect or timeout return unavailable.
   * Side effects: Read-only HTTP access, with no new runtime work, state or model call.
   */
  async read(): Promise<WorkflowSnapshot | null> {
    const baseUrl =
      this.configService?.get("agentServerUrl", { infer: true }) ||
      process.env.LCSP_AGENT_SERVER_URL;
    const key =
      this.configService?.get("worker", { infer: true })?.apiKey ||
      process.env.WORKER_API_KEY;
    if (!baseUrl || !key) return null;
    try {
      const response = await fetch(
        new URL("/internal/execution-workflow", baseUrl),
        {
          method: "GET",
          headers: { "X-Worker-Api-Key": key },
          redirect: "error",
          signal: AbortSignal.timeout(2000),
        },
      );
      if (!response.ok || !response.body) return null;
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          // Accept binary chunks only, before accessing byteLength or accumulating bytes.
          const chunk = await reader.read();
          if (chunk.done) break;
          const value: unknown = chunk.value;
          if (!(value instanceof Uint8Array)) {
            await reader.cancel();
            return null;
          }
          size += value.byteLength;
          if (size > 1024 * 1024) {
            await reader.cancel();
            return null;
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const result = responseSchema.safeParse(
        JSON.parse(Buffer.concat(chunks).toString("utf8")),
      );
      return result.success ? result.data.data : null;
    } catch {
      return null;
    }
  }
}
