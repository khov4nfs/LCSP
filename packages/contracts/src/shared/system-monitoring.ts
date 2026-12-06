import { z } from "zod";

// Strict bounded projections prevent arbitrary collector fields reaching Admin.
const bytes = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const systemMonitoringSnapshotSchema = z.object({
  sampledAt: z.iso.datetime(),
  host: z.object({
    cpuPercent: z.number().min(0).max(100).nullable(),
    memoryTotalBytes: bytes,
    memoryUsedBytes: bytes,
    swapTotalBytes: bytes,
    swapUsedBytes: bytes,
    diskTotalBytes: bytes,
    diskUsedBytes: bytes,
    diskAvailableBytes: bytes,
  }).strict(),
  containers: z.array(z.object({
    id: z.string().regex(/^[a-f0-9]{12}$/),
    name: z.string().regex(/^(?:lcsp[-_])?(?:api|web|agent-runtime(?:-server)?|postgres(?:ql)?|redis|rabbitmq)(?:[-_]\d+)?$/).nullable(),
    cpuPercent: z.number().nonnegative(),
    memoryUsedBytes: bytes,
    memoryLimitBytes: bytes,
  }).strict()).max(500),
  containersComplete: z.boolean(),
}).strict();
// Physical occupancy is not a count of spawned logical agents.
export const systemMonitoringRuntimeSchema = z.strictObject({
  draining: z.boolean(),
  activeNativeRuns: z.number().int().nonnegative(),
  reservedRootRuns: z.number().int().nonnegative(),
  activeNativeRoots: z.number().int().nonnegative(),
  quiescent: z.boolean(),
});
export type SystemMonitoringRuntime = z.infer<typeof systemMonitoringRuntimeSchema>;

export const systemMonitoringResponseSchema = z.object({
  snapshot: systemMonitoringSnapshotSchema.nullable(),
  stale: z.boolean(),
  runtime: systemMonitoringRuntimeSchema.nullable().optional(),
}).strict();
export type SystemMonitoringResponse = z.infer<typeof systemMonitoringResponseSchema>;
