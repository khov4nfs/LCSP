import { Injectable } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import {
  AgentExecutionState as A,
  LegalSourceLifecycleStatus,
  Prisma,
} from "@prisma/client";
import {
  LEGAL_RULE_CATALOG_ERRORS as E,
  LEGAL_RULE_PREPARATION_STATES as S,
  legalRuleActivationPreviewSchema,
  legalRuleActivationResultSchema,
  preparationRuleInputSchema,
  preparationRuleOutputSchema,
  type PreparationRuleInput,
  type PreparationRuleOutput,
  type LegalRuleActivationPreview,
  type LegalRuleActivationRequest,
  type LegalRuleActivationResult,
} from "@lcsp/contracts/legal-rule-catalog";
import { complianceRuleSetPacketSchema } from "@lcsp/contracts/compliance-rule-set";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import {
  canonicalJson,
  sha256Hex,
} from "../../../../assessment/domain/domain-ids.js";
import {
  sourceClaimKey,
  validateComplianceRuleSetPacket,
} from "../../../../compliance-rule-set/domain/compliance-rule-set-integrity.validator.js";
import { diffRuleSets } from "../../../../compliance-rule-set/domain/rule-set-diff.js";
import {
  acquireComplianceRuleSetActivationLock,
  ComplianceRuleSetActivation,
  type SelectedActivationContext,
} from "../../../../compliance-rule-set/infrastructure/persistence/compliance-rule-set-activation.service.js";
import {
  loadActiveRuleSet,
  packetRuleFingerprints,
} from "../../../../compliance-rule-set/infrastructure/persistence/rule-set-fingerprints.js";
import { LegalSourceSnapshotLoader } from "../../../../compliance-rule-set/infrastructure/persistence/legal-source-snapshot.service.js";
import { LegalSourceAuthorityService } from "../../../../legal-source/application/services/legal-source-authority.service.js";
import { requireSelectedScopeAuthorization } from "../../../../compliance-rule-set/infrastructure/persistence/selected-scope-authority.js";
import { LegalRuleCatalogService } from "../../services/legal-rule-catalog.service.js";
import { assertRemovalsAcknowledged } from "../../services/activation-removal-guard.js";
import { validateSelectedOutput } from "../../services/selected-output-validation.js";
import { ActivatePreparedRulesCommand } from "./activate-prepared-rules.command.js";
import {
  catalogFailure,
  preparationInputFingerprint,
  matchesCurrentPreparationInput,
} from "../../services/legal-rule-catalog-shared.js";

/** Upper bound for one selected-result publication transaction. */
export const ACTIVATION_TRANSACTION_TIMEOUT_MS = 180_000;

// Why: Publishing a full catalog (hundreds of results) re-reads the catalog, checks every scope approval and
// writes every requirement, rule and group membership; Prisma's 5-second default expired midway.
// How: Give this rare Admin publication (and its read-only preview) its own bounded ceiling, like import and preparation do.
// Invariant: A timeout still rolls back everything and keeps the current ACTIVE Rule Set.
const ACTIVATION_TRANSACTION_OPTIONS = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  timeout: ACTIVATION_TRANSACTION_TIMEOUT_MS,
  maxWait: 10_000,
} as const;

type AssembledActivation = {
  first: Awaited<ReturnType<LegalRuleCatalogService["entries"]>>;
  packet: ReturnType<typeof complianceRuleSetPacketSchema.parse>;
  validation: ReturnType<typeof validateComplianceRuleSetPacket>;
  manifest: SelectedActivationContext["selectedPreparationResults"];
};

/**
 * Business purpose: Put an Admin's selected results in one deterministic order so the same selection always produces the same request digest, packet and manifest.
 *
 * Business rules:
 * - Order depends only on the catalog rule identity, never on the order the client submitted, so replays of one selection are recognised as identical.
 * - The submitted selection is never mutated and no result is added or dropped.
 *
 * Execution flow:
 * 1. Copy the selected results.
 * 2. Order the copy by catalog rule identity.
 *
 * Failure cases:
 * - None; eligibility and duplicate selections are rejected later by the packet assembly.
 *
 * Side effects:
 * - Pure; reads and writes nothing.
 */
const sortedResults = (results: LegalRuleActivationRequest["results"]) =>
  [...results].sort((left, right) => left.ruleId.localeCompare(right.ruleId));

