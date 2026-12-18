import { describe, expect, it } from "@jest/globals";
import { deterministicUuid } from "../../../domain/domain-ids.js";
import {
  assessmentEvidenceId,
  sourceEvidenceRecord,
} from "./evidence-identity.js";

describe("evidence identity", () => {
  const excerptSha256 = `sha256:${"1".repeat(64)}`;
  const commit = "a".repeat(40);

  it("keeps the historical source identity and payload", () => {
    expect(
      sourceEvidenceRecord({
        path: "src/a.ts",
        startLine: 4,
        endLine: 9,
        excerptSha256,
      }),
    ).toEqual({
      contentSha256: excerptSha256,
      payload: { path: "src/a.ts", startLine: 4, endLine: 9 },
      identity: `REPOSITORY_SOURCE|src/a.ts|4|9|${excerptSha256}`,
    });
  });

  it("keys single-repository evidence without the repository key and multi-repository evidence with it", () => {
    const base = {
      assessmentId: "assessment",
      repositoryKey: "repo",
      repositoryCommit: commit,
      identity: "id",
    };
    expect(assessmentEvidenceId({ ...base, repositoryCount: 1 })).toBe(
      deterministicUuid(`assessment|${commit}|id`),
    );
    expect(assessmentEvidenceId({ ...base, repositoryCount: 2 })).toBe(
      deterministicUuid(`assessment|repo|${commit}|id`),
    );
  });
});
