import {
  RULE_SET_ADMISSION_PURPOSES,
  RULE_SET_REJECTION_REASONS,
  type RuleSetAdmissionPurpose,
  type RuleSetRejectionReason,
} from "@lcsp/contracts/assessment-domain";
import { Injectable } from "@nestjs/common";
import {
  ArtifactLifecycleState,
  ComplianceRuleSetValidationOutcome,
  Prisma,
} from "@prisma/client";

import { hasValidSelectedActivationManifest } from "../../../compliance-rule-set/infrastructure/persistence/selected-scope-authority.js";
import { LegalSourceAuthorityService } from "../../../legal-source/application/services/legal-source-authority.service.js";

export interface RuleSetAdmissionRequest {
  /** Exact Rule Set to admit; absent means "the Rule Set that is ACTIVE now". */
  requestedRuleSetVersionId?: string;
  purpose: RuleSetAdmissionPurpose;
}

export type RuleSetAdmission =
  | {
      admitted: true;
      ruleSetVersionId: string;
      legalSourceVersionId: string;
      ruleSetDigest: string;
      lifecycleState: ArtifactLifecycleState;
      /** True when the Rule Set is no longer ACTIVE, so results describe a historical legal basis. */
      historical: boolean;
    }
  | { admitted: false; reason: RuleSetRejectionReason };

/** Purposes for which a SUPERSEDED (no longer current) Rule Set may still be used. */
const HISTORICAL_PURPOSES: ReadonlySet<RuleSetAdmissionPurpose> = new Set([
  RULE_SET_ADMISSION_PURPOSES.HISTORICAL_REPLAY,
  RULE_SET_ADMISSION_PURPOSES.CODE_REASSESSMENT,
  RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT,
]);

/**
 * Single admission authority for pinning a compliance Rule Set to an assessment, so first-time pins,
 * late pins and reassessments all apply the same eligibility rules.
 */
@Injectable()
export class RuleSetAdmissionService {
  constructor(
    private readonly legalSourceAuthority: LegalSourceAuthorityService = new LegalSourceAuthorityService(),
  ) {}

  /**
   * Business purpose: Decide whether one compliance Rule Set may become the legal basis of an assessment,
   * so a customer is never audited against a draft, unvalidated, source-less or integrity-revoked basis.
   * Business rules:
   * - Only a Rule Set that passed validation and activation, has a nonempty catalog and whose legal
   *   source originals are admitted can be pinned; a selected-activation manifest must verify when present.
   * - ACTIVE Rule Sets are admissible for every purpose; SUPERSEDED ones only for historical replay and
   *   code/legal reassessment; BUILDING (draft) and INVALID (revoked) ones never are.
   * - Without a requested id the single ACTIVE Rule Set is resolved, which is the pre-existing behaviour.
   * Execution flow:
   * 1. Load the requested Rule Set (or the eligible ACTIVE one) with its validation, activation and catalog size.
   * 2. Reject by state/purpose, validation, activation and empty catalog, in that order.
   * 3. Verify legal source originals and the selected-activation manifest.
   * 4. Report the admitted identity and whether the basis is historical.
   * Failure cases:
   * - Returns a typed rejection reason (never throws for policy failures); persistence errors propagate.
   * Side effects:
   * - Read-only in the caller's transaction.
   */
  async admitInTx(
    tx: Prisma.TransactionClient,
    request: RuleSetAdmissionRequest,
  ): Promise<RuleSetAdmission> {
    const requested = request.requestedRuleSetVersionId;
    const candidate = await tx.complianceRuleSetVersion.findFirst({
      where: requested
        ? { id: requested }
        : {
            lifecycleState: ArtifactLifecycleState.ACTIVE,
            validationOutcome: ComplianceRuleSetValidationOutcome.PASSED,
            activation: {
              is: {
                validationOutcome: ComplianceRuleSetValidationOutcome.PASSED,
              },
            },
            rules: { some: {} },
            assessmentRules: { some: {} },
          },
      select: {
        id: true,
        legalSourceVersionId: true,
        selectedPreparationResults: true,
        ruleSetDigest: true,
        lifecycleState: true,
        validationOutcome: true,
        activation: { select: { validationOutcome: true } },
        _count: { select: { rules: true, assessmentRules: true } },
      },
    });
    if (!candidate) return reject(RULE_SET_REJECTION_REASONS.NOT_FOUND);

    // The unfiltered ACTIVE lookup already proved these; the explicit lookup must prove them itself.
    if (requested) {
      const stateAllowed =
        candidate.lifecycleState === ArtifactLifecycleState.ACTIVE ||
        (candidate.lifecycleState === ArtifactLifecycleState.SUPERSEDED &&
          HISTORICAL_PURPOSES.has(request.purpose));
      if (!stateAllowed) {
        return reject(RULE_SET_REJECTION_REASONS.STATE_NOT_ALLOWED_FOR_PURPOSE);
      }
      if (
        candidate.validationOutcome !==
        ComplianceRuleSetValidationOutcome.PASSED
      ) {
        return reject(RULE_SET_REJECTION_REASONS.NOT_PASSED);
      }
      if (
        candidate.activation?.validationOutcome !==
        ComplianceRuleSetValidationOutcome.PASSED
      ) {
        return reject(RULE_SET_REJECTION_REASONS.NOT_ACTIVATED);
      }
      if (
        candidate._count.rules === 0 ||
        candidate._count.assessmentRules === 0
      ) {
        return reject(RULE_SET_REJECTION_REASONS.EMPTY_CATALOG);
      }
    }

    if (
      !(await this.legalSourceAuthority.isVersionAdmitted(
        tx,
        candidate.legalSourceVersionId,
      ))
    ) {
      return reject(RULE_SET_REJECTION_REASONS.ORIGINAL_SOURCE_MISSING);
    }
    if (
      candidate.selectedPreparationResults !== null &&
      !(await this.manifestIsValid(tx, candidate))
    ) {
      return reject(RULE_SET_REJECTION_REASONS.SELECTED_MANIFEST_INVALID);
    }
    // The unfiltered lookup is ACTIVE by construction of its where clause.
    const lifecycleState = requested
      ? candidate.lifecycleState
      : ArtifactLifecycleState.ACTIVE;
    return {
      admitted: true,
      ruleSetVersionId: candidate.id,
      legalSourceVersionId: candidate.legalSourceVersionId,
      ruleSetDigest: candidate.ruleSetDigest,
      lifecycleState,
      historical: lifecycleState !== ArtifactLifecycleState.ACTIVE,
    };
  }

