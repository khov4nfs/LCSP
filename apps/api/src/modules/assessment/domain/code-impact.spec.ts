import { describe, expect, it } from "@jest/globals";
import {
  CODE_CHANGE_CLASSES as C,
  CODE_IMPACT_POLICY_REVISION,
  CODE_IMPACT_REASONS as R,
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS as V,
  COMMIT_RELATIONS,
  CHANGE_SET_INCOMPLETE_REASONS,
  GRAPH_IMPACT_STATUSES,
  SEARCH_COVERAGE_SCOPE_KINDS,
  type CodeChangeClass,
  type DecisionTechnicalManifest,
  type RepositoryChangeSet,
} from "@lcsp/contracts/assessment-domain";
import {
  analyzeCodeImpact,
  buildCodeImpactBlock,
  changeSetTouchedPaths,
  coverageTouchedByPaths,
  type CodeImpactRepositoryInput,
  type GraphImpactResult,
} from "./code-impact.js";

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);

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
    digest: "sha256:set-backend",
    ...overrides,
  };
}

function repository(
  files: Array<[string, CodeChangeClass]>,
  overrides: Partial<Omit<CodeImpactRepositoryInput, "changeSet">> & {
    changeSet?: Partial<RepositoryChangeSet>;
  } = {},
): CodeImpactRepositoryInput {
  const key = overrides.repositoryKey ?? "backend";
  return {
    repositoryKey: key,
    files: files.map(([path, changeClass]) => ({
      path,
      changeClass,
      reasons: [],
    })),
    graph: null,
    ...overrides,
    changeSet: changeSet({
      repositoryKey: key,
      digest: `sha256:set-${key}`,
      ...overrides.changeSet,
    }),
  };
}

function manifest(
  ruleId: string,
  options: {
    evidence?: Array<[string | null, string]>;
    scopes?: Array<[string | null, string]>;
    matched?: Array<[string | null, string]>;
    incomplete?: boolean;
  } = {},
): DecisionTechnicalManifest {
  const coverage = [...(options.scopes ?? []), ...(options.matched ?? [])];
  const keys = [...new Set(coverage.map(([key]) => key))];
  return {
    assessmentRuleId: ruleId,
    decisionId: `decision-${ruleId}`,
    repositoryCommits: { backend: OLD },
    positiveEvidence: (options.evidence ?? []).map(([repositoryKey, path]) => ({
      repositoryKey,
      path,
      startLine: 1,
      endLine: 2,
      excerptSha256: "sha256:x",
    })),
    searchCoverage: keys.map((repositoryKey) => ({
      repositoryKey,
      scopes: (options.scopes ?? [])
        .filter(([key]) => key === repositoryKey)
        .map(([, path]) => ({
          kind: SEARCH_COVERAGE_SCOPE_KINDS.SOURCE_DIRECTORY,
          path,
        })),
      queries: ["consent"],
      matchedPaths: (options.matched ?? [])
        .filter(([key]) => key === repositoryKey)
        .map(([, path]) => path),
      complete: true,
    })),
    businessFactIds: [],
    manifestIncomplete: options.incomplete ?? false,
    digest: `digest-${ruleId}`,
  };
}

// Rule A cites src/consent.ts and searched src/consent; rule B cites docs/privacy.md and searched src/payments.
const ruleA = manifest("A", {
  evidence: [["backend", "src/consent.ts"]],
  scopes: [["backend", "src/consent"]],
});
const ruleB = manifest("B", {
  evidence: [["backend", "docs/privacy.md"]],
  scopes: [["backend", "src/payments"]],
});
const manifests = new Map([
  ["A", ruleA],
  ["B", ruleB],
]);

function analyze(
  repositories: CodeImpactRepositoryInput[],
  options: {
    manifests?: Map<string, DecisionTechnicalManifest>;
    ruleIds?: string[];
  } = {},
) {
  return analyzeCodeImpact({
    repositories,
    manifests: options.manifests ?? manifests,
    selectedRuleIds: options.ruleIds ?? ["A", "B"],
  });
}

