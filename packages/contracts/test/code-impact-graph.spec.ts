import { describe, expect, it } from "@jest/globals";
import {
  CODE_IMPACT_ANALYSIS_STATUSES,
  CODE_IMPACT_ARCHIVE_SIDES,
  CODE_IMPACT_FILE_STATUSES,
  CODE_IMPACT_GRAPH_COMMAND,
  CODE_IMPACT_GRAPH_ERROR_CODES,
  CODE_IMPACT_GRAPH_FAILURE_CODES,
  CODE_IMPACT_GRAPH_MAX_FILES,
  CODE_IMPACT_GRAPH_OUTCOMES,
  CODE_IMPACT_GRAPH_RESULT_STATUSES,
  codeImpactGraphCommandSchema,
  codeImpactGraphResultRequestSchema,
  codeImpactGraphResultSchema,
} from "../src/assessment-domain/code-impact-graph.ts";
import { isCanonicalOutboxEventName } from "../src/outbox/outbox-message.types.ts";

const SCREAMING_SNAKE_CASE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/u;
const digest = `sha256:${"b".repeat(64)}`;
const pin = (c: string) => ({ commitSha: c.repeat(40) });

describe("code impact graph boundary contract", () => {
  it("names a canonical outbox command", () => {
    expect(CODE_IMPACT_GRAPH_COMMAND).toBe(
      "command.assessment.code-impact-graph.v1",
    );
    expect(isCanonicalOutboxEventName(CODE_IMPACT_GRAPH_COMMAND)).toBe(true);
  });

  it("uses SCREAMING_SNAKE_CASE value sets", () => {
    for (const values of [
      CODE_IMPACT_ANALYSIS_STATUSES,
      CODE_IMPACT_GRAPH_RESULT_STATUSES,
      CODE_IMPACT_GRAPH_OUTCOMES,
      CODE_IMPACT_FILE_STATUSES,
      CODE_IMPACT_GRAPH_FAILURE_CODES,
      CODE_IMPACT_GRAPH_ERROR_CODES,
      CODE_IMPACT_ARCHIVE_SIDES,
    ]) {
      for (const value of Object.values(values)) {
        expect(value).toMatch(SCREAMING_SNAKE_CASE);
      }
    }
  });

  it("accepts the Python analyze_impact output and rejects a malformed digest", () => {
    const result = {
      status: CODE_IMPACT_GRAPH_RESULT_STATUSES.UNRESOLVED,
      affectedFiles: [
        { path: "src/a.py" },
        { repositoryKey: "repo-b", path: "b.py" },
      ],
      unresolvedFiles: [
        { path: "src/c.py", reason: "changed code file has no node" },
      ],
      truncated: false,
      digest,
    };
    expect(codeImpactGraphResultSchema.parse(result)).toEqual(result);
    expect(
      codeImpactGraphResultSchema.safeParse({ ...result, digest: "abc" })
        .success,
    ).toBe(false);
  });

  it("discriminates completed and failed worker results", () => {
    expect(
      codeImpactGraphResultRequestSchema.safeParse({
        ownerId: "owner-1",
        outcome: CODE_IMPACT_GRAPH_OUTCOMES.FAILED,
        failureCode: CODE_IMPACT_GRAPH_FAILURE_CODES.HYDRATION_FAILED,
      }).success,
    ).toBe(true);
    expect(
      codeImpactGraphResultRequestSchema.safeParse({
        ownerId: "owner-1",
        outcome: CODE_IMPACT_GRAPH_OUTCOMES.FAILED,
        result: { status: "RESOLVED" },
      }).success,
    ).toBe(false);
  });

  it("caps the command's change list at the Compare limit", () => {
    const file = {
      path: "src/a.ts",
      status: CODE_IMPACT_FILE_STATUSES.MODIFIED,
      oldPath: null,
      ranges: [[3, 2]],
      oldRanges: [[3, 1]],
    };
    const command = {
      analysisId: "11111111-1111-4111-8111-111111111111",
      ownerId: "owner-1",
      repositoryKey: "repo-1",
      changeSetDigest: digest,
      sourcePathPrefix: null,
      base: pin("a"),
      target: pin("c"),
      files: [file],
    };
    expect(codeImpactGraphCommandSchema.safeParse(command).success).toBe(true);
    // Snapshot pins are gone: the archive endpoint resolves both commits from the analysis row.
    expect(
      codeImpactGraphCommandSchema.safeParse({
        ...command,
        base: { ...pin("a"), snapshotId: "snap", scanJobId: "scan" },
      }).success,
    ).toBe(false);
    expect(
      codeImpactGraphCommandSchema.safeParse({
        ...command,
        files: Array.from(
          { length: CODE_IMPACT_GRAPH_MAX_FILES + 1 },
          () => file,
        ),
      }).success,
    ).toBe(false);
  });
});
