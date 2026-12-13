import { Injectable } from "@nestjs/common";
import { COMPLIANCE_RULE_SET_FAILURE_CODES } from "@lcsp/contracts/compliance-rule-set";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { RuleLineageInput } from "../../domain/assessment-rule-lineage.js";
import { declaredMainGroup } from "../../domain/rule-group-memberships.js";

export interface RuleSetRuleInput extends RuleLineageInput {
  concept: string;
  mainGroup: string | null;
  legalCitationKeys: string[];
}

@Injectable()
export class RuleSetRuleInputsLoader {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Load the stable identity and legal basis of a pinned rule set.
   * Business rules:
   * - Preserve rule order. Compare citation locations and citation content separately.
   * Execution flow:
   * 1. Load rules and requirement links.
   * 2. Resolve cited material in the same rule set.
   * 3. Map inputs.
   * Failure cases:
   * - A repeated business rule ID indicates an invalid rule set and aborts the load.
   * Side effects:
   * - Reads rule-set records without changing them.
   */
  async load(ruleSetVersionId: string): Promise<RuleSetRuleInput[]> {
    const rules = await this.prisma.assessmentRule.findMany({
      where: { ruleSetVersionId },
      orderBy: { ordinal: "asc" },
      select: {
        assessmentRuleId: true,
        assessmentRuleVersion: true,
        contentDigest: true,
        concept: true,
        contract: true,
        legalRequirementLinks: {
          select: {
            legalRequirement: {
              select: { id: true, legalRequirementId: true },
            },
          },
        },
      },
    });
    if (
      new Set(rules.map((rule) => rule.assessmentRuleId)).size !== rules.length
    ) {
      throw new Error(
        COMPLIANCE_RULE_SET_FAILURE_CODES.DUPLICATE_ASSESSMENT_RULE_ID,
      );
    }
    const requirementIds = [
      ...new Set(
        rules.flatMap((rule) =>
          rule.legalRequirementLinks.map(
            ({ legalRequirement }) => legalRequirement.id,
          ),
        ),
      ),
    ];
    const citations = await this.prisma.legalRequirementProvenance.findMany({
      where: {
        ruleSetVersionId,
        legalRequirementRowId: { in: requirementIds },
      },
      select: {
        legalRequirementRowId: true,
        documentId: true,
        locator: true,
        contentSha256: true,
      },
    });
    // Index provenance once so rules that share a legal requirement reuse the same citation rows.
    const byRequirement = new Map<string, typeof citations>();
    for (const citation of citations) {
      const linked = byRequirement.get(citation.legalRequirementRowId) ?? [];
      linked.push(citation);
      byRequirement.set(citation.legalRequirementRowId, linked);
    }
    return rules.map(({ legalRequirementLinks, contract, ...rule }) => {
      const basis = legalRequirementLinks.flatMap(
        ({ legalRequirement }) => byRequirement.get(legalRequirement.id) ?? [],
      );
      return {
        ...rule,
        mainGroup: declaredMainGroup(contract) ?? null,
        legalRequirementIds: [
          ...new Set(
            legalRequirementLinks.map(
              ({ legalRequirement }) => legalRequirement.legalRequirementId,
            ),
          ),
        ].sort(),
        citationKeys: [
          ...new Set(
            basis.map(({ documentId, locator }) =>
              [documentId, locator].join("\u0000"),
            ),
          ),
        ].sort(),
        legalCitationKeys: [
          ...new Set(
            basis.map(({ documentId, locator, contentSha256 }) =>
              [documentId, locator, contentSha256].join("\u0000"),
            ),
          ),
        ].sort(),
      };
    });
  }
}
