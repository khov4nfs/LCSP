import { describe, expect, it, jest } from "@jest/globals";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  CHANGE_SET_INCOMPLETE_REASONS,
  CODE_CHANGE_CLASSES as C,
  CODE_IMPACT_REASONS as R,
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS as V,
  COMMIT_RELATIONS,
  GRAPH_IMPACT_STATUSES,
  REASSESSMENT_ERROR_CODES,
  type DecisionTechnicalManifest,
  type ReassessmentPlanPayload,
  type RepositoryChangeSet,
} from "@lcsp/contracts/assessment-domain";
import {
  CREDENTIAL_PROVIDERS,
  GITHUB_INTEGRATION_ERROR_CODES,
  REPOSITORY_AUTHENTICATION_MODES,
  REPOSITORY_CONNECTION_STATUSES,
} from "@lcsp/contracts/github-integration";

import { RevisionResolutionFailure } from "../../../github-integration/application/services/repository-revision-resolver.service.js";
import {
  analyzeCodeImpact,
  type CodeImpactExpander,
  type GraphImpactResult,
} from "../../domain/code-impact.js";
import { NullCodeImpactExpander } from "./null-code-impact-expander.js";
import {
  assertPinnedCodeChangeSets,
  ReassessmentCodeImpactService,
} from "./reassessment-code-impact.service.js";

const OWNER = "owner-1";
const OLD = "a".repeat(40);
const NEW = "b".repeat(40);

const request = {
  repositoryKey: "backend",
  connectionId: "conn-1",
  repositoryFullName: "acme/backend",
  sourcePathPrefix: null,
  previousCommit: OLD,
  targetCommit: NEW,
};

function changeSet(
  overrides: Partial<RepositoryChangeSet> = {},
): RepositoryChangeSet {
  return {
    repositoryKey: "backend",
    baseCommit: OLD,
    targetCommit: NEW,
    relation: COMMIT_RELATIONS.AHEAD,
    mergeBaseCommit: OLD,
    addedFiles: [],
    modifiedFiles: [],
    deletedFiles: [],
    renamedFiles: [],
    typeChangedFiles: [],
    changedRanges: [],
    unpatchedFiles: [],
    complete: true,
    incompleteReasons: [],
    digest: "sha256:set",
    ...overrides,
  };
}

const connection = {
  id: "conn-1",
  userId: OWNER,
  assessmentId: "base-1",
  provider: CREDENTIAL_PROVIDERS.github,
  authenticationMode: REPOSITORY_AUTHENTICATION_MODES.githubCliCredential,
  providerCredentialId: "cred-1",
  status: REPOSITORY_CONNECTION_STATUSES.active,
  repositoryFullName: "acme/backend",
  repositoryId: "42",
};

function harness(
  options: {
    changeSet?: RepositoryChangeSet | Error;
    files?: Record<string, string>;
    maxContentFiles?: number;
    mode?: string;
    connection?: typeof connection | null;
    manifests?: Map<string, DecisionTechnicalManifest>;
    expander?: CodeImpactExpander;
  } = {},
) {
  const files = options.files ?? {};
  const detect = jest.fn((..._args: unknown[]) => {
    void _args;
    const result = options.changeSet ?? changeSet();
    return result instanceof Error
      ? Promise.reject(result)
      : Promise.resolve(result);
  });
  const readTextFile = jest.fn(
    (_lease: unknown, _repo: string, commit: string, path: string) => {
      const content = files[`${commit}:${path}`];
      return content === undefined
        ? Promise.reject(new Error("not found"))
        : Promise.resolve(content);
    },
  );
  const withConnectionLease = jest.fn(
    (
      _input: unknown,
      action: (provider: unknown, lease: unknown) => Promise<unknown>,
    ) => action({ readTextFile }, { id: "lease" }),
  );
  const findById = jest.fn(() =>
    Promise.resolve(
      options.connection === undefined ? connection : options.connection,
    ),
  );
  const expander = options.expander ?? new NullCodeImpactExpander();
  const expand = jest.spyOn(expander, "expand");
  const loadForDecisions = jest.fn((..._args: unknown[]) => {
    void _args;
    return Promise.resolve(
      options.manifests ?? new Map<string, DecisionTechnicalManifest>(),
    );
  });
  const config = {
    get: jest.fn(() => ({
      codeReuseMode: options.mode ?? CODE_REUSE_MODES.SHADOW,
      codeImpactMaxContentFiles: options.maxContentFiles ?? 40,
    })),
  };
  const service = new ReassessmentCodeImpactService(
    { detect } as never,
    { withConnectionLease } as never,
    { findById } as never,
    { loadForDecisions },
    expander,
    config as never,
  );
  const collect = (assessmentRepositoryCount = 1) =>
    service.collect({
      ownerId: OWNER,
      baseAssessmentId: "base-1",
      correlationId: "cid",
      assessmentRepositoryCount,
      repositories: [request],
    });
  const classes = async () => {
    const [repository] = (await collect()).repositories;
    return Object.fromEntries(
      (repository?.files ?? []).map((file) => [file.path, file.changeClass]),
    );
  };
  return {
    service,
    detect,
    readTextFile,
    withConnectionLease,
    findById,
    expand,
    loadForDecisions,
    collect,
    classes,
  };
}

