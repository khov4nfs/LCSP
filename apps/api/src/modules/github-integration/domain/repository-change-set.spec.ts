import { describe, expect, it } from "@jest/globals";
import {
  CHANGE_SET_INCOMPLETE_REASONS,
  COMMIT_RELATIONS,
  repositoryChangeSetSchema,
} from "@lcsp/contracts/assessment-domain";

import {
  COMPARE_FILE_STATUSES,
  COMPARE_MAX_FILES_TOTAL,
  COMPARE_STATUSES,
  buildIncompleteChangeSet,
  normalizeComparePages,
  parsePatchRanges,
  type GitHubComparePage,
  type GitHubCompareFile,
} from "./repository-change-set.js";

const BASE = "a".repeat(40);
const TARGET = "b".repeat(40);
const PATCH = "@@ -1,2 +1,3 @@\n a\n+b\n c";

function file(
  overrides: Partial<GitHubCompareFile> & { filename: string },
): GitHubCompareFile {
  return {
    status: COMPARE_FILE_STATUSES.modified,
    additions: 1,
    deletions: 0,
    changes: 1,
    patch: PATCH,
    ...overrides,
  };
}

function page(
  files: GitHubCompareFile[],
  overrides: Partial<GitHubComparePage> = {},
): GitHubComparePage {
  return {
    status: COMPARE_STATUSES.ahead,
    mergeBaseSha: BASE,
    totalCommits: 1,
    files,
    ...overrides,
  };
}

function normalize(
  pages: GitHubComparePage[],
  overrides: Partial<Parameters<typeof normalizeComparePages>[0]> = {},
) {
  return normalizeComparePages({
    repositoryKey: "backend",
    baseCommit: BASE,
    targetCommit: TARGET,
    pages,
    fileLimit: COMPARE_MAX_FILES_TOTAL,
    sourcePathPrefix: null,
    ...overrides,
  });
}

describe("parsePatchRanges", () => {
  it("parses hunk headers with explicit and omitted counts", () => {
    expect(
      parsePatchRanges("a.ts", "@@ -10,2 +12 @@ fn\n-x\n-y\n+z\n"),
    ).toEqual([
      { path: "a.ts", oldStart: 10, oldLines: 2, newStart: 12, newLines: 1 },
    ]);
  });

  it("allows a pure addition and a pure deletion hunk", () => {
    expect(parsePatchRanges("a.ts", "@@ -0,0 +1,3 @@\n+a\n+b\n+c")).toEqual([
      { path: "a.ts", oldStart: 0, oldLines: 0, newStart: 1, newLines: 3 },
    ]);
    expect(parsePatchRanges("a.ts", "@@ -4,2 +3,0 @@\n-a\n-b")).toEqual([
      { path: "a.ts", oldStart: 4, oldLines: 2, newStart: 3, newLines: 0 },
    ]);
  });

  it("returns one range per hunk and ignores content that only resembles a header", () => {
    const ranges = parsePatchRanges(
      "a.ts",
      "@@ -1,1 +1,1 @@\n-a\n+b\n+@@ -9,9 +9,9 @@\n@@ -20 +20 @@\n-c\n+d",
    );
    expect(ranges.map((range) => range.oldStart)).toEqual([1, 20]);
  });
});

