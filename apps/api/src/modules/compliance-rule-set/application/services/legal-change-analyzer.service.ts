import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type {
  LegalChangeReport,
  LegalDependencyManifest,
} from "@lcsp/contracts/assessment-domain";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import {
  findNewProvisionKeys,
  provisionKey,
  splitProvisionKey,
} from "../../../legal-rule-catalog/domain/carry-forward-classification.js";
import { readProvisionKeys } from "../../../legal-rule-catalog/application/services/carry-forward-source-reader.js";
import { analyzeLegalChanges } from "../../../legal-source/domain/legal-change-analyzer.js";
import { LegalDependencyManifestService } from "./legal-dependency-manifest.service.js";

@Injectable()
export class LegalChangeAnalyzerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly manifests: LegalDependencyManifestService,
  ) {}

  /**
   * Business purpose: Explain the legal impact of a pinned rule-set transition and identify newly uncovered law.
   * Business rules:
   * - A reassessment must supply its stored historical base map, even if it is empty.
   * - Admin comparisons can project both versions today; later review decisions make that projection unsuitable as historical proof.
   * - A new provision is uncovered when it is present only in the target version and no target rule cites or semantically depends on it.
   * Execution flow:
   * 1. Resolve the legal source version ids from both rule sets.
   * 2. Read the portable provision inventories and obtain the legal manifests.
   * 3. Return explained changes and new provisions outside the target coverage.
   * Failure cases:
   * - An absent published rule set or failed dependency read rejects the comparison because historical scope cannot be guessed.
   * Side effects:
   * - Read-only; no mutable rule catalog or assessment state is written.
   */
  async analyze(
    baseRuleSetVersionId: string,
    targetRuleSetVersionId: string,
    evaluatedAt: Date,
    baseManifests?: ReadonlyMap<string, LegalDependencyManifest>,
    targetManifests?: ReadonlyMap<string, LegalDependencyManifest>,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<LegalChangeReport> {
    const [baseVersion, targetVersion] = await Promise.all(
      [baseRuleSetVersionId, targetRuleSetVersionId].map((id) =>
        db.complianceRuleSetVersion.findUniqueOrThrow({
          where: { id },
          select: { legalSourceVersionId: true },
        }),
      ),
    );
    // Read immutable chunk inventory separately from rule citations so a wholly uncovered new provision is visible.
    const [baseKeys, targetKeys, base, target] = await Promise.all([
      readProvisionKeys(db, baseVersion.legalSourceVersionId),
      readProvisionKeys(db, targetVersion.legalSourceVersionId),
      baseManifests ??
        this.manifests.build(db, {
          ruleSetVersionId: baseRuleSetVersionId,
          evaluatedAt,
        }),
      targetManifests ??
        this.manifests.build(db, {
          ruleSetVersionId: targetRuleSetVersionId,
          evaluatedAt,
        }),
    ]);
    const additions = findNewProvisionKeys(baseKeys, targetKeys);
    const covered = new Set(
      [...target.values()].flatMap((manifest) =>
        [
          ...manifest.primaryProvisions,
          ...manifest.definitions,
          ...manifest.exceptions,
        ].map(({ documentId, locator }) => provisionKey(documentId, locator)),
      ),
    );
    return {
      baseLegalVersion: baseVersion.legalSourceVersionId,
      targetLegalVersion: targetVersion.legalSourceVersionId,
      changes: analyzeLegalChanges(base, target, additions),
      uncoveredNewProvisions: additions
        .filter((key) => !covered.has(key))
        .map(splitProvisionKey),
    };
  }
}