describe("ReassessmentCodeImpactService.collect", () => {
  it("detects each changed repository from its pinned commit and classifies paths without reading files", async () => {
    const h = harness({
      changeSet: changeSet({
        modifiedFiles: ["docs/guide.md"],
        addedFiles: ["Dockerfile"],
      }),
    });
    expect(await h.classes()).toEqual({
      "docs/guide.md": C.NON_EXECUTABLE,
      Dockerfile: C.INFRASTRUCTURE,
    });
    expect(h.detect).toHaveBeenCalledWith({
      ownerId: OWNER,
      connectionId: "conn-1",
      repositoryKey: "backend",
      repositoryFullName: "acme/backend",
      baseCommit: OLD,
      targetCommit: NEW,
      sourcePathPrefix: null,
      correlationId: "cid",
    });
    expect(h.expand).toHaveBeenCalledTimes(1);
    expect(h.readTextFile).not.toHaveBeenCalled();
  });

  it("reads old and new text of a modified script to prove a formatting-only edit", async () => {
    const h = harness({
      changeSet: changeSet({ modifiedFiles: ["src/a.ts", "src/b.ts"] }),
      files: {
        [`${OLD}:src/a.ts`]: "const a = 1;\n",
        [`${NEW}:src/a.ts`]: "// note\nconst a  =  1;\n",
        [`${OLD}:src/b.ts`]: "const b = 1;\n",
        [`${NEW}:src/b.ts`]: "const b = 2;\n",
      },
    });
    expect(await h.classes()).toEqual({
      "src/a.ts": C.COSMETIC,
      "src/b.ts": C.SOURCE,
    });
    expect(h.withConnectionLease).toHaveBeenCalledTimes(1);
    expect(h.readTextFile).toHaveBeenCalledWith(
      { id: "lease" },
      "acme/backend",
      OLD,
      "src/a.ts",
    );
  });

  it("leaves files beyond the per-plan content cap UNKNOWN", async () => {
    const h = harness({
      maxContentFiles: 1,
      changeSet: changeSet({ modifiedFiles: ["src/b.ts", "src/a.ts"] }),
      files: {
        [`${OLD}:src/a.ts`]: "const a = 1;\n",
        [`${NEW}:src/a.ts`]: "const a  =  1;\n",
        [`${OLD}:src/b.ts`]: "const b = 1;\n",
        [`${NEW}:src/b.ts`]: "const b  =  1;\n",
      },
    });
    expect(await h.classes()).toEqual({
      "src/a.ts": C.COSMETIC,
      "src/b.ts": C.UNKNOWN,
    });
    expect(h.readTextFile).toHaveBeenCalledTimes(2);
  });

  it("skips content reads when another change already decides every rule", async () => {
    const h = harness({
      changeSet: changeSet({
        addedFiles: ["src/new.ts"],
        modifiedFiles: ["src/a.ts"],
      }),
      files: {
        [`${OLD}:src/a.ts`]: "const a = 1;\n",
        [`${NEW}:src/a.ts`]: "const a  =  1;\n",
      },
    });
    expect(await h.classes()).toEqual({
      "src/new.ts": C.SOURCE,
      "src/a.ts": C.UNKNOWN,
    });
    expect(h.readTextFile).not.toHaveBeenCalled();
  });

  it("never reads languages that cannot be proven cosmetic", async () => {
    const h = harness({ changeSet: changeSet({ modifiedFiles: ["app.py"] }) });
    expect(await h.classes()).toEqual({ "app.py": C.UNKNOWN });
    expect(h.readTextFile).not.toHaveBeenCalled();
  });

  it("uses the provider's identical flag for renames and treats unpatched files as unprovable", async () => {
    const h = harness({
      changeSet: changeSet({
        renamedFiles: [
          { oldPath: "src/a.ts", newPath: "src/x/a.ts", identical: true },
          { oldPath: "src/b.ts", newPath: "src/x/b.ts", identical: false },
        ],
        modifiedFiles: ["src/c.ts"],
        unpatchedFiles: ["src/c.ts"],
        typeChangedFiles: ["src/link.ts"],
      }),
    });
    expect(await h.classes()).toEqual({
      "src/x/a.ts": C.RENAMED_IDENTICAL,
      "src/x/b.ts": C.UNKNOWN,
      "src/c.ts": C.UNKNOWN,
      "src/link.ts": C.UNKNOWN,
    });
    expect(h.readTextFile).not.toHaveBeenCalled();
  });

  it("reads package manifests for capability signals and flags other manifests as unparsed", async () => {
    const h = harness({
      changeSet: changeSet({
        modifiedFiles: ["package.json", "pnpm-lock.yaml"],
      }),
      files: {
        [`${OLD}:package.json`]: JSON.stringify({ dependencies: {} }),
        [`${NEW}:package.json`]: JSON.stringify({
          dependencies: { openai: "^5" },
        }),
      },
    });
    const collected = await h.collect();
    const analysis = analyzeCodeImpact({
      repositories: collected.repositories,
      manifests: new Map(),
      selectedRuleIds: [],
    });
    expect(analysis.newCapabilitySignals).toEqual([
      "UNPARSED_DEPENDENCY_MANIFEST",
      "openai",
    ]);
    expect(h.readTextFile).toHaveBeenCalledTimes(2);
  });

  it("degrades a failed comparison to an incomplete change set instead of failing the preview", async () => {
    const h = harness({
      changeSet: new RevisionResolutionFailure(
        GITHUB_INTEGRATION_ERROR_CODES.connectionNotFound,
        404,
      ),
    });
    const [repository] = (await h.collect()).repositories;
    expect(repository?.changeSet).toMatchObject({
      repositoryKey: "backend",
      baseCommit: OLD,
      targetCommit: NEW,
      complete: false,
      incompleteReasons: [CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_ERROR],
    });
  });

  it("propagates programming errors from detection", async () => {
    const h = harness({ changeSet: new TypeError("bug") });
    await expect(h.collect()).rejects.toThrow("bug");
  });

  describe("graph requests (Stage B)", () => {
    const fixedGraph = (graph: GraphImpactResult): CodeImpactExpander => ({
      expand: (input) =>
        Promise.resolve(
          new Map(
            input.repositories.map((repository) => [
              repository.repositoryKey,
              graph,
            ]),
          ),
        ),
    });
    const pending: GraphImpactResult = {
      status: GRAPH_IMPACT_STATUSES.PENDING,
      affectedFiles: [],
      unresolvedFiles: [],
      digest: null,
    };
    const resolved: GraphImpactResult = {
      status: GRAPH_IMPACT_STATUSES.RESOLVED,
      affectedFiles: [],
      unresolvedFiles: [],
      digest: "sha256:graph",
    };
    const requested = (h: ReturnType<typeof harness>) =>
      h.expand.mock.calls[0]?.[0];

    it("asks for the graph of a behavioural change with everything the worker needs", async () => {
      const h = harness({
        changeSet: changeSet({ modifiedFiles: ["app.py"] }),
      });
      const [repository] = (await h.collect()).repositories;
      expect(requested(h)).toEqual({
        ownerId: OWNER,
        assessmentId: "base-1",
        correlationId: "cid",
        repositories: [
          {
            repositoryKey: "backend",
            baseCommit: OLD,
            targetCommit: NEW,
            changeSet: repository?.changeSet,
            connectionId: "conn-1",
            repositoryFullName: "acme/backend",
            sourcePathPrefix: null,
          },
        ],
      });
    });

    it.each([
      ["docs-only change", changeSet({ modifiedFiles: ["docs/guide.md"] })],
      [
        "change that also touches infrastructure",
        changeSet({ modifiedFiles: ["app.py", "Dockerfile"] }),
      ],
      [
        "incomplete change set",
        changeSet({
          modifiedFiles: ["app.py"],
          complete: false,
          incompleteReasons: [CHANGE_SET_INCOMPLETE_REASONS.FILE_LIMIT_REACHED],
        }),
      ],
    ])("asks for no graph for a %s", async (_label, set) => {
      const h = harness({ changeSet: set });
      await h.collect();
      expect(requested(h)?.repositories).toEqual([]);
    });

    it("asks for no graph in a multi-repository assessment, whatever the change (R9)", async () => {
      const h = harness({
        expander: fixedGraph(resolved),
        changeSet: changeSet({ modifiedFiles: ["src/a.ts", "app.py"] }),
        files: {
          [`${OLD}:src/a.ts`]: "const a = 1;\n",
          [`${NEW}:src/a.ts`]: "const a  =  1;\n",
        },
      });
      const [repository] = (await h.collect(2)).repositories;
      expect(requested(h)?.repositories).toEqual([]);
      expect(repository?.graph).toBeNull();
      // No graph can scope the source change, so no cosmetic proof is read either.
      expect(h.readTextFile).not.toHaveBeenCalled();
    });

    it("keeps a PENDING graph conservative: no cosmetic reads while a source change is unscoped", async () => {
      const h = harness({
        expander: fixedGraph(pending),
        changeSet: changeSet({ modifiedFiles: ["src/a.ts", "app.py"] }),
        files: {
          [`${OLD}:src/a.ts`]: "const a = 1;\n",
          [`${NEW}:src/a.ts`]: "const a  =  1;\n",
        },
      });
      const [repository] = (await h.collect()).repositories;
      expect(repository?.graph).toEqual(pending);
      expect(h.readTextFile).not.toHaveBeenCalled();
    });

    it("proves cosmetic edits once a RESOLVED graph can scope the source change", async () => {
      const h = harness({
        expander: fixedGraph(resolved),
        changeSet: changeSet({ modifiedFiles: ["src/a.ts", "app.py"] }),
        files: {
          [`${OLD}:src/a.ts`]: "const a = 1;\n",
          [`${NEW}:src/a.ts`]: "const a  =  1;\n",
        },
      });
      expect(await h.classes()).toEqual({
        "src/a.ts": C.COSMETIC,
        "app.py": C.UNKNOWN,
      });
    });
  });

  it("keeps a file UNKNOWN when it cannot be read or the connection is not the owner's", async () => {
    const unreadable = harness({
      changeSet: changeSet({ modifiedFiles: ["src/a.ts"] }),
    });
    expect(await unreadable.classes()).toEqual({ "src/a.ts": C.UNKNOWN });
    const foreign = harness({
      changeSet: changeSet({ modifiedFiles: ["src/a.ts"] }),
      connection: { ...connection, userId: "someone-else" },
    });
    expect(await foreign.classes()).toEqual({ "src/a.ts": C.UNKNOWN });
    expect(foreign.withConnectionLease).not.toHaveBeenCalled();
  });
});

