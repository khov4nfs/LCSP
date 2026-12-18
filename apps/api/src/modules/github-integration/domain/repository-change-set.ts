import {
  CHANGE_SET_INCOMPLETE_REASONS,
  COMMIT_RELATIONS,
  type ChangeSetIncompleteReason,
  type ChangedRange,
  type CommitRelation,
  type RepositoryChangeSet,
} from "@lcsp/contracts/assessment-domain";

import {
  canonicalJson,
  sha256Hex,
} from "../../compliance-rule-set/domain/compliance-rule-set-integrity.validator.js";

/*
 * Limits of GitHub's "Compare two commits" endpoint, verified against the current REST documentation:
 * `per_page` is capped at 100 (it paginates commits), the `files` list is only returned on the first page and holds
 * at most 300 changed files for the whole comparison, and `patch` is absent for binary or oversized diffs. A list that
 * reaches the cap may therefore be truncated, so the cap is treated as "limit reached" and never as proof of completeness.
 */
export const COMPARE_MAX_FILES_PER_PAGE = 100;
export const COMPARE_MAX_FILES_TOTAL = 300;
/** Defensive bound on page requests for one comparison; the file cap normally stops paging first. */
export const COMPARE_MAX_PAGES = 10;

/** GitHub wire vocabulary for the relation of the head to the base commit. */
export const COMPARE_STATUSES = {
  identical: "identical",
  ahead: "ahead",
  behind: "behind",
  diverged: "diverged",
} as const;
export type CompareStatus =
  (typeof COMPARE_STATUSES)[keyof typeof COMPARE_STATUSES];

/** GitHub wire vocabulary for the per-file change kind. */
export const COMPARE_FILE_STATUSES = {
  added: "added",
  removed: "removed",
  modified: "modified",
  renamed: "renamed",
  copied: "copied",
  changed: "changed",
  unchanged: "unchanged",
} as const;
export type CompareFileStatus =
  (typeof COMPARE_FILE_STATUSES)[keyof typeof COMPARE_FILE_STATUSES];

export type GitHubCompareFile = {
  filename: string;
  status: CompareFileStatus;
  previousFilename?: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
  sha?: string;
};

export type GitHubComparePage = {
  status: CompareStatus;
  mergeBaseSha: string | null;
  totalCommits: number;
  files: GitHubCompareFile[];
};

export type NormalizeComparePagesInput = {
  repositoryKey: string;
  baseCommit: string;
  targetCommit: string;
  pages: GitHubComparePage[];
  fileLimit: number;
  sourcePathPrefix: string | null;
  /** True when a later page request failed after a full page, so the file list may be cut short. */
  truncated?: boolean;
};

const RELATION_BY_STATUS: Record<CompareStatus, CommitRelation> = {
  [COMPARE_STATUSES.identical]: COMMIT_RELATIONS.IDENTICAL,
  [COMPARE_STATUSES.ahead]: COMMIT_RELATIONS.AHEAD,
  [COMPARE_STATUSES.behind]: COMMIT_RELATIONS.BEHIND,
  [COMPARE_STATUSES.diverged]: COMMIT_RELATIONS.DIVERGED,
};

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

/**
 * Business purpose: Turn a unified-diff patch into the line ranges that changed, so later impact analysis can tell
 * whether a change touches the lines a decision relied on.
 * Business rules:
 * - Only hunk headers `@@ -a,b +c,d @@` define ranges; an omitted count means one line, and a zero count is a pure
 *   addition or deletion.
 * - Lines of file content that merely look like a header are never headers because they carry a diff prefix.
 * Execution flow:
 * 1. Scan the patch line by line for hunk headers.
 * 2. Emit one range per header with the file path attached.
 * Failure cases:
 * - A patch without headers yields no ranges; the caller decides whether the missing ranges make the set incomplete.
 * Side effects:
 * - Pure computation with no persistence or external action.
 */
