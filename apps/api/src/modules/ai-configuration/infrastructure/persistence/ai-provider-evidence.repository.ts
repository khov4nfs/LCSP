import { Injectable } from "@nestjs/common";
import {
  AI_CONFIGURATION_ID,
  AI_PROVIDER_AUDIT_EVENTS,
} from "@lcsp/contracts/shared";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { findReconciliation } from "../../../billing/infrastructure/persistence/admission-reconciliation.store.js";
@Injectable()
export class AiProviderEvidenceRepository {
  constructor(private readonly prisma: PrismaService) {}
  /**
   * Business purpose: Resolve the physical invocation behind an Admin provider-history inspection.
   * Business rules:
   * - Read the unique case-bound admission; no time/model heuristic substitutes for its identity.
   * Execution flow:
   * 1. Load the existing invocation-owned reconciliation view.
   * Failure cases:
   * - Missing cases return null and malformed metadata rejects.
   * Side effects:
   * - Read-only database lookup.
   */
  readCase(caseId: string) {
    return findReconciliation(this.prisma, { caseId });
  }
  /**
   * Business purpose: Retain minimal provider evidence without changing settlement or attributing a key's entire history to a customer.
   * Business rules:
   * - Evidence is immutable and bound to one physical invocation; a changed configuration version rejects stale credential evidence.
   * Execution flow:
   * 1. Lock configuration authority and compare the captured version.
   * 2. Write the selected sanitized request projection to the existing audit store.
   * Failure cases:
   * - Configuration rotation returns false; persistence errors roll back the evidence write.
   * Side effects:
   * - One AuditEvent insert; no receipt, ledger, slot or case-state mutation.
   */
  async record(input: {
    id: string;
    actorId: string | null;
    caseId: string;
    correlationId: string;
    configurationVersion: number;
    payload: Prisma.InputJsonObject;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { version: number }[]
      >`SELECT version FROM "AiConfiguration" WHERE id=${AI_CONFIGURATION_ID} FOR SHARE`;
      if (rows[0]?.version !== input.configurationVersion) return false;
      await tx.auditEvent.create({
        data: {
          id: input.id,
          eventType: AI_PROVIDER_AUDIT_EVENTS.evidenceRecorded,
          actorId: input.actorId,
          resourceId: input.caseId,
          correlationId: input.correlationId,
          payload: input.payload,
        },
      });
      return true;
    });
  }
}