describe("normalizeComparePages", () => {
  it("returns an empty complete change set for identical commits", () => {
    const result = normalize([
      page([], { status: COMPARE_STATUSES.identical, totalCommits: 0 }),
    ]);
    expect(result.relation).toBe(COMMIT_RELATIONS.IDENTICAL);
    expect(result.complete).toBe(true);
    expect(result.incompleteReasons).toEqual([]);
    expect([
      result.addedFiles,
      result.modifiedFiles,
      result.deletedFiles,
      result.renamedFiles,
      result.typeChangedFiles,
      result.changedRanges,
      result.unpatchedFiles,
    ]).toEqual([[], [], [], [], [], [], []]);
    expect(repositoryChangeSetSchema.safeParse(result).success).toBe(true);
  });

  it("maps added, modified, removed, renamed and type-changed files to their lists", () => {
    const result = normalize([
      page([
        file({ filename: "new.ts", status: COMPARE_FILE_STATUSES.added }),
        file({ filename: "mod.ts" }),
        file({
          filename: "gone.ts",
          status: COMPARE_FILE_STATUSES.removed,
          patch: "@@ -1,2 +0,0 @@\n-a\n-b",
          additions: 0,
          deletions: 2,
          changes: 2,
        }),
        file({
          filename: "moved.ts",
          previousFilename: "old.ts",
          status: COMPARE_FILE_STATUSES.renamed,
          additions: 0,
          deletions: 0,
          changes: 0,
          patch: undefined,
        }),
        file({
          filename: "edited-moved.ts",
          previousFilename: "old-edited.ts",
          status: COMPARE_FILE_STATUSES.renamed,
        }),
        file({ filename: "link", status: COMPARE_FILE_STATUSES.changed }),
        file({
          filename: "same.ts",
          status: COMPARE_FILE_STATUSES.unchanged,
          additions: 0,
          deletions: 0,
          changes: 0,
          patch: undefined,
        }),
      ]),
    ]);
    expect(result.complete).toBe(true);
    expect(result.addedFiles).toEqual(["new.ts"]);
    expect(result.modifiedFiles).toEqual(["mod.ts"]);
    expect(result.deletedFiles).toEqual(["gone.ts"]);
    expect(result.typeChangedFiles).toEqual(["link"]);
    expect(result.renamedFiles).toEqual([
      {
        oldPath: "old-edited.ts",
        newPath: "edited-moved.ts",
        identical: false,
      },
      { oldPath: "old.ts", newPath: "moved.ts", identical: true },
    ]);
    expect(result.changedRanges.map((range) => range.path)).toEqual(
      expect.arrayContaining(["mod.ts", "gone.ts", "edited-moved.ts"]),
    );
    expect(repositoryChangeSetSchema.safeParse(result).success).toBe(true);
  });

  it("flags a changed file without a patch as unpatched and incomplete", () => {
    const result = normalize([
      page([
        file({
          filename: "logo.png",
          patch: undefined,
          additions: 0,
          deletions: 0,
          changes: 5,
        }),
        file({
          filename: "big.ts",
          patch: undefined,
          additions: 900,
          deletions: 3,
          changes: 903,
        }),
      ]),
    ]);
    expect(result.unpatchedFiles).toEqual(["big.ts"]);
    expect(result.complete).toBe(false);
    expect(result.incompleteReasons).toEqual([
      CHANGE_SET_INCOMPLETE_REASONS.PATCH_UNAVAILABLE,
    ]);
  });

  it.each([COMPARE_STATUSES.behind, COMPARE_STATUSES.diverged])(
    "marks %s history as non-linear and incomplete even without files",
    (status) => {
      const result = normalize([page([], { status })]);
      expect(result.complete).toBe(false);
      expect(result.incompleteReasons).toEqual([
        CHANGE_SET_INCOMPLETE_REASONS.NON_LINEAR_HISTORY,
      ]);
      expect(result.relation).toBe(
        status === COMPARE_STATUSES.behind
          ? COMMIT_RELATIONS.BEHIND
          : COMMIT_RELATIONS.DIVERGED,
      );
    },
  );

  it("flags FILE_LIMIT_REACHED when the file cap is reached", () => {
    const files = Array.from({ length: COMPARE_MAX_FILES_TOTAL }, (_, index) =>
      file({ filename: `f${String(index)}.ts` }),
    );
    const result = normalize([page(files)]);
    expect(result.complete).toBe(false);
    expect(result.incompleteReasons).toContain(
      CHANGE_SET_INCOMPLETE_REASONS.FILE_LIMIT_REACHED,
    );
  });

  it("honours a stricter caller file limit", () => {
    const result = normalize(
      [page([file({ filename: "a.ts" }), file({ filename: "b.ts" })])],
      { fileLimit: 2 },
    );
    expect(result.incompleteReasons).toContain(
      CHANGE_SET_INCOMPLETE_REASONS.FILE_LIMIT_REACHED,
    );
  });

  it("flags PAGINATION_TRUNCATED when a later page request failed", () => {
    const result = normalize([page([file({ filename: "a.ts" })])], {
      truncated: true,
    });
    expect(result.complete).toBe(false);
    expect(result.incompleteReasons).toEqual([
      CHANGE_SET_INCOMPLETE_REASONS.PAGINATION_TRUNCATED,
    ]);
  });

  it("reports PROVIDER_ERROR when no page could be read", () => {
    const result = normalize([]);
    expect(result.complete).toBe(false);
    expect(result.incompleteReasons).toEqual([
      CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_ERROR,
    ]);
  });

  it("de-duplicates an identical range that arrives twice", () => {
    const once = normalize([page([file({ filename: "a.ts" })])]);
    const twice = normalize([
      page([file({ filename: "a.ts" })]),
      page([file({ filename: "a.ts" })]),
    ]);
    expect(twice.changedRanges).toHaveLength(1);
    expect(twice.changedRanges).toEqual(once.changedRanges);
    expect(twice.digest).toBe(once.digest);
  });

  it("merges files from every page", () => {
    const result = normalize([
      page([file({ filename: "a.ts" })]),
      page([file({ filename: "b.ts" })]),
    ]);
    expect(result.modifiedFiles).toEqual(["a.ts", "b.ts"]);
  });

  describe("sourcePathPrefix", () => {
    const files = [
      file({ filename: "services/api/in.ts" }),
      file({ filename: "services/api-extra/sibling.ts" }),
      file({ filename: "services/web/out.ts" }),
      file({
        filename: "services/web/moved-out.ts",
        previousFilename: "services/api/was-in.ts",
        status: COMPARE_FILE_STATUSES.renamed,
      }),
      file({
        filename: "services/api/moved-in.ts",
        previousFilename: "services/web/was-out.ts",
        status: COMPARE_FILE_STATUSES.renamed,
      }),
      file({
        filename: "services/api/b.ts",
        previousFilename: "services/api/a.ts",
        status: COMPARE_FILE_STATUSES.renamed,
        changes: 0,
        additions: 0,
        patch: undefined,
      }),
    ];

    it("drops files outside the prefix and converts cross-boundary renames", () => {
      const result = normalize([page(files)], {
        sourcePathPrefix: "services/api/",
      });
      expect(result.complete).toBe(true);
      expect(result.modifiedFiles).toEqual(["services/api/in.ts"]);
      expect(result.deletedFiles).toEqual(["services/api/was-in.ts"]);
      expect(result.addedFiles).toEqual(["services/api/moved-in.ts"]);
      expect(result.renamedFiles).toEqual([
        {
          oldPath: "services/api/a.ts",
          newPath: "services/api/b.ts",
          identical: true,
        },
      ]);
      expect(result.changedRanges.map((range) => range.path)).toEqual([
        "services/api/in.ts",
      ]);
    });

    it("accepts a prefix without a trailing slash", () => {
      const result = normalize([page(files)], {
        sourcePathPrefix: "services/api",
      });
      expect(result.modifiedFiles).toEqual(["services/api/in.ts"]);
    });

    it("does not count unpatched files outside the prefix", () => {
      const result = normalize(
        [page([file({ filename: "docs/x.bin", patch: undefined })])],
        { sourcePathPrefix: "services/api" },
      );
      expect(result.complete).toBe(true);
      expect(result.unpatchedFiles).toEqual([]);
    });
  });

  describe("digest", () => {
    const files = [
      file({ filename: "a.ts" }),
      file({ filename: "b.ts", status: COMPARE_FILE_STATUSES.added }),
      file({ filename: "c.ts", status: COMPARE_FILE_STATUSES.removed }),
    ];

    it("is order independent", () => {
      const first = normalize([page(files)]);
      const shuffled = normalize([page([files[2], files[0], files[1]])]);
      expect(shuffled.digest).toBe(first.digest);
      expect(first.digest).toMatch(/^[0-9a-f]{64}$/u);
    });

    it("changes when a file status changes", () => {
      const first = normalize([page(files)]);
      const changed = normalize([
        page([
          files[0],
          { ...files[1], status: COMPARE_FILE_STATUSES.modified },
          files[2],
        ]),
      ]);
      expect(changed.digest).not.toBe(first.digest);
    });

    it("differs between scopes even when the file lists are equal", () => {
      const unscoped = normalize([page([])]);
      const scoped = normalize([page([])], {
        sourcePathPrefix: "services/api",
      });
      expect(scoped.digest).not.toBe(unscoped.digest);
      expect(
        normalize([page([])], { sourcePathPrefix: "services/api/" }).digest,
      ).toBe(scoped.digest);
    });

    it("differs between a complete and an incomplete result for the same files", () => {
      expect(normalize([page(files)], { truncated: true }).digest).not.toBe(
        normalize([page(files)]).digest,
      );
    });
  });
});

describe("buildIncompleteChangeSet", () => {
  it("never yields an empty complete change set", () => {
    const result = buildIncompleteChangeSet({
      repositoryKey: "backend",
      baseCommit: BASE,
      targetCommit: TARGET,
      reason: CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_UNSUPPORTED,
    });
    expect(result.complete).toBe(false);
    expect(result.incompleteReasons).toEqual([
      CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_UNSUPPORTED,
    ]);
    expect(repositoryChangeSetSchema.safeParse(result).success).toBe(true);
  });
});