export function parsePatchRanges(path: string, patch: string): ChangedRange[] {
  const ranges: ChangedRange[] = [];
  for (const line of patch.split("\n")) {
    const match = HUNK_HEADER.exec(line);
    if (!match) continue;
    ranges.push({
      path,
      oldStart: Number(match[1]),
      oldLines: match[2] === undefined ? 1 : Number(match[2]),
      newStart: Number(match[3]),
      newLines: match[4] === undefined ? 1 : Number(match[4]),
    });
  }
  return ranges;
}

/**
 * Business purpose: Give a customer-supplied source path scope one canonical spelling so the same scope always yields
 * the same stored change set and digest.
 * Business rules:
 * - Leading and trailing slashes carry no meaning; an empty or absent prefix means the whole repository.
 * Execution flow:
 * 1. Strip surrounding slashes. 2. Map an empty result to null.
 * Failure cases:
 * - None; every input has a canonical form.
 * Side effects:
 * - Pure computation.
 */
export function normalizeSourcePathPrefix(
  prefix: string | null | undefined,
): string | null {
  if (prefix === null || prefix === undefined) return null;
  const trimmed = prefix.replace(/^\/+/u, "").replace(/\/+$/u, "");
  return trimmed === "" ? null : trimmed;
}

/**
 * Business purpose: Decide whether a changed file belongs to the assessed source scope.
 * Business rules:
 * - No prefix means every file is in scope; otherwise a file is in scope when it is the prefix itself or lies under it
 *   as a whole path segment, so a sibling directory sharing a name prefix is not in scope.
 * Execution flow:
 * 1. Compare the path with the normalized prefix.
 * Failure cases:
 * - None; a non-matching path is simply out of scope.
 * Side effects:
 * - Pure computation.
 */
function isInside(prefix: string | null, path: string): boolean {
  return prefix === null || path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * Business purpose: Provide the one fixed ordering that makes change sets and their digests independent of provider order.
 * Business rules:
 * - Ordering is by code unit, never by locale, so every environment sorts identically.
 * Execution flow:
 * 1. Compare two strings by code unit.
 * Failure cases:
 * - None; equal strings compare as equal and no input is rejected.
 * Side effects:
 * - Pure computation.
 */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Business purpose: Canonicalize a list of paths or reasons for storage and hashing.
 * Business rules:
 * - Duplicates carry no extra meaning and are removed; order follows the fixed code-unit ordering.
 * Execution flow:
 * 1. Remove duplicates. 2. Sort.
 * Failure cases:
 * - None; an empty list yields an empty list and no input is rejected.
 * Side effects:
 * - Pure computation; the input is not modified.
 */
function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compare);
}

/**
 * Business purpose: Seal a change set with a deterministic identity so plans and caches can pin exactly what was
 * compared and detect any later difference.
 * Business rules:
 * - Every list, including changed ranges, is sorted and de-duplicated so the order the provider returned files in never changes the identity.
 * - The digest covers every field, including completeness and reasons, so an incomplete result never shares an
 *   identity with a complete one, and the source path scope, so one commit pair scoped differently has distinct identities.
 * Execution flow:
 * 1. Sort the lists and ranges into canonical order.
 * 2. Hash the canonical JSON of the content (without the digest field) together with the scope.
 * Failure cases:
 * - None; the function is total over well-formed input.
 * Side effects:
 * - Pure computation.
 */
