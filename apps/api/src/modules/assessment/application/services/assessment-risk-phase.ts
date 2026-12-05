import { isOfficialCorpusAdmitted } from "../../../legal-source/domain/official-legal-authority.js";
import { z } from "zod";
import { type Prisma } from "@prisma/client";
import {
  ASSESSMENT_EVIDENCE_TYPES,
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

/** Migration-only marker for assessments already frozen before phase deployment. */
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
 * Business rules: Case revisions, decision revisions, source pins and evidence changes invalidate old reasoning.
 * Execution flow: 1. Remove prior phase metadata. 2. Normalize unordered inventories. 3. Hash with the assessment ID and evaluation date.
 * Failure cases: Invalid data cannot produce a partial token.
 * Side effects: None.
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
 * Business purpose: Rehydrate only a current completed risk pass for publication.
 * Business rules: A stale, malformed or started phase never authorizes a report.
 * Execution flow: 1. Parse persisted state. 2. Recompute its snapshot token. 3. Return only a completed match.
 * Failure cases: Missing or stale phase returns null.
 * Side effects: None.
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
 * Business purpose: Authenticate legal sources and normalize agent predicates against accepted evidence.
 * Business rules: Original hashes must match the versioned official corpus; only effective, operative, ready documents and exact effective chunks count. References may not cross the pinned legal source or assessment evidence. Unsupported material predicates become UNKNOWN, never a guessed level.
 * Execution flow: 1. Reload the three pinned originals. 2. Verify predicate citations and accepted evidence. 3. Apply the statutory precedence calculator.
 * Failure cases: Missing/foreign/ineffective sources, unsupported citations or duplicate rows prevent a positive classification.
 * Side effects: Read-only queries in the caller's authorized transaction.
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
      ingestionState: "READY",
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
   * Business purpose: Limit accepted predicates to exact legal citations and current evidence.
   * Business rules: A material finding requires positive supporting evidence and the relevant source roles.
   * Execution flow: 1. Resolve all references. 2. Verify required source roles. 3. Return normalized predicate.
   * Failure cases: Unsupported predicates become UNKNOWN with no foreign references.
   * Side effects: None.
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
 * Business purpose: Open or complete the mandatory Risk Assessment phase before full finalization.
 * Business rules: A leased Root must first enter the independent phase, then submit one explicit basis (or null) for every confirmed finding and statutory predicates. Existing native HITL remains available while ACTIVE. No human risk approval is required. A stale token restarts the phase instead of accepting outdated reasoning.
 * Execution flow: 1. Verify current phase token. 2. Start or resume phase when no valid submission exists. 3. Validate complete finding inventory and statutory basis. 4. Persist phase in the same transaction as the caller's finalizing transition.
 * Failure cases: Missing/stale/incomplete packets remain STARTED; unauthorized callers are rejected by the owning handler.
 * Side effects: Writes only the assessment's server-owned risk phase.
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
  if (
    !matches ||
    !submission ||
    submission.token !== token ||
    !validRows ||
    canonicalJson(expected) !== canonicalJson(supplied)
  ) {
    if (!matches)
      await tx.assessmentCase.update({
        where: { assessmentId },
        data: { riskAssessmentPhase: started },
      });
    return { state: RISK_PHASE_STATES.STARTED, token };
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
    const basis = finding.riskBasis;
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
