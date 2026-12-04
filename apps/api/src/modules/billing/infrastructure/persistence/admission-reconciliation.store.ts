import {
  fromPrismaBillingReconciliationState,
  toPrismaBillingReconciliationState,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import type { Prisma, BillableInvocationAdmission } from "@prisma/client";
import {
  BILLING_AUDIT_EVENT_TYPES,
  reconciliationCaseDecisionResponseSchema,
} from "@lcsp/contracts/billing";

type CaseState = BillableInvocationAdmission["reconciliationState"];
export type ReconciliationRecord = {
  id: string;
  caseId: string;
  invocationId: string;
  admissionId: string;
  state: NonNullable<CaseState>;
  provider: string;
  providerCorrelationId: string;
  providerLogArtifactId: string | null;
  providerLogArchiveSha256: string | null;
  coverageStart: Date | null;
  coverageEnd: Date | null;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  auditRationale: string | null;
  conflictingPayload: unknown;
  conflictDetectedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};
type Reader = Pick<Prisma.TransactionClient, "billableInvocationAdmission">;
type Writer = Reader & Pick<Prisma.TransactionClient, "$queryRaw">;
export type ReconciliationPatch = Omit<
  Partial<ReconciliationRecord>,
  "version"
> & { version?: number | { increment: number } };
export type ReconciliationFilter = {
  caseId?: string;
  invocationId?: string;
  admissionId?: string | { in: string[] };
  state?:
    | NonNullable<CaseState>
    | { in?: NonNullable<CaseState>[]; notIn?: NonNullable<CaseState>[] };
};

/**
 * Business purpose: Reconstruct the existing Admin case view from invocation-owned metadata.
 * Business rules:
 * - Case, admission and invocation identities must agree; malformed dates/history fail rather than redirecting a decision.
 * Execution flow: 1. Check metadata identity. 2. Restore stored dates. 3. Attach the current admission state.
 * Failure cases:
 * - Missing metadata returns null; corrupt identities/dates reject the read.
 * Side effects:
 * - Pure read-only projection; does not change financial authority or balances.
 */
export function reconciliationFromAdmission(row: BillableInvocationAdmission) {
  if (!row.reconciliationCaseId) return null;
  const data = row.reconciliationData as unknown as ReconciliationRecord | null;
  if (
    !data ||
    data.caseId !== row.reconciliationCaseId ||
    data.admissionId !== row.id ||
    data.invocationId !== row.invocationId ||
    !row.reconciliationState
  )
    throw new Error("CORRUPT_RECONCILIATION_METADATA");
  // JSON stores timestamps as ISO text; restore Dates only after checking the immutable resource binding.
  const date = (value: Date | null): Date | null => {
    if (value === null) return null;
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime()))
      throw new Error("CORRUPT_RECONCILIATION_DATE");
    return parsed;
  };
  return {
    ...data,
    // Translate closed persistence values at the storage boundary before returning the Admin view.
    state: fromPrismaBillingReconciliationState(row.reconciliationState),
    coverageStart: date(data.coverageStart),
    coverageEnd: date(data.coverageEnd),
    resolvedAt: date(data.resolvedAt),
    conflictDetectedAt: date(data.conflictDetectedAt),
    createdAt: date(data.createdAt)!,
    updatedAt: row.reconciliationUpdatedAt ?? date(data.updatedAt)!,
    admission: row,
  };
}

/**
 * Business purpose: Load one Admin reconciliation case without joining a separate aggregate.
 * Business rules:
 * - Callers supply a stable case ID or physical invocation ID; the reconstructed view remains bound to that admission.
 * Execution flow: 1. Look up the unique admission. 2. Restore its reconciliation view.
 * Failure cases:
 * - Unknown identity returns null; malformed stored metadata propagates an error.
 * Side effects:
 * - Read-only database lookup.
 */
export async function findReconciliation(
  client: Reader,
  where: { caseId?: string; invocationId?: string },
) {
  const row = await client.billableInvocationAdmission.findUnique({
    where: where.caseId
      ? { reconciliationCaseId: where.caseId }
      : { invocationId: where.invocationId! },
  });
  return row ? reconciliationFromAdmission(row) : null;
}

/**
 * Business purpose: Open or amend a reconciliation case inside the invocation's financial transaction.
 * Business rules:
 * - The caller must already serialize the admission; an accompanying state transition is committed in the same UPDATE and case identity cannot move between invocations and existing history is merged.
 * Execution flow: 1. Read current admission metadata. 2. Apply the create/update patch. 3. Persist scalar filters and JSON together.
 * Failure cases:
 * - Missing admission, mismatched case identity or persistence failure aborts the enclosing transaction.
 * Side effects:
 * - Updates invocation-owned case metadata with any requested fail-closed state transition; no wallet, receipt or ledger mutation.
 */
