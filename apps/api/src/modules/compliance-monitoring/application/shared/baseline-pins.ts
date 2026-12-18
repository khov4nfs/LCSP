import type { Prisma } from "@prisma/client";

import type { BaselinePin } from "../../domain/reassessment-request.js";

/**
 * Business purpose: Read which repositories (and which pinned snapshots) the monitor's baseline assessment used, so a
 * reassessment request can name every one of them exactly once.
 * Business rules:
 * - Only the owner's assessment is read; a foreign or missing baseline yields no pins.
 * - Pins come back in the baseline's own order.
 * Execution flow:
 * 1. Read the owner's baseline with its case repositories ordered by ordinal.
 * 2. Map them to key and snapshot id.
 * Failure cases:
 * - Returns an empty list when the baseline or its case is missing; database errors propagate.
 * Side effects:
 * - Read-only: reads the owner's baseline assessment and its case repositories; nothing is written.
 */
export async function loadBaselinePins(
  db: Pick<Prisma.TransactionClient, "assessment">,
  input: { ownerId: string; baselineAssessmentId: string },
): Promise<BaselinePin[]> {
  const baseline = await db.assessment.findFirst({
    where: { id: input.baselineAssessmentId, ownerId: input.ownerId },
    select: {
      domainCase: {
        select: {
          repositories: {
            orderBy: { ordinal: "asc" },
            select: { repositoryKey: true, repositorySnapshotId: true },
          },
        },
      },
    },
  });
  return (baseline?.domainCase?.repositories ?? []).map((repository) => ({
    repositoryKey: repository.repositoryKey,
    baseRepositorySnapshotId: repository.repositorySnapshotId,
  }));
}
