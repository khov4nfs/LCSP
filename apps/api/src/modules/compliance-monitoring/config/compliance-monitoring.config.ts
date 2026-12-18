/** Injection token for the resolved monitoring options, so services never read raw configuration themselves. */
export const COMPLIANCE_MONITORING_OPTIONS = Symbol(
  "COMPLIANCE_MONITORING_OPTIONS",
);

/** Resolved `complianceMonitoring` configuration (see `apps/api/src/config/config.ts`). */
export interface ComplianceMonitoringOptions {
  enabled: boolean;
  /** Per-repository branch-head poll interval. */
  pollIntervalMs: number;
  /** Quiet window before a burst of changes becomes one ready event. */
  settleMs: number;
  /** Repositories claimed per poll tick. */
  batchSize: number;
  /** Consecutive failures that open the monitor's circuit breaker (resume is a customer action). */
  failureThreshold: number;
}

/** Configuration key of the monitoring options in the Nest config tree. */
export const COMPLIANCE_MONITORING_CONFIG_KEY = "complianceMonitoring";

/** How often the runner looks for due repositories; never slower than the poll interval itself. */
export const MONITOR_POLL_TICK_MS = 60_000;

/** Upper bound of the exponential back-off after transient provider errors. */
export const MONITOR_BACKOFF_CAP_MS = 6 * 60 * 60 * 1000;

/** Consecutive "branch not found" observations needed before a branch counts as deleted. */
export const BRANCH_MISSING_CONFIRMATIONS = 2;

/** Largest exponent applied to the poll interval during back-off (keeps the multiplication finite). */
export const MONITOR_BACKOFF_MAX_EXPONENT = 10;