const verdictsOf = (result: ReturnType<typeof analyze>) =>
  Object.fromEntries(
    result.verdicts.map((entry) => [
      entry.assessmentRuleId,
      [entry.verdict, entry.reasons],
    ]),
  );

describe("analyzeCodeImpact (D3, Stage A)", () => {
  it("leaves every rule CLEAN for a docs-only change outside their evidence and scopes", () => {
    const result = analyze([
      repository([["docs/changelog.md", C.NON_EXECUTABLE]]),
    ]);
    expect(verdictsOf(result)).toEqual({
      A: [V.CLEAN, []],
      B: [V.CLEAN, []],
    });
    expect(result.verdicts.every((entry) => !entry.rebindRequired)).toBe(true);
  });

  it("impacts only the rule that cited a changed repository document", () => {
    const result = analyze([
      repository([["docs/privacy.md", C.NON_EXECUTABLE]]),
    ]);
    expect(verdictsOf(result)).toEqual({
      A: [V.CLEAN, []],
      B: [V.IMPACTED, [R.CODE_EVIDENCE_TOUCHED]],
    });
  });

  it("impacts the rules whose coverage scope received added docs", () => {
    const result = analyze([
      repository([["src/payments/README.md", C.NON_EXECUTABLE]], {
        changeSet: { addedFiles: ["src/payments/README.md"] },
      }),
    ]);
    expect(verdictsOf(result)).toEqual({
      A: [V.CLEAN, []],
      B: [V.IMPACTED, [R.CODE_COVERAGE_SCOPE_CHANGED]],
    });
  });

  it("impacts a rule whose coverage query matched the changed docs path", () => {
    const matched = manifest("M", {
      evidence: [["backend", "src/other.ts"]],
      matched: [["backend", "docs/guide.md"]],
    });
    const result = analyze(
      [repository([["docs/guide.md", C.NON_EXECUTABLE]])],
      {
        manifests: new Map([["M", matched]]),
        ruleIds: ["M"],
      },
    );
    expect(verdictsOf(result)).toEqual({
      M: [V.IMPACTED, [R.CODE_COVERAGE_SCOPE_CHANGED]],
    });
  });

  it("asks only for rebinding when a cited file changed in comments only", () => {
    const cited = manifest("A", { evidence: [["backend", "src/consent.ts"]] });
    const result = analyze([repository([["src/consent.ts", C.COSMETIC]])], {
      manifests: new Map([
        ["A", cited],
        ["B", ruleB],
      ]),
    });
    expect(verdictsOf(result)).toEqual({
      A: [V.REBIND_REQUIRED, [R.CODE_COSMETIC_ONLY]],
      B: [V.CLEAN, []],
    });
    expect(
      result.verdicts.find((entry) => entry.assessmentRuleId === "A"),
    ).toMatchObject({ rebindRequired: true, repositoryKeys: ["backend"] });
  });

  it("impacts a rule when a formatting change lands inside its coverage scope (D6)", () => {
    const result = analyze([
      repository([["src/consent/banner.ts", C.COSMETIC]]),
    ]);
    expect(verdictsOf(result)).toEqual({
      A: [V.IMPACTED, [R.CODE_COVERAGE_SCOPE_CHANGED]],
      B: [V.CLEAN, []],
    });
  });

  it("prefers the coverage impact over rebinding when a cosmetic cited file is also searched", () => {
    const result = analyze([repository([["src/consent/a.ts", C.COSMETIC]])], {
      manifests: new Map([
        [
          "A",
          manifest("A", {
            evidence: [["backend", "src/consent/a.ts"]],
            scopes: [["backend", "src/consent"]],
          }),
        ],
      ]),
      ruleIds: ["A"],
    });
    expect(verdictsOf(result)).toEqual({
      A: [V.IMPACTED, [R.CODE_COVERAGE_SCOPE_CHANGED]],
    });
  });

  it("finds an identically renamed cited file under its old path and asks for rebinding", () => {
    const cited = manifest("A", { evidence: [["backend", "src/consent.ts"]] });
    const result = analyze(
      [
        repository([["src/privacy/consent.ts", C.RENAMED_IDENTICAL]], {
          changeSet: {
            renamedFiles: [
              {
                oldPath: "src/consent.ts",
                newPath: "src/privacy/consent.ts",
                identical: true,
              },
            ],
          },
        }),
      ],
      { manifests: new Map([["A", cited]]), ruleIds: ["A"] },
    );
    expect(verdictsOf(result)).toEqual({
      A: [V.REBIND_REQUIRED, [R.CODE_COSMETIC_ONLY]],
    });
  });

  it("impacts every rule of every repository for a behavioural change in repository B (V17)", () => {
    const result = analyze([
      repository([["docs/changelog.md", C.NON_EXECUTABLE]]),
      repository([["lib/billing.go", C.SOURCE]], { repositoryKey: "worker" }),
    ]);
    expect(verdictsOf(result)).toEqual({
      A: [V.IMPACTED, [R.CODE_IMPACT_UNSCOPED]],
      B: [V.IMPACTED, [R.CODE_IMPACT_UNSCOPED]],
    });
    expect(result.verdicts[0]?.repositoryKeys).toEqual(["worker"]);
  });

  it("treats an unclassifiable file like a behavioural change", () => {
    const result = analyze([repository([["bin/tool", C.UNKNOWN]])]);
    expect(verdictsOf(result)).toEqual({
      A: [V.IMPACTED, [R.CODE_IMPACT_UNSCOPED]],
      B: [V.IMPACTED, [R.CODE_IMPACT_UNSCOPED]],
    });
  });

  it.each([
    ["Dockerfile", C.INFRASTRUCTURE, R.CODE_INFRASTRUCTURE_CHANGED],
    [
      "config/feature-flags.json",
      C.CONFIGURATION,
      R.CODE_CONFIGURATION_CHANGED,
    ],
    ["package.json", C.DEPENDENCY, R.CODE_DEPENDENCY_CHANGED],
  ] as const)(
    "impacts every rule for %s with the matching reason",
    (path, changeClass, reason) => {
      const result = analyze([repository([[path, changeClass]])]);
      expect(verdictsOf(result)).toEqual({
        A: [V.IMPACTED, [reason]],
        B: [V.IMPACTED, [reason]],
      });
    },
  );

  it("reports a newly added AI package as an advisory capability signal", () => {
    const result = analyze([
      repository([["package.json", C.DEPENDENCY]], {
        dependencyManifests: [
          {
            path: "package.json",
            oldContent: JSON.stringify({ dependencies: { zod: "^4" } }),
            newContent: JSON.stringify({
              dependencies: { zod: "^4", openai: "^5" },
            }),
          },
        ],
      }),
    ]);
    expect(result.newCapabilitySignals).toEqual(["openai"]);
  });

  it("reports an unreadable manifest as unparsed instead of ignoring it", () => {
    const result = analyze([
      repository([["pnpm-lock.yaml", C.DEPENDENCY]], {
        dependencyManifests: [
          { path: "pnpm-lock.yaml", oldContent: null, newContent: null },
        ],
      }),
    ]);
    expect(result.newCapabilitySignals).toEqual([
      "UNPARSED_DEPENDENCY_MANIFEST",
    ]);
  });

  it("makes every rule UNKNOWN when any change set is incomplete, even for harmless files", () => {
    const result = analyze([
      repository([["docs/changelog.md", C.NON_EXECUTABLE]]),
      repository([], {
        repositoryKey: "worker",
        changeSet: {
          complete: false,
          incompleteReasons: [CHANGE_SET_INCOMPLETE_REASONS.FILE_LIMIT_REACHED],
        },
      }),
    ]);
    expect(verdictsOf(result)).toEqual({
      A: [V.UNKNOWN, [R.CODE_CHANGE_SET_INCOMPLETE]],
      B: [V.UNKNOWN, [R.CODE_CHANGE_SET_INCOMPLETE]],
    });
    expect(result.repositories[1]).toMatchObject({
      repositoryKey: "worker",
      complete: false,
    });
  });

  it("impacts only the rule whose cited file was deleted", () => {
    const result = analyze([
      repository([["docs/privacy.md", C.NON_EXECUTABLE]], {
        changeSet: { deletedFiles: ["docs/privacy.md"] },
      }),
    ]);
    expect(verdictsOf(result)).toEqual({
      A: [V.CLEAN, []],
      B: [V.IMPACTED, [R.CODE_EVIDENCE_DELETED]],
    });
  });

  it("applies evidence recorded without a repository key to every repository", () => {
    const keyless = manifest("K", { evidence: [[null, "docs/policy.md"]] });
    const result = analyze(
      [
        repository([["docs/policy.md", C.NON_EXECUTABLE]], {
          repositoryKey: "worker",
        }),
      ],
      { manifests: new Map([["K", keyless]]), ruleIds: ["K"] },
    );
    expect(verdictsOf(result)).toEqual({
      K: [V.IMPACTED, [R.CODE_EVIDENCE_TOUCHED]],
    });
  });

  it("does not match evidence of another repository", () => {
    const result = analyze([
      repository([["docs/privacy.md", C.NON_EXECUTABLE]], {
        repositoryKey: "worker",
      }),
    ]);
    expect(verdictsOf(result).B).toEqual([V.CLEAN, []]);
  });

  describe("with a dependency graph (Stage B)", () => {
    const graph = (
      overrides: Partial<GraphImpactResult> = {},
    ): GraphImpactResult => ({
      status: GRAPH_IMPACT_STATUSES.RESOLVED,
      affectedFiles: [],
      unresolvedFiles: [],
      digest: "sha256:graph",
      ...overrides,
    });

    it("keeps rules CLEAN when a resolved graph misses their files", () => {
      const result = analyze([
        repository([["src/orders/total.ts", C.SOURCE]], {
          graph: graph({
            affectedFiles: [
              { repositoryKey: "backend", path: "src/orders/api.ts" },
            ],
          }),
        }),
      ]);
      expect(verdictsOf(result)).toEqual({
        A: [V.CLEAN, []],
        B: [V.CLEAN, []],
      });
      expect(result.repositories[0]).toMatchObject({
        graphImpactStatus: GRAPH_IMPACT_STATUSES.RESOLVED,
        graphImpactDigest: "sha256:graph",
      });
    });

    it("impacts rules whose files the resolved graph reaches", () => {
      const result = analyze([
        repository([["src/orders/total.ts", C.SOURCE]], {
          graph: graph({
            affectedFiles: [
              { repositoryKey: "backend", path: "src/consent/banner.ts" },
            ],
          }),
        }),
      ]);
      expect(verdictsOf(result)).toEqual({
        A: [V.IMPACTED, [R.CODE_GRAPH_AFFECTED]],
        B: [V.CLEAN, []],
      });
    });

    it("counts the changed file itself as affected even if the graph omits it", () => {
      const result = analyze([
        repository([["src/consent.ts", C.SOURCE]], { graph: graph() }),
      ]);
      expect(verdictsOf(result).A).toEqual([
        V.IMPACTED,
        [R.CODE_GRAPH_AFFECTED],
      ]);
    });

    it("makes rules UNKNOWN when the graph has unresolved files or is unresolved", () => {
      for (const unresolved of [
        graph({
          unresolvedFiles: [{ repositoryKey: "backend", path: "src/x.ts" }],
        }),
        graph({ status: GRAPH_IMPACT_STATUSES.UNRESOLVED }),
      ]) {
        const result = analyze([
          repository([["src/orders/total.ts", C.SOURCE]], {
            graph: unresolved,
          }),
        ]);
        expect(verdictsOf(result)).toEqual({
          A: [V.UNKNOWN, [R.CODE_IMPACT_UNKNOWN]],
          B: [V.UNKNOWN, [R.CODE_IMPACT_UNKNOWN]],
        });
      }
    });

    it("keeps the conservative policy while the graph is PENDING and pins no graph digest", () => {
      const result = analyze([
        repository([["src/orders/total.ts", C.SOURCE]], {
          graph: graph({
            status: GRAPH_IMPACT_STATUSES.PENDING,
            // A pending result can never narrow, even if it carried files.
            affectedFiles: [
              { repositoryKey: "backend", path: "src/orders/api.ts" },
            ],
            digest: null,
          }),
        }),
      ]);
      expect(verdictsOf(result)).toEqual({
        A: [V.IMPACTED, [R.CODE_IMPACT_UNSCOPED]],
        B: [V.IMPACTED, [R.CODE_IMPACT_UNSCOPED]],
      });
      expect(result.repositories[0]).toMatchObject({
        graphImpactStatus: GRAPH_IMPACT_STATUSES.PENDING,
        graphImpactDigest: null,
      });
    });
  });

  describe("graph narrowing in multi-repository assessments (R9)", () => {
    const resolvedBackend: GraphImpactResult = {
      status: GRAPH_IMPACT_STATUSES.RESOLVED,
      affectedFiles: [{ repositoryKey: "backend", path: "src/orders/api.ts" }],
      unresolvedFiles: [],
      digest: "sha256:graph",
    };
    // Rule C cites code of a second repository that the backend graph cannot see.
    const ruleC = manifest("C", {
      evidence: [["frontend", "src/checkout.ts"]],
    });
    const options = {
      manifests: new Map([
        ["A", ruleA],
        ["C", ruleC],
      ]),
      ruleIds: ["A", "C"],
    };

    it("ignores a RESOLVED graph of one changed repository when the assessment has two repositories", () => {
      const result = analyzeCodeImpact({
        repositories: [
          repository([["src/orders/total.ts", C.SOURCE]], {
            graph: resolvedBackend,
          }),
        ],
        assessmentRepositoryCount: 2,
        manifests: options.manifests,
        selectedRuleIds: options.ruleIds,
      });
      expect(verdictsOf(result)).toEqual({
        A: [V.IMPACTED, [R.CODE_IMPACT_UNSCOPED]],
        C: [V.IMPACTED, [R.CODE_IMPACT_UNSCOPED]],
      });
      expect(result.repositories[0]).toMatchObject({
        graphImpactStatus: GRAPH_IMPACT_STATUSES.NOT_REQUESTED,
        graphImpactDigest: null,
      });
    });

    it("ignores the graphs when two changed repositories are analysed", () => {
      const result = analyze([
        repository([["src/orders/total.ts", C.SOURCE]], {
          graph: resolvedBackend,
        }),
        repository([["docs/a.md", C.NON_EXECUTABLE]], {
          repositoryKey: "frontend",
        }),
      ]);
      expect(verdictsOf(result)).toEqual({
        A: [V.IMPACTED, [R.CODE_IMPACT_UNSCOPED]],
        B: [V.IMPACTED, [R.CODE_IMPACT_UNSCOPED]],
      });
    });

    it("keeps narrowing for a single-repository assessment", () => {
      const result = analyzeCodeImpact({
        repositories: [
          repository([["src/orders/total.ts", C.SOURCE]], {
            graph: resolvedBackend,
          }),
        ],
        assessmentRepositoryCount: 1,
        manifests: options.manifests,
        selectedRuleIds: options.ruleIds,
      });
      expect(verdictsOf(result)).toEqual({
        A: [V.CLEAN, []],
        C: [V.CLEAN, []],
      });
    });

    it("does not touch non-behavioural changes of a multi-repository assessment", () => {
      const result = analyzeCodeImpact({
        repositories: [repository([["docs/changelog.md", C.NON_EXECUTABLE]])],
        assessmentRepositoryCount: 2,
        manifests: options.manifests,
        selectedRuleIds: options.ruleIds,
      });
      expect(verdictsOf(result)).toEqual({
        A: [V.CLEAN, []],
        C: [V.CLEAN, []],
      });
    });
  });

  it("makes a rule without a manifest, or with an incomplete one, UNKNOWN", () => {
    const result = analyze(
      [repository([["docs/changelog.md", C.NON_EXECUTABLE]])],
      {
        manifests: new Map([["B", manifest("B", { incomplete: true })]]),
      },
    );
    expect(verdictsOf(result)).toEqual({
      A: [V.UNKNOWN, [R.CODE_IMPACT_UNKNOWN]],
      B: [V.UNKNOWN, [R.CODE_IMPACT_UNKNOWN]],
    });
  });

  it("summarises each repository and orders verdicts independently of input order", () => {
    const repositories = [
      repository([
        ["docs/a.md", C.NON_EXECUTABLE],
        ["docs/b.md", C.NON_EXECUTABLE],
        ["src/x.ts", C.COSMETIC],
      ]),
    ];
    const first = analyze(repositories, { ruleIds: ["B", "A", "B"] });
    expect(first.verdicts.map((entry) => entry.assessmentRuleId)).toEqual([
      "A",
      "B",
    ]);
    expect(first.repositories).toEqual([
      {
        repositoryKey: "backend",
        changeSetDigest: "sha256:set-backend",
        complete: true,
        classHistogram: { [C.NON_EXECUTABLE]: 2, [C.COSMETIC]: 1 },
        graphImpactStatus: GRAPH_IMPACT_STATUSES.NOT_REQUESTED,
        graphImpactDigest: null,
      },
    ]);
  });
});

