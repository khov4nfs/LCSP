import { isOfficialCorpusAdmitted } from "../../../legal-source/domain/official-legal-authority.js";
import { LEGAL_SOURCE_DOCUMENT_INGESTION_STATES } from "@lcsp/contracts/legal-source";
import { toPrismaLegalSourceDocumentIngestionState } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { z } from "zod";
import { type Prisma } from "@prisma/client";
import {
  ASSESSMENT_EVIDENCE_TYPES,
  RISK_PHASE_REJECTION_REASONS,
  RISK_PHASE_STATES,
  riskPhaseSubmissionSchema,
  type RiskPhaseSubmission,
  type AssessmentCompletionGateResult,
} from "@lcsp/contracts/assessment-domain";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_REFERENCE_TYPES,
  ruleDecisionReferences,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
} from "@lcsp/contracts/assessment";
import {
  calculateStatutoryRisk,
  LCSP_AUTOMATIC_RISK_RUBRIC,
  COMPLIANCE_RISK_LEVELS,
  statutoryRiskSnapshotSchema,
  statutoryRiskSourceSchema,
  VN_STATUTORY_SOURCE_PINS,
  VN_HIGH_RISK_CATALOGUE,
  type StatutoryRiskSnapshot,
} from "@lcsp/contracts/assessment-report";
import { canonicalJson, sha256Hex } from "../../domain/domain-ids.js";
import type { AssessmentFinalizationSnapshot } from "./assessment-completion-gate.service.js";

