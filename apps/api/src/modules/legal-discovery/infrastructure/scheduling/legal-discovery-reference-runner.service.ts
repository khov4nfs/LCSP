import { randomUUID } from "node:crypto";

import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { LegalDiscoveryConfig } from "../../../../config/config.types.js";
import { LegalDiscoveryReferenceService } from "../../application/services/legal-discovery-reference.service.js";

/** How often cited-but-missing laws are matched with the candidates discovery holds. */
const REFERENCE_SCAN_INTERVAL_MS = 3_600_000;

/** Periodically asks the reference service to surface laws that the library's documents cite. */
@Injectable()
export class LegalDiscoveryReferenceRunner
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(LegalDiscoveryReferenceRunner.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly references: LegalDiscoveryReferenceService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Business purpose: Keep the review queue in step with what the library cites, so an administrator sees a
   * missing dependency soon after a draft is updated, without anyone asking for it.
   *
   * Business rules:
   * - Nothing runs unless legal discovery is enabled in configuration.
   * - The scan runs once at startup and then hourly; it only reads and labels, so repeated or concurrent runs on
   *   several API instances are harmless.
   *
   * Execution flow:
   * 1. Return when discovery is disabled.
   * 2. Scan now and register the repeating timer.
   *
   * Failure cases:
   * - A failing scan is logged by `tick` and does not stop the timer.
   *
   * Side effects:
   * - Registers a background timer.
   */
  onModuleInit(): void {
    const settings =
      this.configService.get<LegalDiscoveryConfig>("legalDiscovery");
    if (!settings?.enabled) return;
    void this.tick();
    this.timer = setInterval(
      () => void this.tick(),
      REFERENCE_SCAN_INTERVAL_MS,
    );
    this.timer.unref();
  }

  /**
   * Business purpose: Stop the reference scan when the API shuts down.
   *
   * Business rules:
   * - No timer may outlive the module.
   *
   * Execution flow:
   * 1. Clear the timer when one exists.
   *
   * Failure cases:
   * - None: with no timer registered (discovery disabled) there is nothing to clear and shutdown proceeds.
   *
   * Side effects:
   * - Clears a background timer.
   */
  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Business purpose: Run one reference scan without ever disturbing the API when it fails.
   *
   * Business rules:
   * - A failure is logged and swallowed; the next interval tries again.
   *
   * Execution flow:
   * 1. Ask the reference service to surface referenced candidates under a fresh correlation id.
   *
   * Failure cases:
   * - Any error is logged, not thrown.
   *
   * Side effects:
   * - May update candidates through the reference service.
   */
  async tick(): Promise<void> {
    try {
      await this.references.surfaceReferencedCandidates(randomUUID());
    } catch (error) {
      this.logger.error(
        `Reference discovery failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