function sealChangeSet(
  content: Omit<RepositoryChangeSet, "digest">,
  scope: string | null,
): RepositoryChangeSet {
  const sorted: Omit<RepositoryChangeSet, "digest"> = {
    ...content,
    addedFiles: sortedUnique(content.addedFiles),
    modifiedFiles: sortedUnique(content.modifiedFiles),
    deletedFiles: sortedUnique(content.deletedFiles),
    typeChangedFiles: sortedUnique(content.typeChangedFiles),
    unpatchedFiles: sortedUnique(content.unpatchedFiles),
    incompleteReasons: sortedUnique(
      content.incompleteReasons,
    ) as ChangeSetIncompleteReason[],
    renamedFiles: [...content.renamedFiles].sort(
      (a, b) => compare(a.newPath, b.newPath) || compare(a.oldPath, b.oldPath),
    ),
    // The same hunk can arrive twice (for example the same file on two pages); a duplicate adds no information.
    changedRanges: [
      ...new Map(
        content.changedRanges.map((range) => [
          `${range.path}\u0000${String(range.oldStart)},${String(range.oldLines)},${String(range.newStart)},${String(range.newLines)}`,
          range,
        ]),
      ).values(),
    ].sort(
      (a, b) =>
        compare(a.path, b.path) ||
        a.newStart - b.newStart ||
        a.oldStart - b.oldStart ||
        a.newLines - b.newLines ||
        a.oldLines - b.oldLines,
    ),
  };
  return {
    ...sorted,
    digest: sha256Hex(canonicalJson({ changeSet: sorted, scope })),
  };
}

/**
 * Business purpose: Record that no usable file-level comparison exists (provider unsupported, provider refused, no
 * page readable) as an explicit incomplete result rather than as "nothing changed".
 * Business rules:
 * - The result is always incomplete and carries the reason; an empty list is never presented as a complete diff.
 * - The relation is DIVERGED because the commits are not proven to be a linear increment.
 * Execution flow:
 * 1. Build an empty change set marked incomplete with the supplied reason.
 * 2. Seal it with its digest.
 * Failure cases:
 * - None; this is the failure representation itself.
 * Side effects:
 * - Pure computation.
 */
export function buildIncompleteChangeSet(input: {
  repositoryKey: string;
  baseCommit: string;
  targetCommit: string;
  reason: ChangeSetIncompleteReason;
  sourcePathPrefix?: string | null;
}): RepositoryChangeSet {
  return sealChangeSet(
    {
      repositoryKey: input.repositoryKey,
      baseCommit: input.baseCommit,
      targetCommit: input.targetCommit,
      relation: COMMIT_RELATIONS.DIVERGED,
      mergeBaseCommit: null,
      addedFiles: [],
      modifiedFiles: [],
      deletedFiles: [],
      renamedFiles: [],
      typeChangedFiles: [],
      changedRanges: [],
      unpatchedFiles: [],
      complete: false,
      incompleteReasons: [input.reason],
    },
    normalizeSourcePathPrefix(input.sourcePathPrefix),
  );
}

/**
 * Business purpose: Convert the provider's paginated compare answer into the repository change set that decides
 * which parts of a past assessment a new commit can still be trusted for.
 * Business rules:
 * - Only an AHEAD comparison is a linear increment; BEHIND and DIVERGED (including a force-pushed branch whose old
 *   head is no longer an ancestor) are incomplete with NON_LINEAR_HISTORY.
 * - A changed file whose patch the provider omitted, a file list that reached the cap, or a later page that failed
 *   after a full page each make the set incomplete; an incomplete set is never reported as empty or complete.
 * - A source path prefix keeps only files inside the prefix; a rename leaving the prefix is a deletion and a rename
 *   entering it is an addition, because the scoped code base lost or gained that file.
 * - The digest is independent of the order in which the provider listed files.
 * Execution flow:
 * 1. Without any page the set is incomplete with PROVIDER_ERROR.
 * 2. Take relation and merge base from the first page and merge the files of every page.
 * 3. Apply the prefix, classify each file and parse its patch ranges, flagging unpatched files.
 * 4. Add the history, file-limit and truncation reasons and seal the set with its digest.
 * Failure cases:
 * - All failures are expressed as complete=false plus reasons; the function never throws.
 * Side effects:
 * - Pure computation with no persistence or external action.
 */
