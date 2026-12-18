import { describe, expect, it, jest } from "@jest/globals";
import type { Prisma } from "@prisma/client";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_RECORD_STATES,
} from "@lcsp/contracts/assessment-domain";
import { DecisionTechnicalManifestLoader } from "./decision-technical-manifest.loader.js";

const commit = "a".repeat(40);
const sha = (char: string) => `sha256:${char.repeat(64)}`;

function sourceEvidence(id: string, path: string, state = "ACCEPTED") {
  return {
    evidence: {
      evidenceId: id,
      type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
      state,
      repositoryKey: "repo-1",
      repositoryCommit: commit,
      contentSha256: sha("1"),
      payload: { path, startLine: 1, endLine: 5 },
    },
  };
}

function fakeDb(decisions: unknown[]) {
  const findDecisions = jest.fn((_args: unknown) => {
    void _args;
    return Promise.resolve(decisions);
  });
  const findRepositories = jest.fn((_args: unknown) => {
    void _args;
    return Promise.resolve([
      { repositoryKey: "repo-1", repositoryCommit: commit },
    ]);
  });
  const db = {
    assessmentRuleDecision: { findMany: findDecisions },
    assessmentCaseRepository: { findMany: findRepositories },
  } as unknown as Prisma.TransactionClient;
  return { db, findDecisions, findRepositories };
}

describe("DecisionTechnicalManifestLoader", () => {
  it("returns one manifest per rule, keyed by assessment rule id", async () => {
    const { db, findDecisions } = fakeDb([
      {
        decisionId: "d-1",
        assessmentRuleId: "AR-1",
        evidenceDependencies: [sourceEvidence("e-1", "src/a.ts")],
        factDependencies: [{ factId: "f-1" }],
      },
      {
        decisionId: "d-2",
        assessmentRuleId: "AR-2",
        evidenceDependencies: [sourceEvidence("e-2", "src/b.ts")],
        factDependencies: [],
      },
    ]);

    const manifests =
      await new DecisionTechnicalManifestLoader().loadForDecisions(
        db,
        "assessment-1",
        ["d-1", "d-2"],
      );

    expect([...manifests.keys()].sort()).toEqual(["AR-1", "AR-2"]);
    expect(manifests.get("AR-1")).toMatchObject({
      decisionId: "d-1",
      repositoryCommits: { "repo-1": commit },
      positiveEvidence: [{ path: "src/a.ts", startLine: 1, endLine: 5 }],
      businessFactIds: ["f-1"],
      manifestIncomplete: false,
    });
    expect(manifests.get("AR-2")?.positiveEvidence[0]?.path).toBe("src/b.ts");
    expect(findDecisions).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          assessmentId: "assessment-1",
          decisionId: { in: ["d-1", "d-2"] },
          state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
        },
      }),
    );
  });

  it("marks a manifest incomplete when a dependency evidence row was invalidated", async () => {
    const { db } = fakeDb([
      {
        decisionId: "d-1",
        assessmentRuleId: "AR-1",
        evidenceDependencies: [
          sourceEvidence(
            "e-1",
            "src/a.ts",
            ASSESSMENT_RECORD_STATES.INVALIDATED,
          ),
        ],
        factDependencies: [],
      },
    ]);

    const manifests =
      await new DecisionTechnicalManifestLoader().loadForDecisions(
        db,
        "assessment-1",
        ["d-1"],
      );

    expect(manifests.get("AR-1")?.manifestIncomplete).toBe(true);
  });

  it("does not query when no decision is requested", async () => {
    const { db, findDecisions, findRepositories } = fakeDb([]);

    const manifests =
      await new DecisionTechnicalManifestLoader().loadForDecisions(
        db,
        "assessment-1",
        [],
      );

    expect(manifests.size).toBe(0);
    expect(findDecisions).not.toHaveBeenCalled();
    expect(findRepositories).not.toHaveBeenCalled();
  });
});
