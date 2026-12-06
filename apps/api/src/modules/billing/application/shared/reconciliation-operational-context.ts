import type { ReconciliationOperationalContext } from "@lcsp/contracts/billing";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";

/**
 * Business purpose: Resolve business identities and usage evidence for a bounded Admin reconciliation page.
 * Business rules:
 * - Read persisted customer/assessment names and receipt amounts; never infer a price from exposure.
 * - Missing totals or monetary receipts remain null rather than invented zeros.
 * Execution flow:
 * 1. Read the requested admissions with their owner, assessment and usage receipt.
 * 2. Project only business labels and explicit token evidence into a map keyed by admission.
 * Failure cases:
 * - Database failures propagate; malformed or absent usage stays unavailable.
 * Side effects:
 * - One bounded read-only database query; no billing mutation.
 */
export async function loadReconciliationOperationalContext(
  prisma: PrismaService,
  ids: string[],
): Promise<Map<string, ReconciliationOperationalContext>> {
  // Batch identities for the visible page instead of issuing one owner/receipt lookup per row.
  const rows = await prisma.billableInvocationAdmission.findMany({
    where: { id: { in: ids } },
    include: {
      user: { select: { displayName: true, email: true } },
      assessment: { select: { name: true } },
      usageReceipt: {
        select: {
          totalTokens: true,
          debitedMicrocredits: true,
          calculatedMicrocredits: true,
        },
      },
    },
  });
  return new Map(
    rows.map((row) => {
      const data = row.reconciliationData as {
        conflictingPayload?: { reason?: unknown; totalTokens?: unknown };
      } | null;
      const evidence = data?.conflictingPayload;
      const explicitTotal =
        typeof evidence?.totalTokens === "number" &&
        Number.isSafeInteger(evidence.totalTokens) &&
        evidence.totalTokens >= 0
          ? String(evidence.totalTokens)
          : null;
      return [
        row.id,
        {
          calculatedMicrocredits:
            row.usageReceipt?.calculatedMicrocredits?.toString() ?? null,
          customerName: row.user?.displayName ?? null,
          customerEmail: row.user?.email ?? null,
          assessmentName: row.assessment?.name ?? null,
          resolvedModel: row.resolvedModel,
          reason: typeof evidence?.reason === "string" ? evidence.reason : null,
          totalTokens:
            row.usageReceipt?.totalTokens?.toString() ?? explicitTotal,
          debitedMicrocredits:
            row.usageReceipt?.debitedMicrocredits.toString() ?? null,
        },
      ];
    }),
  );
}
