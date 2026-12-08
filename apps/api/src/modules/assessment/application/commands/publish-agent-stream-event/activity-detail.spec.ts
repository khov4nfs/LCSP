import { describe, expect, it } from "@jest/globals";
import {
  ASSESSMENT_ACTIVITY_OUTCOMES,
  ASSESSMENT_ACTIVITY_TOOL_CATEGORIES as CATEGORY,
} from "@lcsp/contracts/assessment";
import { buildActivityDetail } from "./activity-detail.js";

const tool = (
  toolName: string | null,
  status: string | null,
  data: Record<string, unknown> | null = null,
) => buildActivityDetail({ isModel: false, toolName, status, data });

describe("buildActivityDetail", () => {
  it.each([
    ["ls", CATEGORY.LIST_FILES],
    ["glob", CATEGORY.FIND_FILES],
    ["grep", CATEGORY.SEARCH_TEXT],
    ["search_code_text", CATEGORY.SEARCH_TEXT],
    ["read_file", CATEGORY.READ_FILE],
    ["search_code_graph", CATEGORY.SEARCH_CODE_GRAPH],
    ["trace_call_path", CATEGORY.TRACE_CALL_PATH],
    ["get_repository_architecture", CATEGORY.REPOSITORY_ARCHITECTURE],
    ["something_new", CATEGORY.OTHER],
    ["constructor", CATEGORY.OTHER],
    [null, CATEGORY.OTHER],
  ])("maps tool %p to category %p", (toolName, category) => {
    expect(
      tool(toolName, ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED)?.toolCategory,
    ).toBe(category);
  });

  it.each([
    [
      ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
      ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
    ],
    [
      ASSESSMENT_ACTIVITY_OUTCOMES.TRUNCATED,
      ASSESSMENT_ACTIVITY_OUTCOMES.TRUNCATED,
    ],
    [ASSESSMENT_ACTIVITY_OUTCOMES.FAILED, ASSESSMENT_ACTIVITY_OUTCOMES.FAILED],
    ["RUNNING", ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED],
    [null, ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED],
  ])("maps stream status %p to outcome %p", (status, outcome) => {
    expect(tool("grep", status)?.outcome).toBe(outcome);
  });

  it("carries bounded duration and result count and never the tool name or other data", () => {
    const detail = tool("read_file", ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, {
      duration_ms: 1249.6,
      result_count: 12,
      path: "/private/secret.ts",
    });
    expect(detail).toEqual({
      toolCategory: CATEGORY.READ_FILE,
      outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
      durationMs: 1250,
      resultCount: 12,
    });
    expect(JSON.stringify(detail)).not.toMatch(/read_file|private/);
  });

  it.each([-5, 1e12, Number.NaN, "fast", null])(
    "drops an invalid duration %p but keeps the rest of the detail",
    (duration) => {
      const detail = tool("grep", ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, {
        duration_ms: duration,
        result_count: 3,
      });
      expect(detail).toEqual({
        toolCategory: CATEGORY.SEARCH_TEXT,
        outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
        resultCount: 3,
      });
    },
  );

  it("omits the result count for a failed tool call but keeps the rest", () => {
    expect(
      tool("grep", ASSESSMENT_ACTIVITY_OUTCOMES.FAILED, {
        duration_ms: 30,
        result_count: 0,
      }),
    ).toEqual({
      toolCategory: CATEGORY.SEARCH_TEXT,
      outcome: ASSESSMENT_ACTIVITY_OUTCOMES.FAILED,
      durationMs: 30,
    });
  });

  it.each([
    ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
    ASSESSMENT_ACTIVITY_OUTCOMES.TRUNCATED,
  ])("keeps the result count for a %p tool call", (status) => {
    expect(tool("grep", status, { duration_ms: 30, result_count: 4 })).toEqual({
      toolCategory: CATEGORY.SEARCH_TEXT,
      outcome: status,
      durationMs: 30,
      resultCount: 4,
    });
  });

  it("describes a model call by outcome and duration only", () => {
    expect(
      buildActivityDetail({
        isModel: true,
        toolName: "read_file",
        status: ASSESSMENT_ACTIVITY_OUTCOMES.FAILED,
        data: { duration_ms: 800, result_count: 9 },
      }),
    ).toEqual({
      outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
      durationMs: 800,
    });
  });
});

describe("buildActivityDetail target", () => {
  it.each([
    ["read_file", "src/auth/session.ts"],
    ["ls", "src/auth"],
    ["glob", "**/*.ts"],
    ["grep", "retention"],
    ["search_code_text", "retention days"],
  ])("keeps the target of %p", (toolName, target) => {
    expect(
      tool(toolName, ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, { target })
        ?.target,
    ).toBe(target);
  });

  it.each([
    "search_code_graph",
    "trace_call_path",
    "get_repository_architecture",
    "something_new",
  ])("never carries a target for %p", (toolName) => {
    expect(
      tool(toolName, ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, {
        target: "src/auth/session.ts",
      })?.target,
    ).toBeUndefined();
  });

  it("never carries a target on a model call", () => {
    expect(
      buildActivityDetail({
        isModel: true,
        toolName: null,
        status: null,
        data: { target: "src/auth/session.ts", duration_ms: 5 },
      }),
    ).toEqual({
      outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
      durationMs: 5,
    });
  });

  it("keeps the target of a failed call and still omits its result count", () => {
    expect(
      tool("read_file", ASSESSMENT_ACTIVITY_OUTCOMES.FAILED, {
        target: "src/missing.ts",
        result_count: 0,
        duration_ms: 3,
      }),
    ).toEqual({
      toolCategory: CATEGORY.READ_FILE,
      outcome: ASSESSMENT_ACTIVITY_OUTCOMES.FAILED,
      durationMs: 3,
      target: "src/missing.ts",
    });
  });

  it("collapses whitespace and truncates to the contract maximum", () => {
    const collapsed = tool("grep", ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, {
      target: "  notice \n\t retention  ",
    });
    expect(collapsed?.target).toBe("notice retention");
    const long = tool("grep", ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, {
      target: "a".repeat(500),
    });
    expect(long?.target).toHaveLength(160);
    expect(long?.target?.endsWith("…")).toBe(true);
  });

  it.each([
    "Bearer abcdefghijklmnop",
    `ghp_${"a".repeat(30)}`,
    `sk-${"a".repeat(24)}`,
    `AKIA${"ABCDEFGHIJKLMNOP"}`,
    "api_key=abcdefghijkl1234",
    "password: 'hunter2hunter2xx'",
  ])("drops only the target when it looks like a secret: %p", (target) => {
    expect(
      tool("grep", ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, {
        target,
        duration_ms: 30,
        result_count: 4,
      }),
    ).toEqual({
      toolCategory: CATEGORY.SEARCH_TEXT,
      outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
      durationMs: 30,
      resultCount: 4,
    });
  });

  it.each([undefined, null, 42, "", "   ", "a\u0000b", "a\u202eb"])(
    "ignores an unusable target %p",
    (target) => {
      expect(
        tool("grep", ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED, { target })
          ?.target,
      ).toBeUndefined();
    },
  );
});
