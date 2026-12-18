import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_FILTER, APP_INTERCEPTOR } from "@nestjs/core";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { config, createConfigValidationSchema } from "./config/config.js";
import { AiConfigurationModule } from "./modules/ai-configuration/ai-configuration.module.js";
import { AdminModule } from "./modules/admin/admin.module.js";
import { AppFeatureModule } from "./modules/app/app.module.js";
import { AssessmentModule } from "./modules/assessment/assessment.module.js";
import { AuditModule as AuditFeatureModule } from "./modules/audit/audit.module.js";
import { AuthModule } from "./modules/auth/auth.module.js";
import { BillingModule } from "./modules/billing/billing.module.js";
import { GitHubIntegrationModule } from "./modules/github-integration/github-integration.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { ComplianceRuleSetModule } from "./modules/compliance-rule-set/compliance-rule-set.module.js";
import { LegalRuleCatalogModule } from "./modules/legal-rule-catalog/legal-rule-catalog.module.js";
import { ComplianceMonitoringModule } from "./modules/compliance-monitoring/compliance-monitoring.module.js";
import { LegalDiscoveryModule } from "./modules/legal-discovery/legal-discovery.module.js";
import { LegalSourceModule } from "./modules/legal-source/legal-source.module.js";
import { NotificationsModule } from "./modules/notifications/notifications.module.js";
import { AuditModule as AuditPlatformModule } from "./platform/audit/audit.module.js";
import { DevUnsafeHttpTraceMiddleware } from "./platform/logging/dev-unsafe-http-trace.middleware.js";
import { unsafeDevTraceEnabled } from "./platform/logging/dev-unsafe-trace.js";
import { HttpLoggerMiddleware } from "./platform/logging/http-logger.middleware.js";
import { LoggingContextMiddleware } from "./platform/logging/logging-context.middleware.js";
import { MailModule } from "./platform/mail/mail.module.js";
import { OutboxModule } from "./platform/outbox/outbox.module.js";
import {
  HttpExceptionFilter,
  ResponseTransformInterceptor,
} from "./platform/http/index.js";
import { RbacModule } from "./platform/rbac/rbac.module.js";
import { StorageModule } from "./platform/storage/storage.module.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootEnvPath = resolveEnvPath([".env.pm2", ".env"]);
const rootTestEnvPath = resolveEnvPath([".env.test", ".env.pm2", ".env"]);
const workspaceRoot = rootEnvPath ? path.dirname(rootEnvPath) : process.cwd();

function resolveEnvPath(
  filenames: ReadonlyArray<".env" | ".env.test" | ".env.pm2">,
): string | undefined {
  const startDirs = [
    process.cwd(),
    __dirname,
    path.resolve(__dirname, ".."),
    path.resolve(__dirname, "..", ".."),
  ];

  for (const startDir of startDirs) {
    for (const filename of filenames) {
      const resolved = findUpwards(startDir, filename);
      if (resolved) {
        return resolved;
      }
    }
  }

  return undefined;
}

function findUpwards(
  startDir: string,
  filename: ".env" | ".env.test" | ".env.pm2",
): string | undefined {
  let currentDir = path.resolve(startDir);

  while (true) {
    const candidate = path.join(currentDir, filename);
    if (existsSync(candidate)) {
      return candidate;
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return undefined;
    }
    currentDir = parentDir;
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: (process.env.NODE_ENV === "test"
        ? [rootTestEnvPath, rootEnvPath]
        : [rootEnvPath]
      ).filter((value): value is string => typeof value === "string"),
      load: [config],
      validationSchema: createConfigValidationSchema(workspaceRoot),
      validationOptions: { abortEarly: false, allowUnknown: true },
    }),
    AuditPlatformModule,
    MailModule,
    OutboxModule,
    RbacModule,
    StorageModule,
    // System AI settings are shared by Billing allowlisting and internal worker configuration.
    AiConfigurationModule,
    AdminModule,
    BillingModule,
    AppFeatureModule,
    AuthModule,
    AssessmentModule,
    GitHubIntegrationModule,
    AuditFeatureModule,
    ComplianceRuleSetModule,
    LegalRuleCatalogModule,
    LegalSourceModule,
    LegalDiscoveryModule,
    ComplianceMonitoringModule,
    NotificationsModule,
    HealthModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ResponseTransformInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // Fail during API bootstrap if unsafe raw logging was accidentally combined
    // with production mode. Outside explicit unsafe dev tracing this is a no-op.
    unsafeDevTraceEnabled();
    consumer
      .apply(
        LoggingContextMiddleware,
        DevUnsafeHttpTraceMiddleware,
        HttpLoggerMiddleware,
      )
      .forRoutes("*");
  }
}
