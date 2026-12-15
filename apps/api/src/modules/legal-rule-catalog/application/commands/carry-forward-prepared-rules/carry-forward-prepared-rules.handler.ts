import {
  ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
  CARRY_FORWARD_CLASSIFICATIONS,
  CARRY_FORWARD_NEW_PROVISION_LIST_LIMIT,
  CARRY_FORWARD_OUTCOMES as OUTCOME,
  LEGAL_RULE_CATALOG_ERRORS as E,
  preparationRuleInputSchema,
  preparationRuleOutputSchema,
  type AssessmentRuleImportItem,
  type AssessmentRuleImportRequest,
  type CarryForwardOutcome,
  type CarryForwardReport,
  type CarryForwardRuleReport,
} from "@lcsp/contracts/legal-rule-catalog";
import { Injectable, Optional } from "@nestjs/common";
import { CommandBus, CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import {
  AgentExecutionState,
  LegalSourceLifecycleStatus,
  Prisma,
} from "@prisma/client";

import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { LegalEffectiveProvisionService } from "../../../../legal-source/application/services/legal-effective-provision.service.js";
import {
  classifyCarryForward,
  findNewProvisionKeys,
  provisionKey,
  splitProvisionKey,
  type CarryForwardVerdict,
  type ProvisionWording,
} from "../../../domain/carry-forward-classification.js";
import { buildCarryForwardImportItem } from "../../services/carry-forward-import-item.js";
import {
  readDraftProvisionWording,
  readEffectiveProvisionWording,
  readProvisionKeys,
} from "../../services/carry-forward-source-reader.js";
import { catalogFailure } from "../../services/legal-rule-catalog-shared.js";
import { legalTextFingerprints } from "../../services/portable-import-resolution.js";
import { ImportAssessmentRulesCommand } from "../import-assessment-rules/import-assessment-rules.command.js";
import { CarryForwardPreparedRulesCommand } from "./carry-forward-prepared-rules.command.js";

const PLAN_TRANSACTION = {
  isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
  maxWait: 10000,
  timeout: 120000,
} as const;

interface Candidate {
  legalRuleId: string;
  title: string;
  baseResultId: string;
  verdict: CarryForwardVerdict | null;
  /** Set only for a rule that may be carried: unchanged and expressible as an import. */
  item: AssessmentRuleImportItem | null;
  /** Fixed before the import for rules that will not be carried. */
  outcome: CarryForwardOutcome | null;
  /** Why a rule was left out before the import could try to bind it; set only with outcome UNMATCHED. */
  unmatchedReason: string | null;
  /** The provisions the rule cites, identifying which rules would compete for one target rule. */
  signature: string | null;
}

interface CarryForwardPlan {
  target: { id: string; revision: number; legalSourceVersionId: string };
  baseId: string;
  candidates: Candidate[];
  newProvisionKeys: string[];
}

/** Brings the unchanged prepared results of an earlier catalog onto the catalog of a draft Legal Source Version. */
@Injectable()
@CommandHandler(CarryForwardPreparedRulesCommand)
export class CarryForwardPreparedRulesHandler implements ICommandHandler<CarryForwardPreparedRulesCommand> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commands: CommandBus,
    @Optional()
    private readonly effectiveProvisions?: LegalEffectiveProvisionService,
  ) {}

  /**
   * Business purpose: Let a draft Legal Source Version inherit the rules already prepared on an earlier version, so
   * only the rules whose legal basis moved cost a new preparation.
   *
   * Business rules:
   * - Only Admin callers reach this path; the target catalog must belong to a DRAFT Legal Source Version and the base
   *   catalog to a different one. A target already based on another catalog is not mixed.
   * - A rule is carried only when every provision it cites still exists with the same wording and the same wording in
   *   force after confirmed amendments; anything else is reported as needing preparation and is never copied.
   * - Several rules citing exactly the same provisions cannot be told apart, so none of them is carried; they are
   *   reported as unmatched (ambiguous) rather than guessed.
   * - A carried result is recorded through the normal import: the same validation applies, a new revision is written
   *   on the target catalog, the base result is never touched, and it still needs fresh approval for the new source.
   *   An Admin may confirm it personally with an audited reason; the carry-forward never invents an approval.
   * - A result that cannot be expressed as an import is reported as not portable, and one the import cannot bind to
   *   exactly one target rule is reported as unmatched; neither stops the other rules.
   * - Provisions the draft added are only reported; no rule is created for them.
   * - A dry run reports the same classification and writes nothing. Running again changes nothing already carried.
   *
   * Execution flow:
   * 1. Read both catalogs and the latest successful result of every base rule in one consistent snapshot.
   * 2. Compare each result's cited provisions with the draft's stored and in-force wording and classify the rule.
   * 3. Import the unchanged, portable results into the target catalog with their origin recorded.
   * 4. Remember the base catalog on the target and return one report line per rule with the new provisions.
   *
   * Failure cases:
   * - A missing catalog is not found; the same catalog or source, a non-draft target or a conflicting base is rejected.
   * - Import failures (missing approval, stale catalog revision, rules being prepared) propagate and write nothing.
   *
   * Side effects:
   * - Through the import: result revisions, one batch and run per carried rule, and audit events. Records the base
   *   catalog on the target. No model run, outbox message or Rule Set change.
   */
  async execute(
    command: CarryForwardPreparedRulesCommand,
  ): Promise<CarryForwardReport> {
    const { targetCatalogId, request, actor, correlationId: cid } = command;
    const plan = await this.prisma.$transaction(
      (tx) => this.plan(tx, targetCatalogId, request.baseCatalogVersionId, cid),
      PLAN_TRANSACTION,
    );
    const toImport = plan.candidates.filter((candidate) => candidate.item);
    const origins = new Map(
      toImport.map((candidate) => [
        candidate.legalRuleId,
        candidate.baseResultId,
      ]),
    );
    const importRequest: AssessmentRuleImportRequest = {
      schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
      catalogVersionId: plan.target.id,
      expectedCatalogRevision: plan.target.revision,
      legalSourceVersionId: plan.target.legalSourceVersionId,
      dryRun: request.dryRun,
      ...(request.selfAttestation && {
        selfAttestation: request.selfAttestation,
      }),
      items: toImport.flatMap((candidate) =>
        candidate.item ? [candidate.item] : [],
      ),
      excludedItems: [],
    };
    const imported = toImport.length
      ? await this.commands.execute(
          new ImportAssessmentRulesCommand(
            plan.target.id,
            importRequest,
            actor,
            cid,
            origins,
          ),
        )
      : null;
    if (!request.dryRun)
      await this.prisma.legalRuleCatalogVersion.updateMany({
        where: { id: plan.target.id, basedOnCatalogVersionId: null },
        data: { basedOnCatalogVersionId: plan.baseId },
      });
    return this.report(plan, request.dryRun, imported);
  }

  /**
   * Business purpose: Decide, from one consistent snapshot, what happens to every rule prepared on the base catalog.
   *
   * Business rules:
   * - Only the latest result of a rule counts, and only when it succeeded and is readable; a rule with no such result
   *   is not part of the carry-forward.
   * - Classification follows `classifyCarryForward`; only UNCHANGED rules that can be expressed as an import become
   *   import items.
   * - An unresolved effect on a draft citation sends the rule to preparation instead of importing its prior result.
   *
   * Execution flow:
   * 1. Load and check both catalogs.
   * 2. Load the base rules' latest results and the draft's stored and in-force wording for the cited provisions.
   * 3. Classify each rule, build import items for the unchanged ones, and list the provisions only the draft has.
   *
   * Failure cases:
   * - A missing catalog is not found; an invalid pairing or a non-draft target is rejected before any rule is read.
   *
   * Side effects:
   * - Read-only queries inside the caller's transaction.
   */
  private async plan(
    tx: Prisma.TransactionClient,
    targetCatalogId: string,
    baseCatalogId: string,
    cid: string,
  ): Promise<CarryForwardPlan> {
    const select = {
      id: true,
      revision: true,
      legalSourceVersionId: true,
      basedOnCatalogVersionId: true,
      legalSourceVersion: { select: { status: true } },
    } as const;
    const [target, base] = await Promise.all([
      tx.legalRuleCatalogVersion.findFirst({
        where: { id: targetCatalogId, deletedAt: null },
        select,
      }),
      tx.legalRuleCatalogVersion.findFirst({
        where: { id: baseCatalogId, deletedAt: null },
        select,
      }),
    ]);
    if (!target || !base) catalogFailure(E.NOT_FOUND, cid, 404);
    if (
      target.id === base.id ||
      target.legalSourceVersionId === base.legalSourceVersionId ||
      (target.basedOnCatalogVersionId !== null &&
        target.basedOnCatalogVersionId !== base.id)
    )
      catalogFailure(E.INVALID, cid, 422);
    if (target.legalSourceVersion.status !== LegalSourceLifecycleStatus.DRAFT)
      catalogFailure(E.INELIGIBLE, cid);

    const rules = await tx.preparationRule.findMany({
      where: { legalRule: { catalogVersionId: base.id } },
      select: {
        legalRule: { select: { legalRuleId: true, title: true } },
        results: {
          orderBy: { revision: "desc" },
          take: 1,
          select: {
            id: true,
            inputSnapshot: true,
            output: true,
            failureCode: true,
            preparationRun: { select: { executionState: true } },
          },
        },
      },
    });
    const prepared = rules
      .flatMap(({ legalRule, results: [latest] }) =>
        latest &&
        latest.output !== null &&
        latest.failureCode === null &&
        latest.preparationRun.executionState === AgentExecutionState.SUCCEEDED
          ? [{ legalRule, latest }]
          : [],
      )
      .sort((left, right) =>
        left.legalRule.legalRuleId.localeCompare(right.legalRule.legalRuleId),
      );
    const parsed = prepared.map(({ legalRule, latest }) => ({
      legalRule,
      latest,
      input: preparationRuleInputSchema.safeParse(latest.inputSnapshot),
      output: preparationRuleOutputSchema.safeParse(latest.output),
    }));

    const draft = await readDraftProvisionWording(
      tx,
      target.legalSourceVersionId,
      parsed.flatMap(({ input }) =>
        input.success
          ? input.data.citations.map(({ documentId, locator }) => ({
              documentId,
              locator,
            }))
          : [],
      ),
    );
    const { effective, unresolved } = await readEffectiveProvisionWording(
      tx,
      this.effectiveProvisions,
      target.legalSourceVersionId,
      draft.keyByChunkId,
      new Date(),
    );
    const draftWording = new Map<string, ProvisionWording>(
      [...draft.wording].map(([key, wording]) => [
        key,
        // Keep uncertainty explicit when derived wording is missing, so stored text cannot trigger an import.
        {
          ...wording,
          effectiveFingerprints: effective.get(key) ?? null,
          effectUnresolved: unresolved.has(key),
        },
      ]),
    );

    const candidates = parsed.map<Candidate>(
      ({ legalRule, latest, input, output }) => {
        const identity = {
          legalRuleId: legalRule.legalRuleId,
          title: legalRule.title,
          baseResultId: latest.id,
          unmatchedReason: null,
          signature: input.success
            ? input.data.citations
                .map((citation) =>
                  provisionKey(citation.documentId, citation.locator),
                )
                .sort()
                .join("\u0001")
            : null,
        };
        if (!input.success || !output.success)
          return {
            ...identity,
            verdict: null,
            item: null,
            outcome: OUTCOME.NOT_PORTABLE,
          };
        const verdict = classifyCarryForward(
          {
            legalRuleId: legalRule.legalRuleId,
            citations: input.data.citations.map((citation) => ({
              documentId: citation.documentId,
              locator: citation.locator,
              base: {
                fingerprints: [...legalTextFingerprints(citation.content)],
              },
            })),
          },
          draftWording,
        );
        if (verdict.classification !== CARRY_FORWARD_CLASSIFICATIONS.UNCHANGED)
          return {
            ...identity,
            verdict,
            item: null,
            outcome: OUTCOME.NEEDS_PREPARATION,
          };
        const built = buildCarryForwardImportItem(input.data, output.data);
        return built.ok
          ? { ...identity, verdict, item: built.item, outcome: null }
          : { ...identity, verdict, item: null, outcome: OUTCOME.NOT_PORTABLE };
      },
    );

    // Rules citing exactly the same provisions would all bind to one target rule and make the import reject the whole
    // document, so they are set aside instead of being guessed apart.
    const carriable = new Map<string, number>();
    for (const candidate of candidates)
      if (candidate.item && candidate.signature)
        carriable.set(
          candidate.signature,
          (carriable.get(candidate.signature) ?? 0) + 1,
        );
    for (const candidate of candidates)
      if (
        candidate.item &&
        candidate.signature &&
        (carriable.get(candidate.signature) ?? 0) > 1
      ) {
        candidate.item = null;
        candidate.outcome = OUTCOME.UNMATCHED;
        candidate.unmatchedReason = "AMBIGUOUS";
      }

    const newProvisionKeys = findNewProvisionKeys(
      await readProvisionKeys(tx, base.legalSourceVersionId),
      await readProvisionKeys(tx, target.legalSourceVersionId),
    );
    return {
      target: {
        id: target.id,
        revision: target.revision,
        legalSourceVersionId: target.legalSourceVersionId,
      },
      baseId: base.id,
      candidates,
      newProvisionKeys,
    };
  }

  /**
   * Business purpose: Tell the Admin, rule by rule, what was carried and what still needs preparation.
   *
   * Business rules:
   * - A rule is CARRIED only when this run recorded a new revision for it; one the target already held in the same
   *   legal material is ALREADY_CURRENT, so re-running never claims work it did not do.
   * - On a dry run every rule that would be imported is reported as CARRIED without a result id.
   * - A rule the import could not bind is UNMATCHED with the import's reason.
   *
   * Execution flow:
   * 1. Index the import's unmatched rules and the revisions it recorded.
   * 2. Resolve each candidate's outcome and attach its recorded result.
   * 3. Count the outcomes and list the new provisions, capped for display.
   *
   * Failure cases:
   * - None; it only shapes data already read or written.
   *
   * Side effects:
   * - Read-only lookup of the carried results the import just recorded.
   */
  private async report(
    plan: CarryForwardPlan,
    dryRun: boolean,
    imported: {
      imported: Array<{ resultId: string | null; replayed: boolean }>;
      unmatched: Array<{ legalRuleId: string; reason: string }>;
    } | null,
  ): Promise<CarryForwardReport> {
    const unmatched = new Map(
      (imported?.unmatched ?? []).map((entry) => [
        entry.legalRuleId,
        entry.reason,
      ]),
    );
    const recorded = new Set(
      (imported?.imported ?? []).flatMap((entry) =>
        !entry.replayed && entry.resultId ? [entry.resultId] : [],
      ),
    );
    const carried = new Map<string, { id: string; revision: number }>();
    if (!dryRun && recorded.size > 0) {
      const rows = await this.prisma.preparationRuleResult.findMany({
        where: { id: { in: [...recorded] } },
        select: { id: true, revision: true, carriedForwardFromId: true },
      });
      for (const row of rows)
        if (row.carriedForwardFromId)
          carried.set(row.carriedForwardFromId, {
            id: row.id,
            revision: row.revision,
          });
    }
    const rules = plan.candidates.map<CarryForwardRuleReport>((candidate) => {
      const reason =
        candidate.unmatchedReason ??
        unmatched.get(candidate.legalRuleId) ??
        null;
      const result = carried.get(candidate.baseResultId) ?? null;
      const outcome =
        candidate.outcome ??
        (reason !== null
          ? OUTCOME.UNMATCHED
          : dryRun || result
            ? OUTCOME.CARRIED
            : OUTCOME.ALREADY_CURRENT);
      return {
        legalRuleId: candidate.legalRuleId,
        title: candidate.title,
        outcome,
        classification: candidate.verdict?.classification ?? null,
        changes: candidate.verdict?.changes ?? [],
        unmatchedReason: outcome === OUTCOME.UNMATCHED ? reason : null,
        resultId: result?.id ?? null,
        revision: result?.revision ?? null,
      };
    });
    const counts: Record<CarryForwardOutcome, number> = {
      CARRIED: 0,
      ALREADY_CURRENT: 0,
      NEEDS_PREPARATION: 0,
      NOT_PORTABLE: 0,
      UNMATCHED: 0,
    };
    for (const rule of rules) counts[rule.outcome] += 1;
    return {
      baseCatalogVersionId: plan.baseId,
      targetCatalogVersionId: plan.target.id,
      dryRun,
      counts,
      rules,
      newProvisionCount: plan.newProvisionKeys.length,
      newProvisions: plan.newProvisionKeys
        .slice(0, CARRY_FORWARD_NEW_PROVISION_LIST_LIMIT)
        .map(splitProvisionKey),
    };
  }
}
