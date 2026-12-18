import { Global, Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { CqrsModule } from "@nestjs/cqrs";

import type { AppConfig } from "../../config/config.types.js";
import { OutboxDlqController } from "./outbox-dlq.controller.js";
import { OutboxDlqService } from "./outbox-dlq.service.js";
import { OutboxPublisherService } from "./outbox-publisher.service.js";
import { OutboxRepository } from "./outbox.repository.js";
import { RabbitMqClient } from "./rabbitmq.client.js";
import { LEGAL_DISCOVERY_EMAIL_DELIVERER } from "./legal-discovery-email-deliverer.port.js";
import { COMPLIANCE_CHANGE_EMAIL_DELIVERER } from "./compliance-change-email-deliverer.port.js";
import { NOTIFICATION_OUTBOX_DELIVERER } from "./notification-outbox-deliverer.port.js";
import { ComplianceChangeEmailDeliveryService } from "../../modules/compliance-monitoring/infrastructure/delivery/compliance-change-email-delivery.service.js";
import { LegalDiscoveryEmailDeliveryService } from "../../modules/legal-discovery/infrastructure/delivery/legal-discovery-email-delivery.service.js";
import { HumanRequestEmailDeliveryService } from "../../modules/notifications/infrastructure/delivery/human-request-email-delivery.service.js";

/**
 * Registers transactional-outbox persistence, publishing, DLQ recovery, and RabbitMQ infrastructure globally.
 */
@Global()
@Module({
  imports: [ConfigModule, CqrsModule],
  controllers: [OutboxDlqController],
  providers: [
    OutboxRepository,
    OutboxDlqService,
    {
      provide: RabbitMqClient,
      inject: [ConfigService],
      /**
       * Creates the RabbitMQ client from the central ConfigService.
       *
       * Rationale: Injects both the broker URL and target topic exchange from validated AppConfig,
       * removing unmanaged process.env reads inside RabbitMqClient.
       * Mechanism: Resolves rabbitmq.url and rabbitmq.exchange with fallback to canonical defaults.
       * Invariants: Guarantees publisher assertions use the configured environment exchange.
       *
       * @param configService - Runtime configuration source for RabbitMQ broker parameters.
       * @returns Configured RabbitMQ client instance.
       */
      useFactory: (configService: ConfigService<AppConfig>) => {
        const rabbitmq = configService.get<AppConfig["rabbitmq"]>("rabbitmq");
        const outbox = configService.get<AppConfig["outbox"]>("outbox");
        return new RabbitMqClient(
          rabbitmq?.url ?? "",
          rabbitmq?.exchange ?? "lcsp.events",
          outbox?.brokerConnectTimeoutMs ?? 5_000,
          outbox?.brokerPublishTimeoutMs ?? 5_000,
        );
      },
    },
    OutboxPublisherService,
    HumanRequestEmailDeliveryService,
    {
      provide: NOTIFICATION_OUTBOX_DELIVERER,
      useExisting: HumanRequestEmailDeliveryService,
    },
    LegalDiscoveryEmailDeliveryService,
    {
      provide: LEGAL_DISCOVERY_EMAIL_DELIVERER,
      useExisting: LegalDiscoveryEmailDeliveryService,
    },
    ComplianceChangeEmailDeliveryService,
    {
      provide: COMPLIANCE_CHANGE_EMAIL_DELIVERER,
      useExisting: ComplianceChangeEmailDeliveryService,
    },
  ],
  exports: [OutboxRepository, RabbitMqClient],
})
export class OutboxModule {}
