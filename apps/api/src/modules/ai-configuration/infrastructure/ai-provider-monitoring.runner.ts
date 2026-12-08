import {
  Injectable,
  Logger,
  type OnModuleInit,
  type OnModuleDestroy,
} from "@nestjs/common";
import { AiProviderMonitoringService } from "../application/services/ai-provider-monitoring.service.js";
import { AiProviderAlertService } from "../application/services/ai-provider-alert.service.js";
@Injectable()
export class AiProviderMonitoringRunner
  implements OnModuleInit, OnModuleDestroy
{
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private readonly logger = new Logger(AiProviderMonitoringRunner.name);
  constructor(
    private readonly monitoring: AiProviderMonitoringService,
    private readonly alerts: AiProviderAlertService,
  ) {}
  // One API-owned lifecycle timer is sufficient; repository leases coordinate multiple API processes.
  onModuleInit() {
    this.timer = setInterval(() => {
      void this.run();
    }, 60_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
  /**
   * Business purpose: Schedule quota checks and durable alert delivery each minute in the existing API process.
   * Business rules:
   * - Do not overlap local ticks; delivery still runs when account polling fails.
   * Execution flow:
   * 1. Poll monitoring state. 2. Dispatch queued alerts. 3. Release the local latch.
   * Failure cases:
   * - Bounded error labels are logged and the next scheduled tick can retry.
   * Side effects:
   * - Delegated provider metadata reads, monitoring writes and opted-in email delivery.
   */
  async run() {
    if (this.busy) return;
    this.busy = true;
    try {
      try {
        await this.monitoring.tick();
      } catch {
        this.logger.warn("AI_PROVIDER_MONITORING_FAILED");
      }
      try {
        await this.alerts.deliver();
      } catch {
        this.logger.warn("AI_PROVIDER_ALERT_DISPATCH_FAILED");
      }
    } finally {
      this.busy = false;
    }
  }
}
