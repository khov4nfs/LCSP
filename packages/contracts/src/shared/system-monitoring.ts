import { z } from "zod";

// Strict bounded projections prevent arbitrary collector fields reaching Admin.
const bytes = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const percent = z.number().min(0).max(100);
const counters = z.tuple([bytes, bytes]);
const rates = z.tuple([z.number().nonnegative(), z.number().nonnegative()]);
// Host samples remain explicit and independently bounded from Docker's slower snapshots.
const hostSampleSchema = z.strictObject({
  at: z.iso.datetime(),
  cpuPercent: percent.nullable(),
  memoryUsedBytes: bytes,
  swapUsedBytes: bytes,
  memoryPressure: percent.nullable(),
  network: rates.nullable(),
  disk: rates.nullable(),
});
export const systemMonitoringSnapshotSchema = z
  .object({
    sampledAt: z.iso.datetime(),
    host: z
      .object({
        cpuPercent: z.number().min(0).max(100).nullable(),
        memoryTotalBytes: bytes,
        memoryUsedBytes: bytes,
        swapTotalBytes: bytes,
        swapUsedBytes: bytes,
        diskTotalBytes: bytes,
        diskUsedBytes: bytes,
        diskAvailableBytes: bytes,
      })
      .strict(),
    containers: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-f0-9]{12}$/),
            name: z
              .string()
              .regex(
                /^(?:lcsp[-_])?(?:api|web|agent-runtime(?:-server)?|postgres(?:ql)?|redis|rabbitmq)(?:[-_]\d+)?$/,
              )
              .nullable(),
            cpuPercent: z.number().nonnegative(),
            memoryUsedBytes: bytes,
            memoryLimitBytes: bytes,
            // Lifecycle fields may disappear between Docker stats and the inspect read.
            restartCount: bytes.optional(),
            oomKilled: z.boolean().optional(),
          })
          .strict(),
      )
      .max(500),
    containersComplete: z.boolean(),
    history: z.array(hostSampleSchema).max(300).optional(),
    performance: z
      .strictObject({
        cores: z.array(percent.nullable()).max(512),
        load: z.tuple([
          z.number().nonnegative(),
          z.number().nonnegative(),
          z.number().nonnegative(),
        ]),
        cacheBytes: bytes.nullable(),
        networkTotals: counters.nullable(),
        diskTotals: counters.nullable(),
      })
      .optional(),
    storage: z
      .strictObject({
        sampledAt: z.iso.datetime(),
        imagesBytes: bytes.nullable().optional(),
        containersBytes: bytes.nullable().optional(),
        volumesBytes: bytes.nullable().optional(),
        buildCacheBytes: bytes.nullable().optional(),
      })
      .nullable()
      .optional(),
    // Only numeric process identities and metrics leave the collector; no names or command lines.
    processes: z
      .strictObject({
        sampledAt: z.iso.datetime(),
        complete: z.boolean(),
        rows: z
          .array(
            z.strictObject({
              pid: z.number().int().positive(),
              memoryBytes: bytes,
              cpuPercent: z.number().nonnegative().nullable(),
            }),
          )
          .max(64),
      })
      .nullable()
      .optional(),
  })
  .strict();
export type SystemMonitoringSnapshot = z.infer<
  typeof systemMonitoringSnapshotSchema
>;
// Physical occupancy is not a count of spawned logical agents.
export const systemMonitoringRuntimeSchema = z.strictObject({
  draining: z.boolean(),
  activeNativeRuns: z.number().int().nonnegative(),
  reservedRootRuns: z.number().int().nonnegative(),
  activeNativeRoots: z.number().int().nonnegative(),
  quiescent: z.boolean(),
  // Derived from the API's recent admission report when the database is reachable.
  queueDepth: z.number().int().nonnegative().nullable().optional(),
});
export type SystemMonitoringRuntime = z.infer<
  typeof systemMonitoringRuntimeSchema
>;

export const systemMonitoringResponseSchema = z
  .object({
    snapshot: systemMonitoringSnapshotSchema.nullable(),
    stale: z.boolean(),
    runtime: systemMonitoringRuntimeSchema.nullable().optional(),
  })
  .strict();
export type SystemMonitoringResponse = z.infer<
  typeof systemMonitoringResponseSchema
>;
