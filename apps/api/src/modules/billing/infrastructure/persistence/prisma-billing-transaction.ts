import { randomUUID } from "node:crypto";
import {
  createUsageTelemetry,
  updateUsageTelemetry,
  projectUsageTelemetry,
} from "./prisma-usage-telemetry.js";
import { ModelUsageRecordKind } from "@prisma/client";
import { Injectable } from "@nestjs/common";
import {
  CreditLedgerSource as PrismaCreditLedgerSource,
  PaymentReconciliationReason,
  PaymentReconciliationStatus,
} from "@prisma/client";
import { Prisma } from "@prisma/client";
import { effectiveRuntimeModelSchema } from "@lcsp/contracts/billing";
import { BillingDomainError } from "../../domain/billing.errors.js";
import {
  AUDIT_DECISIONS,
  AUDIT_REDACTION_STATUSES,
  AUDIT_RESOURCE_TYPES,
  buildAuditEventInput,
} from "@lcsp/contracts/audit";
import {
  fromPrismaCreditLedgerSource,
  toPrismaAuditResourceType,
  toPrismaAuthDecision,
  toPrismaCreditLedgerSource,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type {
  BillingTransactionPort,
  BillingTransactionRepositories,
  LedgerRecord,
} from "../../domain/repositories/billing-transaction.port.js";

@Injectable()
export class PrismaBillingTransaction implements BillingTransactionPort {
  constructor(private readonly prisma: PrismaService) {}
  async runForUser<T>(
    userId: string,
    operation: (repositories: BillingTransactionRepositories) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
      const repositories: BillingTransactionRepositories = {
        lockUserAccount: async (id) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
        },
        wallet: {
          findForUser: (id) =>
            tx.billingWallet.findUnique({ where: { userId: id } }),
          findById: (walletId) =>
            tx.billingWallet.findUnique({ where: { id: walletId } }),
          getOrCreateForUser: async (id) => {
            const found = await tx.billingWallet.findUnique({
              where: { userId: id },
            });
            if (found) return found;
            try {
              return await tx.billingWallet.create({ data: { userId: id } });
            } catch (error) {
              if (this.code(error) === "P2002")
                return tx.billingWallet.findUniqueOrThrow({
                  where: { userId: id },
                });
              throw error;
            }
          },
          compareAndSetProjection: async (i) =>
            (
              await tx.billingWallet.updateMany({
                where: { id: i.walletId, version: i.expectedVersion },
                data: {
                  availableCredits: i.availableCredits,
                  reservedCredits: i.reservedCredits,
                  // Why: WP8 shadow dual-write updates balanceMicrocredits alongside legacy credit columns
                  // only when explicitly supplied so legacy callers remain untouched.
                  ...(i.balanceMicrocredits !== undefined
                    ? { balanceMicrocredits: i.balanceMicrocredits }
                    : {}),
                  ...(i.accountingUnitVersion !== undefined
                    ? { accountingUnitVersion: i.accountingUnitVersion }
                    : {}),
                  version: { increment: 1 },
                },
              })
            ).count === 1,
        },
        ledger: {
          findByIdempotencyKey: async (key) => {
            const row = await tx.creditLedgerEntry.findUnique({
              where: { idempotencyKey: key },
            });
            return row ? this.mapLedgerRow(row) : null;
          },
          append: async (i) => {
            try {
              // Why: Translate canonical contract CreditLedgerSource to Prisma enum at the persistence
              // boundary while keeping ledgerSource optional for legacy TEST callers.
              const created = await tx.creditLedgerEntry.create({
                data: {
                  userId: i.userId,
                  walletId: i.walletId,
                  deltaCredits: i.deltaCredits,
                  ...(i.deltaMicrocredits !== undefined
                    ? { deltaMicrocredits: i.deltaMicrocredits }
                    : {}),
                  ...(i.accountingUnitVersion !== undefined
                    ? { accountingUnitVersion: i.accountingUnitVersion }
                    : {}),
                  idempotencyKey: i.idempotencyKey,
                  source: i.source,
                  ...(i.ledgerSource !== undefined
                    ? {
                        ledgerSource: toPrismaCreditLedgerSource(
                          i.ledgerSource,
                        ),
                      }
                    : {}),
                  referenceId: i.referenceId,
                  billingOrderId: i.billingOrderId,
                },
              });
              return this.mapLedgerRow(created);
            } catch (error) {
              if (this.code(error) === "P2002")
                throw new Error("DUPLICATE_LEDGER_IDEMPOTENCY", {
                  cause: error,
                });
              throw error;
            }
          },
          listForWallet: async (walletId) => {
            const rows = await tx.creditLedgerEntry.findMany({
              where: { walletId },
              orderBy: { createdAt: "asc" },
            });
            return rows.map((row) => this.mapLedgerRow(row));
          },
          listUnmigrated: async (batchSize = 100) => {
            const rows = await tx.creditLedgerEntry.findMany({
              where: { deltaMicrocredits: null },
              take: batchSize,
              orderBy: { createdAt: "asc" },
            });
            return rows.map((row) => this.mapLedgerRow(row));
          },
          backfillDeltaMicrocredits: async (
            id,
            deltaMicrocredits,
            accountingUnitVersion = 1,
          ) => {
            const updated = await tx.creditLedgerEntry.updateMany({
              where: { id, deltaMicrocredits: null },
              data: { deltaMicrocredits, accountingUnitVersion },
            });
            return updated.count === 1;
          },
        },
        order: {
          findByPaymentCode: (paymentCode) =>
            tx.billingOrder.findUnique({ where: { paymentCode } }),
          findByPaymentCodes: (paymentCodes) =>
            tx.billingOrder.findMany({
              where: { paymentCode: { in: paymentCodes } },
            }),
          findById: (id) => tx.billingOrder.findUnique({ where: { id } }),
          findByIdempotencyKey: (userId, key) =>
            tx.billingOrder.findUnique({
              where: { userId_idempotencyKey: { userId, idempotencyKey: key } },
            }),
          findForUser: (userId, id) =>
            tx.billingOrder.findFirst({ where: { id, userId } }),
          listForUser: async ({ userId, skip, take }) => {
            const [orders, totalCount] = await Promise.all([
              tx.billingOrder.findMany({
                where: { userId },
                orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                skip,
                take,
              }),
              tx.billingOrder.count({ where: { userId } }),
            ]);
            return { orders, totalCount };
          },
          createPending: (i) => tx.billingOrder.create({ data: i }),
          transition: async (id, from, to) =>
            (
              await tx.billingOrder.updateMany({
                where: { id, status: from },
                data: {
                  status: to,
                  ...(to === "CREDITED" ? { creditedAt: new Date() } : {}),
                },
              })
            ).count === 1,
        },
        payment: {
          // Pending callback existence is not reconciliation completion and must never skip the credit transaction.
          findById: (id) =>
            tx.paymentTransaction.findFirst({
              where: { id, processingComplete: true },
            }),
          findByProviderTransaction: (provider, id) =>
            tx.paymentTransaction.findFirst({
              where: {
                provider,
                providerTransactionId: id,
                processingComplete: true,
              },
            }),
          /**
           * Business purpose: Commit a reconciled decision onto the existing callback receipt.
           * Business rules:
           * - The caller holds the payment identity lock; completed decisions are not overwritten.
           * Execution flow: 1. Locate the pending receipt. 2. Promote it once. 3. Return the durable decision.
           * Failure cases:
           * - Persistence failure rolls back the enclosing wallet/ledger/order transaction.
           * Side effects:
           * - Updates the same payment row; no second financial transaction is inserted.
           */
          create: async (i) => {
            const existing = await tx.paymentTransaction.findUnique({
              where: {
                provider_providerTransactionId: {
                  provider: i.provider,
                  providerTransactionId: i.providerTransactionId,
                },
              },
            });
            if (existing) {
              if (existing.processingComplete) return existing;
              await tx.paymentTransaction.updateMany({
                where: { id: existing.id, processingComplete: false },
                data: {
                  ...i,
                  processingComplete: true,
                } as Prisma.PaymentTransactionUncheckedUpdateManyInput,
              });
              return tx.paymentTransaction.findUniqueOrThrow({
                where: { id: existing.id },
              });
            }
            return tx.paymentTransaction.create({
              data: {
                ...i,
                processingComplete: true,
              } as Prisma.PaymentTransactionUncheckedCreateInput,
            });
          },
          setStatus: async (
            id,
            status,
            userId,
            billingOrderId,
            reason,
            expectedVersion,
          ) => {
            const updated = await tx.paymentTransaction.updateMany({
              where: {
                id,
                processingComplete: true,
                ...(expectedVersion === undefined
                  ? {}
                  : { reconciliationVersion: expectedVersion }),
              },
              data: {
                reconciliationStatus: status as PaymentReconciliationStatus,
                reconciliationReason:
                  reason === undefined
                    ? undefined
                    : reason
                      ? (reason as PaymentReconciliationReason)
                      : null,
                reconciliationVersion: { increment: 1 },
                userId,
                billingOrderId,
                reconciledAt: new Date(),
              },
            });
            if (updated.count !== 1)
              throw new Error("RECONCILIATION_VERSION_CONFLICT");
            return tx.paymentTransaction.findUniqueOrThrow({ where: { id } });
          },
        },
        webhook: {
          /**
           * Business purpose: Reuse or establish one pending receipt for reconciliation's payment identity.
           * Business rules:
           * - Signature authority is not fabricated by synchronous reconciliation; existing verified metadata is preserved.
           * Execution flow: 1. Find the receipt under the caller's lock. 2. Insert pending if absent. 3. Return its stable webhook alias.
           * Failure cases:
           * - Database failure aborts the enclosing financial operation.
           * Side effects:
           * - Inserts metadata in PaymentTransaction only; no separate webhook table.
           */
          recordReceived: async (i) => {
            const found = await tx.paymentTransaction.findUnique({
              where: {
                provider_providerTransactionId: {
                  provider: i.provider,
                  providerTransactionId: i.providerTransactionId,
                },
              },
            });
            if (found) return { id: found.webhookEventId ?? found.id };
            const id = randomUUID();
            await tx.paymentTransaction.create({
              data: {
                id,
                webhookEventId: id,
                provider: i.provider,
                providerTransactionId: i.providerTransactionId,
                amountMinorUnits: i.amountMinorUnits,
                processingComplete: false,
                sanitizedPayload: i.sanitizedPayload as Prisma.InputJsonValue,
              },
            });
            return { id };
          },
          findAcceptedById: async (id) => {
            const row = await tx.paymentTransaction.findUnique({
              where: { webhookEventId: id },
            });
            if (!row) return null;
            const payload = (row.sanitizedPayload ?? {}) as Record<
              string,
              unknown
            >;
            const amount = payload.amountMinorUnits;
            return {
              id: row.webhookEventId ?? row.id,
              provider: row.provider,
              providerTransactionId: row.providerTransactionId,
              paymentCode:
                typeof payload.paymentCode === "string"
                  ? payload.paymentCode
                  : null,
              paymentCodes: Array.isArray(payload.paymentCodes)
                ? payload.paymentCodes.filter(
                    (value): value is string => typeof value === "string",
                  )
                : typeof payload.paymentCode === "string"
                  ? [payload.paymentCode]
                  : [],
              amountMinorUnits:
                typeof amount === "string" ? BigInt(amount) : 0n,
              transferDirection:
                payload.transferDirection === "IN" ||
                payload.transferDirection === "OUT"
                  ? payload.transferDirection
                  : "UNKNOWN",
              sanitizedPayload: row.sanitizedPayload,
              securityAcceptedAt: row.securityAcceptedAt,
              processedAt: row.processedAt,
            };
          },
          markProcessed: async (id, processedAt) =>
            (
              await tx.paymentTransaction.updateMany({
                where: { webhookEventId: id, processedAt: null },
                data: { processedAt },
              })
            ).count === 1,
        },
        // Observations share receipt storage, but this port never grants settlement authority.
        usage: {
          update: (id, data) => updateUsageTelemetry(tx, id, data),
          findByInvocation: async (userId, invocationId, runId) => {
            const row = await tx.modelUsageReceipt.findFirst({
              where: {
                recordKind: ModelUsageRecordKind.TELEMETRY,
                userId,
                observedInvocationId: invocationId,
                ...(userId === null ? { runId } : {}),
              },
            });
            return row ? projectUsageTelemetry(row) : null;
          },
          findByProviderResponse: async (provider, providerResponseId) => {
            const row = await tx.modelUsageReceipt.findFirst({
              where: {
                recordKind: ModelUsageRecordKind.TELEMETRY,
                provider,
                providerResponseId,
              },
            });
            return row ? projectUsageTelemetry(row) : null;
          },
          create: (i) => createUsageTelemetry(tx, i),
        },
        runtimePolicy: {
          /**
           * Business purpose: Preserve routing-version identity without a separate policy table.
           * Business rules:
           * - A role/version cannot be rebound to another provider/model already recorded in usage.
           * Execution flow: 1. Lock the role/version. 2. Read inline metadata. 3. Validate and return it.
           * Failure cases:
           * - Conflicting models or invalid stored metadata abort the transaction.
           * Side effects:
           * - Holds a transaction-scoped advisory lock; no standalone snapshot is inserted.
           */
          ensure: async (input) => {
            // Serialize by role/version across users until the enclosing usage insert commits.
            // No snapshot row is inserted; existing invocation metadata owns the identity.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('billing-runtime-policy'), hashtext(${JSON.stringify([input.role, input.policyVersion])}))`;
            const existing = await tx.modelUsageReceipt.findFirst({
              where: {
                recordKind: ModelUsageRecordKind.TELEMETRY,
                agentRole: input.role,
                effectiveRuntimeModel: {
                  path: ["policyVersion"],
                  equals: input.policyVersion,
                },
              },
              select: { effectiveRuntimeModel: true },
            });
            if (!existing) return input;
            const stored = effectiveRuntimeModelSchema.parse(
              existing.effectiveRuntimeModel,
            );
            if (
              stored.provider !== input.provider ||
              stored.model !== input.model
            ) {
              throw new BillingDomainError(
                "Runtime model policy version already bound to a different model",
              );
            }
            return {
              role: input.role,
              ...stored,
              effectiveAt: new Date(stored.effectiveAt),
            };
          },
        },
        audit: {
          append: async (i) => {
            const event = buildAuditEventInput({
              eventType: i.eventType,
              actorId: i.actorId,
              sessionId: i.sessionId,
              correlationId: i.correlationId,
              resourceType: AUDIT_RESOURCE_TYPES.httpRoute,
              resourceId: i.resourceId,
              decision: AUDIT_DECISIONS.allow,
              result: "RECORDED",
              redactionStatus: AUDIT_REDACTION_STATUSES.none,
              payload: i.payload,
            });
            await tx.auditEvent.create({
              data: {
                id: crypto.randomUUID(),
                eventType: event.eventType,
                actorId: event.actorId,
                sessionId: event.sessionId ?? null,
                correlationId: event.correlationId,
                resourceType: toPrismaAuditResourceType(
                  AUDIT_RESOURCE_TYPES.httpRoute,
                ),
                resourceId: event.resourceId,
                decision: event.decision
                  ? toPrismaAuthDecision(event.decision)
                  : null,
                payload: event.payload as Prisma.InputJsonValue,
              },
            });
          },
        },
      };
      return operation(repositories);
    });
  }
  private mapLedgerRow(row: {
    id: string;
    walletId: string;
    userId: string;
    deltaCredits: bigint;
    deltaMicrocredits: bigint | null;
    accountingUnitVersion: number;
    idempotencyKey: string;
    source: string;
    ledgerSource: PrismaCreditLedgerSource | null;
    referenceId: string | null;
    billingOrderId: string | null;
    admissionId?: string | null;
    originalLedgerEntryId?: string | null;
  }): LedgerRecord {
    // Why: Preserve ledgerSource, admissionId, and originalLedgerEntryId across the Prisma boundary
    // so downstream reconciliation and rollback parity guards can detect microcredit-only entries.
    // How: Translate PrismaCreditLedgerSource via fromPrismaCreditLedgerSource and normalize optional link IDs to null.
    // Invariants: Never leaks Prisma enum types outside the persistence adapter.
    return {
      id: row.id,
      walletId: row.walletId,
      userId: row.userId,
      deltaCredits: row.deltaCredits,
      deltaMicrocredits: row.deltaMicrocredits,
      accountingUnitVersion: row.accountingUnitVersion,
      idempotencyKey: row.idempotencyKey,
      source: row.source,
      ledgerSource: row.ledgerSource
        ? fromPrismaCreditLedgerSource(row.ledgerSource)
        : null,
      referenceId: row.referenceId,
      billingOrderId: row.billingOrderId,
      admissionId: row.admissionId ?? null,
      originalLedgerEntryId: row.originalLedgerEntryId ?? null,
    };
  }

  private code(error: unknown): string | undefined {
    return typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : undefined;
  }
}