const base = z.strictObject({
  token: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
const phaseSchema = z.discriminatedUnion("state", [
  base.extend({ state: z.literal(RISK_PHASE_STATES.STARTED) }),
  base.extend({
    state: z.literal(RISK_PHASE_STATES.COMPLETED),
    findings: riskPhaseSubmissionSchema.shape.findings,
    findingLevels: z.array(
      z.strictObject({
        assessmentRuleId: z.string(),
        riskLevel: z.enum(COMPLIANCE_RISK_LEVELS).nullable(),
      }),
    ),
    statutory: statutoryRiskSnapshotSchema,
  }),
]);
type Phase = z.infer<typeof phaseSchema>;
type CompletedPhase = Extract<
  Phase,
  { state: typeof RISK_PHASE_STATES.COMPLETED }
>;
type Predicate = RiskPhaseSubmission["statutory"]["isAiSystem"];

/**
 * Business purpose: Identify legacy assessments already finalizing before deployment of the explicit risk phase.
 *
 * Business rules:
 * - Only objects whose sole own key is `state` set to `"LEGACY_FINALIZING"` match the migration marker.
 *
 * Execution flow:
 * 1. Reject null and non-object inputs.
 * 2. Check that `state` is the single own key and equals `"LEGACY_FINALIZING"`.
 *
 * Failure cases:
 * - Returns false for null, primitives, multi-key objects, or newer phase states.
 *
 * Side effects:
 * - Pure read-only type guard with no persistence or network side effects.
 */
export function isLegacyFinalizingRiskPhase(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    Object.keys(value).length === 1 &&
    "state" in value &&
    value.state === "LEGACY_FINALIZING"
  );
}
type SourceRole = keyof typeof VN_STATUTORY_SOURCE_PINS;

/**
 * Business purpose: Bind a risk pass to the exact accepted legal and technical snapshot.
 *
 * Business rules:
 * - Case revisions, decision revisions, source pins, facts, and evidence changes invalidate prior phase tokens.
 *
 * Execution flow:
 * 1. Normalize unordered decision, evidence, and fact inventories by deterministic identifier sort.
 * 2. Canonicalize and SHA-256 hash the payload with the assessment ID and evaluation date.
 *
 * Failure cases:
 * - Unserializable or missing snapshot fields fail via exception rather than producing a partial token.
 *
 * Side effects:
 * - Pure read-only computation with no database writes or external calls.
 */
export function riskPhaseToken(
  assessmentId: string,
  snapshot: AssessmentFinalizationSnapshot,
  asOfDate: string,
): string {
  return `sha256:${sha256Hex(
    canonicalJson({
      assessmentId,
      asOfDate,
      caseRevision: snapshot.caseRevision,
      pins: snapshot.pins,
      source: snapshot.legalProvenance.source,
      decisions: [...snapshot.decisions].sort((a, b) =>
        a.decisionId.localeCompare(b.decisionId),
      ),
      evidence: [...snapshot.evidence].sort((a, b) =>
        a.evidenceId.localeCompare(b.evidenceId),
      ),
      facts: [...snapshot.facts].sort((a, b) =>
        a.factId.localeCompare(b.factId),
      ),
    }),
  )}`;
}

/**
 * Business purpose: Rehydrate only a current completed risk pass for report publication.
 *
 * Business rules:
 * - A stale, malformed, or merely started phase never authorizes a report.
 *
 * Execution flow:
 * 1. Validate the persisted `riskAssessmentPhase` object against the schema.
 * 2. Recompute the canonical snapshot token for its evaluation date and require an exact COMPLETED match.
 *
 * Failure cases:
 * - Missing, malformed, incomplete, or stale phase data returns null.
 *
 * Side effects:
 * - Pure read-only validation with no database writes.
 */
export function completedRiskPhase(
  assessmentId: string,
  snapshot: AssessmentFinalizationSnapshot,
): CompletedPhase | null {
  const parsed = phaseSchema.safeParse(snapshot.riskAssessmentPhase);
  if (
    !parsed.success ||
    parsed.data.state !== RISK_PHASE_STATES.COMPLETED ||
    parsed.data.token !==
      riskPhaseToken(assessmentId, snapshot, parsed.data.asOfDate)
  )
    return null;
  return parsed.data;
}

/**
 * Business purpose: Authenticate official legal sources and normalize submitted predicates against accepted evidence.
 *
 * Business rules:
 * - Original hashes must match the versioned official corpus; only effective, operative, ready documents and effective chunks count.
 * - References may not cross the pinned legal source version or foreign evidence; unsupported material predicates become UNKNOWN.
 *
 * Execution flow:
 * 1. Reload the three pinned statutory corpus documents and verify effective dates against `asOfDate`.
 * 2. Resolve and verify exact document chunk hashes and accepted non-coverage evidence IDs for all predicates.
 * 3. Compute the statutory classification from the verified predicates and return the parsed snapshot.
 *
 * Failure cases:
 * - Missing, ineffective, or unpinned sources downgrade `effectiveSourcesVerified`, and unsupported citations force affected predicates to UNKNOWN.
 *
 * Side effects:
 * - Read-only Prisma queries inside the caller's authorized database transaction.
 */
export async function verifyStatutoryRisk(
  tx: Prisma.TransactionClient,
  snapshot: AssessmentFinalizationSnapshot,
  statutory: RiskPhaseSubmission["statutory"],
  asOfDate: string,
): Promise<StatutoryRiskSnapshot> {
  const legalSourceVersionId = snapshot.legalProvenance.source.id;
  const documents = await tx.legalSourceDocument.findMany({
    where: {
      legalSourceVersionId,
      corpusRole: "OPERATIVE",
      // Why: Translate canonical contract ingestion state at the explicit Prisma persistence boundary.
      ingestionState: toPrismaLegalSourceDocumentIngestionState(
        LEGAL_SOURCE_DOCUMENT_INGESTION_STATES.READY,
      ),
      sourceEffectStatus: "EFFECTIVE",
    },
    select: {
      documentId: true,
      sourceUrl: true,
      sourceSha256: true,
      blobSha256: true,
      effectiveDate: true,
    },
  });
  const sources: Array<z.infer<typeof statutoryRiskSourceSchema>> = [];
  for (const role of Object.keys(VN_STATUTORY_SOURCE_PINS) as SourceRole[]) {
    const hash = VN_STATUTORY_SOURCE_PINS[role];
    const matches = documents.filter(
      (d) =>
        d.sourceSha256.replace(/^sha256:/, "") === hash &&
        isOfficialCorpusAdmitted([d]),
    );
    const document = matches.length === 1 ? matches[0] : undefined;
    if (
      document?.effectiveDate &&
      document.effectiveDate.toISOString().slice(0, 10) <= asOfDate
    ) {
      sources.push({
        role,
        documentId: document.documentId,
        originalSha256: hash,
        effectiveDate: document.effectiveDate.toISOString().slice(0, 10),
      });
    }
  }
  const allPredicates = [
    statutory.isAiSystem,
    statutory.mediumRiskCondition,
    statutory.mediumRiskExclusion,
    ...statutory.catalogueRows.map((row) => row.predicate),
  ];
  const documentIds = sources.map((source) => source.documentId);
  const locators = [
    ...new Set(
      allPredicates.flatMap((predicate) =>
        predicate.legalRefs.map((ref) => ref.locator),
      ),
    ),
  ];
  const chunks = await tx.legalDocumentChunk.findMany({
    where: {
      legalSourceVersionId,
      documentId: { in: documentIds },
      locator: { in: locators },
      legalStatus: "EFFECTIVE",
      legalEffectStatus: "EFFECTIVE",
    },
    select: { documentId: true, locator: true, contentSha256: true },
  });
  const ids = new Set(
    snapshot.evidence
      .filter((e) => e.type !== ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE)
      .map((e) => e.evidenceId),
  );
  /**
   * Business purpose: Limit each accepted predicate to exact verified legal citations and current assessment evidence.
   *
   * Business rules:
   * - A non-UNKNOWN finding requires verified chunk references covering all required source roles and at least one non-coverage accepted evidence item.
   *
   * Execution flow:
   * 1. Filter legal references and evidence IDs against the verified DB chunks and snapshot evidence set.
   * 2. Return the verified predicate when complete, or downgrade it to UNKNOWN with empty evidence/refs.
   *
   * Failure cases:
   * - Unsupported, mismatched, or incomplete references downgrade the predicate to UNKNOWN without failing the whole pass.
   *
   * Side effects:
   * - Pure in-memory normalization with no persistence side effects.
   */
  const normalize = (predicate: Predicate, roles: SourceRole[]): Predicate => {
    const refs = predicate.legalRefs.filter((ref) =>
      chunks.some(
        (chunk) =>
          chunk.documentId === ref.documentId &&
          chunk.locator === ref.locator &&
          chunk.contentSha256 === ref.contentSha256,
      ),
    );
    const evidenceIds = [
      ...new Set(predicate.evidenceIds.filter((id) => ids.has(id))),
    ];
    const supported =
      predicate.finding !== "UNKNOWN" &&
      refs.length === predicate.legalRefs.length &&
      evidenceIds.length > 0 &&
      evidenceIds.length === predicate.evidenceIds.length &&
      roles.every((role) =>
        refs.some((ref) =>
          sources.some(
            (source) =>
              source.role === role && source.documentId === ref.documentId,
          ),
        ),
      );
    return supported
      ? { ...predicate, evidenceIds, legalRefs: refs }
      : {
          finding: "UNKNOWN",
          rationale:
            predicate.finding === "UNKNOWN"
              ? predicate.rationale
              : "Insufficient verified evidence or effective legal citations.",
          evidenceIds: [],
          legalRefs: [],
        };
  };
  const allowedRows = new Set<string>(
    VN_HIGH_RISK_CATALOGUE.map((row) => row.id),
  );
  const validRows =
    statutory.catalogueRows.every((row) => allowedRows.has(row.rowId)) &&
    new Set(statutory.catalogueRows.map((row) => row.rowId)).size ===
      statutory.catalogueRows.length;
  const predicates = {
    isAiSystem: normalize(statutory.isAiSystem, ["LAW"]),
    catalogueRows: validRows
      ? statutory.catalogueRows.map((row) => ({
          rowId: row.rowId,
          predicate: normalize(row.predicate, ["DECREE", "DECISION"]),
        }))
      : [],
    mediumRiskCondition: normalize(statutory.mediumRiskCondition, ["DECREE"]),
    mediumRiskExclusion: normalize(statutory.mediumRiskExclusion, ["DECREE"]),
  };
  const input = {
    asOfDate,
    legalSourceVersionId,
    effectiveSourcesVerified: sources.length === 3 && validRows,
    sources,
    predicates,
  };
  return statutoryRiskSnapshotSchema.parse({
    ...input,
    ...calculateStatutoryRisk(input),
  });
}

/**
 * Business purpose: Open or complete the mandatory Risk Assessment phase before final assessment publication.
 *
 * Business rules:
 * - A leased Root must first enter the STARTED phase before submitting finding bases and statutory predicates.
 * - Existing native HITL remains available while ACTIVE, and stale snapshot tokens restart the phase instead of accepting outdated reasoning.
 * - Findings must name exactly the APPLICABLE and NON_COMPLIANT rules; compliant, not-applicable and undecided rules are never listed, even with a null basis.
 * - Every STARTED answer names those expected rules and a refused submission says why, so the Root can repair it instead of resubmitting it.
 *
 * Execution flow:
 * 1. Parse any persisted phase state and check whether its snapshot token matches the current assessment snapshot.
 * 2. Initialize or resume a STARTED phase when no complete current submission is provided.
 * 3. Validate full non-compliant finding coverage, verify statutory predicates, and persist the COMPLETED phase.
 *
 * Failure cases:
 * - Missing, stale, or incomplete finding inventories keep or reset the phase to STARTED; unauthorized callers are rejected upstream.
 * - A refused submission reports TOKEN_MISMATCH, INVALID_CATALOGUE_ROWS or FINDINGS_MISMATCH, in that order of precedence.
 *
 * Side effects:
 * - Updates only the assessment's server-owned `riskAssessmentPhase` column in the caller's transaction.
 */
export async function advanceRiskPhase(
  tx: Prisma.TransactionClient,
  assessmentId: string,
  snapshot: AssessmentFinalizationSnapshot,
  submission: RiskPhaseSubmission | undefined,
): Promise<NonNullable<AssessmentCompletionGateResult["riskPhase"]>> {
  const current = phaseSchema.safeParse(snapshot.riskAssessmentPhase);
  const matches =
    current.success &&
    current.data.token ===
      riskPhaseToken(assessmentId, snapshot, current.data.asOfDate);
  const asOfDate = matches
    ? current.data.asOfDate
    : new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const token = riskPhaseToken(assessmentId, snapshot, asOfDate);
  const started = { state: RISK_PHASE_STATES.STARTED, token, asOfDate };
  if (matches && current.data.state === RISK_PHASE_STATES.COMPLETED)
    return { state: current.data.state, token };
  const expected = snapshot.decisions
    .filter(
      ({ decision }) =>
        decision.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE &&
        decision.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT,
    )
    .map(({ decision }) => decision.assessmentRuleId)
    .sort();
  const rowIds =
    submission?.statutory.catalogueRows.map((row) => row.rowId) ?? [];
  const allowedRowIds = new Set<string>(
    VN_HIGH_RISK_CATALOGUE.map((row) => row.id),
  );
  const validRows =
    new Set(rowIds).size === rowIds.length &&
    rowIds.every((id) => allowedRowIds.has(id));
  const supplied =
    submission?.findings.map((finding) => finding.assessmentRuleId).sort() ??
    [];
  const rejection = !submission
    ? undefined
    : !matches || submission.token !== token
      ? RISK_PHASE_REJECTION_REASONS.TOKEN_MISMATCH
      : !validRows
        ? RISK_PHASE_REJECTION_REASONS.INVALID_CATALOGUE_ROWS
        : canonicalJson(expected) !== canonicalJson(supplied)
          ? RISK_PHASE_REJECTION_REASONS.FINDINGS_MISMATCH
          : undefined;
  if (!matches || !submission || rejection) {
    if (!matches)
      await tx.assessmentCase.update({
        where: { assessmentId },
        data: { riskAssessmentPhase: started },
      });
    return {
      state: RISK_PHASE_STATES.STARTED,
      token,
      expectedFindingRuleIds: expected,
      rejection,
    };
  }
  const statutory = await verifyStatutoryRisk(
    tx,
    snapshot,
    submission.statutory,
    asOfDate,
  );
  // Compute per-finding severity now, before lifecycle transition, from only
  // the accepted evidence reachable through this exact decision's references.
  const evidenceById = new Map(snapshot.evidence.map((e) => [e.evidenceId, e]));
  const factsById = new Map(snapshot.facts.map((f) => [f.factId, f]));
  const decisionsByRule = new Map(
    snapshot.decisions.map((d) => [d.decision.assessmentRuleId, d.decision]),
  );
  const findings = submission.findings.map((finding) => {
    const decision = decisionsByRule.get(finding.assessmentRuleId);
    const factIds = new Set<string>();
    const evidenceIds = new Set<string>();
    if (decision)
      for (const ref of ruleDecisionReferences(decision)) {
        if (ref.type === RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE)
          evidenceIds.add(ref.evidenceId);
        else {
          factIds.add(ref.factId);
          for (const id of factsById.get(ref.factId)?.evidenceIds ?? [])
            evidenceIds.add(id);
        }
      }
    // A decision that already carries its basis keeps it, so the findings view and the report never disagree.
    const basis =
      decision && "riskBasis" in decision && decision.riskBasis
        ? decision.riskBasis
        : finding.riskBasis;
    const supported =
      basis &&
      [basis.impact, basis.exposure].every(
        (dimension) =>
          dimension.factIds.every(
            (id) => factIds.has(id) && factsById.has(id),
          ) &&
          new Set(dimension.factIds).size === dimension.factIds.length &&
          new Set(dimension.evidenceIds).size ===
            dimension.evidenceIds.length &&
          dimension.evidenceIds.every(
            (id) => evidenceIds.has(id) && evidenceById.has(id),
          ) &&
          dimension.evidenceIds.some(
            (id) =>
              evidenceById.get(id)?.type !==
              ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
          ),
      );
    return {
      assessmentRuleId: finding.assessmentRuleId,
      riskBasis: supported ? basis : null,
    };
  });
  const findingLevels = findings.map((f) => ({
    assessmentRuleId: f.assessmentRuleId,
    riskLevel: f.riskBasis
      ? LCSP_AUTOMATIC_RISK_RUBRIC.matrix[f.riskBasis.impact.level][
          f.riskBasis.exposure.level
        ]
      : null,
  }));
  const completed = phaseSchema.parse({
    state: RISK_PHASE_STATES.COMPLETED,
    token,
    asOfDate,
    findings,
    findingLevels,
    statutory,
  });
  await tx.assessmentCase.update({
    where: { assessmentId },
    data: {
      riskAssessmentPhase: JSON.parse(
        canonicalJson(completed),
      ) as Prisma.InputJsonValue,
    },
  });
  return { state: RISK_PHASE_STATES.COMPLETED, token };
}
