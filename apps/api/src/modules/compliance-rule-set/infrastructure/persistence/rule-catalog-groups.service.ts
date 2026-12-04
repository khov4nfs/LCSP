import { createHash, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import {
  Prisma,
  LegalClaimAccountingRole,
  AuthoredLocalizationState,
  RuleCatalogGroupId,
  RuleCatalogReviewState,
} from "@prisma/client";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import {
  authoredFields,
  hasReviewedLocale,
} from "../../../../platform/localization/authored-localization.service.js";
import {
  actorsOfPropositions,
  buildGroupMemberships,
  type GroupableRule,
} from "../../domain/rule-group-memberships.js";

/**
 * Business purpose: Fingerprint a membership snapshot so the read-only ledger exposes a stable digest.
 *
 * Business rules:
 * - Labels, ordering, rule versions and review metadata are included in the digest.
 *
 * Execution flow:
 * 1. Serialize the supplied rows deterministically and hash their JSON bytes.
 *
 * Failure cases:
 * - Unsupported serialization fails rather than generating a guessed digest.
 *
 * Side effects:
 * - None: computes a membership fingerprint.
 */
const digestRows = (rows: unknown[]) =>
  createHash("sha256").update(JSON.stringify(rows)).digest("hex");

/**
 * Business purpose: Give every published Assessment Rule the main group its import document declared, approved from the moment its Rule Set is activated.
 *
 * Business rules:
 * - Only a rule whose stored contract declares a current-taxonomy group gets a membership; undeclared rules stay ungrouped and visible in the flat list.
 * - The activating actor is recorded as both submitter and approver: grouping is presentation only and never changes legal scope or applicability, so no second reviewer is required.
 * - Source references come from the requirement's chunk provenance, or from its operative claims when it has none.
 *
 * Execution flow:
 * 1. Read the Rule Set's rules in order with their requirements, provenance and operative claim sources.
 * 2. Derive actor and sources per rule and build membership rows from the declared groups.
 * 3. Insert them as APPROVED rows, skipping any pair that already exists.
 *
 * Failure cases:
 * - A database failure aborts the surrounding activation transaction; nothing is half-written.
 *
 * Side effects:
 * - Inserts RuleCatalogGroupMembership rows inside the caller's activation transaction; no events, notifications or external calls.
 */
export async function materializeApprovedGroupMemberships(
  tx: Prisma.TransactionClient,
  ruleSetVersionId: string,
  actorId: string,
): Promise<number> {
  const rules = await tx.assessmentRule.findMany({
    where: { ruleSetVersionId },
    orderBy: { ordinal: "asc" },
    include: {
      legalRequirementLinks: {
        include: {
          legalRequirement: {
            include: {
              provenance: true,
              claimBindings: {
                where: { role: LegalClaimAccountingRole.OPERATIVE_PROPOSITION },
                include: {
                  claim: {
                    select: {
                      sources: {
                        select: {
                          sourceNode: {
                            select: { documentId: true, structuralPath: true },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
  const groupable: GroupableRule[] = rules.map((rule) => {
    const requirements = rule.legalRequirementLinks.map(
      (link) => link.legalRequirement,
    );
    const sourceReferences = requirements
      .flatMap((requirement) =>
        // Use source nodes bound to this published graph when the requirement has no chunk provenance.
        requirement.provenance.length
          ? requirement.provenance.map(({ documentId, locator }) => ({
              documentId,
              locator,
            }))
          : requirement.claimBindings.flatMap(({ claim }) =>
              claim.sources.map(({ sourceNode }) => ({
                documentId: sourceNode.documentId,
                locator: sourceNode.structuralPath,
              })),
            ),
      )
      .sort(
        (a, b) =>
          a.documentId.localeCompare(b.documentId) ||
          a.locator.localeCompare(b.locator),
      );
    return {
      assessmentRuleId: rule.assessmentRuleId,
      assessmentRuleVersion: rule.assessmentRuleVersion,
      ordinal: rule.ordinal,
      contract: rule.contract,
      actor: actorsOfPropositions(
        requirements.flatMap((requirement) =>
          Array.isArray(requirement.operativePropositions)
            ? requirement.operativePropositions
            : [],
        ),
      ),
      sourceReferences,
    };
  });
  const memberships = buildGroupMemberships(groupable);
  if (!memberships.length) return 0;
  const approvedAt = new Date();
  await tx.ruleCatalogGroupMembership.createMany({
    data: memberships.map((membership) => ({
      id: randomUUID(),
      ruleSetVersionId,
      ...membership,
      // Contract ids equal the Prisma enum member names; this is the explicit persistence boundary.
      groupId: RuleCatalogGroupId[membership.groupId],
      state: RuleCatalogReviewState.APPROVED,
      submittedBy: actorId,
      approvedBy: actorId,
      approvedAt,
    })),
    skipDuplicates: true,
  });
  return memberships.length;
}

/** Read-only view of a Rule Set's approved group memberships and localization readiness. */
@Injectable()
export class RuleCatalogGroupsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Expose the version-bound group membership ledger for authorized administration.
   *
   * Business rules:
   * - This read does not confer taxonomy, legal or activation approval.
   *
   * Execution flow:
   * 1. Load ordered memberships for the requested Rule Set and compute their snapshot digest.
   * 2. Count the latest localization jobs per authored field as ready, pending or failed.
   *
   * Failure cases:
   * - Persistence errors propagate without inventing group assignments.
   *
   * Side effects:
   * - Read membership and localization records only.
   */
  async get(ruleSetVersionId: string) {
    const memberships = await this.prisma.ruleCatalogGroupMembership.findMany({
      where: { ruleSetVersionId },
      orderBy: { assessmentRuleId: "asc" },
    });
    const jobs = await this.prisma.authoredLocalizationRequest.findMany({
      where: { scopeId: ruleSetVersionId },
      orderBy: [{ translationRevision: "desc" }, { id: "asc" }],
      include: { revision: true },
    });
    const latest = new Map<string, (typeof jobs)[number]>();
    for (const job of jobs) {
      const key = JSON.stringify([
        job.entityType,
        job.entityId,
        job.canonicalRevision,
        job.canonicalDigest,
        job.fieldPath,
        job.locale,
      ]);
      if (!latest.has(key)) latest.set(key, job);
    }
    const localization = { ready: 0, pending: 0, failed: 0 };
    for (const job of latest.values()) {
      if (hasReviewedLocale(job)) localization.ready++;
      else if (job.state === AuthoredLocalizationState.FAILED)
        localization.failed++;
      else localization.pending++;
    }
    const [canonicalRules, canonicalRequirements] = await Promise.all([
      this.prisma.assessmentRule.findMany({ where: { ruleSetVersionId } }),
      this.prisma.legalRequirement.findMany({ where: { ruleSetVersionId } }),
    ]);
    const expected = [...canonicalRules, ...canonicalRequirements].reduce(
      (sum, row) => sum + authoredFields(row).length * 2,
      0,
    );
    localization.pending += Math.max(0, expected - latest.size);
    return {
      memberships,
      membershipDigest: digestRows(memberships),
      localization,
    };
  }
}
