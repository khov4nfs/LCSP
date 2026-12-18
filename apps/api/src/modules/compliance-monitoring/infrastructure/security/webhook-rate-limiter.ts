import { Inject, Injectable } from "@nestjs/common";
import {
  COMPLIANCE_MONITORING_OPTIONS,
  DEFAULT_WEBHOOK_RATE_LIMIT,
  type ComplianceMonitoringOptions,
} from "../../config/compliance-monitoring.config.js";

const WINDOW_MS = 60_000;
const MAX_KEYS = 10_000;

@Injectable()
export class WebhookRateLimiter {
  private readonly requests = new Map<string, number[]>();

  constructor(
    @Inject(COMPLIANCE_MONITORING_OPTIONS)
    private readonly options: ComplianceMonitoringOptions,
  ) {}

  /**
   * Business purpose: Bound work on the webhook ingress before signature verification.
   * Business rules:
   * - Each monitor/source pair gets a per-instance sliding window, subject to a hard key cap.
   * Execution flow:
   * 1. Drop expired identities when the key cap is reached.
   * 2. Count timestamps inside this pair's window and record the attempt only if capacity remains.
   * Failure cases:
   * - Exceeding the window or key cap denies the attempt. Durable replay protection is handled in PostgreSQL.
   * Side effects:
   * - Retains bounded timestamps in process memory.
   */
  admit(monitorId: string, sourceIp: string, now: number): boolean {
    const key = `${monitorId}:${sourceIp}`;
    const cutoff = now - WINDOW_MS;
    if (!this.requests.has(key) && this.requests.size >= MAX_KEYS) {
      for (const [identity, stamps] of this.requests) {
        if ((stamps.at(-1) ?? 0) <= cutoff) this.requests.delete(identity);
      }
      if (this.requests.size >= MAX_KEYS) return false;
    }
    const recent = (this.requests.get(key) ?? []).filter(
      (stamp) => stamp > cutoff,
    );
    if (
      recent.length >=
      (this.options.webhookRateLimit ?? DEFAULT_WEBHOOK_RATE_LIMIT)
    )
      return false;
    this.requests.set(key, [...recent, now]);
    return true;
  }
}