  /**
   * Business purpose: Let a transaction pin a no-longer-current Rule Set that policy already admitted,
   * while every other transaction stays limited to the ACTIVE Rule Set at database level.
   * Business rules:
   * - Callers must have obtained `historical: true` from admitInTx first; nothing else may call this.
   * - The database still refuses BUILDING and INVALID Rule Sets even with the setting present.
   * Execution flow:
   * 1. Set the transaction-local flag the database case guard reads.
   * Failure cases:
   * - Persistence errors propagate; the flag disappears when the transaction ends.
   * Side effects:
   * - Writes a transaction-local database setting only; no row changes.
   */
  async allowHistoricalPinInTx(tx: Prisma.TransactionClient): Promise<void> {
    await tx.$executeRaw`SELECT set_config('lcsp.rule_set_admission', 'HISTORICAL', true)`;
  }

  /**
   * Business purpose: Check that a Rule Set's selected-activation manifest still matches its legal source and digest before it is pinned.
   * Business rules:
   * - A Rule Set that carries selected preparation results must prove them against its own legal source version and digest.
   * Execution flow:
   * 1. Delegate to the compliance rule-set authority with the source version and expected digest.
   * Failure cases:
   * - Returns false when the manifest is malformed or mismatched, which rejects admission.
   * Side effects:
   * - Reads manifest authority data in the caller's transaction; nothing is written.
   */
  protected manifestIsValid(
    tx: Prisma.TransactionClient,
    candidate: {
      selectedPreparationResults: Prisma.JsonValue | null;
      legalSourceVersionId: string;
      ruleSetDigest: string;
    },
  ): Promise<boolean> {
    return hasValidSelectedActivationManifest(
      tx,
      candidate.selectedPreparationResults,
      {
        legalSourceVersionId: candidate.legalSourceVersionId,
        expectedRuleSetDigest: candidate.ruleSetDigest,
      },
    );
  }
}

/**
 * Business purpose: Build the typed rejection returned when a Rule Set is not admitted.
 * Business rules:
 * - Policy failures are returned as data with a reason so callers can explain them without catching exceptions.
 * Execution flow:
 * 1. Wrap the reason in a not-admitted result.
 * Failure cases:
 * - None; any reason produces a rejection.
 * Side effects:
 * - Pure construction with no persistence.
 */
function reject(reason: RuleSetRejectionReason): RuleSetAdmission {
  return { admitted: false, reason };
}