describe("ReassessmentCodeImpactService.analyzeInTx", () => {
  it("loads the base's accepted decisions and pins one verdict per rule with the rollout mode", async () => {
    const manifest: DecisionTechnicalManifest = {
      assessmentRuleId: "R1",
      decisionId: "d-1",
      repositoryCommits: { backend: OLD },
      positiveEvidence: [
        {
          repositoryKey: "backend",
          path: "docs/privacy.md",
          startLine: 0,
          endLine: 0,
          excerptSha256: "sha256:x",
        },
      ],
      searchCoverage: [],
      businessFactIds: [],
      manifestIncomplete: false,
      digest: "m",
    };
    const h = harness({
      changeSet: changeSet({ modifiedFiles: ["docs/privacy.md"] }),
      manifests: new Map([["R1", manifest]]),
      mode: CODE_REUSE_MODES.ENFORCED,
    });
    const findMany = jest.fn((..._args: unknown[]) => {
      void _args;
      return Promise.resolve([
        { currentDecision: { decisionId: "d-1" } },
        { currentDecision: null },
      ]);
    });
    const collected = await h.collect();
    const result = await h.service.analyzeInTx(
      { assessmentDecisionCoverage: { findMany } } as never,
      {
        baseAssessmentId: "base-1",
        ownerId: OWNER,
        baseRuleSetVersionId: "rs-1",
        ruleIds: ["R2", "R1"],
        collected,
        reuseMode: h.service.reuseMode(),
      },
    );
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          assessmentId: "base-1",
          ruleSetVersionId: "rs-1",
          assessmentCase: { assessment: { ownerId: OWNER } },
          currentDecision: {
            state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
          },
        }),
      }),
    );
    expect(h.loadForDecisions).toHaveBeenCalledWith(
      expect.anything(),
      "base-1",
      ["d-1"],
    );
    expect(result.codeImpact).toMatchObject({
      reuseMode: CODE_REUSE_MODES.ENFORCED,
      repositories: [
        {
          repositoryKey: "backend",
          changeSetDigest: "sha256:set",
          complete: true,
        },
      ],
    });
    expect(result.verdicts.get("R1")).toMatchObject({
      verdict: V.IMPACTED,
      reasons: [R.CODE_EVIDENCE_TOUCHED],
    });
    expect(result.verdicts.get("R2")).toMatchObject({
      verdict: V.UNKNOWN,
      reasons: [R.CODE_IMPACT_UNKNOWN],
    });
  });

  it("defaults to SHADOW when no configuration is available", () => {
    const service = new ReassessmentCodeImpactService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      new NullCodeImpactExpander(),
    );
    expect(service.reuseMode()).toBe(CODE_REUSE_MODES.SHADOW);
  });
});