export function normalizeComparePages(
  input: NormalizeComparePagesInput,
): RepositoryChangeSet {
  const first = input.pages[0];
  if (!first) {
    return buildIncompleteChangeSet({
      repositoryKey: input.repositoryKey,
      baseCommit: input.baseCommit,
      targetCommit: input.targetCommit,
      reason: CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_ERROR,
      sourcePathPrefix: input.sourcePathPrefix,
    });
  }
  const relation = RELATION_BY_STATUS[first.status];
  const prefix = normalizeSourcePathPrefix(input.sourcePathPrefix);
  const reasons = new Set<ChangeSetIncompleteReason>();
  const added = new Set<string>();
  const modified = new Set<string>();
  const deleted = new Set<string>();
  const typeChanged = new Set<string>();
  const unpatched = new Set<string>();
  const renamed: RepositoryChangeSet["renamedFiles"] = [];
  const ranges: ChangedRange[] = [];

  if (
    relation === COMMIT_RELATIONS.BEHIND ||
    relation === COMMIT_RELATIONS.DIVERGED
  ) {
    reasons.add(CHANGE_SET_INCOMPLETE_REASONS.NON_LINEAR_HISTORY);
  }

  const files = input.pages.flatMap((entry) => entry.files);
  const limit = Math.min(input.fileLimit, COMPARE_MAX_FILES_TOTAL);
  if (relation !== COMMIT_RELATIONS.IDENTICAL && files.length >= limit) {
    reasons.add(CHANGE_SET_INCOMPLETE_REASONS.FILE_LIMIT_REACHED);
  }
  if (input.truncated) {
    reasons.add(CHANGE_SET_INCOMPLETE_REASONS.PAGINATION_TRUNCATED);
  }

  if (relation !== COMMIT_RELATIONS.IDENTICAL) {
    for (const entry of files) {
      const path = entry.filename;
      const previous = entry.previousFilename;
      // Path whose patch ranges must be read; stays null for files dropped or converted by the prefix.
      let patchPath: string | null = null;
      switch (entry.status) {
        case COMPARE_FILE_STATUSES.unchanged:
          break;
        case COMPARE_FILE_STATUSES.renamed: {
          if (previous === undefined) {
            if (isInside(prefix, path)) {
              modified.add(path);
              patchPath = path;
            }
            break;
          }
          const oldInside = isInside(prefix, previous);
          const newInside = isInside(prefix, path);
          if (oldInside && newInside) {
            renamed.push({
              oldPath: previous,
              newPath: path,
              identical: entry.changes === 0,
            });
            patchPath = path;
          } else if (oldInside) {
            deleted.add(previous);
          } else if (newInside) {
            added.add(path);
          }
          break;
        }
        default: {
          if (!isInside(prefix, path)) break;
          switch (entry.status) {
            case COMPARE_FILE_STATUSES.added:
            case COMPARE_FILE_STATUSES.copied:
              added.add(path);
              break;
            case COMPARE_FILE_STATUSES.removed:
              deleted.add(path);
              break;
            case COMPARE_FILE_STATUSES.changed:
              typeChanged.add(path);
              break;
            default:
              modified.add(path);
          }
          patchPath = path;
        }
      }
      if (patchPath === null) continue;
      if (entry.patch !== undefined) {
        ranges.push(...parsePatchRanges(patchPath, entry.patch));
      } else if (entry.additions + entry.deletions > 0) {
        unpatched.add(patchPath);
        reasons.add(CHANGE_SET_INCOMPLETE_REASONS.PATCH_UNAVAILABLE);
      }
    }
  }

  return sealChangeSet(
    {
      repositoryKey: input.repositoryKey,
      baseCommit: input.baseCommit,
      targetCommit: input.targetCommit,
      relation,
      mergeBaseCommit: first.mergeBaseSha,
      addedFiles: [...added],
      modifiedFiles: [...modified],
      deletedFiles: [...deleted],
      renamedFiles: renamed,
      typeChangedFiles: [...typeChanged],
      changedRanges: ranges,
      unpatchedFiles: [...unpatched],
      complete: reasons.size === 0,
      incompleteReasons: [...reasons],
    },
    prefix,
  );
}
