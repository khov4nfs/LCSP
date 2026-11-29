import type { HumanRequestLegalCitation } from "@lcsp/contracts/assessment-domain";
import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { humanRequestDependenciesOf } from "../../../infrastructure/persistence/assessment-human-request-dependencies.js";
import { AssessmentHumanRequestSupport } from "../../../infrastructure/persistence/assessment-human-request-support.service.js";
import { GetHumanRequestsQuery } from "./get-human-requests.query.js";

@QueryHandler(GetHumanRequestsQuery)
export class GetHumanRequestsHandler implements IQueryHandler<GetHumanRequestsQuery> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly support: AssessmentHumanRequestSupport,
  ) {}
  /**
   * Business purpose: Return an owner's canonical questions with every dependent rule.
   * Business rules:
   * - Ownership is verified before exposing request and case revisions.
   * Execution flow:
   * 1. Authorize the owner and read the current case revision.
   * 2. Load questions, normalized dependencies and any typed FactNeed, then project presentation text in the requested locale.
   * Failure cases:
   * - Missing or unauthorized assessments are rejected by the ownership guard.
   * Side effects:
   * - Read-only database access and localized presentation; no facts or dependencies are changed.
   */
  execute(input: GetHumanRequestsQuery) {
    return this.prisma.$transaction(async (tx) => {
      await this.support.requireOwner(tx, input);
      const current = await tx.assessmentCase.findUniqueOrThrow({
        where: { assessmentId: input.assessmentId },
      });
      const rows = await tx.assessmentHumanRequest.findMany({
        where: { assessmentId: input.assessmentId },
        orderBy: { createdAt: "asc" },
        include: { dependencies: true, factNeed: true },
      });
      const dependentRuleIds = rows.flatMap((row) => [
        ...(row.assessmentRuleId ? [row.assessmentRuleId] : []),
        ...row.dependencies.map((dep) => dep.assessmentRuleId),
      ]);
      const citationsByRule = await this.support.loadLegalCitationsByRuleId(
        tx,
        current.ruleSetVersionId,
        dependentRuleIds,
      );
      return {
        caseRevision: current.caseRevision,
        requests: await Promise.all(
          rows.map((row) => {
            const deps = humanRequestDependenciesOf(row);
            const seen = new Set<string>();
            const citations: HumanRequestLegalCitation[] = [];
            for (const dep of deps) {
              for (const cit of citationsByRule.get(dep.assessmentRuleId) ?? []) {
                const key = `${cit.legalSourceVersionId ?? ""}::${cit.documentId}::${cit.locator}::${cit.contentSha256 ?? ""}`;
                if (!seen.has(key)) {
                  seen.add(key);
                  citations.push({
                    ...cit,
                    criterionIds: dep.criterionIds,
                  });
                }
              }
            }
            return this.support.view(row, input.locale, citations);
          }),
        ),
      };
    });
  }
}
