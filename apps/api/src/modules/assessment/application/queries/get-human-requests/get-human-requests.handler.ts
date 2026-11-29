import {
  CITATION_ROLES,
  type HumanRequestLegalCitation,
} from "@lcsp/contracts/assessment-domain";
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
            const primaryCriteria = new Set(
              Array.isArray(row.criterionIds)
                ? row.criterionIds.filter(
                    (c): c is string => typeof c === "string",
                  )
                : [],
            );
            const byKey = new Map<string, HumanRequestLegalCitation>();
            for (const dep of deps) {
              // Distinguish fact-specific primary basis from secondary rule-level context.
              const isPrimaryBasis =
                dep.assessmentRuleId === row.assessmentRuleId ||
                dep.criterionIds.some((c) => primaryCriteria.has(c));
              const depRole = isPrimaryBasis
                ? CITATION_ROLES.PRIMARY_FACT_BASIS
                : CITATION_ROLES.RULE_CONTEXT;
              for (const cit of citationsByRule.get(dep.assessmentRuleId) ??
                []) {
                const key = `${cit.legalSourceVersionId ?? ""}::${cit.documentId}::${cit.locator}::${cit.contentSha256 ?? ""}`;
                const depBindings = (
                  cit.bindings.length > 0
                    ? cit.bindings
                    : [
                        {
                          assessmentRuleId: dep.assessmentRuleId,
                          legalRequirementId: cit.legalRequirementId,
                          legalRequirementTitle: cit.legalRequirementTitle,
                          criterionIds: [],
                          citationRole: depRole,
                        },
                      ]
                ).map((b) => ({
                  ...b,
                  criterionIds: [...dep.criterionIds],
                  citationRole: depRole,
                }));
                const existing = byKey.get(key);
                if (existing) {
                  existing.criterionIds = [
                    ...new Set([...existing.criterionIds, ...dep.criterionIds]),
                  ];
                  for (const t of cit.legalRequirementTitles) {
                    if (!existing.legalRequirementTitles.includes(t)) {
                      existing.legalRequirementTitles.push(t);
                    }
                  }
                  if (depRole === CITATION_ROLES.PRIMARY_FACT_BASIS) {
                    existing.citationRole = CITATION_ROLES.PRIMARY_FACT_BASIS;
                  }
                  existing.bindings.push(...depBindings);
                } else {
                  byKey.set(key, {
                    ...cit,
                    citationRole: depRole,
                    criterionIds: [...dep.criterionIds],
                    legalRequirementTitles: [...cit.legalRequirementTitles],
                    bindings: depBindings,
                  });
                }
              }
            }
            return this.support.view(row, input.locale, [...byKey.values()]);
          }),
        ),
      };
    });
  }
}