export async function upsertReconciliation(
  client: Reader,
  input: {
    where: { invocationId: string };
    create: ReconciliationPatch &
      Pick<
        ReconciliationRecord,
        | "caseId"
        | "invocationId"
        | "admissionId"
        | "state"
        | "provider"
        | "providerCorrelationId"
      >;
    update: ReconciliationPatch;
    admissionTransition?: Pick<
      Prisma.BillableInvocationAdmissionUpdateInput,
      "state" | "version"
    >;
  },
) {
  const row = await client.billableInvocationAdmission.findUniqueOrThrow({
    where: { invocationId: input.where.invocationId },
  });
  const prior = reconciliationFromAdmission(row);
  const patch = prior ? input.update : input.create;
  const now = new Date();
  const defaults = {
    id: input.create.caseId,
    providerLogArtifactId: null,
    providerLogArchiveSha256: null,
    coverageStart: null,
    coverageEnd: null,
    resolvedAt: null,
    resolvedBy: null,
    auditRationale: null,
    conflictingPayload: null,
    conflictDetectedAt: null,
    createdAt: now,
  };
  const version =
    typeof patch.version === "object"
      ? (prior?.version ?? 0) + patch.version.increment
      : (patch.version ?? prior?.version ?? 1);
  // The admission reference is a read projection, not recursive JSON history.
  const existing: Partial<ReconciliationRecord> & {
    admission?: BillableInvocationAdmission;
  } = prior ? { ...prior } : {};
  delete existing.admission;
  const next = {
    ...defaults,
    ...existing,
    ...patch,
    version,
    updatedAt: now,
  } as ReconciliationRecord;
  if (
    next.admissionId !== row.id ||
    next.invocationId !== row.invocationId ||
    (row.reconciliationCaseId && row.reconciliationCaseId !== next.caseId)
  )
    throw new Error("RECONCILIATION_IDENTITY_MISMATCH");
  // Preserve dates as ISO and update searchable keys with their exact snapshot in one row write.
  const encoded = JSON.parse(JSON.stringify(next)) as Prisma.InputJsonObject;
  await client.billableInvocationAdmission.update({
    where: { id: row.id },
    data: {
      ...input.admissionTransition,
      reconciliationCaseId: next.caseId,
      reconciliationState: toPrismaBillingReconciliationState(next.state),
      reconciliationUpdatedAt: now,
      reconciliationData: encoded,
    },
  });
  return { ...next, admission: row };
}

/**
 * Business purpose: Close or flag existing invocation cases without overwriting a concurrently resolved case.
 * Business rules:
 * - Matching cases are locked in stable ID order and the requested state predicate is rechecked after each lock.
 * Execution flow: 1. Select matching admissions. 2. Lock/re-read each row. 3. Merge the case update atomically.
 * Failure cases:
 * - Database errors roll back the caller transaction; cases changed by a competitor are skipped.
 * Side effects:
 * - Updates reconciliation metadata within the supplied transaction, without customer debit or slot release by itself.
 */
export async function updateReconciliations(
  client: Writer,
  input: { where: ReconciliationFilter; data: ReconciliationPatch },
) {
  const where: Prisma.BillableInvocationAdmissionWhereInput = {
    reconciliationCaseId: input.where.caseId ?? { not: null },
    ...(input.where.invocationId
      ? { invocationId: input.where.invocationId }
      : {}),
    ...(input.where.admissionId ? { id: input.where.admissionId } : {}),
    ...(input.where.state ? { reconciliationState: input.where.state } : {}),
  };
  const rows = await client.billableInvocationAdmission.findMany({
    where,
    select: { id: true },
    orderBy: { id: "asc" },
  });
  let count = 0;
  for (const candidate of rows) {
    await client.$queryRaw`SELECT id FROM "BillableInvocationAdmission" WHERE id=${candidate.id} FOR UPDATE`;
    const row = await client.billableInvocationAdmission.findFirst({
      where: { ...where, id: candidate.id },
    });
    if (!row) continue;
    const record = reconciliationFromAdmission(row);
    if (!record) continue;
    await upsertReconciliation(client, {
      where: { invocationId: row.invocationId },
      create: record,
      update: input.data,
    });
    count++;
  }
  return { count };
}

/**
 * Business purpose: Recover the exact historical response for an Admin decision retry from existing immutable audit history.
 * Business rules:
 * - The deterministic audit ID is globally unique; case/fingerprint and canonical response are required before replay.
 * Execution flow: 1. Read the audit key. 2. Validate metadata and response. 3. Return a replay receipt view.
 * Failure cases:
 * - Missing event returns null; malformed or wrong-kind history fails before another decision is executed.
 * Side effects:
 * - Read-only; no new decision table or financial write.
 */
export async function findReconciliationDecision(
  client: Pick<Prisma.TransactionClient, "auditEvent">,
  idempotencyKey: string,
) {
  const event = await client.auditEvent.findUnique({
    where: { id: `billing-recon-decision:${idempotencyKey}` },
  });
  if (!event) return null;
  const data = event.payload as Record<string, unknown>;
  if (
    event.eventType !== BILLING_AUDIT_EVENT_TYPES.reconciliationDecided ||
    typeof data.requestFingerprint !== "string" ||
    !event.resourceId
  )
    throw new Error("CORRUPT_RECONCILIATION_DECISION");
  return {
    caseId: event.resourceId,
    requestFingerprint: data.requestFingerprint,
    responseSnapshot: reconciliationCaseDecisionResponseSchema.parse(
      data.responseSnapshot,
    ),
  };
}
