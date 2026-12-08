import {
  ASSESSMENT_ACTIVITY_DETAIL_LIMITS,
  ASSESSMENT_ACTIVITY_KINDS,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  ASSESSMENT_ACTIVITY_TOOL_CATEGORIES,
  assessmentActivityDetailSchema,
  assessmentActivityPayloadSchema,
  assessmentActivityToolCategoryOf,
} from "../src/assessment/agentic-runtime.ts";

const base = {
  kind: ASSESSMENT_ACTIVITY_KINDS.TOOL,
  labelKey: "assessment.activity.repositoryInspected",
};

describe("assessment activity detail", () => {
  it("defines the bounded tool categories and outcomes", () => {
    expect(Object.values(ASSESSMENT_ACTIVITY_TOOL_CATEGORIES).sort()).toEqual([
      "FIND_FILES",
      "LIST_FILES",
      "OTHER",
      "READ_FILE",
      "REPOSITORY_ARCHITECTURE",
      "SEARCH_CODE_GRAPH",
      "SEARCH_TEXT",
      "TRACE_CALL_PATH",
    ]);
    expect(Object.values(ASSESSMENT_ACTIVITY_OUTCOMES).sort()).toEqual([
      "COMPLETED",
      "FAILED",
      "TRUNCATED",
    ]);
  });

  it("accepts a full detail block on an activity payload", () => {
    const result = assessmentActivityPayloadSchema.safeParse({
      ...base,
      detail: {
        toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
        outcome: ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED,
        durationMs: 1250,
        resultCount: 12,
      },
    });
    expect(result.success).toBe(true);
  });

  it("still accepts a legacy payload without detail and an empty detail", () => {
    expect(assessmentActivityPayloadSchema.safeParse(base).success).toBe(true);
    expect(
      assessmentActivityPayloadSchema.safeParse({ ...base, detail: {} })
        .success,
    ).toBe(true);
  });

  it("accepts a bounded single-line target and a rule id on the payload", () => {
    expect(
      assessmentActivityDetailSchema.safeParse({
        toolCategory: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
        target: "src/auth/session.ts",
      }).success,
    ).toBe(true);
    expect(
      assessmentActivityDetailSchema.safeParse({
        target: "x".repeat(ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_TARGET_LENGTH),
      }).success,
    ).toBe(true);
    expect(
      assessmentActivityPayloadSchema.safeParse({
        kind: ASSESSMENT_ACTIVITY_KINDS.DOMAIN,
        labelKey: "assessment.activity.ruleInvestigationStarted",
        assessmentRuleId: "ER-RET",
      }).success,
    ).toBe(true);
  });

  it.each(["", "a\nb", "a\u0000b", "x".repeat(161)])(
    "rejects an unusable target %p",
    (target) => {
      expect(assessmentActivityDetailSchema.safeParse({ target }).success).toBe(
        false,
      );
    },
  );

  it("rejects an empty rule id on the payload", () => {
    expect(
      assessmentActivityPayloadSchema.safeParse({
        ...base,
        assessmentRuleId: "",
      }).success,
    ).toBe(false);
  });

  it.each([
    { toolCategory: "grep" },
    { outcome: "DONE" },
    { durationMs: -1 },
    { durationMs: ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_DURATION_MS + 1 },
    { durationMs: 1.5 },
    { resultCount: ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_RESULT_COUNT + 1 },
    { toolName: "read_file" },
    { path: "/private/secret.ts" },
  ])("rejects an out-of-contract detail: %p", (detail) => {
    expect(assessmentActivityDetailSchema.safeParse(detail).success).toBe(
      false,
    );
    expect(
      assessmentActivityPayloadSchema.safeParse({ ...base, detail }).success,
    ).toBe(false);
  });
});

describe("assessmentActivityToolCategoryOf", () => {
  it.each([
    ["ls", ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.LIST_FILES],
    ["glob", ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.FIND_FILES],
    ["grep", ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_TEXT],
    ["search_code_text", ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_TEXT],
    ["read_file", ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE],
    [
      "search_code_graph",
      ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_CODE_GRAPH,
    ],
    ["trace_call_path", ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.TRACE_CALL_PATH],
    [
      "get_repository_architecture",
      ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.REPOSITORY_ARCHITECTURE,
    ],
  ])("maps %p to %p", (toolName, category) => {
    expect(assessmentActivityToolCategoryOf(toolName)).toBe(category);
  });

  it.each([
    "something_new",
    "constructor",
    "__proto__",
    "toString",
    "",
    null,
    undefined,
  ])("maps the unlisted or missing name %p to OTHER", (toolName) => {
    expect(assessmentActivityToolCategoryOf(toolName)).toBe(
      ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.OTHER,
    );
  });
});
