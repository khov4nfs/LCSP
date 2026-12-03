import {
  ACTIVE_BASELINE_ITEM_STATUSES as S,
  LEGAL_RULE_PREPARATION_STATES as P,
  type ActiveBaseline,
} from "@lcsp/contracts/legal-rule-catalog";
import { Injectable } from "@nestjs/common";
import { ArtifactLifecycleState } from "@prisma/client";
import { z } from "zod";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { LegalRuleCatalogService } from "./legal-rule-catalog.service.js";

const manifestSchema = z.array(
  z.looseObject({
    ruleId: z.string().min(1),
    resultId: z.string().min(1),
    revision: z.number().int().positive(),
  }),
);

@Injectable()
export class ActiveBaselineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogs: LegalRuleCatalogService,
  ) {}

  /**
   * Business purpose: Let an Admin start a new publication from what the ACTIVE Rule Set already contains, so unchanged rules are not forgotten.
   *
   * Business rules:
   * - Rules are matched to this catalog by their stable legalRuleId, because the ACTIVE set may have been built from another catalog.
   * - CURRENT means this catalog's latest result for the rule is exactly the result the ACTIVE set was built from and is publishable.
   * - STALE means the rule exists here but its latest result differs or is not publishable; MISSING means the rule is not in this catalog. Neither is selected for the Admin.
   * - An ACTIVE set without a selected-result manifest (a full-source preparation) offers no baseline.
   * - No manifest entry is silently dropped: a rule whose LegalRule row no longer exists is reported MISSING under its manifest rule id.
   *
   * Execution flow:
   * 1. Read the ACTIVE Rule Set and its selected-result manifest.
   * 2. Resolve each manifest rule to its legalRuleId and match it against this catalog's current entries.
   * 3. Classify each as CURRENT, STALE or MISSING.
   *
   * Failure cases:
   * - No ACTIVE Rule Set, or one without a usable manifest, returns an empty baseline without consulting the catalog, so an unknown catalog id is not detected in that case.
   * - When a baseline exists to resolve, an unknown catalog rejects with the catalog NOT_FOUND problem raised by the catalog service.
   *
   * Side effects:
   * - Read-only; nothing is selected, prepared or published.
   */
  async load(catalogId: string, cid: string): Promise<ActiveBaseline> {
    return this.prisma.$transaction(async (tx) => {
      const active = await tx.complianceRuleSetVersion.findFirst({
        where: { lifecycleState: ArtifactLifecycleState.ACTIVE },
        select: { id: true, selectedPreparationResults: true },
      });
      if (!active) return { activeRuleSetVersionId: null, items: [] };
      const manifest = manifestSchema.safeParse(
        active.selectedPreparationResults,
      );
      if (!manifest.success || manifest.data.length === 0)
        return { activeRuleSetVersionId: active.id, items: [] };

      const legalRules = await tx.legalRule.findMany({
        where: { id: { in: manifest.data.map((entry) => entry.ruleId) } },
        select: { id: true, legalRuleId: true },
      });
      const legalRuleIdByRow = new Map(
        legalRules.map((row) => [row.id, row.legalRuleId]),
      );
      const { items: entries } = await this.catalogs.entries(
        tx,
        catalogId,
        cid,
      );
      const byLegalRuleId = new Map(
        entries.map((entry) => [entry.legalRuleId, entry]),
      );

      const items: ActiveBaseline["items"] = [];
      for (const entry of manifest.data) {
        const knownLegalRuleId = legalRuleIdByRow.get(entry.ruleId);
        // The LegalRule row may be gone: report it MISSING under the manifest rule id rather than dropping it.
        const legalRuleId = knownLegalRuleId ?? entry.ruleId;
        const current =
          knownLegalRuleId === undefined
            ? undefined
            : byLegalRuleId.get(knownLegalRuleId);
        if (!current) {
          items.push({
            ruleId: null,
            legalRuleId,
            status: S.MISSING,
            resultId: null,
            revision: null,
          });
        } else if (
          current.state === P.PREPARED &&
          current.assessmentRuleCount > 0 &&
          current.lastResultId === entry.resultId &&
          current.lastResultRevision === entry.revision
        ) {
          items.push({
            ruleId: current.id,
            legalRuleId,
            status: S.CURRENT,
            resultId: entry.resultId,
            revision: entry.revision,
          });
        } else {
          items.push({
            ruleId: current.id,
            legalRuleId,
            status: S.STALE,
            resultId: current.lastResultId ?? null,
            revision: current.lastResultRevision ?? null,
          });
        }
      }
      return {
        activeRuleSetVersionId: active.id,
        items: items.sort((a, b) => a.legalRuleId.localeCompare(b.legalRuleId)),
      };
    });
  }
}
