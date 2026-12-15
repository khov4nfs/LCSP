import { DeepSeekAiProviderAdapter } from "./infrastructure/providers/deepseek-ai-provider.adapter.js";
import { AiProviderHistoryService } from "./application/services/ai-provider-history.service.js";
import { AiProviderEvidenceRepository } from "./infrastructure/persistence/ai-provider-evidence.repository.js";
import { AiProviderAlertService } from "./application/services/ai-provider-alert.service.js";
import { AiProviderMonitoringRunner } from "./infrastructure/ai-provider-monitoring.runner.js";
import { MailModule } from "../../platform/mail/mail.module.js";
import { AiProviderMonitoringService } from "./application/services/ai-provider-monitoring.service.js";
import { AiProviderMonitoringRepository } from "./infrastructure/persistence/ai-provider-monitoring.repository.js";
import { AiProviderManagementService } from "./application/services/ai-provider-management.service.js";
import { AiProviderHttpClient } from "./infrastructure/http/ai-provider-http.client.js";
import { TeamSocloAiProviderAdapter } from "./infrastructure/providers/teamsoclo-ai-provider.adapter.js";
import { AiProviderAdapterRegistry } from "./application/services/ai-provider-adapter-registry.js";
import {
  Global,
  Injectable,
  Module,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { ConfigModule } from "@nestjs/config";
import { PrismaModule } from "../../infrastructure/prisma/prisma.module.js";
import { AiConfigurationRepository } from "./ai-configuration.repository.js";
import { AiConfigurationService } from "./ai-configuration.service.js";
import {
  AiConfigurationController,
  AiConfigurationWorkerController,
} from "./ai-configuration.controller.js";
@Injectable()
class AiConfigurationRefreshInterceptor implements NestInterceptor {
  constructor(private readonly service: AiConfigurationService) {}
  /**
   * Business purpose: Keep API routing authority current across multiple server processes.
   * Business rules:
   * - A database failure must not silently authorize a model from stale configuration.
   * Execution flow: 1. Refresh the versioned settings. 2. Delegate to the guarded request handler.
   * Failure cases:
   * - Refresh failure prevents the handler from executing.
   * Side effects:
   * - One metadata read per HTTP request; never decrypts secrets.
   */
  async intercept(_context: ExecutionContext, next: CallHandler) {
    // Refresh before command handlers use the synchronous allowlist projection.
    await this.service.refresh();
    return next.handle();
  }
}
@Global()
@Module({
  imports: [ConfigModule, PrismaModule, MailModule],
  controllers: [AiConfigurationController, AiConfigurationWorkerController],
  providers: [
    AiConfigurationRepository,
    AiConfigurationService,
    AiProviderManagementService,
    AiProviderHistoryService,
    AiProviderEvidenceRepository,
    AiProviderMonitoringService,
    AiProviderMonitoringRepository,
    AiProviderAlertService,
    AiProviderMonitoringRunner,
    // Management integration is opt-in metadata; existing inference routing continues through protocol and model settings.
    AiProviderHttpClient,
    TeamSocloAiProviderAdapter,
    DeepSeekAiProviderAdapter,
    {
      provide: AiProviderAdapterRegistry,
      useFactory: (
        teamSoclo: TeamSocloAiProviderAdapter,
        deepSeek: DeepSeekAiProviderAdapter,
      ) => new AiProviderAdapterRegistry([teamSoclo, deepSeek]),
      inject: [TeamSocloAiProviderAdapter, DeepSeekAiProviderAdapter],
    },
    { provide: APP_INTERCEPTOR, useClass: AiConfigurationRefreshInterceptor },
  ],
  exports: [AiConfigurationService, AiProviderAdapterRegistry],
})
export class AiConfigurationModule {}
