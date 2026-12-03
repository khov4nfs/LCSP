import { HttpStatus, Injectable } from "@nestjs/common";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  ruleSetDiffSchema,
  type RuleSetDiff,
} from "@lcsp/contracts/compliance-rule-set";
import { ArtifactLifecycleState, Prisma } from "@prisma/client";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { diffRuleSets } from "../../domain/rule-set-diff.js";
import { loadRuleSetFingerprints } from "./rule-set-fingerprints.js";

@Injectable()
export class ComplianceRuleSetDiffLoader {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Show an Admin how one stored Rule Set differs from another, by default the version it replaced.
   *
   * Business rules:
   * - Only ACTIVE or SUPERSEDED versions are comparable; they remain readable history.
   * - Without an explicit comparison target the base is the version recorded as previously active at activation; a first version has no base and everything is ADDED.
   * - Rules are matched by assessmentRuleId and compared by content digest.
   *
   * Execution flow:
   * 1. Verify the candidate (and any explicit base) is a readable Rule Set version.
   * 2. Resolve the base from the request or the activation record.
   * 3. Load both rule fingerprint lists and diff them.
   *
   * Failure cases:
   * - An unknown, building or invalid version rejects with COMPLIANCE_RULE_SET_NOT_FOUND (404).
   * - Persistence or contract validation failures reject the read; a duplicate rule identifier within one Rule Set is an integrity failure.
   *
   * Side effects:
   * - Read-only database transaction; no lifecycle, activation or audit state is changed.
   */
  async load(
    ruleSetVersionId: string,
    againstRuleSetVersionId: string | null,
    correlationId: string,
  ): Promise<RuleSetDiff> {
    return this.prisma.$transaction(
      async (tx) => {
        const wanted = [
          ruleSetVersionId,
          ...(againstRuleSetVersionId ? [againstRuleSetVersionId] : []),
        ];
        const readable = await tx.complianceRuleSetVersion.findMany({
          where: {
            id: { in: wanted },
            lifecycleState: {
              in: [
                ArtifactLifecycleState.ACTIVE,
                ArtifactLifecycleState.SUPERSEDED,
              ],
            },
          },
          select: { id: true },
        });
        if (readable.length !== new Set(wanted).size)
          throw problemException(
            COMPLIANCE_RULE_SET_ERROR_CODES.ruleSetNotFound,
            correlationId,
            { status: HttpStatus.NOT_FOUND },
          );
        const baseId =
          againstRuleSetVersionId ??
          (
            await tx.complianceRuleSetActivationRecord.findUnique({
              where: { ruleSetVersionId },
              select: { previousActiveRuleSetVersionId: true },
            })
          )?.previousActiveRuleSetVersionId ??
          null;
        const candidate = await loadRuleSetFingerprints(tx, ruleSetVersionId);
        const base = baseId ? await loadRuleSetFingerprints(tx, baseId) : [];
        return ruleSetDiffSchema.parse({
          ...diffRuleSets(base, candidate),
          baseRuleSetVersionId: baseId,
          candidateRuleSetVersionId: ruleSetVersionId,
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
}
