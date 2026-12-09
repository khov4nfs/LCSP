import { randomUUID } from "node:crypto";

import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  LEGAL_DISCOVERY_RUN_COMMAND,
  type LegalDiscoveryJobKind,
  type LegalDiscoverySource,
} from "@lcsp/contracts/legal-discovery";
import { OUTBOX_AGGREGATE_TYPES } from "@lcsp/contracts/outbox";

import type { LegalDiscoveryConfig } from "../../../../config/config.types.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import { LEGAL_DISCOVERY_JOB_DEFINITIONS } from "../../config/legal-discovery-jobs.config.js";

/** Enqueues the scheduled discovery commands that the Python worker consumes. */
@Injectable()
export class LegalDiscoveryScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LegalDiscoveryScheduler.name);
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly outbox: OutboxRepository,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Business purpose: Start the recurring discovery jobs so new official documents and changes to library
   * documents are looked for without anyone remembering to.
   *
   * Business rules:
   * - Nothing runs unless discovery is enabled in configuration; each job also has its own switch and interval.
   * - Every enabled job runs once at startup and then on its own interval; instances that start in the same
   *   interval bucket enqueue the same command only once (idempotency key).
   *
   * Execution flow:
   * 1. Read the discovery configuration and return when it is disabled.
   * 2. For each enabled job, enqueue it now and register a repeating timer.
   *
   * Failure cases:
   * - A failing enqueue is logged and does not stop the timers; the next interval tries again.
   *
   * Side effects:
   * - Registers background timers and enqueues outbox commands.
   */
  onModuleInit(): void {
    const settings =
      this.configService.get<LegalDiscoveryConfig>("legalDiscovery");
    if (!settings?.enabled) {
      this.logger.log("Legal discovery scheduler is disabled by configuration");
      return;
    }
    for (const definition of LEGAL_DISCOVERY_JOB_DEFINITIONS) {
      const job = settings.jobs[definition.configKey];
      if (!job.enabled) continue;
      void this.tick(definition.source, definition.jobKind, new Date());
      const timer = setInterval(() => {
        void this.tick(definition.source, definition.jobKind, new Date());
      }, job.intervalMs);
      timer.unref();
      this.timers.push(timer);
      this.logger.log(
        `Legal discovery job ${definition.source}/${definition.jobKind} scheduled every ${job.intervalMs}ms`,
      );
    }
  }

  /**
   * Business purpose: Stop the recurring jobs when the API shuts down.
   *
   * Business rules:
   * - No timer may outlive the module, so shutdown is not blocked by background work.
   *
   * Execution flow:
   * 1. Clear every registered timer and forget it.
   *
   * Failure cases:
   * - None: clearing an already cleared timer is harmless.
   *
   * Side effects:
   * - Clears background timers.
   */
  onModuleDestroy(): void {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
  }

  /**
   * Business purpose: Ask the discovery worker to run one job now, exactly once per interval across API
   * instances and restarts.
   *
   * Business rules:
   * - The command carries only the source and job kind; the worker owns what to fetch.
   * - The idempotency key combines source, job kind and the interval bucket of `now`, so a repeat inside the
   *   same interval creates no second command.
   * - The job's scheduling failure never propagates: a missed tick is retried at the next interval.
   *
   * Execution flow:
   * 1. Compute the interval bucket from the job's configured interval.
   * 2. Enqueue `cron.legal-discovery.run.v1` through the outbox with that idempotency key.
   *
   * Failure cases:
   * - Outbox or database errors are logged and swallowed.
   *
   * Side effects:
   * - Inserts at most one outbox message (published to RabbitMQ by the outbox publisher).
   */
  async tick(
    source: LegalDiscoverySource,
    jobKind: LegalDiscoveryJobKind,
    now: Date,
  ): Promise<void> {
    try {
      const definition = LEGAL_DISCOVERY_JOB_DEFINITIONS.find(
        (candidate) =>
          candidate.source === source && candidate.jobKind === jobKind,
      );
      const settings =
        this.configService.get<LegalDiscoveryConfig>("legalDiscovery");
      const intervalMs = definition
        ? (settings?.jobs[definition.configKey].intervalMs ?? 3_600_000)
        : 3_600_000;
      const bucket = Math.floor(now.getTime() / intervalMs);
      await this.outbox.enqueue({
        aggregateType: OUTBOX_AGGREGATE_TYPES.legalSource,
        aggregateId: `${source}:${jobKind}`,
        eventType: LEGAL_DISCOVERY_RUN_COMMAND,
        correlationId: randomUUID(),
        idempotencyKey: `legal-discovery:${source}:${jobKind}:${bucket}`,
        payload: { source, jobKind },
      });
    } catch (error) {
      this.logger.error(
        `Failed to enqueue legal discovery ${source}/${jobKind}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
