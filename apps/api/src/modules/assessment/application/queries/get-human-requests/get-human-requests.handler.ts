import {
  CITATION_ROLES,
  type HumanRequestLegalCitation,
} from "@lcsp/contracts/assessment-domain";
import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { humanRequestDependenciesOf } from "../../../infrastructure/persistence/assessment-human-request-dependencies.js";
import { AssessmentHumanRequestSupport } from "../../../infrastructure/persistence/assessment-human-request-support.service.js";
import { GetHumanRequestsQuery } from "./get-human-requests.query.js";
import { redactAssessmentPublicValue } from "../../../../../platform/text/assessment-public-redaction.js";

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
   * - Historical answer and question text is privacy-projected; exact option values remain valid submission identities.
   * Execution flow:
   * 1. Authorize the owner and read the current case revision.
   * 2. Load questions, normalized dependencies and any typed FactNeed, then build the view from the stored questions and pinned citations.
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
          rows.map(async (row) => {
            const deps = humanRequestDependenciesOf(row);
            const byKey = new Map<string, HumanRequestLegalCitation>();
            for (const dep of deps) {
              // Conservatively label citations as rule-level context unless an explicit
              // fact-to-requirement/chunk relation exists in the schema; never infer semantic
              // role from primary rule identity, ordinal, or keywords.
              const depRole = CITATION_ROLES.RULE_CONTEXT;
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
                  // Preserve exact fact/criterion binding as empty when no schema-level
                  // criterion-to-requirement link exists; rule-level criteria stay on dependencies.
                  criterionIds: [],
                  citationRole: depRole,
                }));
                const existing = byKey.get(key);
                if (existing) {
                  for (const t of cit.legalRequirementTitles) {
                    if (!existing.legalRequirementTitles.includes(t)) {
                      existing.legalRequirementTitles.push(t);
                    }
                  }
                  existing.bindings.push(...depBindings);
                } else {
                  byKey.set(key, {
                    ...cit,
                    citationRole: depRole,
                    criterionIds: [],
                    legalRequirementTitles: [...cit.legalRequirementTitles],
                    bindings: depBindings,
                  });
                }
              }
            }
            const view = await this.support.view(row, [...byKey.values()]);
            // Choice values are frozen control identities. Redact their labels and the read-only narrative.
            const { choices, ...narrative } = view;
            return {
              ...redactAssessmentPublicValue(narrative),
              choices: choices.map(({ value, ...choice }) => ({
                ...redactAssessmentPublicValue(choice),
                value,
              })),
            };
          }),
        ),
      };
    });
  }
}
