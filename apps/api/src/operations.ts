// Reviewed operator scripts use the real compiled accounting/publisher boundaries.
export { PrismaService } from "./infrastructure/prisma/prisma.service.js";
export { BillingAccountingKernel } from "./modules/billing/application/shared/billing-accounting.kernel.js";
export { PrismaBillingTransaction } from "./modules/billing/infrastructure/persistence/prisma-billing-transaction.js";
export { OutboxRepository } from "./platform/outbox/outbox.repository.js";
export { RabbitMqClient } from "./platform/outbox/rabbitmq.client.js";
// Local-development pricing bootstrap uses the direct immutable snapshot handler.
export { AuditWriterService } from "./platform/audit/audit-writer.service.js";
export { RuntimeModelAllowlistService } from "./modules/billing/application/shared/runtime-model-allowlist.service.js";
export { ModelPricingCalculatorService } from "./modules/billing/application/shared/model-pricing-calculator.service.js";
export { PrismaModelPricingRepository } from "./modules/billing/infrastructure/persistence/prisma-model-pricing.repository.js";
export {
  computeModelPricingRequestFingerprint,
  MODEL_PRICING_FINGERPRINT_ACTIONS,
} from "./modules/billing/domain/model-pricing-fingerprint.js";

// Local pricing seed uses the same direct creation path as the Admin API.
export { CreateModelTariffSnapshotCommand } from "./modules/billing/application/commands/create-model-tariff-snapshot/create-model-tariff-snapshot.command.js";
export { CreateModelTariffSnapshotHandler } from "./modules/billing/application/commands/create-model-tariff-snapshot/create-model-tariff-snapshot.handler.js";

// Presentation operators verify artifacts through the same fingerprint, storage and loader boundaries as the API.
export { decisionFingerprint } from "./modules/assessment/domain/decision-fingerprint.js";
export { ArtifactStorageService } from "./platform/storage/artifact-storage.service.js";
export { AssessmentReportLoader } from "./modules/assessment/infrastructure/persistence/assessment-report.loader.js";
