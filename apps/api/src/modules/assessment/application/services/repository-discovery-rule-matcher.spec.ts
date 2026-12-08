import { readFileSync } from "node:fs";
import {
  DISCOVERY_GAP_REASONS,
  DISCOVERY_REACHABILITY_STATES,
  DISCOVERY_RULE_CANDIDATE_STATES,
  submitRepositoryDiscoverySchema,
  type SubmitRepositoryDiscovery,
} from "@lcsp/contracts/assessment-domain";
import {
  buildRepositoryDiscoveryRuleCandidates,
  type DiscoveryRuleMatchRule,
} from "./repository-discovery-rule-matcher.js";

// Parse real scanner artifacts to catch cross-runtime shape or vocabulary drift.
function loadDiscovery(name: string) {
  return submitRepositoryDiscoverySchema.parse(
    JSON.parse(
      readFileSync(
        new URL(
          `../../../../../test/fixtures/discovery-marking-${name}.json`,
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  );
}

const media = loadDiscovery("media");
const chat = loadDiscovery("chat");
type WorkerRange = SubmitRepositoryDiscovery["sourceRanges"][number];
// The scanner fixture test verifies this gold file against the fixture source lines.
type GoldLocations = Record<
  string,
  { path: string; start: number; end: number }[]
>;
const gold = JSON.parse(
  readFileSync(
    new URL(
      "../../../../../../../deepagents/tests/fixtures/discovery_marking/gold.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as GoldLocations;

// Strip fixture coverage noise so tests can control every input to candidate state and matching.
const emptyDiscovery: SubmitRepositoryDiscovery = {
  ...media,
  sourceRanges: [],
  aiUseCases: [],
  knownGaps: [],
  unresolvedCalls: [],
  unsupportedLanguages: [],
};

function rule(keywords: string[], ordinal = 0): DiscoveryRuleMatchRule {
  return {
    assessmentRuleId: `rule-${ordinal}`,
    assessmentRuleVersion: "1",
    concept: "",
    applicabilityGuidance: "",
    criteria: [],
    contract: { keywords },
    ordinal,
  };
}

function range(
  index: number,
  overrides: Partial<WorkerRange> = {},
): WorkerRange {
  return {
    ...media.sourceRanges[index % media.sourceRanges.length],
    rangeId: `sha256:${index.toString(16).padStart(64, "0")}`,
    path: `src/fixture-${index}.ts`,
    symbol: null,
    useCaseIds: [],
    reachability: DISCOVERY_REACHABILITY_STATES.confirmed,
    coverageGaps: [],
    unresolvedEdges: [],
    explanation: "Static retention observation.",
    ...overrides,
  };
}

function match(
  discovery: SubmitRepositoryDiscovery,
  rules = [rule(["retention"])],
) {
  return buildRepositoryDiscoveryRuleCandidates({
    discovery,
    rules,
    acceptedFacts: [],
  });
}

describe("buildRepositoryDiscoveryRuleCandidates", () => {
  it("makes a rule a candidate when one term is shared", () => {
    const sourceRange = range(1);
    const result = match({ ...emptyDiscovery, sourceRanges: [sourceRange] });
    expect(result.ruleCandidates).toEqual([
      expect.objectContaining({
        state: DISCOVERY_RULE_CANDIDATE_STATES.candidate,
        supportingRangeIds: [sourceRange.rangeId],
        matchedTerms: ["retention"],
      }),
    ]);
  });

  it("sets NEEDS_CONTEXT when knownGaps is non-empty", () => {
    const result = match({
      ...emptyDiscovery,
      sourceRanges: [range(1)],
      knownGaps: [
        {
          path: "",
          reason: DISCOVERY_GAP_REASONS.incompleteCoverage,
          detail: "Coverage is incomplete.",
        },
      ],
    });
    expect(result.ruleCandidates[0]?.state).toBe(
      DISCOVERY_RULE_CANDIDATE_STATES.needsContext,
    );
  });

  it("skips a rule with no hint terms", () => {
    expect(
      match(media, [{ ...rule([]), contract: {} }]).ruleCandidates,
    ).toEqual([]);
  });

  it("returns no candidates for a discovery with zero ranges", () => {
    expect(match(emptyDiscovery).ruleCandidates).toEqual([]);
  });

  it("never sets authorizesAssessment true", () => {
    const result = match({ ...emptyDiscovery, sourceRanges: [range(1)] });
    expect(
      result.ruleCandidates.map((candidate) => candidate.authorizesAssessment),
    ).toEqual([false]);
  });

  it.each([
    { fixture: media, hint: "watermark" },
    { fixture: chat, hint: "disclosure" },
  ])(
    "matches $hint to a marking range through the transparency alias",
    ({ fixture, hint }) => {
      const marking = fixture.sourceRanges.find((item) =>
        item.explanation.includes("TRANSPARENCY_MARKING"),
      )!;
      const result = match(fixture, [rule([hint])]);
      expect(result.ruleCandidates[0]?.matchedTerms).toEqual(["transparency"]);
      expect(result.ruleCandidates[0]?.supportingRangeIds).toContain(
        marking.rangeId,
      );
    },
  );

  it("reuses normalized range text across 100 rules and 4,000 ranges", () => {
    // Count reads on each input range to detect repeated normalization under any CI load.
    const explanationReads = Array<number>(4_000).fill(0);
    const sourceRanges = explanationReads.map((_, index): WorkerRange => {
      const fixtureRange =
        media.sourceRanges[index % media.sourceRanges.length];
      return {
        ...range(index),
        get explanation() {
          explanationReads[index] += 1;
          return fixtureRange.explanation;
        },
      };
    });
    const rules = Array.from({ length: 100 }, (_, index) =>
      rule(
        [
          ...Array.from(
            { length: 24 },
            (_, term) => `keyword${index}item${term}`,
          ),
          index % 2 === 0 ? "watermark" : "audit",
        ],
        index,
      ),
    );
    const result = match({ ...emptyDiscovery, sourceRanges }, rules);
    expect(result.ruleCandidates).toHaveLength(50);
    // Each explanation is read once for normalization and once for the output copy.
    expect(new Set(explanationReads)).toEqual(new Set([2]));
  }, 15_000);
});

describe("discovery range ranking", () => {
  it("ranks a range matching a rare term above one matching a common term", () => {
    const common = range(1, { path: "a.ts", explanation: "Audit logging." });
    const rare = range(2, {
      path: "z.ts",
      explanation: "TRANSPARENCY_MARKING",
    });
    const both = range(3, {
      path: "b.ts",
      explanation: "Audit TRANSPARENCY_MARKING",
    });
    const result = match(
      { ...emptyDiscovery, sourceRanges: [common, rare, both] },
      [rule(["audit", "watermark"]), rule(["audit"], 1), rule(["audit"], 2)],
    );
    expect(result.ruleCandidates[0]?.supportingRangeIds).toEqual([
      both.rangeId,
      rare.rangeId,
      common.rangeId,
    ]);
    expect(result.ruleCandidates[0]?.matchedTerms).toEqual([
      "transparency",
      "log",
    ]);
    // Scope and legacy range relevance stay independent of the new evidence ordering.
    expect(result.sourceRanges[0]?.ruleRelevance[0]?.rationale).toContain(
      "log, transparency",
    );
  });

  it("orders equal scores by path, startLine, rangeId", () => {
    const lastPath = range(1, { path: "z.ts", startLine: 1, endLine: 1 });
    const lastLine = range(2, { path: "a.ts", startLine: 2, endLine: 2 });
    const lastId = range(4, { path: "a.ts", startLine: 1, endLine: 1 });
    const firstId = range(3, { path: "a.ts", startLine: 1, endLine: 1 });
    const result = match({
      ...emptyDiscovery,
      sourceRanges: [lastPath, lastLine, lastId, firstId],
    });
    expect(result.ruleCandidates[0]?.supportingRangeIds).toEqual(
      [firstId, lastId, lastLine, lastPath].map((item) => item.rangeId),
    );
  });

  it("returns the same supporting range set as before and puts use-case-only ranges last", () => {
    const [useCase] = media.aiUseCases;
    const linked = range(1, {
      path: "a.ts",
      explanation: "Source invocation.",
    });
    const direct = range(2, { path: "z.ts", useCaseIds: [useCase.useCaseId] });
    const unrelated = range(3, {
      path: "b.ts",
      explanation: "Unrelated code.",
    });
    const result = match({
      ...emptyDiscovery,
      sourceRanges: [linked, unrelated, direct],
      aiUseCases: [
        {
          ...useCase,
          invocationRangeIds: [linked.rangeId],
          inputRangeIds: [],
          outputRangeIds: [],
          controlRangeIds: [direct.rangeId],
        },
      ],
    });
    const rankedIds = result.ruleCandidates[0].supportingRangeIds;
    expect([...rankedIds].sort()).toEqual(
      [linked.rangeId, direct.rangeId].sort(),
    );
    expect(rankedIds).toEqual([direct.rangeId, linked.rangeId]);
  });

  it("is invariant to sourceRanges and pinned rule order", () => {
    // Force varied ranking and use-case link order, including two distinct linked use cases.
    const read = media.aiUseCases[0];
    const write = {
      ...read,
      useCaseId: chat.aiUseCases[0].useCaseId,
    };
    const sourceRanges = [
      range(1, { useCaseIds: [write.useCaseId], explanation: "Audit." }),
      range(2, {
        useCaseIds: [read.useCaseId],
        explanation: "TRANSPARENCY_MARKING",
      }),
      range(3, { explanation: "Audit." }),
      range(4, { explanation: "Audit." }),
    ];
    const rules = [rule(["audit", "watermark"]), rule(["audit"], 1)];
    const discovery = {
      ...emptyDiscovery,
      sourceRanges,
      aiUseCases: [read, write],
    };
    expect(match(discovery, rules).ruleCandidates).toEqual(
      match(
        {
          ...discovery,
          sourceRanges: [
            sourceRanges[2],
            sourceRanges[1],
            sourceRanges[3],
            sourceRanges[0],
          ],
        },
        [...rules].reverse(),
      ).ruleCandidates,
    );
  });

  it("keeps the lowest 1,000 path and line ties when 3,000 ranges share one term", () => {
    const ascending = Array.from({ length: 3_000 }, (_, index) => {
      const startLine = (index % 10) + 1;
      return range(index, {
        path: `src/range-${Math.floor(index / 10)
          .toString()
          .padStart(4, "0")}.ts`,
        startLine,
        endLine: startLine,
      });
    });
    const rules = [rule(["retention"])];
    const result = match(
      { ...emptyDiscovery, sourceRanges: [...ascending].reverse() },
      rules,
    );
    expect(result.ruleCandidates[0]?.supportingRangeIds).toEqual(
      ascending.slice(0, 1_000).map((item) => item.rangeId),
    );
    expect(
      result.sourceRanges.filter((item) => item.ruleRelevance.length > 0),
    ).toHaveLength(3_000);
  });

  it("shares a bounded relevance budget between the ranges of a large repository", () => {
    const sourceRanges = Array.from({ length: 1_000 }, (_, index) =>
      range(index),
    );
    const rules = Array.from({ length: 60 }, (_, ordinal) =>
      rule(["retention"], ordinal),
    );
    const result = match({ ...emptyDiscovery, sourceRanges }, rules);
    expect(result.ruleCandidates).toHaveLength(60);
    expect(
      new Set(result.sourceRanges.map((item) => item.ruleRelevance.length)),
    ).toEqual(new Set([20]));
    expect(result.knownGaps).toEqual([
      expect.objectContaining({
        reason: DISCOVERY_GAP_REASONS.incompleteCoverage,
      }),
    ]);
  });

  it.each([
    { fixture: media, repo: "repo_media", hint: "watermark" },
    { fixture: chat, repo: "repo_chat", hint: "disclosure" },
  ])(
    "ranks every $repo gold marking range in the top 10 among 200 distractors",
    ({ fixture, repo, hint }) => {
      const noise = Array.from({ length: 200 }, (_, index) =>
        range(index, {
          explanation: index % 2 ? "AUDIT_LOGGING" : "RETENTION audit",
        }),
      );
      const result = match(
        { ...fixture, sourceRanges: [...noise, ...fixture.sourceRanges] },
        [
          rule([hint, "audit"]),
          ...Array.from({ length: 4 }, (_, index) =>
            rule(["audit"], index + 1),
          ),
        ],
      );
      const topTen = result.ruleCandidates[0]?.supportingRangeIds.slice(0, 10);
      for (const span of gold[repo]) {
        const expected = fixture.sourceRanges.find(
          (item) =>
            item.path === span.path &&
            item.startLine === span.start &&
            item.endLine === span.end,
        );
        expect(expected?.explanation).toContain("TRANSPARENCY_MARKING");
        expect(topTen).toContain(expected?.rangeId);
      }
    },
  );
});
