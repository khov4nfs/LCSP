import { isRepositoryPathInSourceScope } from "@lcsp/contracts/github-integration";
import { sha256Hex } from "./domain-ids.js";
import { pythonSplitlines } from "./python-splitlines.js";

/** Why one source evidence could not be re-located in the target commit. */
export const EVIDENCE_REBIND_FAILURE_REASONS = {
  PATH_OUT_OF_SCOPE: "PATH_OUT_OF_SCOPE",
  HASH_NOT_FOUND: "HASH_NOT_FOUND",
  AMBIGUOUS: "AMBIGUOUS",
} as const;

export type EvidenceRebindFailureReason =
  (typeof EVIDENCE_REBIND_FAILURE_REASONS)[keyof typeof EVIDENCE_REBIND_FAILURE_REASONS];

export interface RebindInput {
  evidence: {
    path: string;
    startLine: number;
    endLine: number;
    excerptSha256: string;
  };
  /** Full file at the target commit, UTF-8 decoded with replacement like the agent. */
  targetContent: string;
  /**
   * The path `targetContent` was read from. Normally the rename-resolved evidence path; when the evidence path was not
   * renamed it equals the evidence path.
   */
  targetPath: string;
  /** Old path to new path for files renamed between the pinned and the target commit. */
  renameMap: ReadonlyMap<string, string>;
  /** The target pin's source directory, or null for the whole repository. */
  sourcePathPrefix: string | null;
}

export type RebindResult =
  | {
      ok: true;
      path: string;
      startLine: number;
      endLine: number;
      moved: boolean;
    }
  | { ok: false; reason: EvidenceRebindFailureReason };

const EXCERPT_HASH_PREFIX = "sha256:";

/**
 * Business purpose: Reproduce the excerpt hash the Python agents recorded on source evidence, so the server can prove
 * that code cited by an earlier assessment is byte-for-byte the same in a newer commit.
 * Business rules:
 * - The digest covers the lines from `startLine` to `endLine` (1-based, inclusive) joined with a single line feed, UTF-8
 *   encoded, and is written `sha256:` followed by the lowercase hex digest, exactly like the agent.
 * - Line endings of the original file never enter the digest; only the split lines do.
 * Execution flow:
 * 1. Take the requested line range from the already split lines.
 * 2. Join it with line feeds and hash it.
 * Failure cases:
 * - None: a range outside the file simply hashes what exists, so the caller must validate the range first.
 * Side effects:
 * - Pure function: no persistence, I/O or mutation of the input.
 */
export function excerptSha256(
  lines: string[],
  startLine: number,
  endLine: number,
): string {
  return (
    EXCERPT_HASH_PREFIX +
    sha256Hex(lines.slice(startLine - 1, endLine).join("\n"))
  );
}

/**
 * Business purpose: Decide whether a decision's cited source evidence can be carried to a newer commit, and where it now
 * lives, so a decision about unchanged code is reused instead of being investigated again.
 * Business rules:
 * - The evidence path is first resolved through the rename map, and the (renamed) path must stay inside the target
 *   pin's source scope; an unrelated file read for it is never accepted.
 * - Lines are split with Python `splitlines` semantics so line numbers equal the agent's.
 * - Evidence is carried only when the excerpt hash is proven: unchanged position first (a match there wins even if the
 *   same text appears elsewhere), otherwise exactly one other window with the same hash; zero or several matches are
 *   never guessed.
 * - Evidence without a real line range (the whole-document sentinel 0-0, an inverted range) cannot be rebound.
 * Execution flow:
 * 1. Resolve the path through the rename map and check scope.
 * 2. Split the target content and hash the original line range; equal means the excerpt did not move.
 * 3. Otherwise slide a window of the original length over the file and collect every matching start line.
 * 4. One match is a move; none is HASH_NOT_FOUND; more than one is AMBIGUOUS.
 * Failure cases:
 * - PATH_OUT_OF_SCOPE, HASH_NOT_FOUND and AMBIGUOUS results; the caller then sends the rule back to re-investigation.
 * Side effects:
 * - Pure function: no persistence, I/O or mutation of the input.
 */
export function rebindSourceEvidence(input: RebindInput): RebindResult {
  const { evidence } = input;
  const resolvedPath = input.renameMap.get(evidence.path) ?? input.targetPath;
  if (!isRepositoryPathInSourceScope(resolvedPath, input.sourcePathPrefix)) {
    return failure(EVIDENCE_REBIND_FAILURE_REASONS.PATH_OUT_OF_SCOPE);
  }
  if (input.targetPath !== resolvedPath && input.targetPath !== evidence.path) {
    // The content belongs to some other file than the one the evidence resolves to.
    return failure(EVIDENCE_REBIND_FAILURE_REASONS.HASH_NOT_FOUND);
  }
  const { startLine, endLine } = evidence;
  if (
    !Number.isInteger(startLine) ||
    !Number.isInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine
  ) {
    return failure(EVIDENCE_REBIND_FAILURE_REASONS.HASH_NOT_FOUND);
  }

  const lines = pythonSplitlines(input.targetContent);
  const span = endLine - startLine + 1;
  if (
    endLine <= lines.length &&
    excerptSha256(lines, startLine, endLine) === evidence.excerptSha256
  ) {
    return { ok: true, path: resolvedPath, startLine, endLine, moved: false };
  }

  const matches: number[] = [];
  for (let first = 1; first + span - 1 <= lines.length; first += 1) {
    if (
      excerptSha256(lines, first, first + span - 1) === evidence.excerptSha256
    ) {
      matches.push(first);
    }
  }
  if (matches.length === 0) {
    return failure(EVIDENCE_REBIND_FAILURE_REASONS.HASH_NOT_FOUND);
  }
  if (matches.length > 1) {
    return failure(EVIDENCE_REBIND_FAILURE_REASONS.AMBIGUOUS);
  }
  const [first] = matches;
  return {
    ok: true,
    path: resolvedPath,
    startLine: first,
    endLine: first + span - 1,
    moved: true,
  };
}

/**
 * Business purpose: Build the uniform "could not rebind" result.
 * Business rules:
 * - Every failure is conservative: the rule falls back to investigation.
 * Execution flow:
 * 1. Wrap the reason in the failure shape.
 * Failure cases:
 * - Always returns the given rejection reason (PATH_OUT_OF_SCOPE, HASH_NOT_FOUND or AMBIGUOUS) and never throws.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function failure(reason: EvidenceRebindFailureReason): RebindResult {
  return { ok: false, reason };
}
