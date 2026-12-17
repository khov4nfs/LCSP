import { describe, expect, it } from "@jest/globals";
import {
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_RECORD_STATES,
  decisionTechnicalManifestSchema,
  SEARCH_COVERAGE_SCOPE_KINDS,
} from "@lcsp/contracts/assessment-domain";
import {
  buildDecisionTechnicalManifest,
  type TechnicalManifestEvidence,
} from "./decision-technical-manifest.js";

const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const sha = (char: string) => `sha256:${char.repeat(64)}`;

function source(
  overrides: Partial<TechnicalManifestEvidence> & {
    payload?: unknown;
  } = {},
): TechnicalManifestEvidence {
  return {
    evidenceId: "e-source",
    type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
    state: ASSESSMENT_RECORD_STATES.ACCEPTED,
    repositoryKey: "repo-1",
    repositoryCommit: commitA,
    contentSha256: sha("1"),
    payload: { path: "src/billing.ts", startLine: 10, endLine: 20 },
    ...overrides,
  };
}

function coverage(
  payload: Record<string, unknown> = {},
  overrides: Partial<TechnicalManifestEvidence> = {},
): TechnicalManifestEvidence {
  return {
    evidenceId: "e-coverage",
    type: ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
    state: ASSESSMENT_RECORD_STATES.ACCEPTED,
    repositoryKey: "repo-1",
    repositoryCommit: commitA,
    contentSha256: sha("2"),
    payload: {
      scopes: [
        { kind: SEARCH_COVERAGE_SCOPE_KINDS.SOURCE_DIRECTORY, path: "src" },
      ],
      queries: [
        {
          tool: "grep",
          query: "consent",
          resultCount: 1,
          truncated: false,
          matches: [{ path: "src/consent.ts", startLine: 3, endLine: 4 }],
        },
      ],
      inspectedEntryPoints: [],
      knownGaps: [],
      directSourceFallbacks: [],
      ...payload,
    },
    ...overrides,
  };
}

function build(
  evidence: TechnicalManifestEvidence[],
  extra: { factIds?: string[]; pins?: Record<string, string> } = {},
  decisionId = "decision-1",
) {
  return buildDecisionTechnicalManifest({
    assessmentRuleId: "AR-1",
    decisionId,
    pins: extra.pins ?? { "repo-1": commitA },
    evidence,
    factIds: extra.factIds ?? [],
  });
}

