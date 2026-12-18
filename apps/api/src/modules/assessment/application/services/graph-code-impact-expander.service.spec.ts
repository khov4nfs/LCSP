import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  CHANGE_SET_INCOMPLETE_REASONS,
  CODE_IMPACT_GRAPH_OUTCOMES,
  CODE_IMPACT_GRAPH_RESULT_STATUSES,
  CODE_IMPACT_REASONS as R,
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS as V,
  GRAPH_IMPACT_STATUSES,
  type DecisionTechnicalManifest,
  type RepositoryChangeSet,
} from "@lcsp/contracts/assessment-domain";

import {
  BASE_COMMIT,
  CODE_IMPACT_SOURCE,
  TARGET_COMMIT,
  codeImpactChangeSet,
  codeImpactGraphFakes,
} from "../../../../../test/support/code-impact-graph-fakes.js";
import { CodeImpactGraphService } from "./code-impact-graph.service.js";
import { GraphCodeImpactExpander } from "./graph-code-impact-expander.service.js";
import { ReassessmentCodeImpactService } from "./reassessment-code-impact.service.js";

const OWNER = "owner-1";
const digest = (c: string) => `sha256:${c.repeat(64)}`;

/** A behavioural change: one added source file, nothing broad. */
const sourceChange = (overrides: Partial<RepositoryChangeSet> = {}) =>
  codeImpactChangeSet({
    addedFiles: ["src/util.ts"],
    modifiedFiles: [],
    renamedFiles: [],
    changedRanges: [],
    unpatchedFiles: [],
    ...overrides,
  });

function manifest(ruleId: string, path: string): DecisionTechnicalManifest {
  return {
    assessmentRuleId: ruleId,
    decisionId: `d-${ruleId}`,
    repositoryCommits: { "repo-1": BASE_COMMIT },
    positiveEvidence: [
      {
        repositoryKey: "repo-1",
        path,
        startLine: 1,
        endLine: 3,
        excerptSha256: "sha256:x",
      },
    ],
    searchCoverage: [],
    businessFactIds: [],
    manifestIncomplete: false,
    digest: `m-${ruleId}`,
  };
}

describe("GraphCodeImpactExpander", () => {
  let fakes: ReturnType<typeof codeImpactGraphFakes>;
  let graphs: CodeImpactGraphService;
  let expander: GraphCodeImpactExpander;
  const expandInput = (changeSet: RepositoryChangeSet) => ({
    ownerId: OWNER,
    assessmentId: CODE_IMPACT_SOURCE.assessmentId,
    correlationId: "corr-1",
    repositories: [
      {
        repositoryKey: changeSet.repositoryKey,
        baseCommit: changeSet.baseCommit,
        targetCommit: changeSet.targetCommit,
        changeSet,
        connectionId: CODE_IMPACT_SOURCE.connectionId,
        repositoryFullName: CODE_IMPACT_SOURCE.repositoryFullName,
        sourcePathPrefix: null,
      },
    ],
  });

  beforeEach(() => {
    fakes = codeImpactGraphFakes();
    graphs = new CodeImpactGraphService(fakes.prisma, fakes.outbox);
    expander = new GraphCodeImpactExpander(graphs);
  });

  it("returns PENDING after enqueueing once, however often it is asked", async () => {
    const first = await expander.expand(expandInput(sourceChange()));
    const second = await expander.expand(expandInput(sourceChange()));

    expect(first.get("repo-1")).toEqual({
      status: GRAPH_IMPACT_STATUSES.PENDING,
      affectedFiles: [],
      unresolvedFiles: [],
      digest: null,
    });
    expect(second).toEqual(first);
    expect(fakes.outboxRows.size).toBe(1);
    expect(fakes.enqueue).toHaveBeenCalledTimes(1);
    expect([...fakes.rows.values()][0]).toMatchObject({
      ownerId: OWNER,
      connectionId: CODE_IMPACT_SOURCE.connectionId,
      repositoryFullName: CODE_IMPACT_SOURCE.repositoryFullName,
    });
  });

  it("returns the stored result once the worker concluded", async () => {
    await expander.expand(expandInput(sourceChange()));
    const [row] = [...fakes.rows.values()];
    await graphs.recordResult({
      analysisId: row?.id ?? "",
      correlationId: "corr-w",
      body: {
        ownerId: OWNER,
        outcome: CODE_IMPACT_GRAPH_OUTCOMES.COMPLETED,
        graphIdentity: null,
        result: {
          status: CODE_IMPACT_GRAPH_RESULT_STATUSES.RESOLVED,
          affectedFiles: [{ path: "src/api.ts" }],
          unresolvedFiles: [],
          truncated: false,
          digest: digest("e"),
        },
      },
    });

    expect(
      (await expander.expand(expandInput(sourceChange()))).get("repo-1"),
    ).toEqual({
      status: GRAPH_IMPACT_STATUSES.RESOLVED,
      affectedFiles: [{ repositoryKey: "repo-1", path: "src/api.ts" }],
      unresolvedFiles: [],
      digest: digest("e"),
    });
    expect(fakes.enqueue).toHaveBeenCalledTimes(1);
  });

  it("never asks for an incomplete change set", async () => {
    const result = await expander.expand(
      expandInput(
        sourceChange({
          complete: false,
          incompleteReasons: [CHANGE_SET_INCOMPLETE_REASONS.FILE_LIMIT_REACHED],
        }),
      ),
    );
    expect(result.get("repo-1")).toBeNull();
    expect(fakes.rows.size).toBe(0);
    expect(fakes.enqueue).not.toHaveBeenCalled();
  });
});

