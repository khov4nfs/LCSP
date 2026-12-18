import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { COMPLIANCE_RULE_SET_EVENT_TYPES } from "@lcsp/contracts/compliance-rule-set";
import { z } from "zod";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { RabbitMqClient } from "../../../../platform/outbox/rabbitmq.client.js";
import {
  COMPLIANCE_MONITORING_OPTIONS,
  type ComplianceMonitoringOptions,
} from "../../config/compliance-monitoring.config.js";

const ACTIVATION_TOPICS = [
  COMPLIANCE_RULE_SET_EVENT_TYPES.ruleSetActivated,
  COMPLIANCE_RULE_SET_EVENT_TYPES.ruleSetReactivated,
];
// Both publication producers send an opaque rule-set reference in the outbox payload.
const activationSchema = z.object({
  ruleSetVersionRef: z.string().regex(/^compliance-rule-set:[^:\s]+$/),
});

@Injectable()
export class RuleSetActivatedConsumer implements OnModuleInit {
  private readonly logger = new Logger(RuleSetActivatedConsumer.name);

  constructor(
    private readonly rabbitMq: RabbitMqClient,
    private readonly prisma: PrismaService,
    @Inject(COMPLIANCE_MONITORING_OPTIONS)
    private readonly options: ComplianceMonitoringOptions,
  ) {}

  /**
   * Business purpose: Wake legal monitoring when a reviewed Rule Set is published or restored.
   * Business rules:
   * - Subscribe only to canonical publication events while monitoring is enabled.
   * Execution flow:
   * 1. Register one durable listener for each publication topic.
   * Failure cases:
   * - Log subscription failures. The regular sweep remains authoritative.
   * Side effects:
   * - Opens broker subscriptions, with no database or assessment writes at startup.
   */
  onModuleInit(): void {
    if (!this.options.enabled) return;
    for (const routingKey of ACTIVATION_TOPICS) {
      void this.rabbitMq
        .consume({
          queue: `compliance-monitoring.${routingKey}`,
          routingKey,
          handler: (payload) => this.wake(payload),
        })
        .catch(() =>
          this.logger.error("Rule Set activation listener unavailable"),
        );
    }
  }

  /**
   * Business purpose: Bring forward due checks after official activation so monitors see published changes promptly.
   * Business rules:
   * - Valid activation signals only adjust the schedule of legal monitors. The sweep independently reads active law.
   * Execution flow:
   * 1. Validate the published Rule Set identifier.
   * 2. Move later checks to the current time without delaying checks already due.
   * Failure cases:
   * - Malformed messages are acknowledged. Database errors propagate for broker redelivery.
   * Side effects:
   * - Updates nextLegalCheckAt only.
   */
  async wake(
    payload: Record<string, unknown>,
    now = new Date(),
  ): Promise<void> {
    if (!this.options.enabled || !activationSchema.safeParse(payload).success)
      return;
    await this.prisma.complianceMonitor.updateMany({
      where: {
        enabled: true,
        monitorLegalChanges: true,
        pausedReason: null,
        nextLegalCheckAt: { gt: now },
      },
      data: { nextLegalCheckAt: now },
    });
  }
}