describe("NullCodeImpactExpander", () => {
  it("returns no graph for any repository (Stage A)", async () => {
    const result = await new NullCodeImpactExpander().expand({
      ownerId: OWNER,
      assessmentId: "base-1",
      correlationId: "cid",
      repositories: [
        {
          repositoryKey: "backend",
          baseCommit: OLD,
          targetCommit: NEW,
          changeSet: changeSet(),
          connectionId: "conn-1",
          repositoryFullName: "acme/backend",
          sourcePathPrefix: null,
        },
      ],
    });
    expect([...result]).toEqual([["backend", null]]);
  });
});

describe("assertPinnedCodeChangeSets", () => {
  const pinned = changeSet({ digest: "sha256:pinned" });
  const payload = (
    repositories: Array<{ changeSetDigest: string; complete: boolean }>,
  ) =>
    ({
      repositories: [
        {
          repositoryKey: "backend",
          previousCommit: OLD,
          targetCommit: NEW,
          changed: true,
        },
      ],
      codeImpact: {
        policyRevision: "code-impact-v1",
        reuseMode: CODE_REUSE_MODES.SHADOW,
        repositories: repositories.map((entry) => ({
          repositoryKey: "backend",
          classHistogram: {},
          graphImpactStatus: "NOT_REQUESTED",
          graphImpactDigest: null,
          ...entry,
        })),
        newCapabilitySignals: [],
        impactDigest: "sha256:impact",
      },
    }) as unknown as ReassessmentPlanPayload;
  const db = (row: unknown) => ({
    repositoryChangeSet: {
      findUnique: jest.fn((..._args: unknown[]) => {
        void _args;
        return Promise.resolve(row);
      }),
    },
  });
  const rejectsWithConflict = async (promise: Promise<void>) => {
    await expect(promise).rejects.toMatchObject({
      status: 409,
      response: {
        problem: { code: REASSESSMENT_ERROR_CODES.CODE_PROJECTION_CHANGED },
      },
    });
  };

  it("accepts a complete change set whose stored row is unchanged", async () => {
    const store = db({
      digest: pinned.digest,
      complete: true,
      payload: pinned,
    });
    await assertPinnedCodeChangeSets(store as never, {
      payload: payload([{ changeSetDigest: pinned.digest, complete: true }]),
      correlationId: "cid",
    });
    expect(store.repositoryChangeSet.findUnique).toHaveBeenCalledWith({
      where: { digest: pinned.digest },
      select: { digest: true, complete: true, payload: true },
    });
  });

  it("rejects a missing stored change set", async () => {
    await rejectsWithConflict(
      assertPinnedCodeChangeSets(db(null) as never, {
        payload: payload([{ changeSetDigest: pinned.digest, complete: true }]),
        correlationId: "cid",
      }),
    );
  });

  it("rejects a stored change set that no longer matches the plan", async () => {
    for (const row of [
      {
        digest: pinned.digest,
        complete: true,
        payload: { ...pinned, digest: "sha256:other" },
      },
      {
        digest: pinned.digest,
        complete: true,
        payload: { ...pinned, targetCommit: "c".repeat(40) },
      },
      { digest: pinned.digest, complete: false, payload: pinned },
      { digest: pinned.digest, complete: true, payload: { nonsense: true } },
    ]) {
      await rejectsWithConflict(
        assertPinnedCodeChangeSets(db(row) as never, {
          payload: payload([
            { changeSetDigest: pinned.digest, complete: true },
          ]),
          correlationId: "cid",
        }),
      );
    }
  });

  it("does not demand a stored row for an incomplete change set or a plan without code impact", async () => {
    const store = db(null);
    await assertPinnedCodeChangeSets(store as never, {
      payload: payload([{ changeSetDigest: "sha256:lost", complete: false }]),
      correlationId: "cid",
    });
    await assertPinnedCodeChangeSets(store as never, {
      payload: { repositories: [] } as unknown as ReassessmentPlanPayload,
      correlationId: "cid",
    });
    expect(store.repositoryChangeSet.findUnique).not.toHaveBeenCalled();
  });
});