/**
 * Preview-level behaviour: the real code-impact service with the graph expander and cache, a detector returning the
 * stored change set, and decisions citing src/consent.ts (R1) and src/api.ts (R2).
 */
describe("code impact verdicts narrowed by the graph (preview)", () => {
  let fakes: ReturnType<typeof codeImpactGraphFakes>;
  let graphs: CodeImpactGraphService;
  let service: ReassessmentCodeImpactService;

  beforeEach(() => {
    fakes = codeImpactGraphFakes();
    graphs = new CodeImpactGraphService(fakes.prisma, fakes.outbox);
    service = new ReassessmentCodeImpactService(
      { detect: () => Promise.resolve(sourceChange()) } as never,
      { withConnectionLease: jest.fn() } as never,
      { findById: jest.fn() } as never,
      {
        loadForDecisions: () =>
          Promise.resolve(
            new Map([
              ["R1", manifest("R1", "src/consent.ts")],
              ["R2", manifest("R2", "src/api.ts")],
            ]),
          ),
      },
      new GraphCodeImpactExpander(graphs),
      {
        get: () => ({
          codeReuseMode: CODE_REUSE_MODES.SHADOW,
          codeImpactMaxContentFiles: 40,
        }),
      } as never,
    );
  });

  const preview = async () => {
    const collected = await service.collect({
      ownerId: OWNER,
      baseAssessmentId: CODE_IMPACT_SOURCE.assessmentId,
      correlationId: "corr-p",
      assessmentRepositoryCount: 1,
      repositories: [
        {
          repositoryKey: "repo-1",
          connectionId: CODE_IMPACT_SOURCE.connectionId,
          repositoryFullName: CODE_IMPACT_SOURCE.repositoryFullName,
          sourcePathPrefix: null,
          previousCommit: BASE_COMMIT,
          targetCommit: TARGET_COMMIT,
        },
      ],
    });
    const tx = {
      assessmentDecisionCoverage: {
        findMany: () =>
          Promise.resolve([
            { currentDecision: { decisionId: "d-R1" } },
            { currentDecision: { decisionId: "d-R2" } },
          ]),
      },
    };
    return service.analyzeInTx(tx as never, {
      baseAssessmentId: CODE_IMPACT_SOURCE.assessmentId,
      ownerId: OWNER,
      baseRuleSetVersionId: "rs-1",
      ruleIds: ["R1", "R2"],
      collected,
      reuseMode: CODE_REUSE_MODES.SHADOW,
    });
  };
  const verdicts = (result: Awaited<ReturnType<typeof preview>>) =>
    Object.fromEntries(
      [...result.verdicts].map(([ruleId, verdict]) => [
        ruleId,
        [verdict.verdict, verdict.reasons],
      ]),
    );
  const complete = async (
    status: (typeof CODE_IMPACT_GRAPH_RESULT_STATUSES)[keyof typeof CODE_IMPACT_GRAPH_RESULT_STATUSES],
    resultDigest: string,
  ) => {
    const [row] = [...fakes.rows.values()];
    await graphs.recordResult({
      analysisId: row?.id ?? "",
      correlationId: "corr-w",
      body: {
        ownerId: OWNER,
        outcome: CODE_IMPACT_GRAPH_OUTCOMES.COMPLETED,
        graphIdentity: null,
        result: {
          status,
          affectedFiles: [{ path: "src/api.ts" }],
          unresolvedFiles:
            status === CODE_IMPACT_GRAPH_RESULT_STATUSES.UNRESOLVED
              ? [{ path: "src/util.ts", reason: "dangling call edge" }]
              : [],
          truncated: false,
          digest: resultDigest,
        },
      },
    });
  };

  it("PENDING: the conservative Stage A plan, with the analysis enqueued exactly once", async () => {
    const first = await preview();
    const second = await preview();

    expect(verdicts(first)).toEqual({
      R1: [V.IMPACTED, [R.CODE_IMPACT_UNSCOPED]],
      R2: [V.IMPACTED, [R.CODE_IMPACT_UNSCOPED]],
    });
    expect(first.codeImpact.repositories).toEqual([
      expect.objectContaining({
        repositoryKey: "repo-1",
        graphImpactStatus: GRAPH_IMPACT_STATUSES.PENDING,
        graphImpactDigest: null,
      }),
    ]);
    expect(second.codeImpact).toEqual(first.codeImpact);
    expect(fakes.outboxRows.size).toBe(1);
    expect(fakes.enqueue).toHaveBeenCalledTimes(1);
  });

  it("RESOLVED: rules whose files the change does not reach become CLEAN, reached ones CODE_GRAPH_AFFECTED", async () => {
    const pending = await preview();
    await complete(CODE_IMPACT_GRAPH_RESULT_STATUSES.RESOLVED, digest("e"));
    const narrowed = await preview();

    expect(verdicts(narrowed)).toEqual({
      R1: [V.CLEAN, []],
      R2: [V.IMPACTED, [R.CODE_GRAPH_AFFECTED]],
    });
    expect(narrowed.codeImpact.repositories).toEqual([
      expect.objectContaining({
        graphImpactStatus: GRAPH_IMPACT_STATUSES.RESOLVED,
        graphImpactDigest: digest("e"),
      }),
    ]);
    // The graph result is part of the pinned impact digest.
    expect(narrowed.codeImpact.impactDigest).not.toBe(
      pending.codeImpact.impactDigest,
    );
    expect(fakes.enqueue).toHaveBeenCalledTimes(1);
  });

  it("UNRESOLVED: every rule the change could reach is UNKNOWN", async () => {
    await preview();
    await complete(CODE_IMPACT_GRAPH_RESULT_STATUSES.UNRESOLVED, digest("f"));
    const result = await preview();

    expect(verdicts(result)).toEqual({
      R1: [V.UNKNOWN, [R.CODE_IMPACT_UNKNOWN]],
      R2: [V.UNKNOWN, [R.CODE_IMPACT_UNKNOWN]],
    });
    expect(result.codeImpact.repositories[0]).toMatchObject({
      graphImpactStatus: GRAPH_IMPACT_STATUSES.UNRESOLVED,
      graphImpactDigest: digest("f"),
    });
  });
});
