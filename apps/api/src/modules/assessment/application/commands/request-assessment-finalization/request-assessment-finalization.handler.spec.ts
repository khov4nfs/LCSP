import { randomUUID } from "node:crypto";
import { jest } from "@jest/globals";
import {
  ASSESSMENT_LIFECYCLE_STATES,
  DECISION_RESOLUTION_STATES,
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
  ruleDecisionSchema,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_COMPLETION_BLOCKER_CODES,
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_DECISION_SCOPE,
  ASSESSMENT_EVIDENCE_TYPES,
  RISK_PHASE_REJECTION_REASONS,
  RISK_PHASE_STATES,
  RULE_AUDIT_SCOPE_MODES,
  RULE_AUDIT_STATUSES,
} from "@lcsp/contracts/assessment-domain";
import { withSingleRepositorySet } from "../../../fixtures/single-repository-set.js";
import type { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import type { AssessmentCompletionGate } from "../../services/assessment-completion-gate.service.js";
import type { AssessmentLifecycleCoordinator } from "../../services/assessment-lifecycle-coordinator.service.js";
import type { AssessmentRuntimeAuthority } from "../../services/assessment-runtime-authority.service.js";
import type { AssessmentCaseSupport } from "../../../infrastructure/persistence/assessment-case-support.service.js";
import { RequestAssessmentFinalizationCommand } from "./request-assessment-finalization.command.js";
import { RequestAssessmentFinalizationHandler } from "./request-assessment-finalization.handler.js";

it("completes only one validated selected rule without invoking the full-report gate", async () => {
  const assessmentId = randomUUID();
  const requestId = randomUUID();
  const ruleSetVersionId = randomUUID();
  const repositorySnapshotId = randomUUID();
  const evidenceId = randomUUID();
  const repositoryCommit = "a".repeat(40);
  const pins = withSingleRepositorySet({
    ruleSetVersionId,
    repositorySnapshotId,
    repositoryCommit,
    repositoryId: "repository-1",
    repositoryScanJobId: randomUUID(),
    sourcePathPrefix: null,
    caseRevision: 1,
  });
  const reference = {
    type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
    evidenceId,
  };
  const decision = ruleDecisionSchema.parse({
    assessmentRuleId: "Rule-3",
    assessmentRuleVersion: "v1",
    scopeId: ASSESSMENT_DECISION_SCOPE,
    ruleSetVersionId,
    repositorySnapshotId,
    repositoryCommit,
    caseRevision: 1,
    legalContextRefs: [{ legalContextId: "Legal-3" }],
    applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
    rationale: "The pinned requirement applies to this repository.",
    references: [reference],
    criteria: [
      {
        criterionId: "C-1",
        outcome: RULE_DECISION_CRITERION_OUTCOMES.MET,
        rationale: "The source supports the criterion.",
        references: [reference],
      },
    ],
    compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
  });
  const updated = jest
    .fn<
      (input: {
        where: { requestId: string };
        data: {
          status: typeof RULE_AUDIT_STATUSES.COMPLETED;
          completedAt: Date;
        };
      }) => Promise<unknown>
    >()
    .mockResolvedValue({});
  const legalSourceId = randomUUID();
  const snapshot = {
    caseRevision: 1,
    pins,
    legalProvenance: {
      source: { id: legalSourceId, version: "v1", status: "ACTIVE" },
      requirements: [],
      rules: [],
    },
    evidence: [
      {
        evidenceId,
        type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
        repositoryCommit,
        payload: {
          repositoryId: "repository-1",
          repositorySnapshotId,
          path: "src/app.ts",
          startLine: 1,
          endLine: 5,
          excerptHash: `sha256:${"e".repeat(64)}`,
          excerptText: "const ok = true;",
        },
      },
    ],
    facts: [],
    decisions: [{ decisionId: randomUUID(), decision }],
    riskAssessmentPhase: null as unknown,
  };
  const tx = {
    assessmentCase: {
      update: (input: { data: { riskAssessmentPhase: unknown } }) => {
        snapshot.riskAssessmentPhase = input.data.riskAssessmentPhase;
        return Promise.resolve({});
      },
    },
    legalSourceDocument: {
      findMany: () => Promise.resolve([]),
    },
    legalDocumentChunk: {
      findMany: () => Promise.resolve([]),
    },
    assessmentRuleAuditRequest: {
      findUnique: () =>
        Promise.resolve({
          requestId,
          ruleSetVersionId,
          scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
          status: RULE_AUDIT_STATUSES.RUNNING,
          rules: [{ assessmentRuleId: "Rule-3", assessmentRuleVersion: "v1" }],
        }),
      update: updated,
    },
    assessmentHumanRequest: { findMany: () => Promise.resolve([]) },
    assessmentDecisionCoverage: {
      findUnique: () =>
        Promise.resolve({
          assessmentRuleVersion: "v1",
          resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
          currentDecision: {
            state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
            caseRevision: 1,
            repositoryCommit,
            ruleSetVersionId,
            decision,
          },
        }),
    },
  };
  const fullGate = jest.fn(() =>
    Promise.resolve({
      lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
      blockers: [],
      snapshot,
    }),
  );
  const transition = jest.fn<() => Promise<unknown>>();
  const handler = new RequestAssessmentFinalizationHandler(
    {
      $transaction: async (callback: (client: typeof tx) => Promise<unknown>) =>
        callback(tx),
    } as unknown as PrismaService,
    {
      authorizeInTx: () =>
        Promise.resolve({
          auditRequestId: requestId,
          lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
        }),
    } as unknown as AssessmentRuntimeAuthority,
    { inspectInTx: fullGate } as unknown as AssessmentCompletionGate,
    {
      transitionVerifiedInTx: transition,
    } as unknown as AssessmentLifecycleCoordinator,
    {
      loadPins: () => Promise.resolve(pins),
      buildValidationContext: () =>
        Promise.resolve({
          caseRevision: 1,
          pins,
          rule: {
            assessmentRuleId: "Rule-3",
            assessmentRuleVersion: "v1",
            criterionIds: new Set(["C-1"]),
            legalContextIds: new Set(["Legal-3"]),
            declaredElements: new Map(),
          },
          evidence: new Map([
            [
              evidenceId,
              {
                state: "ACCEPTED",
                repositoryCommit,
                type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
                payload: {},
              },
            ],
          ]),
          facts: new Map(),
        }),
    } as unknown as AssessmentCaseSupport,
  );

  const start = await handler.execute(
    new RequestAssessmentFinalizationCommand(
      assessmentId,
      randomUUID(),
      {},
      randomUUID(),
    ),
  );

  expect(start.lifecycleState).toBe(ASSESSMENT_LIFECYCLE_STATES.ACTIVE);
  expect(start.riskPhase?.state).toBe(RISK_PHASE_STATES.STARTED);
  expect(start.blockers).toEqual([
    { code: ASSESSMENT_COMPLETION_BLOCKER_CODES.RISK_ASSESSMENT_REQUIRED },
  ]);
  expect(updated).not.toHaveBeenCalled();

  const result = await handler.execute(
    new RequestAssessmentFinalizationCommand(
      assessmentId,
      randomUUID(),
      {
        riskAssessment: {
          token: start.riskPhase!.token,
          findings: [],
          statutory: unknownStatutory,
        },
      },
      randomUUID(),
    ),
  );

  expect(result).toEqual({
    lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
    riskPhase: {
      state: RISK_PHASE_STATES.COMPLETED,
      token: start.riskPhase!.token,
    },
    blockers: [],
  });
  const update = updated.mock.calls[0]?.[0];
  expect(update?.where).toEqual({ requestId });
  expect(update?.data.status).toBe(RULE_AUDIT_STATUSES.COMPLETED);
  expect(update?.data.completedAt).toBeInstanceOf(Date);
  expect(fullGate).toHaveBeenCalledWith(tx, assessmentId, {
    allowPartial: true,
  });
  expect(transition).not.toHaveBeenCalled();
});

it("blocks selected finalization when an open human request covers a selected rule via shared dependency", async () => {
  const assessmentId = randomUUID();
  const requestId = randomUUID();
  const ruleSetVersionId = randomUUID();
  const repositorySnapshotId = randomUUID();
  const repositoryCommit = "a".repeat(40);
  const pins = withSingleRepositorySet({
    ruleSetVersionId,
    repositorySnapshotId,
    repositoryCommit,
    repositoryId: "repository-1",
    repositoryScanJobId: randomUUID(),
    sourcePathPrefix: null,
    caseRevision: 1,
  });

  const evidenceId = randomUUID();
  const reference = {
    type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
    evidenceId,
  };
  const decision = ruleDecisionSchema.parse({
    assessmentRuleId: "Rule-Selected",
    assessmentRuleVersion: "v1",
    scopeId: ASSESSMENT_DECISION_SCOPE,
    ruleSetVersionId,
    repositorySnapshotId,
    repositoryCommit,
    caseRevision: 1,
    legalContextRefs: [{ legalContextId: "Legal-1" }],
    applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
    rationale: "The requirement applies.",
    references: [reference],
    criteria: [
      {
        criterionId: "C-1",
        outcome: RULE_DECISION_CRITERION_OUTCOMES.MET,
        rationale: "Criterion satisfied.",
        references: [reference],
      },
    ],
    compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
  });

  const tx = {
    assessmentRuleAuditRequest: {
      findUnique: () =>
        Promise.resolve({
          requestId,
          ruleSetVersionId,
          scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
          status: RULE_AUDIT_STATUSES.RUNNING,
          rules: [
            { assessmentRuleId: "Rule-Selected", assessmentRuleVersion: "v1" },
          ],
        }),
      update: jest.fn(() => Promise.resolve({})),
    },
    // Open human request whose primary rule is Rule-Foreign, but has Rule-Selected as shared dependency
    assessmentHumanRequest: {
      findMany: jest.fn(() =>
        Promise.resolve([
          {
            assessmentRuleId: "Rule-Foreign",
            dependencies: [{ assessmentRuleId: "Rule-Selected" }],
          },
        ]),
      ),
    },
    assessmentDecisionCoverage: {
      findUnique: () =>
        Promise.resolve({
          assessmentRuleVersion: "v1",
          resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
          currentDecision: {
            state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
            caseRevision: 1,
            repositoryCommit,
            ruleSetVersionId,
            decision,
          },
        }),
    },
  };

  const handler = new RequestAssessmentFinalizationHandler(
    {
      $transaction: async (callback: (client: typeof tx) => Promise<unknown>) =>
        callback(tx),
    } as unknown as PrismaService,
    {
      authorizeInTx: () =>
        Promise.resolve({
          auditRequestId: requestId,
          lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
        }),
    } as unknown as AssessmentRuntimeAuthority,
    { inspectInTx: jest.fn() } as unknown as AssessmentCompletionGate,
    {
      transitionVerifiedInTx: jest.fn(),
    } as unknown as AssessmentLifecycleCoordinator,
    {
      loadPins: () => Promise.resolve(pins),
      buildValidationContext: () =>
        Promise.resolve({
          caseRevision: 1,
          pins,
          rule: {
            assessmentRuleId: "Rule-Selected",
            assessmentRuleVersion: "v1",
            criterionIds: new Set(["C-1"]),
            legalContextIds: new Set(["Legal-1"]),
            declaredElements: new Map(),
          },
          evidence: new Map([
            [
              evidenceId,
              {
                state: "ACCEPTED",
                repositoryCommit,
                type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
                payload: {},
              },
            ],
          ]),
          facts: new Map(),
        }),
    } as unknown as AssessmentCaseSupport,
  );

  const result = await handler.execute(
    new RequestAssessmentFinalizationCommand(
      assessmentId,
      randomUUID(),
      {},
      randomUUID(),
    ),
  );

  expect(result.blockers).toEqual([
    {
      code: ASSESSMENT_COMPLETION_BLOCKER_CODES.OPEN_HUMAN_REQUEST,
      reference: "Rule-Selected",
    },
  ]);
  expect(tx.assessmentRuleAuditRequest.update).not.toHaveBeenCalled();
});

const unknownPredicate = {
  finding: "UNKNOWN" as const,
  rationale: "Insufficient supported facts.",
  evidenceIds: [],
  legalRefs: [],
};
const unknownStatutory = {
  isAiSystem: unknownPredicate,
  catalogueRows: [],
  mediumRiskCondition: unknownPredicate,
  mediumRiskExclusion: unknownPredicate,
};

// A full-rule-set run over one in-memory snapshot, so only the risk phase can block it.
function riskPhaseRun(decisions: unknown[] = []) {
  const assessmentId = randomUUID();
  const legalSourceId = randomUUID();
  const snapshot = {
    caseRevision: 1,
    riskAssessmentPhase: null as unknown,
    pins: {
      ruleSetVersionId: randomUUID(),
      repositorySnapshotId: "snapshot",
      repositoryScanJobId: "scan",
      repositoryCommit: "a".repeat(40),
    },
    legalProvenance: {
      source: { id: legalSourceId, version: "v1", status: "ACTIVE" },
      requirements: [],
      rules: [],
    },
    decisions,
    facts: [],
    evidence: [],
  };
  const update = jest.fn(
    (input: { data: { riskAssessmentPhase: unknown } }) => {
      snapshot.riskAssessmentPhase = input.data.riskAssessmentPhase;
      return Promise.resolve({});
    },
  );
  const tx = {
    assessmentCase: { update },
    legalSourceDocument: { findMany: () => Promise.resolve([]) },
    legalDocumentChunk: { findMany: () => Promise.resolve([]) },
  };
  const transition = jest.fn(() => Promise.resolve({}));
  const handler = new RequestAssessmentFinalizationHandler(
    {
      $transaction: (callback: (client: typeof tx) => Promise<unknown>) =>
        callback(tx),
    } as unknown as PrismaService,
    {
      authorizeInTx: () =>
        Promise.resolve({
          auditRequestId: null,
          lifecycleRevision: 1,
          lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
        }),
    } as unknown as AssessmentRuntimeAuthority,
    {
      inspectInTx: () =>
        Promise.resolve({
          lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
          blockers: [],
          snapshot,
        }),
    } as unknown as AssessmentCompletionGate,
    {
      transitionVerifiedInTx: transition,
    } as unknown as AssessmentLifecycleCoordinator,
    {} as AssessmentCaseSupport,
  );
  return {
    legalSourceId,
    snapshot,
    transition,
    execute: (
      request: ConstructorParameters<
        typeof RequestAssessmentFinalizationCommand
      >[2],
    ) =>
      handler.execute(
        new RequestAssessmentFinalizationCommand(
          assessmentId,
          randomUUID(),
          request,
          randomUUID(),
        ),
      ),
  };
}

it("LCSP-437 requires a durable risk phase and explicit current statutory packet before full finalization", async () => {
  const { legalSourceId, snapshot, transition, execute } = riskPhaseRun();
  const start = await execute({});
  expect(start.riskPhase?.state).toBe("STARTED");
  expect(start.blockers).toEqual([
    { code: ASSESSMENT_COMPLETION_BLOCKER_CODES.RISK_ASSESSMENT_REQUIRED },
  ]);
  expect(transition).not.toHaveBeenCalled();

  const packet = {
    token: start.riskPhase!.token,
    findings: [],
    statutory: unknownStatutory,
  };
  // A new fact/HITL revision invalidates the old phase token.
  snapshot.caseRevision += 1;
  const restarted = await execute({ riskAssessment: packet });
  expect(restarted.riskPhase?.state).toBe("STARTED");
  expect(restarted.riskPhase?.rejection).toBe(
    RISK_PHASE_REJECTION_REASONS.TOKEN_MISMATCH,
  );
  expect(restarted.riskPhase?.token).not.toBe(packet.token);
  expect(transition).not.toHaveBeenCalled();
  const done = await execute({
    riskAssessment: { ...packet, token: restarted.riskPhase!.token },
  });
  expect(done.riskPhase?.state).toBe("COMPLETED");
  expect(done.lifecycleState).toBe(ASSESSMENT_LIFECYCLE_STATES.FINALIZING);
  expect(transition).toHaveBeenCalledTimes(1);
  expect(snapshot.riskAssessmentPhase).toMatchObject({
    state: "COMPLETED",
    statutory: {
      legalSourceVersionId: legalSourceId,
      status: "UNKNOWN",
      riskLevel: null,
    },
    findingLevels: [],
  });
});

it("LCSP-442 tells the Root why a risk pass with no non-compliant rule was refused, so it sends no findings", async () => {
  const { transition, execute } = riskPhaseRun([
    {
      decisionId: randomUUID(),
      decision: {
        assessmentRuleId: "Rule-Compliant",
        applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
        compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
      },
    },
  ]);

  const start = await execute({});
  expect(start.riskPhase?.expectedFindingRuleIds).toEqual([]);
  expect(start.riskPhase?.rejection).toBeUndefined();
  const packet = {
    token: start.riskPhase!.token,
    findings: [],
    statutory: unknownStatutory,
  };

  // The shape the live Root looped on: the compliant rule with a null basis.
  const listed = await execute({
    riskAssessment: {
      ...packet,
      findings: [{ assessmentRuleId: "Rule-Compliant", riskBasis: null }],
    },
  });
  expect(listed.riskPhase).toEqual({
    state: RISK_PHASE_STATES.STARTED,
    token: packet.token,
    expectedFindingRuleIds: [],
    rejection: RISK_PHASE_REJECTION_REASONS.FINDINGS_MISMATCH,
  });
  const unknownRow = await execute({
    riskAssessment: {
      ...packet,
      statutory: {
        ...unknownStatutory,
        catalogueRows: [{ rowId: "X.1", predicate: unknownPredicate }],
      },
    },
  });
  expect(unknownRow.riskPhase?.rejection).toBe(
    RISK_PHASE_REJECTION_REASONS.INVALID_CATALOGUE_ROWS,
  );
  expect(transition).not.toHaveBeenCalled();

  const done = await execute({ riskAssessment: packet });
  expect(done.riskPhase?.state).toBe(RISK_PHASE_STATES.COMPLETED);
  expect(done.lifecycleState).toBe(ASSESSMENT_LIFECYCLE_STATES.FINALIZING);
  expect(transition).toHaveBeenCalledTimes(1);
});
