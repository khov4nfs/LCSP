import {
  RECONCILIATION_CASE_STATES,
  BILLING_AUDIT_EVENT_TYPES,
} from "@lcsp/contracts/billing";
import type { PrismaClient } from "@prisma/client";
import {
  findReconciliation,
  upsertReconciliation,
  updateReconciliations,
  findReconciliationDecision,
  type ReconciliationFilter,
  type ReconciliationPatch,
  type ReconciliationRecord,
} from "../../src/modules/billing/infrastructure/persistence/admission-reconciliation.store.js";

// Test fixtures use the new physical storage while retaining readable case-oriented assertions.
export function reconciliationFixtures(prisma: PrismaClient) {
  const cases = {
    create: ({
      data,
    }: {
      data: ReconciliationPatch &
        Pick<
          ReconciliationRecord,
          | "caseId"
          | "invocationId"
          | "admissionId"
          | "provider"
          | "providerCorrelationId"
        >;
    }) =>
      prisma.$transaction((tx) =>
        upsertReconciliation(tx, {
          where: { invocationId: data.invocationId },
          create: { state: RECONCILIATION_CASE_STATES.OPEN, ...data },
          update: data,
        }),
      ),
    findUnique: ({
      where,
    }: {
      where: { caseId?: string; invocationId?: string };
    }) => findReconciliation(prisma, where),
    findUniqueOrThrow: async ({
      where,
    }: {
      where: { caseId?: string; invocationId?: string };
    }) => {
      const row = await findReconciliation(prisma, where);
      if (!row) throw new Error("Fixture case not found");
      return row;
    },
    update: ({
      where,
      data,
    }: {
      where: { caseId?: string; invocationId?: string };
      data: ReconciliationPatch;
    }) =>
      prisma.$transaction(async (tx) => {
        const row = await findReconciliation(tx, where);
        if (!row) throw new Error("Fixture case not found");
        return upsertReconciliation(tx, {
          where: { invocationId: row.invocationId },
          create: row,
          update: data,
        });
      }),
    updateMany: ({
      where,
      data,
    }: {
      where: ReconciliationFilter;
      data: ReconciliationPatch;
    }) =>
      prisma.$transaction((tx) => updateReconciliations(tx, { where, data })),
    count: ({ where }: { where?: ReconciliationFilter } = {}) =>
      prisma.billableInvocationAdmission.count({
        where: {
          reconciliationCaseId: where?.caseId ?? { not: null },
          ...(where?.invocationId ? { invocationId: where.invocationId } : {}),
          ...(where?.state ? { reconciliationState: where.state } : {}),
        },
      }),
  };
  return {
    cases,
    decisions: {
      findMany: async ({
        where,
      }: {
        where: { caseId: string };
        select?: unknown;
      }) =>
        (
          await prisma.auditEvent.findMany({
            where: {
              resourceId: where.caseId,
              eventType: BILLING_AUDIT_EVENT_TYPES.reconciliationDecided,
            },
          })
        ).map((row) => ({
          idempotencyKey: (row.payload as Record<string, unknown>)
            .idempotencyKey,
        })),
      findUnique: ({ where }: { where: { idempotencyKey: string } }) =>
        findReconciliationDecision(prisma, where.idempotencyKey),
    },
  };
}