describe("buildDecisionTechnicalManifest", () => {
  it("projects source evidence and a coverage row into the expected manifest", () => {
    const manifest = build([source(), coverage()], { factIds: ["f-1"] });

    expect(decisionTechnicalManifestSchema.safeParse(manifest).success).toBe(
      true,
    );
    expect(manifest).toMatchObject({
      assessmentRuleId: "AR-1",
      decisionId: "decision-1",
      repositoryCommits: { "repo-1": commitA },
      positiveEvidence: [
        {
          repositoryKey: "repo-1",
          path: "src/billing.ts",
          startLine: 10,
          endLine: 20,
          excerptSha256: sha("1"),
        },
      ],
      searchCoverage: [
        {
          repositoryKey: "repo-1",
          scopes: [
            { kind: SEARCH_COVERAGE_SCOPE_KINDS.SOURCE_DIRECTORY, path: "src" },
          ],
          queries: ["consent"],
          matchedPaths: ["src/consent.ts"],
          complete: true,
        },
      ],
      businessFactIds: ["f-1"],
      manifestIncomplete: false,
    });
    expect(manifest.digest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("merges the scopes, queries and matched paths of several coverage rows of one repository", () => {
    const manifest = build([
      coverage(),
      coverage(
        {
          scopes: [
            {
              kind: SEARCH_COVERAGE_SCOPE_KINDS.SOURCE_FILE,
              path: "src/consent.ts",
            },
          ],
          queries: [
            { tool: "grep", query: "gdpr", resultCount: 0, truncated: false },
          ],
          directSourceFallbacks: [{ path: "src/gdpr.ts", reason: "manual" }],
        },
        { evidenceId: "e-coverage-2", contentSha256: sha("3") },
      ),
    ]);

    expect(manifest.searchCoverage).toHaveLength(1);
    expect(manifest.searchCoverage[0]).toMatchObject({
      scopes: [
        { kind: SEARCH_COVERAGE_SCOPE_KINDS.SOURCE_DIRECTORY, path: "src" },
        {
          kind: SEARCH_COVERAGE_SCOPE_KINDS.SOURCE_FILE,
          path: "src/consent.ts",
        },
      ],
      queries: ["consent", "gdpr"],
      matchedPaths: ["src/consent.ts", "src/gdpr.ts"],
      complete: true,
    });
  });

  it("keeps coverage of different repositories apart", () => {
    const manifest = build([
      coverage(),
      coverage({}, { evidenceId: "e-other", repositoryKey: "repo-2" }),
    ]);

    expect(
      manifest.searchCoverage.map(({ repositoryKey }) => repositoryKey),
    ).toEqual(["repo-1", "repo-2"]);
  });

  it("marks coverage incomplete when a query was truncated", () => {
    const manifest = build([
      coverage({
        queries: [
          { tool: "grep", query: "consent", resultCount: 500, truncated: true },
        ],
      }),
    ]);

    expect(manifest.searchCoverage[0]?.complete).toBe(false);
    expect(manifest.manifestIncomplete).toBe(false);
  });

  it("marks coverage incomplete when the search recorded a known gap", () => {
    const manifest = build([coverage({ knownGaps: ["vendor/ not searched"] })]);

    expect(manifest.searchCoverage[0]?.complete).toBe(false);
  });

  it("keeps merged coverage incomplete when any contributing row is incomplete", () => {
    const manifest = build([
      coverage(),
      coverage(
        { knownGaps: ["gap"] },
        { evidenceId: "e-coverage-2", contentSha256: sha("3") },
      ),
    ]);

    expect(manifest.searchCoverage[0]?.complete).toBe(false);
  });

  it("flags a malformed source payload as manifestIncomplete without guessing a location", () => {
    const manifest = build([
      source({ payload: { path: "src/billing.ts", startLine: 10 } }),
    ]);

    expect(manifest.manifestIncomplete).toBe(true);
    expect(manifest.positiveEvidence).toEqual([]);
  });

  it("flags a malformed coverage payload as manifestIncomplete", () => {
    const manifest = build([coverage({ scopes: "src" })]);

    expect(manifest.manifestIncomplete).toBe(true);
    expect(manifest.searchCoverage).toEqual([]);
  });

  it("flags an invalidated evidence row as manifestIncomplete and does not use it", () => {
    const manifest = build([
      source({ state: ASSESSMENT_RECORD_STATES.INVALIDATED }),
    ]);

    expect(manifest.manifestIncomplete).toBe(true);
    expect(manifest.positiveEvidence).toEqual([]);
  });

  it("records document evidence with its original path and a zero line range", () => {
    const manifest = build([
      {
        evidenceId: "e-doc",
        type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT,
        state: ASSESSMENT_RECORD_STATES.ACCEPTED,
        repositoryKey: "repo-1",
        repositoryCommit: commitA,
        contentSha256: sha("4"),
        payload: {
          path: "docs/policy.pdf",
          snapshotId: "snap-1",
          locator: { kind: "PDF_PAGE", page: 2 },
          originalSha256: sha("5"),
          extractor: "pypdf/1.0.0/lcsp-document-evidence-v1",
        },
      },
    ]);

    expect(manifest.manifestIncomplete).toBe(false);
    expect(manifest.positiveEvidence).toEqual([
      {
        repositoryKey: "repo-1",
        path: "docs/policy.pdf",
        startLine: 0,
        endLine: 0,
        excerptSha256: sha("4"),
      },
    ]);
  });

  it("flags a malformed document payload as manifestIncomplete", () => {
    const manifest = build([
      {
        evidenceId: "e-doc",
        type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT,
        state: ASSESSMENT_RECORD_STATES.ACCEPTED,
        repositoryKey: "repo-1",
        repositoryCommit: commitA,
        contentSha256: sha("4"),
        payload: { path: "docs/policy.pdf" },
      },
    ]);

    expect(manifest.manifestIncomplete).toBe(true);
    expect(manifest.positiveEvidence).toEqual([]);
  });

  it("ignores human answers", () => {
    const manifest = build([
      source({
        evidenceId: "e-human",
        type: ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER,
        payload: { anything: true },
      }),
    ]);

    expect(manifest.manifestIncomplete).toBe(false);
    expect(manifest.positiveEvidence).toEqual([]);
    expect(manifest.searchCoverage).toEqual([]);
  });

  it("carries sorted distinct business fact ids through", () => {
    const manifest = build([], { factIds: ["f-2", "f-1", "f-2"] });

    expect(manifest.businessFactIds).toEqual(["f-1", "f-2"]);
  });

  describe("digest", () => {
    const base = () => build([source(), coverage()]);

    it("ignores decision id, evidence ids and commits", () => {
      const moved = build(
        [
          source({ evidenceId: "e-other", repositoryCommit: commitB }),
          coverage({}, { evidenceId: "e-other-2", repositoryCommit: commitB }),
        ],
        { pins: { "repo-1": commitB } },
        "decision-2",
      );

      expect(moved.digest).toBe(base().digest);
      expect(moved.repositoryCommits).toEqual({ "repo-1": commitB });
    });

    it("ignores the order evidence rows arrive in", () => {
      const reversed = build([coverage(), source()]);

      expect(reversed.digest).toBe(base().digest);
    });

    it.each([
      [
        "path",
        () =>
          build([
            source({
              payload: { path: "src/other.ts", startLine: 10, endLine: 20 },
            }),
            coverage(),
          ]),
      ],
      [
        "line range",
        () =>
          build([
            source({
              payload: { path: "src/billing.ts", startLine: 11, endLine: 20 },
            }),
            coverage(),
          ]),
      ],
      [
        "excerpt hash",
        () => build([source({ contentSha256: sha("9") }), coverage()]),
      ],
      [
        "scope",
        () =>
          build([
            source(),
            coverage({
              scopes: [
                {
                  kind: SEARCH_COVERAGE_SCOPE_KINDS.SOURCE_DIRECTORY,
                  path: "lib",
                },
              ],
            }),
          ]),
      ],
      [
        "query",
        () =>
          build([
            source(),
            coverage({
              queries: [
                {
                  tool: "grep",
                  query: "other",
                  resultCount: 1,
                  truncated: false,
                  matches: [{ path: "src/consent.ts", startLine: 3 }],
                },
              ],
            }),
          ]),
      ],
      [
        "matched path",
        () =>
          build([
            source(),
            coverage({
              queries: [
                {
                  tool: "grep",
                  query: "consent",
                  resultCount: 1,
                  truncated: false,
                  matches: [{ path: "src/elsewhere.ts" }],
                },
              ],
            }),
          ]),
      ],
      [
        "repository key",
        () => build([source({ repositoryKey: "repo-2" }), coverage()]),
      ],
      ["fact ids", () => build([source(), coverage()], { factIds: ["f-1"] })],
      [
        "completeness",
        () => build([source(), coverage({ knownGaps: ["gap"] })]),
      ],
    ])("changes when the %s changes", (_label, changed) => {
      expect(changed().digest).not.toBe(base().digest);
    });
  });
});