// Why: Publication must own its complete validation and transaction boundary outside the preparation orchestration service.
// How: The compatibility service delegates one request to this handler while preserving the existing catalog and source pins.
// Invariant: Only the explicit selected results can become the active Rule Set.
@Injectable()
@CommandHandler(ActivatePreparedRulesCommand)
export class ActivatePreparedRulesHandler implements ICommandHandler<ActivatePreparedRulesCommand> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogs: LegalRuleCatalogService,
    private readonly sourceSnapshot: LegalSourceSnapshotLoader,
    private readonly activation: ComplianceRuleSetActivation,
    private readonly authority: LegalSourceAuthorityService = new LegalSourceAuthorityService(),
  ) {}
  /**
   * Business purpose: Publish an explicit set of current selected-rule Assessment Rules through the canonical ACTIVE Rule Set lifecycle.
   *
   * Business rules:
   * - Every requested result must be the current, successful, fingerprint-matching revision for an eligible catalog rule and contain at least one Assessment Rule.
   * - All selected results share the catalog's pinned Legal Source Version; each output and source reference passes selected-result and Rule Set integrity validation.
   * - Every included output must still match independently reviewed semantic authority.
   * - Admin confirmation is explicit; activation never includes unselected results or reruns AI.
   * - A catalog of a Legal Source Version that has since been superseded may only publish when the request names the ACTIVE Rule Set the Admin reviewed, so a stale catalog can never silently replace a Rule Set built from a newer source; returning to a historical source stays possible on purpose.
   * - A publication that would drop Assessment Rules from the current ACTIVE Rule Set is accepted only when the request acknowledges the removals; an acknowledgement names the ACTIVE version the Admin reviewed and is void if ACTIVE has since changed.
   *
   * Execution flow:
   * 1. Lock the catalog revision and verify selected result identities against current catalog entries.
   * 2. Lock selected PreparationRule artifacts, re-read freshness, hydrate exact source chunks, and validate each persisted output.
   * 3. Combine only the chosen LegalRequirements, AssessmentRules, and context relations; validate citations against the pinned source.
   * 4. Under the activation lock, require the source to be current or the reviewed ACTIVE Rule Set to be named, then compare the candidate with ACTIVE and apply the removal acknowledgement guard (both skipped for an idempotent replay).
   * 5. Commit the selected-result manifest and packet through the shared atomic ACTIVE Rule Set publisher.
   *
   * Failure cases:
   * - Empty, duplicate, stale, failed, zero-rule, incompatible, or source-invalid selections return a typed request/result error without changing the current ACTIVE version.
   * - Removals without acknowledgement, or an acknowledgement pinned to an ACTIVE version that is no longer current, reject with 422 REMOVAL_ACKNOWLEDGEMENT_REQUIRED and roll back.
   * - A catalog whose Legal Source Version is no longer ACTIVE, published without naming the ACTIVE Rule Set the Admin reviewed, rejects with 409 SOURCE_NOT_ACTIVE and roll back.
   * - Transaction, audit, outbox, or persistence errors roll back publication and retain the current ACTIVE version.
   *
   * Side effects:
   * - Creates one ComplianceRuleSetVersion and activation audit/outbox record; selected Preparation results and Legal Sources are immutable and unchanged.
   */
  async execute(
    command: ActivatePreparedRulesCommand,
  ): Promise<LegalRuleActivationResult> {
    const { catalogId, request, actor, correlationId: cid } = command;
    const requestDigest = sha256Hex(
      canonicalJson({
        catalogId,
        expectedRevision: request.expectedRevision,
        results: sortedResults(request.results),
      }),
    );
    return this.prisma.$transaction(async (tx) => {
      const { first, packet, validation, manifest } = await this.assemble(
        tx,
        catalogId,
        request,
        cid,
      );
      await this.requireSourcePublishable(
        tx,
        request,
        first.catalog.legalSourceVersionId,
        cid,
      );
      await this.requireRemovalsAcknowledged(tx, request, packet, cid);
      return legalRuleActivationResultSchema.parse(
        await this.activation.commitSelected(
          tx,
          {
            idempotencyKey: request.idempotencyKey,
            requestDigest,
            ruleSetDigest: sha256Hex(canonicalJson(packet)),
            packet,
            resolved: validation.resolved,
            legalSource: {
              id: first.catalog.legalSourceVersionId,
              version: first.catalog.legalSourceVersion.version,
            },
            selectedPreparationResults: manifest,
            correlationId: cid,
          },
          actor,
        ),
      );
    }, ACTIVATION_TRANSACTION_OPTIONS);
  }

  /**
   * Business purpose: Show an Admin, before they confirm, exactly how a selected publication would differ from the current ACTIVE Rule Set.
   *
   * Business rules:
   * - Runs the same validation and packet assembly as publication, so a selection that would be rejected is rejected here too.
   * - Writes nothing and never changes the ACTIVE pointer; the activation guard still re-checks at publish time.
   * - Removals require acknowledgement; additions and changes do not.
   *
   * Execution flow:
   * 1. Validate and assemble the candidate packet inside a bounded transaction.
   * 2. Load the ACTIVE Rule Set's rule fingerprints (none means a first publication).
   * 3. Diff candidate against ACTIVE and report the counts and whether acknowledgement is needed.
   *
   * Failure cases:
   * - Stale, invalid, or source-invalid selections reject with the same typed problems as publication; nothing is persisted.
   *
   * Side effects:
   * - Read-only apart from row locks held for the duration of the transaction.
   */
  async preview(
    command: ActivatePreparedRulesCommand,
  ): Promise<LegalRuleActivationPreview> {
    const { catalogId, request, correlationId: cid } = command;
    return this.prisma.$transaction(async (tx) => {
      const { packet } = await this.assemble(tx, catalogId, request, cid);
      const active = await loadActiveRuleSet(tx);
      const diff = diffRuleSets(
        active?.rules ?? [],
        packetRuleFingerprints(packet.assessmentRules),
      );
      return legalRuleActivationPreviewSchema.parse({
        diff: {
          ...diff,
          baseRuleSetVersionId: active?.ruleSetVersionId ?? null,
          candidateRuleSetVersionId: null,
        },
        activeRuleSetVersionId: active?.ruleSetVersionId ?? null,
        removedCount: diff.removed,
        requiresAcknowledgement: diff.removed > 0,
      });
    }, ACTIVATION_TRANSACTION_OPTIONS);
  }

  /**
   * Business purpose: Stop a catalog built on an outdated Legal Source Version from silently replacing the Rule Set of a newer source.
   *
   * Business rules:
   * - An idempotent replay of an already-committed request is never re-judged.
   * - A catalog whose source is ACTIVE publishes as before.
   * - Any other source (superseded after a newer activation) publishes only when the request names the ACTIVE Rule Set the Admin reviewed; that pin is verified against the current ACTIVE version by the removal guard, so a stale pin still rejects.
   * - The source state is read under the activation lock with a shared row lock, so a source activation cannot slip in between this check and the commit.
   *
   * Execution flow:
   * 1. Skip when an activation record already exists for the request's idempotency key, or when the request pins an expected ACTIVE version.
   * 2. Take the activation lock and read the source's status with a shared row lock.
   * 3. Reject unless the source is ACTIVE.
   *
   * Failure cases:
   * - A non-ACTIVE source without a pin rejects with 409 SOURCE_NOT_ACTIVE and the transaction rolls back, leaving ACTIVE unchanged.
   *
   * Side effects:
   * - Acquires the transaction-scoped activation advisory lock and a shared lock on the source row; writes nothing.
   */
  private async requireSourcePublishable(
    tx: Prisma.TransactionClient,
    request: LegalRuleActivationRequest,
    legalSourceVersionId: string,
    cid: string,
  ) {
    const replay = await tx.complianceRuleSetActivationRecord.findUnique({
      where: { idempotencyKey: request.idempotencyKey },
      select: { id: true },
    });
    if (replay || request.expectedActiveRuleSetVersionId !== undefined) return;
    await acquireComplianceRuleSetActivationLock(tx);
    const [source] = await tx.$queryRaw<Array<{ status: string }>>(
      Prisma.sql`SELECT "status"::text AS "status" FROM "LegalSourceVersion" WHERE "id" = ${legalSourceVersionId} FOR SHARE`,
    );
    if (source?.status !== LegalSourceLifecycleStatus.ACTIVE)
      catalogFailure(E.SOURCE_NOT_ACTIVE, cid, 409);
  }

  /**
   * Business purpose: Refuse to replace the ACTIVE Rule Set with a publication that drops rules unless the Admin explicitly accepted that.
   *
   * Business rules:
   * - An idempotent replay of an already-committed request is never re-judged; commitSelected returns the original result or rejects a changed digest.
   * - The comparison is made under the global activation lock so the ACTIVE version cannot change between this check and the supersession in commitSelected.
   * - Only rules present in ACTIVE and absent from the candidate count as removals.
   * - An acknowledgement is only valid for the ACTIVE version the Admin reviewed: when the request names an expected ACTIVE version that is no longer the current one (changed, or none), the acknowledgement is stale and does not count.
   * - Requests that omit the expected ACTIVE version keep the plain guard.
   *
   * Execution flow:
   * 1. Skip when an activation record already exists for the request's idempotency key.
   * 2. Take the activation lock and read the ACTIVE Rule Set's version and rule fingerprints.
   * 3. Reject when an expected ACTIVE version is named and differs from the current one.
   * 4. Diff the candidate packet against ACTIVE and require acknowledgement when rules would be removed.
   *
   * Failure cases:
   * - Removals without `acknowledgeRemovals: true`, or a stale expected ACTIVE version, reject with 422 REMOVAL_ACKNOWLEDGEMENT_REQUIRED and the transaction rolls back.
   *
   * Side effects:
   * - Acquires the transaction-scoped activation advisory lock; writes nothing.
   */
  private async requireRemovalsAcknowledged(
    tx: Prisma.TransactionClient,
    request: LegalRuleActivationRequest,
    packet: AssembledActivation["packet"],
    cid: string,
  ) {
    const replay = await tx.complianceRuleSetActivationRecord.findUnique({
      where: { idempotencyKey: request.idempotencyKey },
      select: { id: true },
    });
    if (replay) return;
    await acquireComplianceRuleSetActivationLock(tx);
    const active = await loadActiveRuleSet(tx);
    if (
      request.expectedActiveRuleSetVersionId !== undefined &&
      request.expectedActiveRuleSetVersionId !==
        (active?.ruleSetVersionId ?? null)
    )
      catalogFailure(E.REMOVAL_ACKNOWLEDGEMENT_REQUIRED, cid, 422);
    if (!active) return;
    assertRemovalsAcknowledged(
      diffRuleSets(
        active.rules,
        packetRuleFingerprints(packet.assessmentRules),
      ),
      request.acknowledgeRemovals,
      cid,
    );
  }

  /**
   * Business purpose: Validate an Admin's selected results and assemble the exact Rule Set packet they would publish, shared by publication and its read-only preview so the two can never disagree.
   *
   * Business rules:
   * - Every requested result must be the current, successful, fingerprint-matching revision of an eligible catalog rule with at least one Assessment Rule, pinned to the catalog's Legal Source Version.
   * - Each output passes selected-result validation, independently reviewed scope authority, and Rule Set integrity validation against the pinned source.
   * - Nothing outside the explicit selection is included and no AI is rerun.
   *
   * Execution flow:
   * 1. Lock the catalog revision and verify the requested identities against current catalog entries.
   * 2. Lock the selected PreparationRule artifacts, re-read freshness, and validate each persisted output.
   * 3. Hydrate the exact source, require scope authorization, combine the chosen requirements, rules and relations, and validate the packet.
   *
   * Failure cases:
   * - Stale, failed, zero-rule, duplicate, incompatible or source-invalid selections reject with RESULT_INVALID (422); a stale revision rejects with STALE.
   *
   * Side effects:
   * - Holds the catalog and artifact row locks until the caller's transaction ends; writes nothing.
   */
  private async assemble(
    tx: Prisma.TransactionClient,
    catalogId: string,
    request: LegalRuleActivationRequest,
    cid: string,
  ): Promise<AssembledActivation> {
    const requested = sortedResults(request.results);
    const requestedRuleIds = [...new Set(requested.map((s) => s.ruleId))];
    await this.catalogs.lock(tx, catalogId, request.expectedRevision, cid);
    // Why: Activation only evaluates the explicitly selected rules and never uses list referenceContext previews.
    // How: Scope entries() to requestedRuleIds and skip list-only reference graph queries.
    // Invariant: Still validates every selected rule under PreparationRule FOR UPDATE locks.
    const first = await this.catalogs.entries(tx, catalogId, cid, {
      ruleIds: requestedRuleIds,
      includeReferenceContext: false,
    });
    for (const selection of requested) {
      const item = first.items.find(
        (candidate) => candidate.id === selection.ruleId,
      );
      if (
        !item ||
        item.state !== S.PREPARED ||
        item.assessmentRuleCount === 0 ||
        item.lastResultId !== selection.resultId ||
        item.lastResultRevision !== selection.revision
      )
        catalogFailure(E.RESULT_INVALID, cid, 422);
    }
    const results = await tx.preparationRuleResult.findMany({
      where: { id: { in: requested.map((item) => item.resultId) } },
      include: { preparationRule: true, preparationRun: true },
    });
    if (results.length !== requested.length)
      catalogFailure(E.RESULT_INVALID, cid, 422);
    const artifacts = [
      ...new Set(results.map((result) => result.preparationRuleId)),
    ].sort();
    await tx.$queryRaw(
      Prisma.sql`SELECT "id" FROM "PreparationRule" WHERE "id" IN (${Prisma.join(artifacts)}) ORDER BY "id" FOR UPDATE`,
    );

    const current = await this.catalogs.entries(tx, catalogId, cid, {
      ruleIds: requestedRuleIds,
      includeReferenceContext: false,
    });
    const currentItems = new Map(current.items.map((item) => [item.id, item]));
    const resultById = new Map(results.map((result) => [result.id, result]));
    const inputs = [] as PreparationRuleInput[];
    const outputs: PreparationRuleOutput[] = [];
    const manifest: SelectedActivationContext["selectedPreparationResults"] =
      [];

    for (const selection of requested) {
      const item = currentItems.get(selection.ruleId);
      const result = resultById.get(selection.resultId);
      if (
        !item ||
        item.state !== S.PREPARED ||
        !item.input ||
        item.lastResultId !== selection.resultId ||
        item.lastResultRevision !== selection.revision ||
        item.assessmentRuleCount <= 0 ||
        !result ||
        result.revision !== selection.revision ||
        result.preparationRule.legalRuleId !== selection.ruleId ||
        result.preparationRun.executionState !== A.SUCCEEDED ||
        result.preparationRun.legalSourceVersionId !==
          first.catalog.legalSourceVersionId ||
        !matchesCurrentPreparationInput(result, item.input) ||
        !result.output
      )
        catalogFailure(E.RESULT_INVALID, cid, 422);
      const input = preparationRuleInputSchema.parse(result.inputSnapshot);
      const output = preparationRuleOutputSchema.parse(result.output);
      if (
        input.ruleId !== selection.ruleId ||
        preparationInputFingerprint(input) !== result.inputFingerprint ||
        input.legalSourceVersionId !== first.catalog.legalSourceVersionId ||
        output.assessmentRules.length === 0
      )
        catalogFailure(E.RESULT_INVALID, cid, 422);
      validateSelectedOutput(input, output, cid);
      inputs.push(input);
      outputs.push(output);
      manifest.push({
        ruleId: selection.ruleId,
        resultId: result.id,
        revision: result.revision,
        inputFingerprint: result.inputFingerprint,
        outputDigest: sha256Hex(canonicalJson(output)),
      });
    }

    // Revalidate each publication against the reviewed material rule content and pinned source.
    const hydrated = await this.catalogs.hydrate(tx, inputs, cid);
    for (const [index, input] of hydrated.entries()) {
      manifest[index].scopeAuthorizationKey =
        await requireSelectedScopeAuthorization(
          tx,
          input,
          outputs[index],
          cid,
          this.authority,
        );
    }
    const packet = complianceRuleSetPacketSchema.parse({
      legalRequirements: outputs.flatMap((output) => output.legalRequirements),
      assessmentRules: outputs.flatMap((output) => output.assessmentRules),
      contextRelations: outputs.flatMap((output) => output.contextRelations),
    });
    const source = await this.sourceSnapshot.loadSelected(
      tx,
      first.catalog.legalSourceVersionId,
      packet,
    );
    const validation = validateComplianceRuleSetPacket(
      packet,
      source.snapshot,
      (claim) =>
        source.foreignHashes.has(
          `${sourceClaimKey(claim)}|${claim.contentSha256}`,
        ),
      { requireSemanticGraph: false },
    );
    if (validation.failures.length || !packet.assessmentRules.length)
      catalogFailure(E.RESULT_INVALID, cid, 422);
    return { first, packet, validation, manifest };
  }
}
