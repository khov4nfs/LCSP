import { Injectable, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { z } from "zod";
import {
  systemMonitoringRuntimeSchema,
  type SystemMonitoringRuntime,
} from "@lcsp/contracts/shared";
import type { AppConfig } from "../../../../config/config.types.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";

const responseSchema = z.strictObject({
  ok: z.literal(true),
  data: systemMonitoringRuntimeSchema,
});

@Injectable()
export class AgentRuntimeMonitoringReader {
  constructor(
    @Optional()
    private readonly configService?: ConfigService<AppConfig>,
    @Optional()
    private readonly prisma?: PrismaService,
  ) {}

  /**
   * Business purpose: Show actual native execution occupancy without creating another Agent Server.
   * Business rules: Only the existing fixed GET capacity endpoint is allowed; worker credentials stay server-side.
   * Execution flow: 1. Resolve trusted runtime configuration. 2. Read bounded aggregate data. 3. Validate its shape.
   * Failure cases: Missing settings, timeouts, redirects, or invalid responses return unavailable, not zero.
   * Side effects: Read-only authenticated HTTP request; never admits, drains, or cancels work.
   */
  async read(): Promise<SystemMonitoringRuntime | null> {
    const baseUrl =
      this.configService?.get("agentServerUrl", { infer: true }) ||
      process.env.LCSP_AGENT_SERVER_URL;
    const key =
      this.configService?.get("worker", { infer: true })?.apiKey ||
      process.env.WORKER_API_KEY;
    if (!baseUrl || !key) return null;
    try {
      // Never forward credentials on redirect or expose a user-selected URL.
      const response = await fetch(
        new URL("/internal/execution-capacity", baseUrl),
        {
          method: "GET",
          headers: { "X-Worker-Api-Key": key },
          redirect: "error",
          signal: AbortSignal.timeout(2000),
        },
      );
      if (!response.ok) return null;
      const reader = response.body?.getReader();
      if (!reader) return null;
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          // Undici's stream value can be typed as any; validate at the I/O boundary.
          const chunk = await reader.read();
          if (chunk.done) break;
          const value: unknown = chunk.value;
          if (!(value instanceof Uint8Array)) {
            await reader.cancel();
            return null;
          }
          size += value.byteLength;
          if (size > 4096) {
            await reader.cancel();
            return null;
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const parsed = responseSchema.safeParse(
        JSON.parse(Buffer.concat(chunks).toString("utf8")),
      );
      if (!parsed.success) return null;
      return this.prisma
        ? { ...parsed.data.data, queueDepth: await this.readQueueDepth() }
        : parsed.data.data;
    } catch {
      return null;
    }
  }

  /**
   * Business purpose: Show the latest API-owned queue depth beside native runtime occupancy.
   * Business rules:
   * - Read only the recent aggregate recorded by the admission controller.
   * Execution flow:
   * 1. Read the capacity report, check freshness and validate the queue counter.
   * Failure cases:
   * - Missing, stale or invalid counters stay unavailable.
   * Side effects:
   * - Performs one read-only aggregate lookup.
   */
  private async readQueueDepth(): Promise<number | null> {
    try {
      const row = await this.prisma?.assessmentRootCapacity.findFirst({
        select: { evaluatedAt: true, databaseMetrics: true },
        orderBy: { evaluatedAt: "desc" },
      });
      if (
        !row?.evaluatedAt ||
        Math.abs(Date.now() - row.evaluatedAt.getTime()) > 60_000
      )
        return null;
      const result = z
        .object({ queued: z.number().int().nonnegative() })
        .safeParse(row.databaseMetrics);
      return result.success ? result.data.queued : null;
    } catch {
      return null;
    }
  }
}