describe("buildCodeImpactBlock", () => {
  it("pins policy and mode and changes its digest whenever a verdict changes", () => {
    const clean = analyze([
      repository([["docs/changelog.md", C.NON_EXECUTABLE]]),
    ]);
    const touched = analyze([
      repository([["docs/privacy.md", C.NON_EXECUTABLE]]),
    ]);
    const block = buildCodeImpactBlock(clean, CODE_REUSE_MODES.SHADOW);
    expect(block).toMatchObject({
      policyRevision: CODE_IMPACT_POLICY_REVISION,
      reuseMode: CODE_REUSE_MODES.SHADOW,
      newCapabilitySignals: [],
    });
    expect(block.impactDigest).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(buildCodeImpactBlock(clean, CODE_REUSE_MODES.SHADOW)).toEqual(block);
    expect(
      buildCodeImpactBlock(touched, CODE_REUSE_MODES.SHADOW).impactDigest,
    ).not.toBe(block.impactDigest);
    expect(
      buildCodeImpactBlock(clean, CODE_REUSE_MODES.ENFORCED).impactDigest,
    ).not.toBe(block.impactDigest);
  });
});

describe("reuse helpers over a stored change set", () => {
  it("lists every touched path, renames under both names, and proves nothing for an incomplete set", () => {
    expect(
      changeSetTouchedPaths(
        changeSet({
          addedFiles: ["b.ts"],
          modifiedFiles: ["a.ts"],
          deletedFiles: ["c.ts"],
          renamedFiles: [
            { oldPath: "old.ts", newPath: "new.ts", identical: true },
          ],
        }),
      ),
    ).toEqual(["a.ts", "b.ts", "c.ts", "new.ts", "old.ts"]);
    expect(changeSetTouchedPaths(changeSet({ complete: false }))).toBeNull();
    expect(changeSetTouchedPaths(undefined)).toBeNull();
  });

  it("intersects coverage by scope containment and exact matched path", () => {
    const coverage = {
      scopes: [{ kind: "SOURCE_DIRECTORY", path: "src/" }],
      matchedPaths: ["lib/x.ts"],
    };
    expect(coverageTouchedByPaths(coverage, ["src/a/b.ts"])).toBe(true);
    expect(coverageTouchedByPaths(coverage, ["./lib/x.ts"])).toBe(true);
    expect(coverageTouchedByPaths(coverage, ["srcx/a.ts", "docs/x.md"])).toBe(
      false,
    );
    expect(
      coverageTouchedByPaths(
        { scopes: [{ kind: "SOURCE_DIRECTORY", path: "." }], matchedPaths: [] },
        ["any.md"],
      ),
    ).toBe(true);
  });
});
