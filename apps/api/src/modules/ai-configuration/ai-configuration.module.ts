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
  imports: [ConfigModule, PrismaModule],
  controllers: [AiConfigurationController, AiConfigurationWorkerController],
  providers: [
    AiConfigurationRepository,
    AiConfigurationService,
    { provide: APP_INTERCEPTOR, useClass: AiConfigurationRefreshInterceptor },
  ],
  exports: [AiConfigurationService],
})
export class AiConfigurationModule {}
