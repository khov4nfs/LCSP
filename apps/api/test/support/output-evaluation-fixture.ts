import type { Prisma } from "@prisma/client";
type Db = Pick<Prisma.TransactionClient, "billableInvocationAdmission">;
export type StoredEvaluation = {
  admissionId?: string;
  invocationId?: string;
  evaluationState?: string;
  evaluatorEventId?: string;
  [key: string]: unknown;
};
// Historical/evaluation test payloads belong to the physical admission, never a new billing table.
export async function seedOutputEvaluation(
  db: Db,
  input: { data: StoredEvaluation },
) {
  return db.billableInvocationAdmission.update({
    where: { invocationId: input.data.invocationId },
    data: { outputEvaluation: input.data as Prisma.InputJsonValue },
  });
}
export async function readOutputEvaluation(
  db: Db,
  input: { where: { invocationId: string } },
): Promise<StoredEvaluation | null> {
  const row = await db.billableInvocationAdmission.findUnique({
    where: input.where,
    select: { outputEvaluation: true },
  });
  return row?.outputEvaluation as StoredEvaluation | null;
}
